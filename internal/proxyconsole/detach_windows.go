//go:build windows

// Package proxyconsole 管理 Windows ProxyCommand 握手成功后的控制台行为。
package proxyconsole

import (
	"errors"
	"fmt"
	"os"
	"unsafe"

	"golang.org/x/sys/windows"
)

var (
	kernel32                  = windows.NewLazySystemDLL("kernel32.dll")
	procGetConsoleProcessList = kernel32.NewProc("GetConsoleProcessList")
	procFreeConsole           = kernel32.NewProc("FreeConsole")
	procSetConsoleCtrlHandler = kernel32.NewProc("SetConsoleCtrlHandler")
)

type consoleAPI interface {
	IsConsole(windows.Handle) (bool, error)
	ProcessCount() (uint32, error)
	Free() error
	IgnoreCtrlC()
}

type nativeConsoleAPI struct{}

// ConfigureSession 在代理握手成功后脱离私有控制台，或在共享控制台中忽略本地 Ctrl+C。
func ConfigureSession(stdin, stdout *os.File) {
	if stdin == nil || stdout == nil {
		return
	}
	configureSession(nativeConsoleAPI{}, [2]windows.Handle{
		windows.Handle(stdin.Fd()),
		windows.Handle(stdout.Fd()),
	})
}

func configureSession(api consoleAPI, handles [2]windows.Handle) {
	for _, handle := range handles {
		isConsole, err := api.IsConsole(handle)
		if err != nil || isConsole {
			return
		}
	}
	count, err := api.ProcessCount()
	if err != nil || count == 0 {
		return
	}
	if count == 1 && api.Free() == nil {
		return
	}
	// 外层 SSH 客户端会发送按键。Windows 还可能向同一控制台的代理广播 Ctrl+C。
	api.IgnoreCtrlC()
}

func (nativeConsoleAPI) IsConsole(handle windows.Handle) (bool, error) {
	if handle == 0 || handle == windows.InvalidHandle {
		return false, windows.ERROR_INVALID_HANDLE
	}
	var mode uint32
	err := windows.GetConsoleMode(handle, &mode)
	if err == nil {
		return true, nil
	}
	if errors.Is(err, windows.ERROR_INVALID_HANDLE) {
		return false, nil
	}
	return false, fmt.Errorf("inspect standard handle: %w", err)
}

func (nativeConsoleAPI) ProcessCount() (uint32, error) {
	var processIDs [2]uint32
	count, _, callErr := procGetConsoleProcessList.Call(
		uintptr(unsafe.Pointer(&processIDs[0])),
		uintptr(len(processIDs)),
	)
	if count == 0 {
		return 0, windowsCallError("GetConsoleProcessList", callErr)
	}
	return uint32(count), nil
}

func (nativeConsoleAPI) Free() error {
	ok, _, callErr := procFreeConsole.Call()
	if ok == 0 {
		return windowsCallError("FreeConsole", callErr)
	}
	return nil
}

func (nativeConsoleAPI) IgnoreCtrlC() {
	// NULL, TRUE 只忽略 CTRL_C_EVENT，Ctrl+Break 和关闭控制台仍按默认方式处理。
	procSetConsoleCtrlHandler.Call(0, 1)
}

func windowsCallError(name string, err error) error {
	if err == nil || errors.Is(err, windows.ERROR_SUCCESS) {
		return fmt.Errorf("%s failed", name)
	}
	return fmt.Errorf("%s: %w", name, err)
}

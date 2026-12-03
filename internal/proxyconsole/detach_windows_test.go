//go:build windows

package proxyconsole

import (
	"errors"
	"testing"

	"golang.org/x/sys/windows"
)

func TestConfigureSessionDetachesRedirectedPrivateConsole(t *testing.T) {
	api := &fakeConsoleAPI{processCount: 1}

	configureSession(api, [2]windows.Handle{1, 2})
	if api.freeCalls != 1 || api.ignoreCtrlCCalls != 0 {
		t.Fatalf("FreeConsole = %d, IgnoreCtrlC = %d, want 1, 0", api.freeCalls, api.ignoreCtrlCCalls)
	}
}

func TestConfigureSessionRequiresRedirectedTransportHandles(t *testing.T) {
	for index, name := range []string{"stdin", "stdout"} {
		consoleHandle := windows.Handle(index + 1)
		t.Run(name, func(t *testing.T) {
			api := &fakeConsoleAPI{
				consoleHandles: map[windows.Handle]bool{},
				processCount:   1,
			}
			api.consoleHandles[consoleHandle] = true

			configureSession(api, [2]windows.Handle{1, 2})
			if api.freeCalls != 0 || api.ignoreCtrlCCalls != 0 {
				t.Fatalf("FreeConsole = %d, IgnoreCtrlC = %d, want 0, 0", api.freeCalls, api.ignoreCtrlCCalls)
			}
		})
	}
}

func TestConnectedProxyIgnoresConsoleCtrlCWithSharedConsole(t *testing.T) {
	api := &fakeConsoleAPI{processCount: 3}

	configureSession(api, [2]windows.Handle{1, 2})

	if api.freeCalls != 0 || api.ignoreCtrlCCalls != 1 {
		t.Fatalf("FreeConsole = %d, IgnoreCtrlC = %d, want 0, 1", api.freeCalls, api.ignoreCtrlCCalls)
	}
}

func TestConfigureSessionDoesNothingWhenInspectionFails(t *testing.T) {
	tests := []struct {
		name string
		api  *fakeConsoleAPI
	}{
		{
			name: "standard handle",
			api: &fakeConsoleAPI{
				inspectErr:   errors.New("inspect handle"),
				processCount: 1,
			},
		},
		{
			name: "process list",
			api: &fakeConsoleAPI{
				processCountErr: errors.New("inspect console"),
			},
		},
		{
			name: "no console",
			api:  &fakeConsoleAPI{},
		},
	}

	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			configureSession(test.api, [2]windows.Handle{1, 2})
			if test.api.freeCalls != 0 || test.api.ignoreCtrlCCalls != 0 {
				t.Fatalf("FreeConsole = %d, IgnoreCtrlC = %d, want 0, 0", test.api.freeCalls, test.api.ignoreCtrlCCalls)
			}
		})
	}
}

func TestConfigureSessionIgnoresCtrlCIfDetachFails(t *testing.T) {
	api := &fakeConsoleAPI{processCount: 1, freeErr: errors.New("detach console")}
	configureSession(api, [2]windows.Handle{1, 2})
	if api.freeCalls != 1 || api.ignoreCtrlCCalls != 1 {
		t.Fatalf("FreeConsole = %d, IgnoreCtrlC = %d, want 1, 1", api.freeCalls, api.ignoreCtrlCCalls)
	}
}

type fakeConsoleAPI struct {
	consoleHandles   map[windows.Handle]bool
	inspectErr       error
	processCount     uint32
	processCountErr  error
	freeErr          error
	freeCalls        int
	ignoreCtrlCCalls int
}

func (f *fakeConsoleAPI) IgnoreCtrlC() {
	f.ignoreCtrlCCalls++
}

func (f *fakeConsoleAPI) ProcessCount() (uint32, error) {
	return f.processCount, f.processCountErr
}

func (f *fakeConsoleAPI) IsConsole(handle windows.Handle) (bool, error) {
	if f.inspectErr != nil {
		return false, f.inspectErr
	}
	return f.consoleHandles[handle], nil
}

func (f *fakeConsoleAPI) Free() error {
	f.freeCalls++
	return f.freeErr
}

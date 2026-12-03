//go:build !windows

package proxyconsole

import "os"

// ConfigureSession 在非 Windows 平台上不执行任何操作。
func ConfigureSession(_, _ *os.File) {}

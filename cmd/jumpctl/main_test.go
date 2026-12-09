package main

import (
	"runtime/debug"
	"testing"
)

func TestResolveVersion(t *testing.T) {
	build := func(version, sum string) *debug.BuildInfo {
		return &debug.BuildInfo{Main: debug.Module{Version: version, Sum: sum}}
	}
	const sum = "h1:example"
	for _, tc := range []struct {
		name     string
		injected string
		info     *debug.BuildInfo
		want     string
	}{
		{"发布注入优先", "1.2.3", build("v1.2.2", sum), "1.2.3"},
		{"发布预览版", "1.2.3-rc.1", nil, "1.2.3-rc.1"},
		{"安装正式版模块", "dev", build("v0.12.3", sum), "0.12.3"},
		{"本地检出正式标签", "dev", build("v0.12.3", ""), "dev"},
		{"本地有未提交修改", "dev", build("v0.12.3+dirty", ""), "dev"},
		{"本地无版本信息", "dev", build("(devel)", ""), "dev"},
		{"安装伪版本", "dev", build("v0.12.4-0.20261201034821-f65a0a70a32f", sum), "dev"},
		{"安装非正式版模块", "dev", build("v0.12.3-rc.1", sum), "dev"},
		{"缺少构建信息", "dev", nil, "dev"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if got := resolveVersion(tc.injected, tc.info); got != tc.want {
				t.Fatalf("resolveVersion() = %q, want %q", got, tc.want)
			}
		})
	}
}

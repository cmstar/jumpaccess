package mcpserver

import (
	"context"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/cmstar/jumpaccess/internal/config"
)

func TestMCPURLTokenAuthentication(t *testing.T) {
	const token = "example-token"
	local := config.DefaultMCP()
	local.AllowURLToken = true
	lan := local
	lan.AllowLAN = true
	for _, tc := range []struct {
		name                  string
		cfg                   config.MCP
		query, header, origin string
		want                  int
	}{
		{"default off", config.DefaultMCP(), "token=" + token, "", "", 401},
		{"LAN forbidden", lan, "token=" + token, "", "", 401},
		{"URL", local, "token=" + token + "&extra=1", "", "", 204},
		{"header", local, "", "Bearer " + token, "", 204},
		{"absent", local, "", "", "", 401},
		{"empty", local, "token=", "", "", 401},
		{"incorrect", local, "token=wrong", "", "", 401},
		{"duplicate", local, "token=" + token + "&%74oken=" + token, "", "", 401},
		{"malformed", local, "token=" + token + "&token=%zz", "", "", 401},
		{"both", local, "token=" + token, "Bearer " + token, "", 401},
		{"empty query token with header", local, "token=", "Bearer " + token, "", 401},
		{"invalid header with token", local, "token=" + token, "invalid", "", 401},
		{"disabled with both", config.DefaultMCP(), "token=" + token, "Bearer " + token, "", 401},
		{"foreign origin", local, "token=" + token, "", "http://other.example.test", 403},
	} {
		t.Run(tc.name, func(t *testing.T) {
			handler := protect(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if strings.Contains(r.RequestURI, token) || r.URL.Query().Has("token") {
					t.Error("不应向 SDK 传递 URL 中的 Token")
				}
				if tc.name == "URL" && r.URL.Query().Get("extra") != "1" {
					t.Error("不应删除无关查询参数")
				}
				w.WriteHeader(http.StatusNoContent)
			}), Options{Config: tc.cfg, Token: token})
			req := httptest.NewRequest(http.MethodPost, local.URL()+"?"+tc.query, nil)
			if tc.header != "" {
				req.Header.Set("Authorization", tc.header)
			}
			if tc.origin != "" {
				req.Header.Set("Origin", tc.origin)
			}
			out := httptest.NewRecorder()
			handler.ServeHTTP(out, req)
			if out.Code != tc.want || strings.Contains(out.Body.String(), token) {
				t.Fatalf("HTTP 状态 = %d，期望 %d，响应不得泄露凭据", out.Code, tc.want)
			}
		})
	}
}

// 全网卡配置的请求保护用内存请求验证，日常回归不需要绑定真实网卡。
func TestLANWildcardHostAndOriginProtection(t *testing.T) {
	for _, tc := range []struct {
		name, listen, local, host, origin, token string
		want                                     int
	}{
		{"IPv4 local address", "0.0.0.0", "192.0.2.10", "192.0.2.10:39287", "", "test-token", http.StatusNoContent},
		{"IPv6 local address", "::", "2001:db8::10", "[2001:db8::10]:39287", "", "test-token", http.StatusNoContent},
		{"loopback", "0.0.0.0", "127.0.0.1", "127.0.0.1:39287", "", "test-token", http.StatusNoContent},
		{"same origin", "0.0.0.0", "192.0.2.10", "192.0.2.10:39287", "http://192.0.2.10:39287", "test-token", http.StatusNoContent},
		{"different address", "0.0.0.0", "192.0.2.10", "192.0.2.11:39287", "", "test-token", http.StatusForbidden},
		{"wrong port", "0.0.0.0", "192.0.2.10", "192.0.2.10:39288", "", "test-token", http.StatusForbidden},
		{"unspecified IPv4", "0.0.0.0", "192.0.2.10", "0.0.0.0:39287", "", "test-token", http.StatusForbidden},
		{"unspecified IPv6", "::", "2001:db8::10", "[::]:39287", "", "test-token", http.StatusForbidden},
		{"missing local address", "0.0.0.0", "", "192.0.2.10:39287", "", "test-token", http.StatusForbidden},
		{"foreign origin", "0.0.0.0", "192.0.2.10", "192.0.2.10:39287", "http://foreign.example.test", "test-token", http.StatusForbidden},
		{"missing token", "0.0.0.0", "192.0.2.10", "192.0.2.10:39287", "", "", http.StatusUnauthorized},
		{"wrong token", "0.0.0.0", "192.0.2.10", "192.0.2.10:39287", "", "wrong-token", http.StatusUnauthorized},
	} {
		t.Run(tc.name, func(t *testing.T) {
			cfg := config.DefaultMCP()
			cfg.ListenHost, cfg.AllowLAN = tc.listen, true
			handler := protect(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				w.WriteHeader(http.StatusNoContent)
			}), Options{Config: cfg, Token: "test-token"})
			request := httptest.NewRequest(http.MethodPost, "http://"+tc.host+"/mcp", nil)
			if tc.local != "" {
				address := &net.TCPAddr{IP: net.ParseIP(tc.local), Port: cfg.Port}
				request = request.WithContext(context.WithValue(request.Context(), http.LocalAddrContextKey, address))
			}
			if tc.token != "" {
				request.Header.Set("Authorization", "Bearer "+tc.token)
			}
			if tc.origin != "" {
				request.Header.Set("Origin", tc.origin)
			}
			response := httptest.NewRecorder()
			handler.ServeHTTP(response, request)
			if response.Code != tc.want {
				t.Fatalf("HTTP 状态 = %d, want %d", response.Code, tc.want)
			}
		})
	}
}

package config

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestMCPDefaultsDoNotRewriteLegacyConfig(t *testing.T) {
	value, err := Decode([]byte("version = 1\n"))
	if err != nil {
		t.Fatal(err)
	}
	if value.MCP != nil || value.MCPSettings() != DefaultMCP() {
		t.Fatal("旧配置应使用缺省值且不创建 MCP 节")
	}
	store := Store{Path: filepath.Join(t.TempDir(), "config.toml")}
	if err := store.Save(value); err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(store.Path)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(data), "[mcp]") {
		t.Fatal("保存旧配置不应自动添加新字段")
	}
}

func TestMCPConfigDecodeAndValidation(t *testing.T) {
	value, err := Decode([]byte("version = 1\n[mcp]\nport = 39288\n"))
	if err != nil {
		t.Fatal(err)
	}
	if value.MCPSettings().ListenHost != "127.0.0.1" || value.MCPSettings().Port != 39288 {
		t.Fatal("部分配置缺省值错误")
	}
	for _, raw := range []string{
		"port = 0", "port = 65536", "token = 'secret'", "listen_host = 'example.com'",
		"listen_host = '0.0.0.0'",
		"tls_cert = 'cert.pem'", "tls_key = 'key.pem'",
		"allow_lan = true\ntls_cert = 'cert.pem'", "allow_lan = true\ntls_key = 'key.pem'",
	} {
		if _, err := Decode([]byte("version = 1\n[mcp]\n" + raw)); err == nil {
			t.Fatalf("应拒绝配置 %s", raw)
		}
	}
	for _, host := range []string{"127.0.0.1", "::1", "localhost"} {
		if _, err := Decode([]byte("version = 1\n[mcp]\nlisten_host = '" + host + "'")); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := Decode([]byte("version = 1\n[mcp]\nlisten_host = '0.0.0.0'\nallow_lan = true\ntls_cert = 'cert.pem'\ntls_key = 'key.pem'")); err != nil {
		t.Fatal(err)
	}
}

func TestMCPLANAllowsHTTPWithOptionalTLS(t *testing.T) {
	for _, host := range []string{"0.0.0.0", "::", "192.0.2.10", "127.0.0.1"} {
		t.Run(host, func(t *testing.T) {
			value, err := Decode([]byte("version = 1\n[mcp]\nlisten_host = '" + host + "'\nallow_lan = true"))
			if err != nil {
				t.Fatal("显式允许 LAN 后应支持无证书 HTTP", err)
			}
			cfg := value.MCPSettings()
			if !strings.HasPrefix(cfg.URL(), "http://") {
				t.Fatal("未配置证书时应使用 HTTP")
			}
			cfg.TLSCert, cfg.TLSKey = "cert.pem", "key.pem"
			if err := cfg.Validate(); err != nil || !strings.HasPrefix(cfg.URL(), "https://") {
				t.Fatal("同时提供证书和私钥时应支持 HTTPS", err)
			}
		})
	}
}

func TestMCPURLTokenRequiresLocalOnly(t *testing.T) {
	for _, host := range []string{"127.0.0.1", "::1", "localhost", "0.0.0.0", "::", "192.0.2.10"} {
		t.Run(host, func(t *testing.T) {
			raw := "version = 1\n[mcp]\nallow_url_token = true\nallow_lan = true\nlisten_host = '" + host + "'"
			if _, err := Decode([]byte(raw)); err == nil {
				t.Fatal("开启局域网访问时不应允许 URL Token")
			}
		})
	}
}

func TestMCPConnectionURL(t *testing.T) {
	cfg := DefaultMCP()
	cfg.Token = strings.Repeat("A", 43)
	if cfg.AllowURLToken || cfg.ConnectionURL() != cfg.URL() {
		t.Fatal("默认配置不应在连接地址中包含 Token")
	}
	for host, want := range map[string]string{
		"127.0.0.2": "https://127.0.0.2:39287/mcp",
		"localhost": "https://localhost:39287/mcp",
		"::1":       "https://[::1]:39287/mcp",
	} {
		cfg.ListenHost, cfg.AllowURLToken = host, true
		cfg.TLSCert, cfg.TLSKey = "cert.pem", "key.pem"
		if err := cfg.Validate(); err != nil {
			t.Fatal(err)
		}
		if cfg.URL() != want || cfg.WithoutToken().ConnectionURL() != want || cfg.ConnectionURL() != want+"?token="+cfg.Token {
			t.Errorf("%s 的普通地址与含 Token 连接地址未正确区分", host)
		}
	}
}

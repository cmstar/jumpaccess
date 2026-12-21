package mcpserver_test

import (
	"context"
	"encoding/json"
	"maps"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/cmstar/jumpaccess/internal/application/agentmcp"
	"github.com/cmstar/jumpaccess/internal/bootstrap"
	"github.com/cmstar/jumpaccess/internal/config"
	"github.com/cmstar/jumpaccess/internal/credential"
	"github.com/cmstar/jumpaccess/internal/jumpserver"
	"github.com/cmstar/jumpaccess/internal/mcpserver"
	"github.com/cmstar/jumpaccess/internal/tags"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

func TestResourceToolsThroughHTTPAndMockJumpServer(t *testing.T) {
	_, settings, token := runtimeFixture(t)
	const assetID = "11111111-1111-1111-1111-111111111111"
	const secondID = "22222222-2222-2222-2222-222222222222"
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			t.Errorf("资源和本地标签操作不应向 JumpServer 写入: %s %s", r.Method, r.URL.Path)
			w.WriteHeader(http.StatusMethodNotAllowed)
			return
		}
		if r.Header.Get("Authorization") != "Bearer oauth-fixture" {
			t.Error("没有使用合成 OAuth 凭据")
			w.WriteHeader(401)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/api/v1/users/profile/permissions/":
			_ = json.NewEncoder(w).Encode(map[string]any{"pam_orgs": []jumpserver.Organization{{ID: "org", Name: "合成组织"}}})
		case "/api/v1/perms/users/self/assets/":
			offset, _ := strconv.Atoi(r.URL.Query().Get("offset"))
			id := assetID
			if offset > 0 {
				id = secondID
			}
			_ = json.NewEncoder(w).Encode(jumpserver.AssetPage{Count: 2, Results: []jumpserver.Asset{{ID: id, Name: "fixture", Address: "192.0.2.1"}}})
		case "/api/v1/perms/users/self/assets/" + assetID + "/":
			_ = json.NewEncoder(w).Encode(jumpserver.AssetDetail{Asset: jumpserver.Asset{ID: assetID, Name: "fixture"}, Accounts: []jumpserver.Account{{ID: "account", Name: "managed", Username: "ops"}}, Protocols: []jumpserver.Protocol{{Name: "ssh", Port: 22}}})
		case "/api/v1/perms/users/self/assets/" + secondID + "/":
			_ = json.NewEncoder(w).Encode(jumpserver.AssetDetail{Asset: jumpserver.Asset{ID: secondID, Name: "fixture"}})
		default:
			t.Errorf("非预期资源操作: %s %s", r.Method, r.URL.Path)
			w.WriteHeader(404)
		}
	}))
	defer upstream.Close()
	if err := settings.Store.Update(context.Background(), func(c *config.Config) error {
		c.CurrentProfile = "human"
		c.Profiles["human"] = config.Profile{URL: "https://human.example.test"}
		c.Profiles["work"] = config.Profile{URL: upstream.URL, Organization: "org", Aliases: map[string]config.Alias{"server": {Asset: assetID, Account: "account"}}}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	core, err := bootstrap.New(bootstrap.Options{RootDir: filepath.Dir(settings.Store.Path)})
	if err != nil {
		t.Fatal(err)
	}
	if err := core.Tokens.Save("work", credential.Token{Site: upstream.URL, AccessToken: "oauth-fixture", ExpiresAt: time.Now().Add(time.Hour)}); err != nil {
		t.Fatal(err)
	}
	r := core.NewMCP("test")
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	status, err := r.Start(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer r.Stop(context.Background())
	session, err := mcp.NewClient(&mcp.Implementation{Name: "resource-test", Version: "1"}, nil).Connect(ctx, &mcp.StreamableClientTransport{Endpoint: status.Instance.URL, HTTPClient: &http.Client{Transport: bearerTransport{token}}, MaxRetries: -1}, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer session.Close()
	tools, err := session.ListTools(ctx, nil)
	if err != nil || len(tools.Tools) != 31 {
		t.Fatal("查询工具集合不完整", err)
	}
	for _, tool := range tools.Tools {
		mutating := tool.Name == "set_alias" || tool.Name == "set_asset_tag" || tool.Name == "remove_asset_tag" ||
			tool.Name == "open_connection" || tool.Name == "close_connection" || tool.Name == "execute_command" || tool.Name == "cancel_execution" ||
			tool.Name == "download_files" || tool.Name == "cancel_download" || tool.Name == "upload_files" || tool.Name == "cancel_upload" ||
			tool.Name == "prepare_upload" || tool.Name == "commit_upload" || tool.Name == "cancel_upload_source"
		if tool.InputSchema == nil || tool.OutputSchema == nil || tool.Annotations == nil || tool.Annotations.ReadOnlyHint == mutating {
			t.Fatal("工具缺少契约或只读标记", tool.Name)
		}
		switch tool.Name {
		case "set_alias", "set_asset_tag", "remove_asset_tag":
			var schema struct {
				Properties map[string]any
				Required   []string
			}
			raw, err := json.Marshal(tool.InputSchema)
			if err != nil || json.Unmarshal(raw, &schema) != nil {
				t.Fatalf("无法读取 %s 的输入契约", tool.Name)
			}
			required := []string{"asset_id", "organization", "profile", "tag_name"}
			properties := required
			if tool.Name == "set_alias" {
				required = []string{"asset", "name"}
				properties = []string{"account", "asset", "name", "organization", "profile"}
			} else if tool.Name == "set_asset_tag" {
				properties = append(required, "values")
			}
			slices.Sort(schema.Required)
			if !slices.Equal(schema.Required, required) || !slices.Equal(slices.Sorted(maps.Keys(schema.Properties)), properties) {
				t.Fatalf("%s 输入契约不一致: %s", tool.Name, raw)
			}
		}
	}
	for _, tc := range []struct {
		name string
		args map[string]any
	}{
		{"get_server_info", map[string]any{}},
		{"list_tags", map[string]any{}},
		{"list_profiles", map[string]any{}}, {"list_organizations", map[string]any{"profile": "work"}},
		{"list_assets", map[string]any{"profile": "work", "organization": "org", "limit": 1}},
		{"get_asset", map[string]any{"profile": "work", "organization": "org", "asset_id": assetID}},
		{"list_accounts", map[string]any{"profile": "work", "organization": "org", "asset_id": assetID}},
		{"list_aliases", map[string]any{"profile": "work"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			cursor := r.History().Read(0, 500).NextCursor
			result, err := session.CallTool(ctx, &mcp.CallToolParams{Name: tc.name, Arguments: tc.args})
			if err != nil || result.IsError || result.StructuredContent == nil {
				t.Fatalf("工具失败: %s %v", tc.name, err)
			}
			data, _ := json.Marshal(result.StructuredContent)
			if strings.Contains(string(data), "oauth-fixture") || strings.Contains(string(data), token) || !strings.Contains(string(data), `"ok":true`) {
				t.Fatal("结果泄露凭据或缺少业务状态")
			}
			logs := r.History().Read(cursor, 100).Lines
			if len(logs) == 0 || logs[0].Detail != 2 || logs[0].Severity != "INFO" || !strings.Contains(logs[0].Text, tc.name) || !strings.Contains(logs[0].Text, "调用完成") {
				t.Fatalf("标准级别缺少调用摘要: %+v", logs)
			}
			if tc.name != "get_server_info" {
				if len(logs) != 2 || logs[1].Detail != 3 || !strings.Contains(logs[1].Text, "查询条件") {
					t.Fatalf("详细级别缺少查询条件: %+v", logs)
				}
				if profile, ok := tc.args["profile"].(string); ok && !strings.Contains(logs[1].Text, `profile="`+profile+`"`) {
					t.Fatalf("未记录 Profile 查询条件: %+v", logs)
				}
			}
			if tc.name == "list_assets" && !strings.Contains(logs[0].Text, "count=1  total=2  has_more=true") {
				t.Fatalf("摘要未包含本页数量与分页状态: %+v", logs)
			}
			if tc.name == "list_tags" && (!strings.Contains(string(data), `"items":[]`) || !strings.Contains(logs[0].Text, "count=0  total=0  has_more=false")) {
				t.Fatalf("无定义时应返回空列表并记录分页摘要: %s %+v", data, logs)
			}
			if tc.name == "list_assets" {
				var page struct {
					Data struct {
						NextCursor string `json:"next_cursor"`
					}
				}
				if err := json.Unmarshal(data, &page); err != nil || page.Data.NextCursor == "" {
					t.Fatal("没有分页游标", err)
				}
				tc.args["cursor"] = page.Data.NextCursor
				next, err := session.CallTool(ctx, &mcp.CallToolParams{Name: tc.name, Arguments: tc.args})
				if err != nil || next.IsError {
					t.Fatal("后续分页失败", err)
				}
			}
		})
	}
	t.Run("只读查询返回本地标签并支持跨字段检索", func(t *testing.T) {
		store := tags.ForConfig(settings.Store.Path)
		_, err := store.Apply(ctx, tags.Change{Action: "set", AssetID: assetID, Definition: &tags.Definition{Name: "用途", Type: "string", Multi: true}, Values: []string{"Order API", "tag-private-value"}}, jumpserver.Asset{ID: assetID})
		if err != nil {
			t.Fatal(err)
		}
		page := callOperation[agentmcp.Page[agentmcp.AssetView]](t, session, "list_assets", map[string]any{"profile": "work", "organization": "org", "search": `server "order api"`, "limit": 1})
		if !page.OK || page.Data == nil || page.Data.Total != 1 || len(page.Data.Items) != 1 || page.Data.Items[0].ID != assetID || page.Data.NextCursor != "" {
			t.Fatalf("检索未按授权资产、别名和标签过滤后分页: %+v", page.Data)
		}
		detail := callOperation[agentmcp.AssetResult](t, session, "get_asset", map[string]any{"profile": "work", "organization": "org", "asset_id": assetID})
		if !detail.OK || detail.Data == nil {
			t.Fatalf("读取标签详情失败: %+v", detail.Error)
		}
		for _, view := range []agentmcp.AssetView{page.Data.Items[0], detail.Data.Asset} {
			if len(view.Tags) != 1 || view.Tags[0].Name != "用途" || !slices.Equal(view.Tags[0].Values, []string{"Order API", "tag-private-value"}) {
				t.Fatalf("资产缺少标签: %+v", view)
			}
		}
	})
	t.Run("设置替换和移除已有标签并立即检索", func(t *testing.T) {
		info := callOperation[mcpserver.ServerInfo](t, session, "get_server_info", map[string]any{})
		if !info.OK || info.Data == nil || !slices.Contains(info.Data.Capabilities, "list_tags") || !slices.Contains(info.Data.Capabilities, "set_asset_tag") || !slices.Contains(info.Data.Capabilities, "remove_asset_tag") {
			t.Fatalf("缺少资产标签查询或写入能力: %+v", info)
		}
		store := tags.ForConfig(settings.Store.Path)
		catalog, err := store.Load()
		if err != nil {
			t.Fatal(err)
		}
		before, err := store.Apply(ctx, tags.Change{Revision: catalog.Revision, Action: "save", Definition: &tags.Definition{Name: "内网 IP", Type: "string", Multi: true, ShowName: true}}, jumpserver.Asset{})
		if err != nil {
			t.Fatal(err)
		}
		args := map[string]any{"profile": "work", "organization": "org", "asset_id": secondID, "tag_name": "内网IP", "values": []string{"tag-private-value"}}
		if failed := callOperation[agentmcp.AssetTagResult](t, session, "set_asset_tag", args); failed.OK || failed.Error == nil || failed.Error.Code != "TAG_NOT_FOUND" || !strings.Contains(failed.Error.Message, "list_tags") {
			t.Fatalf("名称不符时应提示按正式名称核对，不能自动创建或猜测: %+v", failed)
		}
		defs := callOperation[agentmcp.Page[tags.Definition]](t, session, "list_tags", map[string]any{})
		if !defs.OK || defs.Data == nil || !reflect.DeepEqual(defs.Data.Items, before.Definitions) || !defs.Data.Items[len(defs.Data.Items)-1].ShowName {
			t.Fatalf("未返回包含未使用标签的完整定义: %+v", defs)
		}
		args["tag_name"] = defs.Data.Items[len(defs.Data.Items)-1].Name
		for _, values := range [][]string{{"192.0.2.10", "tag-private-value"}, {"192.0.2.20"}} {
			args["values"] = values
			saved := callOperation[agentmcp.AssetTagResult](t, session, "set_asset_tag", args)
			d := saved.Data
			if !saved.OK || d == nil || d.Profile != "work" || d.Organization != "org" || d.AssetID != secondID || len(d.Tags) != 1 || d.Tags[0].Name != "内网 IP" || !slices.Equal(d.Tags[0].Values, values) {
				t.Fatalf("未返回实际保存的标签: %+v %+v", d, saved.Error)
			}
		}
		search := map[string]any{"profile": "work", "organization": "org", "search": "192.0.2.20"}
		page := callOperation[agentmcp.Page[agentmcp.AssetView]](t, session, "list_assets", search)
		if !page.OK || page.Data == nil || len(page.Data.Items) != 1 || page.Data.Items[0].ID != secondID {
			t.Fatalf("标签变更后无法检索: %+v", page)
		}
		// 指定单个值的移除请求不能被误解为删除整组。
		rejected, err := session.CallTool(ctx, &mcp.CallToolParams{Name: "remove_asset_tag", Arguments: args})
		if err != nil || !rejected.IsError {
			t.Fatal("移除工具应拒绝 values 参数", err)
		}
		detail := callOperation[agentmcp.AssetResult](t, session, "get_asset", map[string]any{"profile": "work", "organization": "org", "asset_id": secondID})
		if !detail.OK || detail.Data == nil || len(detail.Data.Asset.Tags) != 1 || !slices.Equal(detail.Data.Asset.Tags[0].Values, []string{"192.0.2.20"}) {
			t.Fatalf("无效移除请求改变了资产标签: %+v", detail)
		}
		delete(args, "values")
		removed := callOperation[agentmcp.AssetTagResult](t, session, "remove_asset_tag", args)
		if !removed.OK || removed.Data == nil || removed.Data.AssetID != secondID || removed.Data.Tags == nil || len(removed.Data.Tags) != 0 {
			t.Fatalf("移除最后一个标签后应返回空列表: %+v", removed)
		}
		page = callOperation[agentmcp.Page[agentmcp.AssetView]](t, session, "list_assets", search)
		if !page.OK || page.Data == nil || page.Data.Total != 0 {
			t.Fatalf("移除后仍能按原标签检索: %+v", page)
		}
		after, err := store.Load()
		if err != nil || !reflect.DeepEqual(before.Definitions, after.Definitions) || !reflect.DeepEqual(before.Records, after.Records) {
			t.Fatal("资产标签写入改变了标签定义或其他资产的值", err)
		}
	})
	t.Run("写入结果与后续别名查询", func(t *testing.T) {
		info := callOperation[mcpserver.ServerInfo](t, session, "get_server_info", map[string]any{})
		if !info.OK || info.Data == nil || !slices.Contains(info.Data.Capabilities, "set_alias") {
			t.Fatalf("缺少别名写入能力: %+v", info)
		}
		args := map[string]string{"profile": "work", "name": "server", "asset": assetID, "account": "ops"}
		saved := callOperation[map[string]string](t, session, "set_alias", args)
		if !saved.OK || saved.Data == nil || !maps.Equal(*saved.Data, args) {
			t.Fatalf("未返回实际写入的绑定: %+v", saved)
		}
		for _, tc := range []struct{ profile, asset, code string }{
			{"work", "  ", "INVALID_ARGUMENT"},
			{"missing", "different", "PROFILE_NOT_FOUND"},
		} {
			failed := callOperation[map[string]string](t, session, "set_alias", map[string]any{"profile": tc.profile, "name": "server", "asset": tc.asset})
			if failed.OK || failed.Error == nil || failed.Error.Code != tc.code {
				t.Fatalf("写入失败应返回 %s: %+v", tc.code, failed)
			}
		}
		list := callOperation[agentmcp.Page[agentmcp.AliasView]](t, session, "list_aliases", map[string]any{"profile": "work"})
		if !list.OK || list.Data == nil || len(list.Data.Items) != 1 {
			t.Fatalf("写入后无法查询别名: %+v", list)
		}
		alias := list.Data.Items[0]
		if alias.Name != "server" || alias.AssetID != assetID || alias.AccountReference != "ops" || alias.AccountID != "account" || alias.ResolutionStatus != "resolved" {
			t.Fatalf("新绑定未生效或失败写入破坏了旧值: %+v", alias)
		}
	})
	if err := core.Tokens.Delete("work"); err != nil {
		t.Fatal(err)
	}
	listed, err := session.CallTool(ctx, &mcp.CallToolParams{Name: "list_tags"})
	if err != nil || listed.IsError {
		t.Fatal("核对本机标签名无需登录 JumpServer", err)
	}
	raw, _ := json.Marshal(listed.StructuredContent)
	if strings.Contains(string(raw), "tag-private-value") || strings.Contains(string(raw), assetID) || strings.Contains(string(raw), `"records"`) {
		t.Fatal("列出定义不应公开任何资产关联")
	}
	for _, tool := range []string{"set_asset_tag", "remove_asset_tag"} {
		args := map[string]any{"profile": "work", "organization": "org", "asset_id": assetID, "tag_name": "用途"}
		if tool == "set_asset_tag" {
			args["values"] = []string{"tag-private-value"}
		}
		if denied := callOperation[agentmcp.AssetTagResult](t, session, tool, args); denied.OK || denied.Error == nil || denied.Error.Code != "AUTH_REQUIRED" {
			t.Fatalf("%s 必须重新核实授权: %+v", tool, denied)
		}
	}
	result, err := session.CallTool(ctx, &mcp.CallToolParams{Name: "list_assets", Arguments: map[string]any{"profile": "work", "organization": "org"}})
	if err != nil || !result.IsError {
		t.Fatal("未登录却成功查询", err)
	}
	data, _ := json.Marshal(result.StructuredContent)
	if !strings.Contains(string(data), "AUTH_REQUIRED") {
		t.Fatal("认证错误没有结构化错误码")
	}
	logs := r.History().Read(0, 500).Lines
	foundError := false
	for _, line := range logs {
		foundError = foundError || line.Severity == "ERROR" && line.Detail == 1 && strings.Contains(line.Text, "code=AUTH_REQUIRED")
		if strings.Contains(line.Text, "oauth-fixture") || strings.Contains(line.Text, token) || strings.Contains(line.Text, "192.0.2.1") || strings.Contains(line.Text, "tag-private-value") {
			t.Fatal("日志包含凭据或查询结果正文")
		}
	}
	if !foundError {
		t.Fatal("查询失败日志没有保留业务错误码")
	}
	cfg, _ := settings.Store.Load()
	if cfg.CurrentProfile != "human" {
		t.Fatal("MCP 修改了当前 Profile")
	}
}

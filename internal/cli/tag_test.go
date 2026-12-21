package cli

import (
	"bytes"
	"path/filepath"
	"strings"
	"testing"

	"github.com/cmstar/jumpaccess/internal/config"
	"github.com/cmstar/jumpaccess/internal/jumpserver"
	"github.com/cmstar/jumpaccess/internal/tags"
)

const taggedAssetID = "22222222-2222-4222-8222-222222222222"

func tagCommandFixture(t *testing.T) Dependencies {
	t.Helper()
	dir := t.TempDir()
	path := filepath.Join(dir, "config.toml")
	asset := jumpserver.Asset{
		ID: taggedAssetID, Name: "app", Address: "10.0.0.1",
		Type: jumpserver.LabelValue{Value: "linux"}, Category: jumpserver.LabelValue{Value: "host"},
	}
	return Dependencies{
		ConfigPath: path,
		Store:      config.Store{Path: path},
		Resources: fakeResourceService{
			asset:  jumpserver.AssetDetail{Asset: asset},
			assets: jumpserver.AssetPage{Count: 1, Results: []jumpserver.Asset{asset}},
		},
	}
}

func runTagCommand(t *testing.T, deps Dependencies, args ...string) (string, string, error) {
	t.Helper()
	var out, diagnostic bytes.Buffer
	deps.Stdout, deps.Stderr = &out, &diagnostic
	cmd := NewRoot(deps)
	cmd.SetArgs(args)
	err := cmd.Execute()
	return out.String(), diagnostic.String(), err
}

func mustRunTag(t *testing.T, deps Dependencies, args ...string) string {
	t.Helper()
	got, _, err := runTagCommand(t, deps, args...)
	if err != nil {
		t.Fatalf("%q: %v", args, err)
	}
	return got
}

func TestTagShowNameDefaultsAndExplicitUpdates(t *testing.T) {
	deps := tagCommandFixture(t)
	check := func(name string, want bool) {
		t.Helper()
		catalog, err := tags.ForConfig(deps.Store.Path).Load()
		if err != nil {
			t.Fatal(err)
		}
		d, ok := catalog.DefinitionByName(name)
		if !ok || d.ShowName != want {
			t.Fatalf("标签 %q 的名称显示应为 %t，实际定义为 %+v", name, want, d)
		}
	}
	mustRunTag(t, deps, "tag", "add", "CPU核数", "--type", "number")
	check("CPU核数", true)
	mustRunTag(t, deps, "tag", "update", "CPU核数", "--show-name=false")
	mustRunTag(t, deps, "tag", "update", "CPU核数", "--color", "#123456")
	check("CPU核数", false)
	mustRunTag(t, deps, "tag", "update", "CPU核数", "--show-name")
	check("CPU核数", true)
	mustRunTag(t, deps, "tag", "add", "环境", "--show-name=false")
	check("环境", false)
	mustRunTag(t, deps, "tag", "set", "内存", "--create", "--asset", taggedAssetID, "--value", "4")
	check("内存", true)
	mustRunTag(t, deps, "tag", "set", "用途", "--create", "--asset", taggedAssetID, "--value", "API", "--show-name=false")
	check("用途", false)
	if _, _, err := runTagCommand(t, deps, "tag", "set", "用途", "--asset", taggedAssetID, "--value", "db", "--show-name"); err == nil || !strings.Contains(err.Error(), "--create") {
		t.Fatal("单独赋值时不允许修改标签定义", err)
	}
}

func TestTagCommandsPreserveLocalValuesAndConfirmGlobalDeletion(t *testing.T) {
	deps := tagCommandFixture(t)
	mustRunTag(t, deps, "tag", "add", "内网IP", "--multi", "--scope", "category:host", "--color", "#123456")
	mustRunTag(t, deps, "tag", "set", "内网IP", "--asset", taggedAssetID, "--value", "10.3.1.12", "--value", "10.3.2.12")
	mustRunTag(t, deps, "tag", "update", "内网IP", "--name", "内部地址", "--multi=false")
	got := mustRunTag(t, deps, "tag", "show", "--asset", taggedAssetID)
	for _, part := range []string{"内部地址", "10.3.1.12", "10.3.2.12", "该标签只允许一个值"} {
		if !strings.Contains(got, part) {
			t.Fatalf("修改标签规则后丢失记录 %q: %s", part, got)
		}
	}
	for _, answer := range []string{"", "y\n", "yes \n", "yes\n"} {
		deps.Stdin = strings.NewReader(answer)
		_, warning, err := runTagCommand(t, deps, "tag", "delete", "内部地址")
		if err != nil || !strings.Contains(warning, "1 asset") || !strings.Contains(warning, "2 value") || !strings.Contains(warning, "cannot be undone") {
			t.Fatalf("全局删除提示未列明范围: %q %v", warning, err)
		}
		got = mustRunTag(t, deps, "tag", "show", "--asset", taggedAssetID)
		if strings.Contains(got, "10.3.2.12") == (answer == "yes\n") {
			t.Fatalf("删除确认 %q 后 %q", answer, got)
		}
	}
	mustRunTag(t, deps, "tag", "add", "内部地址")
	if got = mustRunTag(t, deps, "tag", "show", "--asset", taggedAssetID); strings.Contains(got, "10.3.2.12") {
		t.Fatal("同名重建恢复了已删除的值")
	}
}

func TestTagOptionsScopesAndAtomicCreation(t *testing.T) {
	deps := tagCommandFixture(t)
	for _, asset := range []string{"app", "10.0.0.1", "11111111-1111-4111-8111-111111111111"} {
		if _, _, err := runTagCommand(t, deps, "tag", "set", "用途", "--create", "--value", "app", "--asset", asset); err == nil {
			t.Fatal("接受了名称、地址或错误 UUID", asset)
		}
	}
	if _, _, err := runTagCommand(t, deps, "tag", "set", "用途", "--create", "--scope", "type:windows", "--asset", taggedAssetID, "--value", "app"); err == nil {
		t.Fatal("允许为范围外的资产设置标签")
	}
	if got := mustRunTag(t, deps, "tag", "list"); strings.Contains(got, "用途") {
		t.Fatal("失败的打标操作创建了孤立标签")
	}
	mustRunTag(t, deps, "tag", "set", "环境", "--create", "--asset", taggedAssetID, "--type", "enum", "--scope", "category:database", "--scope", "type:linux", "--option", "生产", "--option", "测试", "--option-color", "生产=#123456", "--value", "生产")
	mustRunTag(t, deps, "tag", "update", "环境", "--rename-option", "生产", "--to", "正式")
	got := mustRunTag(t, deps, "tag", "list")
	for _, part := range []string{"环境", "enum", "category:database", "type:linux", "正式", "#123456"} {
		if !strings.Contains(got, part) {
			t.Fatalf("标签配置缺少 %q: %q", part, got)
		}
	}
	if got = mustRunTag(t, deps, "tag", "show", "--asset", taggedAssetID); !strings.Contains(got, "正式") {
		t.Fatal("枚举改名未保留对应关系", got)
	}
	mustRunTag(t, deps, "tag", "update", "环境", "--option", "测试", "--scope", "all")
	if got = mustRunTag(t, deps, "tag", "show", "--asset", taggedAssetID); !strings.Contains(got, "正式") || !strings.Contains(got, "标签值不在枚举选项中") {
		t.Fatal("未展示异常的原枚举值", got)
	}
}

func TestTagAssetSearchUsesCrossFieldTerms(t *testing.T) {
	deps := tagCommandFixture(t)
	if err := deps.Store.Update(t.Context(), func(c *config.Config) error {
		c.CurrentProfile = "work"
		c.Profiles["work"] = config.Profile{URL: "https://work.example.test", Organization: "org", Aliases: map[string]config.Alias{"web": {Asset: taggedAssetID}}}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	mustRunTag(t, deps, "tag", "set", "用途", "--create", "--asset", taggedAssetID, "--value", `Order "Blue" API`, "--value", "10.3.1.12")
	mustRunTag(t, deps, "tag", "set", "重点关注", "--create", "--type", "flag", "--asset", taggedAssetID)
	got := mustRunTag(t, deps, "asset", "list", "--tags", "--search", `WEB app 重点关注 "order ""blue"" api" 10.3.1.12`)
	if !strings.Contains(got, taggedAssetID) || !strings.Contains(got, `Order "Blue" API`) || !strings.Contains(got, "TAGS") {
		t.Fatalf("未命中跨字段检索: %q", got)
	}
	for _, search := range []string{"app 用途", `"Order API"`, "app unknown"} {
		if got = mustRunTag(t, deps, "asset", "list", "--search", search); strings.Contains(got, taggedAssetID) {
			t.Fatalf("错误命中 %q: %q", search, got)
		}
	}
}

func TestTagSearchRejectsUnfinishedQuotes(t *testing.T) {
	if _, _, err := runTagCommand(t, tagCommandFixture(t), "asset", "list", "--search", `app "order`); err == nil {
		t.Fatal("接受了未闭合的引号")
	}
}

func TestTagAssetValuesAcrossProfiles(t *testing.T) {
	deps := tagCommandFixture(t)
	if err := deps.Store.Update(t.Context(), func(c *config.Config) error {
		c.CurrentProfile = "one"
		for _, name := range []string{"one", "two"} {
			c.Profiles[name] = config.Profile{URL: "https://" + name + ".example.test", Organization: "org-" + name}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	mustRunTag(t, deps, "tag", "set", "监控", "--asset", taggedAssetID, "--create", "--type", "boolean", "--value", "true", "--show-name=false")
	mustRunTag(t, deps, "tag", "set", "监控", "--asset", taggedAssetID, "--profile", "two", "--value", "false")
	got := mustRunTag(t, deps, "asset", "list", "--tags", "--search", "否")
	if !strings.Contains(got, "监控=false") || strings.Contains(got, "监控=true") {
		t.Fatalf("跨 Profile 更新未生效: %q", got)
	}
	mustRunTag(t, deps, "tag", "update", "监控", "--scope", "type:windows")
	got = mustRunTag(t, deps, "asset", "list", "--profile", "two", "--tags", "--search", "false")
	if !strings.Contains(got, "!监控=false") {
		t.Fatalf("范围收窄后应可检索并显示异常: %q", got)
	}
	mustRunTag(t, deps, "tag", "remove", "监控", "--asset", taggedAssetID)
	if got = mustRunTag(t, deps, "tag", "show", "--profile", "two", "--asset", taggedAssetID); strings.Contains(got, "监控") {
		t.Fatal("另一 Profile 仍有相同 UUID 的旧标签")
	}
}

type tagConfirmation func()

func (before tagConfirmation) Read(p []byte) (int, error) {
	before()
	return copy(p, "yes\n"), nil
}

func TestTagDeleteRejectsChangesAfterPrompt(t *testing.T) {
	deps := tagCommandFixture(t)
	mustRunTag(t, deps, "tag", "add", "用途")
	deps.Stdin = tagConfirmation(func() {
		mustRunTag(t, deps, "tag", "set", "用途", "--asset", taggedAssetID, "--value", "new")
	})
	if _, _, err := runTagCommand(t, deps, "tag", "delete", "用途"); err == nil {
		t.Fatal("确认期间资产数变化，仍删除了新数据")
	}
	if got := mustRunTag(t, deps, "tag", "show", "--asset", taggedAssetID); !strings.Contains(got, "new") {
		t.Fatal("确认期间增加的值丢失")
	}
}

func TestTagAssetEditsValidateOnlyCurrentTag(t *testing.T) {
	deps := tagCommandFixture(t)
	mustRunTag(t, deps, "tag", "add", "CPU", "--type", "string")
	mustRunTag(t, deps, "tag", "set", "CPU", "--asset", taggedAssetID, "--value", "8 核")
	mustRunTag(t, deps, "tag", "update", "CPU", "--type", "number")
	mustRunTag(t, deps, "tag", "add", "重点关注", "--type", "flag")
	mustRunTag(t, deps, "tag", "set", "重点关注", "--asset", taggedAssetID)
	if _, _, err := runTagCommand(t, deps, "tag", "set", "CPU", "--asset", taggedAssetID, "--value", "eight"); err == nil {
		t.Fatal("保存了不合法的数值")
	}
	got := mustRunTag(t, deps, "tag", "show", "--asset", taggedAssetID)
	if !strings.Contains(got, "8 核") || !strings.Contains(got, "重点关注") {
		t.Fatalf("异常记录与其他标签应共存: %q", got)
	}
	mustRunTag(t, deps, "tag", "set", "CPU", "--asset", taggedAssetID, "--value", "008")
	mustRunTag(t, deps, "tag", "remove", "重点关注", "--asset", taggedAssetID)
	got = mustRunTag(t, deps, "tag", "show", "--asset", taggedAssetID)
	if !strings.Contains(got, "008") || strings.Contains(got, "重点关注") {
		t.Fatalf("修正及移除结果不正确: %q", got)
	}
}

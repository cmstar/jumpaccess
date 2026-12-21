package tags

import (
	"context"
	"os"
	"path/filepath"
	"reflect"
	"sync"
	"testing"

	"github.com/cmstar/jumpaccess/internal/jumpserver"
)

const testID = "5e068b97-73ba-46e3-b218-27b21e25e5f4"

func host() jumpserver.Asset {
	return jumpserver.Asset{ID: testID, Category: jumpserver.LabelValue{Value: "host"}, Type: jumpserver.LabelValue{Value: "linux"}}
}

func apply(t *testing.T, s Store, cat Catalog, ch Change) Catalog {
	t.Helper()
	ch.Revision = cat.Revision
	ch.AssetID = testID
	next, err := s.Apply(context.Background(), ch, host())
	if err != nil {
		t.Fatal(err)
	}
	return next
}

func TestNameUniquenessSurvivesReload(t *testing.T) {
	s := ForConfig(filepath.Join(t.TempDir(), "config.toml"))
	c := apply(t, s, Catalog{}, Change{Action: "save", Definition: &Definition{Name: "İ", Type: "string"}})
	if _, err := s.Apply(t.Context(), Change{Revision: c.Revision, Action: "save", Definition: &Definition{Name: "i", Type: "string"}}, host()); err == nil {
		t.Error("名称归一后重复")
	}
	if _, err := s.Load(); err != nil {
		t.Fatal(err)
	}
}

func TestShowNameDefaultsOnAndPersistsExplicitChoice(t *testing.T) {
	s := ForConfig(filepath.Join(t.TempDir(), "config.toml"))
	legacy := `{"version":1,"revision":1,"definitions":[{"id":"cpu","name":"CPU核数","type":"number","color":"#123456"}],"records":{"` + testID + `":{"cpu":["004"]}}}`
	if err := os.WriteFile(s.Path, []byte(legacy), 0600); err != nil {
		t.Fatal(err)
	}
	c, err := s.Load()
	if err != nil || !c.Definitions[0].ShowName {
		t.Fatalf("旧定义未配置时应默认显示名称: %+v %v", c, err)
	}
	for _, show := range []bool{false, true} {
		def := c.Definitions[0]
		def.ShowName = show
		apply(t, s, c, Change{Action: "save", Definition: &def})
		next, err := s.Load()
		if err != nil || next.Definitions[0].ShowName != show || !reflect.DeepEqual(next.Records, c.Records) {
			t.Fatalf("显示设置应独立保存，不能改变原值: %+v %v", next, err)
		}
		c = next
	}
	c = apply(t, s, c, Change{Action: "save", Definition: &Definition{Name: "重点关注", Type: "flag", ShowName: false}})
	if !c.Definitions[1].ShowName {
		t.Fatal("无值标记必须显示名称")
	}
}

func TestLoadNormalizesListsAndRejectsControlCharacters(t *testing.T) {
	s := ForConfig(filepath.Join(t.TempDir(), "config.toml"))
	write := func(value string) {
		t.Helper()
		data := `{"version":1,"revision":1,"definitions":[{"id":"d","name":"备注","type":"string","color":"#123456"}],"records":{"` + testID + `":{"d":["` + value + `"]}}}`
		if err := os.WriteFile(s.Path, []byte(data), 0600); err != nil {
			t.Fatal(err)
		}
	}
	write(`\u001b[31m`)
	if _, err := s.Load(); err == nil {
		t.Error("不应显示带终端控制字符的记录")
	}
	write("")
	c, err := s.Load()
	if err != nil || c.Definitions[0].Scopes == nil || c.Definitions[0].Options == nil || c.ForAsset(host())[0].Issue == "" {
		t.Fatalf("加载历史标记异常: %+v, %v", c, err)
	}
}

func TestRulesPreserveOriginalValuesAndOnlyValidateEditedGroup(t *testing.T) {
	config := filepath.Join(t.TempDir(), "config.toml")
	s := ForConfig(config)
	cat := apply(t, s, Catalog{}, Change{Action: "set", Definition: &Definition{Name: "内网 IP", Type: "string", Multi: true, Scopes: []string{"category:host"}}, Values: []string{"008", "10.1.1.11"}})
	def := cat.Definitions[0]
	if def.ID == "" || cat.ForAsset(host())[0].Issue != "" {
		t.Fatalf("初始标签 %+v", cat)
	}
	def.Type = "number"
	cat = apply(t, s, cat, Change{Action: "save", Definition: &def})
	if cat.ForAsset(host())[0].Issue == "" {
		t.Fatal("应保留不可解析的异常值")
	}
	def.Type = "string"
	def.Multi = false
	cat = apply(t, s, cat, Change{Action: "save", Definition: &def})
	if cat.ForAsset(host())[0].Issue == "" {
		t.Fatal("多值变为单值后应有异常")
	}
	def.Scopes = []string{"type:windows"}
	def.Multi = true
	cat = apply(t, s, cat, Change{Action: "save", Definition: &def})
	if cat.ForAsset(host())[0].Issue == "" {
		t.Fatal("超出范围")
	}
	if _, err := s.Apply(context.Background(), Change{Revision: cat.Revision, Action: "set", TagID: def.ID, AssetID: testID, Values: []string{"1"}}, host()); err == nil {
		t.Fatal("不允许写入范围外资产")
	}
	cat = apply(t, s, cat, Change{Action: "set", Definition: &Definition{Name: "关注", Type: "flag"}, Values: []string{""}})
	def.Scopes = []string{"type:linux"}
	cat = apply(t, s, cat, Change{Action: "save", Definition: &def})
	reloaded, err := ForConfig(config).Load()
	if err != nil || !reflect.DeepEqual(cat, reloaded) {
		t.Fatalf("重新加载 %+v %v", reloaded, err)
	}
	groups := cat.ForAsset(host())
	if len(groups) != 2 || groups[0].Issue != "" || !reflect.DeepEqual(groups[0].Values, []string{"008", "10.1.1.11"}) {
		t.Fatalf("修正规则后的值 %+v", groups)
	}
	cat = apply(t, s, cat, Change{Action: "remove", TagID: def.ID})
	if len(cat.Definitions) != 2 || len(cat.ForAsset(host())) != 1 {
		t.Fatal(cat)
	}
}

func TestEnumChangesAndDeletion(t *testing.T) {
	s := ForConfig(filepath.Join(t.TempDir(), "config.toml"))
	cat := apply(t, s, Catalog{}, Change{Action: "set", Definition: &Definition{Name: "环境", Type: "enum", Options: []Option{{Name: "生产", Color: "#eb1221"}, {Name: "开发"}}}, Values: []string{"生产"}})
	d := cat.Definitions[0]
	d.Options[0].Name = "线上"
	cat = apply(t, s, cat, Change{Action: "save", Definition: &d})
	if cat.ForAsset(host())[0].Values[0] != "线上" {
		t.Fatal(cat)
	}
	d.Options = d.Options[1:]
	cat = apply(t, s, cat, Change{Action: "save", Definition: &d})
	if got := cat.ForAsset(host())[0]; got.Issue == "" || got.Values[0] != "线上" {
		t.Fatal(got)
	}
	d.Options = append(d.Options, Option{Name: "线上"})
	cat = apply(t, s, cat, Change{Action: "save", Definition: &d})
	if cat.ForAsset(host())[0].Issue != "" {
		t.Fatal(cat)
	}
	cat = apply(t, s, cat, Change{Action: "delete", TagID: d.ID})
	if len(cat.Records) != 0 || len(cat.Definitions) != 0 {
		t.Fatal(cat)
	}
	cat = apply(t, s, cat, Change{Action: "save", Definition: &Definition{Name: "环境", Type: "string"}})
	if cat.Definitions[0].ID == d.ID || len(cat.ForAsset(host())) != 0 {
		t.Fatal(cat)
	}
}

func TestWriteIsAtomicAndConflictsDoNotClobber(t *testing.T) {
	s := ForConfig(filepath.Join(t.TempDir(), "config.toml"))
	for _, ch := range []Change{
		{Action: "set", Definition: &Definition{Name: "内网", Type: "string", Multi: true}, Values: []string{"a", "a"}},
		{Action: "set", Definition: &Definition{Name: "数值", Type: "number"}, Values: []string{"no"}},
		{Action: "save", Definition: &Definition{Name: "多选", Type: "boolean", Multi: true}},
		{Action: "save", Definition: &Definition{Name: "颜色", Type: "flag", Color: "bad"}},
		{Action: "save", Definition: &Definition{Name: "范围", Type: "flag", Scopes: []string{"invalid"}}},
		{Action: "save", Definition: &Definition{Name: "空", Type: "enum"}},
		{Action: "save", Definition: &Definition{Name: "重复", Type: "enum", Options: []Option{{Name: "A"}, {Name: "A"}}}},
	} {
		ch.AssetID = testID
		if _, err := s.Apply(context.Background(), ch, host()); err == nil {
			t.Fatalf("unexpected success %+v", ch)
		}
	}
	var wg sync.WaitGroup
	results := make(chan error, 2)
	for _, name := range []string{"Web", "DB"} {
		wg.Go(func() {
			_, err := s.Apply(context.Background(), Change{Action: "save", Definition: &Definition{Name: name, Type: "string"}}, jumpserver.Asset{})
			results <- err
		})
	}
	wg.Wait()
	if (<-results == nil) == (<-results == nil) {
		t.Fatal("并发提交应仅有一份成功")
	}
	cat, err := s.Load()
	if err != nil || cat.Revision != 1 || len(cat.Definitions) != 1 {
		t.Fatal(cat, err)
	}
	_, err = s.Apply(context.Background(), Change{Revision: cat.Revision, Action: "save", Definition: &Definition{Name: " " + cat.Definitions[0].Name + " ", Type: "flag"}}, jumpserver.Asset{})
	if err == nil {
		t.Fatal("标签名称重复")
	}
	if err := os.WriteFile(s.Path, []byte("{"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err = s.Load(); err == nil {
		t.Fatal("不可覆盖损坏的本地数据")
	}
}

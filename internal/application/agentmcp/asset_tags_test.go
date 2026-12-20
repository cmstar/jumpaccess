package agentmcp

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"

	"github.com/cmstar/jumpaccess/internal/application/auth"
	"github.com/cmstar/jumpaccess/internal/jumpserver"
	"github.com/cmstar/jumpaccess/internal/tags"
)

type tagResources struct {
	*queryResources
	asset jumpserver.Asset
	last  AssetInput
}

func assertTagError(t *testing.T, err error, code string) {
	t.Helper()
	if f := asFault(err, "INTERNAL_ERROR", ""); f == nil || f.Code != code {
		t.Fatalf("期望错误码 %s，得到 %v", code, err)
	}
}

func (r *tagResources) GetAssetByID(_ context.Context, profile, org, id string) (jumpserver.AssetDetail, error) {
	r.last = AssetInput{Profile: profile, Organization: org, AssetID: id}
	return jumpserver.AssetDetail{Asset: r.asset}, r.fail
}

func assetTagFixture(t *testing.T) (*Queries, *tagResources, AssetTagInput) {
	t.Helper()
	_, s, resources := queryFixture(t)
	asset := jumpserver.Asset{ID: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee", Type: jumpserver.LabelValue{Value: "linux"}}
	r := &tagResources{queryResources: resources, asset: asset}
	store := tags.ForConfig(s.Store.Path)
	for i, def := range []tags.Definition{
		{Name: "CPU", Type: "number", Scopes: []string{"type:linux"}},
		{Name: "重点关注", Type: "flag"},
		{Name: "用途", Type: "string", Multi: true},
	} {
		if _, err := store.Apply(t.Context(), tags.Change{Revision: i, Action: "save", Definition: &def}, jumpserver.Asset{}); err != nil {
			t.Fatal(err)
		}
	}
	q := NewQueries("instance", s.Store, queryAuth{}, r, store)
	return q, r, AssetTagInput{AssetInput: AssetInput{Profile: "agent", Organization: "org", AssetID: asset.ID}, TagName: "CPU"}
}

func TestListTagsOfflineReturnsDefinitionsOnly(t *testing.T) {
	ctx := t.Context()
	store := tags.ForConfig(filepath.Join(t.TempDir(), "config.toml"))
	q := NewQueries("instance", nil, nil, nil, store)
	catalog, err := store.Apply(ctx, tags.Change{Action: "save", Definition: &tags.Definition{
		Name: "部署环境", Type: "enum", Multi: true, Scopes: []string{"type:linux"},
		Options: []tags.Option{{Name: "生产", Color: "#ff0000"}, {Name: "测试"}},
	}}, jumpserver.Asset{})
	if err != nil {
		t.Fatal(err)
	}
	catalog, err = store.Apply(ctx, tags.Change{Action: "save", Revision: catalog.Revision, Definition: &tags.Definition{Name: "关注", Type: "flag"}}, jumpserver.Asset{})
	if err != nil {
		t.Fatal(err)
	}
	first, err := q.ListTags(ctx, PageInput{Limit: 1})
	if err != nil || first.Total != 2 || first.NextCursor == "" || !reflect.DeepEqual(first.Items, catalog.Definitions[:1]) {
		t.Fatalf("首屏缺少正式名称或填写规则: %+v %v", first, err)
	}
	last, err := q.ListTags(ctx, PageInput{Cursor: first.NextCursor})
	if err != nil || last.Total != 2 || last.NextCursor != "" || !reflect.DeepEqual(last.Items, catalog.Definitions[1:]) {
		t.Fatalf("后续分页丢失定义: %+v %v", last, err)
	}
	_, _, _, err = q.page(PageInput{Cursor: first.NextCursor}, "profiles")
	assertTagError(t, err, "INVALID_CURSOR")
	_, err = q.ListTags(ctx, PageInput{Limit: 201})
	assertTagError(t, err, "INVALID_ARGUMENT")
	if after, err := store.Load(); err != nil || !reflect.DeepEqual(after, catalog) {
		t.Fatal("查询修改了标签库", err)
	}
	if err := os.WriteFile(store.Path, []byte("{"), 0600); err != nil {
		t.Fatal(err)
	}
	_, err = q.ListTags(ctx, PageInput{})
	assertTagError(t, err, "TAG_STORE_UNAVAILABLE")
}

func TestAssetTagRequiresAuthorizedExactUUID(t *testing.T) {
	q, r, target := assetTagFixture(t)
	for _, tc := range []struct {
		field *string
		value string
		code  string
	}{
		{&target.Profile, "", "INVALID_ARGUMENT"},
		{&target.Profile, "missing", "PROFILE_NOT_FOUND"},
		{&target.Organization, "", "INVALID_ARGUMENT"},
		{&target.AssetID, "web", "INVALID_ARGUMENT"},
		{&target.TagName, " ", "INVALID_ARGUMENT"},
		{&target.TagName, "新定义", "TAG_NOT_FOUND"},
		{&r.asset.ID, "11111111-1111-1111-1111-111111111111", "RESOURCE_UNAVAILABLE"},
	} {
		original := *tc.field
		*tc.field = tc.value
		_, err := q.SetAssetTag(t.Context(), SetAssetTagInput{AssetTagInput: target, Values: []string{"32"}})
		assertTagError(t, err, tc.code)
		*tc.field = original
	}
	r.fail = auth.ErrLoginRequired
	_, err := q.SetAssetTag(t.Context(), SetAssetTagInput{AssetTagInput: target, Values: []string{"32"}})
	assertTagError(t, err, "AUTH_REQUIRED")
	r.fail = errors.New("private upstream details")
	_, err = q.RemoveAssetTag(t.Context(), target)
	assertTagError(t, err, "RESOURCE_UNAVAILABLE")
	if strings.Contains(err.Error(), "private") {
		t.Fatal("错误泄漏上游信息")
	}
	if c, err := q.tagStore.Load(); err != nil || c.Revision != 3 || len(c.Records) != 0 {
		t.Fatalf("未授权或无效操作改变了标签库: %+v %v", c, err)
	}
}

func TestAssetTagEditsValidateOnlyTheTargetGroup(t *testing.T) {
	q, r, target := assetTagFixture(t)
	ctx := t.Context()
	original := target.AssetInput
	target.AssetID = strings.ToUpper(target.AssetID)
	set := func(name string, values ...string) (AssetTagResult, error) {
		target.TagName = name
		return q.SetAssetTag(ctx, SetAssetTagInput{AssetTagInput: target, Values: values})
	}
	result, err := set(" cpu ", "008")
	if err != nil || r.last != original || result.AssetID != original.AssetID || len(result.Tags) != 1 || !slices.Equal(result.Tags[0].Values, []string{"008"}) {
		t.Fatalf("目标或原始数值未保留: %+v %+v %v", r.last, result, err)
	}
	for _, values := range [][]string{nil, {"eight"}, {"1", "2"}} {
		_, err = set("CPU", values...)
		assertTagError(t, err, "INVALID_ARGUMENT")
	}
	_, err = set("用途", "web", "web")
	assertTagError(t, err, "INVALID_ARGUMENT")
	// 资产类型变化后，旧值应保留为异常。另一 Profile 可操作同一 UUID 上的其他标签。
	r.asset.Type.Value = "windows"
	target.Profile = "human"
	_, err = set("CPU", "16")
	assertTagError(t, err, "INVALID_ARGUMENT")
	result, err = set("重点关注")
	if err != nil || len(result.Tags) != 2 || result.Tags[0].Issue == "" || !slices.Equal(result.Tags[0].Values, []string{"008"}) || !slices.Equal(result.Tags[1].Values, []string{""}) {
		t.Fatalf("异常组或无值标记错误: %+v %v", result, err)
	}
	target.TagName = "CPU"
	result, err = q.RemoveAssetTag(ctx, target)
	if err != nil || len(result.Tags) != 1 || result.Tags[0].Name != "重点关注" {
		t.Fatalf("应仅移除异常标签: %+v %v", result, err)
	}
	_, err = q.RemoveAssetTag(ctx, target)
	assertTagError(t, err, "TAG_NOT_ASSIGNED")
}

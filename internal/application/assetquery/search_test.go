package assetquery

import (
	"context"
	"strings"
	"testing"

	"github.com/cmstar/jumpaccess/internal/config"
	"github.com/cmstar/jumpaccess/internal/jumpserver"
	"github.com/cmstar/jumpaccess/internal/tags"
)

const (
	first  = "00000000-1111-2222-3333-000000000001"
	second = "00000000-1111-2222-3333-000000000002"
	denied = "00000000-1111-2222-3333-000000000003"
)

type source struct {
	assets []jumpserver.Asset
}

func (s source) ListAssets(_ context.Context, _, _, query string, offset, limit int) (jumpserver.AssetPage, error) {
	var matches []jumpserver.Asset
	for _, a := range s.assets {
		if strings.Contains(strings.ToLower(a.Name), strings.ToLower(query)) || strings.Contains(a.Address, query) {
			matches = append(matches, a)
		}
	}
	// 服务端可以限制每页大小。
	end := min(len(matches), offset+1)
	return jumpserver.AssetPage{Count: len(matches), Results: matches[min(end, offset):end]}, nil
}

func TestSearchAcrossAuthorizedPages(t *testing.T) {
	s := source{[]jumpserver.Asset{{ID: first, Name: "web-1", Address: "10.1.1.10"}, {ID: second, Name: "web-2", Address: "10.1.1.1"}}}
	catalog := tags.Catalog{Definitions: []tags.Definition{
		{ID: "use", Name: "用途", Type: "string", Multi: true},
		{ID: "flag", Name: "重点关注", Type: "flag"},
		{ID: "cpu", Name: "核心数", Type: "number"},
		{ID: "backup", Name: "备份", Type: "boolean"},
	}, Records: map[string]map[string][]string{
		first: {"use": {"Order", "API", "WEB"}}, second: {"use": {"Order API", "10.2.3.4"}, "flag": {""}, "cpu": {"8 核"}, "backup": {"true"}},
		denied: {"use": {"Order API"}},
	}}
	aliases := map[string]config.Alias{"deploy": {Asset: second, Organization: "org"}, "old": {Asset: "WEB-2"}, "other": {Asset: second, Organization: "other"}}
	for _, tc := range []struct {
		query         string
		offset, count int
		id            string
	}{
		{"order API", 0, 2, first}, {`"Order API"`, 0, 1, second}, {"WEB", 1, 2, second},
		{"10.1.1.1", 0, 2, second}, {"web", 2, 2, ""}, {"部署", 0, 0, ""},
		{"DEPLOY web 重点关注 10.2.3.4", 0, 1, second}, {"other", 0, 0, ""}, {"old", 0, 1, second},
		{"用途", 0, 0, ""}, {`"8 核" 是`, 0, 1, second}, {"true", 0, 1, second}, {"000000000002", 0, 1, second},
	} {
		page, err := List(t.Context(), s, "work", "org", tc.query, tc.offset, 1, aliases, catalog)
		if err != nil || page.Count != tc.count || len(page.Results) > 1 || (tc.id == "" && len(page.Results) > 0) || (tc.id != "" && (len(page.Results) == 0 || page.Results[0].ID != tc.id)) {
			t.Errorf("%q: %+v %v", tc.query, page, err)
		}
	}
}

type recordingSource struct {
	source
	queries []string
}

func (s *recordingSource) ListAssets(ctx context.Context, profile, org, query string, offset, limit int) (jumpserver.AssetPage, error) {
	s.queries = append(s.queries, query)
	return s.source.ListAssets(ctx, profile, org, query, offset, limit)
}

func TestAliasBoundByUUIDNeverMatchesAnotherAssetsName(t *testing.T) {
	s := source{[]jumpserver.Asset{{ID: first}, {ID: second, Name: first}}}
	got, err := List(t.Context(), s, "work", "org", "deploy", 0, 20, map[string]config.Alias{"deploy": {Asset: first}}, tags.Catalog{})
	if err != nil || got.Count != 1 || got.Results[0].ID != first {
		t.Fatalf("UUID 绑定误匹配：%+v %v", got, err)
	}
}

func TestLocalSearchKeepsMatchedValuesLocal(t *testing.T) {
	c := tags.Catalog{Definitions: []tags.Definition{{ID: "ip", Type: "string"}}, Records: map[string]map[string][]string{first: {"ip": {"10.8.2.1"}}}}
	aliases := map[string]config.Alias{"myhost": {Asset: first}}
	for query, remote := range map[string]string{"10.8.2.1": "", "myhost": "", "10.8.2.1 myhost web": "web"} {
		s := &recordingSource{source: source{[]jumpserver.Asset{{ID: first, Name: "web"}}}}
		got, err := List(t.Context(), s, "work", "org", query, 0, 10, aliases, c)
		if err != nil || got.Count != 1 || len(s.queries) != 1 || s.queries[0] != remote {
			t.Errorf("%q: queries=%q results=%+v err=%v", query, s.queries, got, err)
		}
	}
}

type stalled struct{}

func (stalled) ListAssets(context.Context, string, string, string, int, int) (jumpserver.AssetPage, error) {
	return jumpserver.AssetPage{Count: 4, Results: []jumpserver.Asset{{ID: "one", Name: "web"}}}, nil
}
func TestRejectRepeatedPage(t *testing.T) {
	if _, err := List(t.Context(), stalled{}, "work", "org", "web", 0, 10, nil, tags.Catalog{}); err == nil {
		t.Fatal("重复页不能当作完整结果")
	}
}

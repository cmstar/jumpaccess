package desktop

import (
	"context"
	"os"
	"path/filepath"
	"testing"

	"github.com/cmstar/jumpaccess/internal/config"
	"github.com/cmstar/jumpaccess/internal/jumpserver"
	"github.com/cmstar/jumpaccess/internal/tags"
)

func (f *fakeResources) GetAssetByID(_ context.Context, _, _, id string) (jumpserver.AssetDetail, error) {
	f.lookups = append(f.lookups, id)
	return f.details[id], nil
}

func TestBrowseDoesNotRequireTags(t *testing.T) {
	store := config.Store{Path: filepath.Join(t.TempDir(), "config.toml")}
	cfg := config.Default()
	cfg.CurrentProfile = "work"
	cfg.Profiles["work"] = config.Profile{URL: "https://work.example.test"}
	if err := store.Save(cfg); err != nil {
		t.Fatal(err)
	}
	s := Service{Config: store, Tags: tags.ForConfig(store.Path), Resources: &fakeResources{}}
	if err := os.WriteFile(s.Tags.Path, []byte("{"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := s.ListAssets(t.Context(), AssetListRequest{Limit: 25}); err != nil {
		t.Fatalf("标签不可用时也应允许浏览资产：%v", err)
	}
	if _, err := s.ListTags(); err == nil {
		t.Fatal("标签数据损坏必须提示")
	}
}

func TestAssetTagsSharedByUUID(t *testing.T) {
	ctx := t.Context()
	const id = "11111111-2222-3333-4444-555555555555"
	store := config.Store{Path: filepath.Join(t.TempDir(), "config.toml")}
	s := Service{Tags: tags.ForConfig(store.Path)}
	catalog, err := s.ChangeTag(ctx, tags.Change{Action: "save", Definition: &tags.Definition{Name: "内网 IP", Type: "string", Color: "#237ccc", Multi: true}})
	if err != nil {
		t.Fatal(err)
	}
	cfg := config.Default()
	cfg.CurrentProfile = "work"
	cfg.Profiles["work"] = config.Profile{URL: "https://work.example.test", Organization: "org-1"}
	cfg.Profiles["home"] = config.Profile{URL: "https://home.example.test", Organization: "org-1", Aliases: map[string]config.Alias{"primary": {Asset: id}}}
	if err := store.Save(cfg); err != nil {
		t.Fatal(err)
	}
	a := jumpserver.Asset{ID: id, Name: "web"}
	resources := &fakeResources{page: jumpserver.AssetPage{Count: 1, Results: []jumpserver.Asset{a}}, details: map[string]jumpserver.AssetDetail{id: {Asset: a}}}
	s.Config, s.Resources = store, resources
	change := tags.Change{Revision: catalog.Revision, Action: "set", TagID: catalog.Definitions[0].ID, Profile: "work", AssetID: id, Values: []string{"10.0.0.3", "10.0.0.9"}}
	if _, err = s.ChangeTag(ctx, change); err != nil {
		t.Fatal(err)
	}
	got, err := s.ListAssets(ctx, AssetListRequest{Profile: "home", Search: "primary 10.0.0.9", Limit: 20})
	if err != nil || got.Count != 1 || got.Results[0].ID != id || resources.lastSearch != "" {
		t.Fatalf("got=%+v err=%v search=%q", got, err, resources.lastSearch)
	}
	quick, err := s.QuickSearch(ctx, QuickSearchRequest{Profile: "work", Query: "web 10.0.0.3"})
	if err != nil || len(quick) != 1 || quick[0].ID != id {
		t.Fatalf("quick=%+v err=%v", quick, err)
	}
	change.Action = "remove"
	change.Revision++
	resources.details = nil
	if _, err = s.ChangeTag(ctx, change); err == nil {
		t.Fatal("不可见资产不应允许修改")
	}
	catalog, err = s.ListTags()
	if err != nil || len(catalog.ForAsset(a)) != 1 {
		t.Fatalf("%+v err=%v", catalog, err)
	}
}

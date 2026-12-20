package tags

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/cmstar/jumpaccess/internal/filelock"
	"github.com/cmstar/jumpaccess/internal/jumpserver"
)

type Store struct{ Path string }

func ForConfig(path string) Store {
	if path == "" {
		return Store{}
	}
	return Store{Path: filepath.Join(filepath.Dir(path), "tags.json")}
}

type diskCatalog struct {
	Version int `json:"version"`
	Catalog
}

func (s Store) Load() (Catalog, error) {
	empty := Catalog{Definitions: []Definition{}, Records: map[string]map[string][]string{}}
	if s.Path == "" {
		return empty, nil
	}
	data, err := os.ReadFile(s.Path)
	if errors.Is(err, os.ErrNotExist) {
		return empty, nil
	}
	if err != nil {
		return Catalog{}, fmt.Errorf("读取标签文件: %w", err)
	}
	var saved diskCatalog
	if err := json.Unmarshal(data, &saved); err != nil {
		return Catalog{}, fmt.Errorf("解析标签文件: %w", err)
	}
	if saved.Version != 1 || saved.Revision < 1 || saved.Definitions == nil || saved.Records == nil {
		return Catalog{}, errors.New("标签文件格式或版本不受支持")
	}
	ids, names := map[string]bool{}, map[string]bool{}
	for i := range saved.Definitions {
		d := &saved.Definitions[i]
		if d.Scopes == nil {
			d.Scopes = []string{}
		}
		if d.Options == nil {
			d.Options = []Option{}
		}
		if d.ID == "" || ids[d.ID] || names[strings.ToLower(d.Name)] || d.validate() != nil {
			return Catalog{}, errors.New("标签文件中存在无效或重复的定义")
		}
		ids[d.ID] = true
		names[strings.ToLower(d.Name)] = true
	}
	for id, records := range saved.Records {
		if !ValidAssetID(id) || id != strings.ToLower(id) || records == nil {
			return Catalog{}, errors.New("标签文件中存在无效的资产 ID")
		}
		for key, values := range records {
			if !ids[key] || len(values) == 0 {
				return Catalog{}, errors.New("标签文件中存在无效的关联记录")
			}
			for _, value := range values {
				if value != "" && !validText(value) {
					return Catalog{}, errors.New("标签文件中存在无效的标签文本")
				}
			}
		}
	}
	return saved.Catalog, nil
}

// Apply 持锁重读版本后，一次提交定义及其关联记录。调用方先按当前授权获取资产。
func (s Store) Apply(ctx context.Context, change Change, asset jumpserver.Asset) (Catalog, error) {
	if s.Path == "" {
		return Catalog{}, errors.New("标签存储不可用")
	}
	dir := filepath.Dir(s.Path)
	unlock, err := (filelock.Locker{Dir: filepath.Join(dir, "locks")}).Lock(ctx, "tags")
	if err != nil {
		return Catalog{}, err
	}
	defer func() { _ = unlock() }()
	catalog, err := s.Load()
	if err != nil {
		return Catalog{}, err
	}
	if err := catalog.apply(change, asset); err != nil {
		return Catalog{}, err
	}
	catalog.Revision++
	if err := ctx.Err(); err != nil {
		return Catalog{}, err
	}
	if err := s.write(catalog); err != nil {
		return Catalog{}, fmt.Errorf("保存标签文件: %w", err)
	}
	return catalog, nil
}

func (s Store) write(c Catalog) (err error) {
	file, err := os.CreateTemp(filepath.Dir(s.Path), ".tags-*.json")
	if err != nil {
		return err
	}
	defer func() {
		if err != nil {
			_ = file.Close()
			_ = os.Remove(file.Name())
		}
	}()
	encoder := json.NewEncoder(file)
	encoder.SetIndent("", "  ")
	if err = encoder.Encode(diskCatalog{Version: 1, Catalog: c}); err != nil {
		return err
	}
	if err = file.Sync(); err != nil {
		return err
	}
	if err = file.Close(); err != nil {
		return err
	}
	return os.Rename(file.Name(), s.Path)
}

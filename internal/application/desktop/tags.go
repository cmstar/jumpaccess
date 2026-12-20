package desktop

import (
	"context"
	"errors"
	"strings"

	"github.com/cmstar/jumpaccess/internal/jumpserver"
	"github.com/cmstar/jumpaccess/internal/tags"
)

func (s Service) ListTags() (tags.Catalog, error) {
	return s.Tags.Load()
}

// 全局定义可以离线管理。编辑资产时按明确 UUID 重新核实授权和当前资产类型。
func (s Service) ChangeTag(ctx context.Context, change tags.Change) (tags.Catalog, error) {
	var asset jumpserver.Asset
	if change.Action == "set" || change.Action == "remove" {
		if !tags.ValidAssetID(change.AssetID) {
			return tags.Catalog{}, errors.New("请指定有效的资产 UUID")
		}
		profile, _, org, err := s.resolveContext(change.Profile, change.Organization)
		if err != nil {
			return tags.Catalog{}, err
		}
		detail, err := s.Resources.GetAssetByID(ctx, profile, org, strings.ToLower(change.AssetID))
		if err != nil {
			return tags.Catalog{}, err
		}
		asset = detail.Asset
	}
	return s.Tags.Apply(ctx, change, asset)
}

package agentmcp

import (
	"context"
	"errors"
	"strings"

	"github.com/cmstar/jumpaccess/internal/tags"
)

type AssetTagInput struct {
	AssetInput
	TagName string `json:"tag_name" jsonschema:"本机已有标签的正式名称，不确定时先用 list_tags 核对 name；有多个候选时请用户确认"`
}

type SetAssetTagInput struct {
	AssetTagInput
	Values []string `json:"values,omitempty" jsonschema:"该资产上此标签的完整值列表，数值和布尔值也用字符串。仅无值标记可省略"`
}

type AssetTagResult struct {
	AssetInput
	Tags []tags.Group `json:"tags"`
}

func (q *Queries) HasTagStore() bool { return q.tagStore.Path != "" }

// ListTags 仅列出全局定义，资产关联和值仍需在授权的资产查询中读取。
func (q *Queries) ListTags(ctx context.Context, input PageInput) (Page[tags.Definition], error) {
	offset, limit, key, err := q.page(input, "tags")
	if err != nil {
		return Page[tags.Definition]{}, err
	}
	if err := ctx.Err(); err != nil {
		return Page[tags.Definition]{}, queryError(err)
	}
	catalog, err := q.tagStore.Load()
	if err != nil {
		return Page[tags.Definition]{}, &QueryError{Code: "TAG_STORE_UNAVAILABLE", Message: "无法读取本机标签数据"}
	}
	defs := catalog.Definitions
	return pageResult(q, window(defs, offset, limit), len(defs), offset, key, "", ""), nil
}

func (q *Queries) SetAssetTag(ctx context.Context, input SetAssetTagInput) (AssetTagResult, error) {
	return q.changeAssetTag(ctx, input.AssetTagInput, "set", input.Values)
}

func (q *Queries) RemoveAssetTag(ctx context.Context, input AssetTagInput) (AssetTagResult, error) {
	return q.changeAssetTag(ctx, input, "remove", nil)
}

func (q *Queries) changeAssetTag(ctx context.Context, input AssetTagInput, action string, values []string) (AssetTagResult, error) {
	if !tags.ValidAssetID(input.AssetID) {
		return AssetTagResult{}, invalid("asset_id 必须是资产 UUID")
	}
	if strings.TrimSpace(input.TagName) == "" {
		return AssetTagResult{}, invalid("tag_name 必须是非空的标签名称")
	}
	// 写入前按明确的授权范围核对资产，并使用最新的资产类型校验适用范围。
	input.AssetID = strings.ToLower(input.AssetID)
	detail, err := q.readAsset(ctx, input.AssetInput)
	if err != nil {
		return AssetTagResult{}, err
	}
	if !strings.EqualFold(detail.ID, input.AssetID) {
		return AssetTagResult{}, fault("RESOURCE_UNAVAILABLE", "返回的资产与指定的 UUID 不匹配")
	}
	catalog, err := q.tagStore.Load()
	if err != nil {
		return AssetTagResult{}, fault("TAG_STORE_UNAVAILABLE", "无法读取本机标签数据")
	}
	def, ok := catalog.DefinitionByName(input.TagName)
	if !ok {
		return AssetTagResult{}, fault("TAG_NOT_FOUND", "未找到该标签，请先用 list_tags 核对正式名称。需要新建标签时请使用桌面端或 CLI")
	}
	change := tags.Change{Revision: catalog.Revision, Action: action, TagID: def.ID, AssetID: input.AssetID, Values: values}
	saved, err := q.tagStore.Apply(ctx, change, detail.Asset)
	if err != nil {
		var valueErr *tags.ValueError
		switch {
		case errors.As(err, &valueErr):
			return AssetTagResult{}, invalid(valueErr.Issue)
		case errors.Is(err, tags.ErrNotAssigned):
			return AssetTagResult{}, fault("TAG_NOT_ASSIGNED", tags.ErrNotAssigned.Error())
		case errors.Is(err, tags.ErrConflict):
			return AssetTagResult{}, fault("TAG_CONFLICT", "标签数据已更新，请用 get_asset 核对后再试")
		case errors.Is(err, context.Canceled), errors.Is(err, context.DeadlineExceeded):
			return AssetTagResult{}, queryError(err)
		default:
			return AssetTagResult{}, fault("TAG_STORE_UNAVAILABLE", "无法保存本机标签数据")
		}
	}
	return AssetTagResult{AssetInput: input.AssetInput, Tags: saved.ForAsset(detail.Asset)}, nil
}

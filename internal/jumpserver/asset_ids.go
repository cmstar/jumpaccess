package jumpserver

import (
	"context"
	"fmt"
	"net/http"
	"slices"
	"strings"
)

// ListAssetsByIDs 只在授权列表的所有批次和分页完整返回时提供结果。
// 调用方据此判断缺失的资产，不能将部分响应解释为授权已撤销。
func (c *Client) ListAssetsByIDs(ctx context.Context, ids []string) ([]Asset, error) {
	seen := make(map[string]bool, len(ids))
	unique := make([]string, 0, len(ids))
	for _, id := range ids {
		if strings.TrimSpace(id) == "" || strings.Contains(id, ",") {
			return nil, fmt.Errorf("invalid asset ID in batch")
		}
		if !seen[id] {
			unique = append(unique, id)
			seen[id] = true
		}
	}
	assets := make([]Asset, 0, len(unique))
	for batch := range slices.Chunk(unique, 100) {
		found, err := c.checkAssetBatch(ctx, batch)
		if err != nil {
			return nil, err
		}
		assets = append(assets, found...)
	}
	return assets, nil
}

func (c *Client) checkAssetBatch(ctx context.Context, ids []string) ([]Asset, error) {
	remaining := make(map[string]bool, len(ids))
	for _, id := range ids {
		remaining[id] = true
	}
	var assets []Asset
	count := -1
	for {
		var page struct {
			Count   *int    `json:"count"`
			Next    string  `json:"next"`
			Results []Asset `json:"results"`
		}
		path := c.assetListPath(AssetQuery{Offset: len(assets), Limit: len(ids)}, ids)
		if err := c.doJSON(ctx, http.MethodGet, path, nil, http.StatusOK, &page); err != nil {
			return nil, err
		}
		if page.Count == nil || page.Results == nil || *page.Count < 0 || *page.Count > len(ids) || (count >= 0 && count != *page.Count) {
			return nil, fmt.Errorf("inconsistent authorized asset count for ID batch")
		}
		count = *page.Count
		for _, asset := range page.Results {
			if !remaining[asset.ID] {
				return nil, fmt.Errorf("unexpected or duplicate asset in ID batch")
			}
			delete(remaining, asset.ID)
			assets = append(assets, asset)
		}
		if len(assets) == count && page.Next == "" {
			return assets, nil
		}
		if len(page.Results) == 0 || len(assets) >= count || page.Next == "" {
			return nil, fmt.Errorf("incomplete authorized asset page for ID batch")
		}
	}
}

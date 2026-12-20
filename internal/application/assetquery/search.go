// Package assetquery 合并授权资产、当前组织别名和本机标签，只用于资源检索。
package assetquery

import (
	"context"
	"errors"
	"regexp"
	"strings"

	"github.com/cmstar/jumpaccess/internal/config"
	"github.com/cmstar/jumpaccess/internal/jumpserver"
	"github.com/cmstar/jumpaccess/internal/tags"
)

const AllOrganizations = "00000000-0000-0000-0000-000000000000"

type Source interface {
	ListAssets(context.Context, string, string, string, int, int) (jumpserver.AssetPage, error)
}

func SameOrganization(alias, selected string) bool {
	return alias == "" || alias == selected || alias == AllOrganizations || selected == AllOrganizations
}

func MatchesAlias(alias config.Alias, asset jumpserver.Asset) bool {
	if tags.ValidAssetID(alias.Asset) {
		return strings.EqualFold(alias.Asset, asset.ID)
	}
	return strings.EqualFold(alias.Asset, asset.ID) || strings.EqualFold(alias.Asset, asset.Name) || strings.EqualFold(alias.Asset, asset.Address)
}

var idFragment = regexp.MustCompile(`(?i)^[a-f0-9-]{1,36}$`)

// List 在当前组织的授权列表中核实每个本地命中，合并去重后再分页。
// 命中本地数据的词只在客户端过滤，其他普通词可用于缩小服务端查询范围。
func List(ctx context.Context, src Source, profile, organization, search string, offset, limit int, aliases map[string]config.Alias, catalog tags.Catalog) (jumpserver.AssetPage, error) {
	terms, _ := tags.ParseSearch(search)
	if len(terms) == 0 {
		return src.ListAssets(ctx, profile, organization, "", offset, limit)
	}
	if offset < 0 || limit < 0 {
		return jumpserver.AssetPage{}, errors.New("invalid asset pagination")
	}
	for i := range terms {
		terms[i] = strings.ToLower(terms[i])
	}
	anchor := remoteKeyword(terms, aliases, organization, catalog)
	assets, err := collect(ctx, src, profile, organization, anchor)
	if err != nil {
		return jumpserver.AssetPage{}, err
	}
	var exact, partial []jumpserver.Asset
	for _, a := range assets {
		fields := []string{a.Name, a.Address, a.ID}
		for name, alias := range aliases {
			if SameOrganization(alias.Organization, organization) && MatchesAlias(alias, a) {
				fields = append(fields, name)
			}
		}
		fields = append(fields, catalog.SearchFields(a.ID)...)
		matched, full := match(terms, fields)
		if full {
			exact = append(exact, a)
		} else if matched {
			partial = append(partial, a)
		}
	}
	results := append(exact, partial...)
	count := len(results)
	start := min(offset, count)
	end := start + min(limit, count-start)
	return jumpserver.AssetPage{Count: count, Results: results[start:end]}, nil
}

func remoteKeyword(terms []string, aliases map[string]config.Alias, organization string, catalog tags.Catalog) string {
next:
	for _, term := range terms {
		// 部分服务端不支持 UUID 片段或带空格的短语。
		if idFragment.MatchString(term) || strings.ContainsAny(term, "\" \t") {
			continue
		}
		for name, alias := range aliases {
			if SameOrganization(alias.Organization, organization) && strings.Contains(strings.ToLower(name), term) {
				continue next
			}
		}
		for id := range catalog.Records {
			for _, value := range catalog.SearchFields(id) {
				if strings.Contains(strings.ToLower(value), term) {
					continue next
				}
			}
		}
		return term
	}
	return ""
}

func match(terms, fields []string) (matched, full bool) {
	for i := range fields {
		fields[i] = strings.ToLower(fields[i])
	}
	full = true
	for _, term := range terms {
		found, equal := false, false
		for _, field := range fields {
			if field == term {
				found, equal = true, true
				break
			}
			if strings.Contains(field, term) {
				found = true
			}
		}
		if !found {
			return false, false
		}
		full = full && equal
	}
	return true, full
}

func collect(ctx context.Context, src Source, profile, organization, query string) ([]jumpserver.Asset, error) {
	var result []jumpserver.Asset
	seen := map[string]bool{}
	for offset := 0; ; {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		page, err := src.ListAssets(ctx, profile, organization, query, offset, 100)
		if err != nil {
			return nil, err
		}
		previous := len(result)
		for _, asset := range page.Results {
			id := strings.ToLower(asset.ID)
			if id != "" && !seen[id] {
				seen[id] = true
				result = append(result, asset)
			}
		}
		offset += len(page.Results)
		if len(result) == previous && (len(page.Results) > 0 || page.Next != "" || offset < page.Count) {
			return nil, errors.New("asset pagination made no progress")
		}
		if page.Next == "" && offset >= page.Count {
			return result, nil
		}
	}
}

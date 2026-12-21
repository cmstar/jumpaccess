// Package tags 管理当前用户跨 Profile 共享的资产标签。
package tags

import (
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/cmstar/jumpaccess/internal/jumpserver"
)

type Option struct {
	ID    string `json:"id"`
	Name  string `json:"name"`
	Color string `json:"color"`
}

type Definition struct {
	ID       string   `json:"id"`
	Name     string   `json:"name"`
	Type     string   `json:"type"`
	Color    string   `json:"color"`
	Multi    bool     `json:"multi"`
	ShowName bool     `json:"showName"`
	Scopes   []string `json:"scopes"`
	Options  []Option `json:"options"`
}

// 旧版标签文件和未传该字段的客户端都默认显示名称，保留显式传入的 false。
func (d *Definition) UnmarshalJSON(data []byte) error {
	type plain Definition
	value := plain{ShowName: true}
	if err := json.Unmarshal(data, &value); err != nil {
		return err
	}
	*d = Definition(value)
	return nil
}

// Records 按资产 UUID 和标签 ID 保存原文。异常由当前定义和资产属性推导。
type Catalog struct {
	Revision    int                            `json:"revision"`
	Definitions []Definition                   `json:"definitions"`
	Records     map[string]map[string][]string `json:"records"`
}

type Change struct {
	Revision     int         `json:"revision"`
	Action       string      `json:"action"`
	TagID        string      `json:"tagId,omitempty"`
	Definition   *Definition `json:"definition,omitempty"`
	AssetID      string      `json:"assetId,omitempty"`
	Profile      string      `json:"profile,omitempty"`
	Organization string      `json:"organization,omitempty"`
	Values       []string    `json:"values,omitempty"`
}

type Group struct {
	ID     string   `json:"id"`
	Name   string   `json:"name"`
	Type   string   `json:"type"`
	Values []string `json:"values"`
	Issue  string   `json:"issue,omitempty"`
}

// ValueError 只包含标签名称和规则说明，不包含用户提交的标签值。
type ValueError struct {
	Name  string
	Issue string
}

func (e *ValueError) Error() string { return fmt.Sprintf("标签 %q：%s", e.Name, e.Issue) }

var (
	ErrConflict    = errors.New("标签数据已更新，请重新加载后再试")
	ErrNotAssigned = errors.New("资产未设置该标签")

	assetIDPattern = regexp.MustCompile(`(?i)^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$`)
	hexColor       = regexp.MustCompile(`^#[0-9a-fA-F]{6}$`)
	number         = regexp.MustCompile(`^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$`)
)

func ValidAssetID(value string) bool { return assetIDPattern.MatchString(value) }

func validText(value string) bool {
	return strings.TrimSpace(value) != "" && utf8.ValidString(value) && !strings.ContainsFunc(value, unicode.IsControl)
}

func (d Definition) validate() error {
	if !validText(d.Name) || !hexColor.MatchString(d.Color) {
		return errors.New("标签名称或颜色无效")
	}
	switch d.Type {
	case "string", "number":
	case "boolean", "flag":
		if d.Multi {
			return errors.New("布尔和标记不能设置多值")
		}
	case "enum":
		if len(d.Options) == 0 {
			return errors.New("枚举至少需要一个选项")
		}
	default:
		return errors.New("标签类型无效")
	}
	if d.Type != "enum" && len(d.Options) != 0 {
		return errors.New("只有枚举可以包含选项")
	}
	names, ids := map[string]bool{}, map[string]bool{}
	for _, o := range d.Options {
		if !validText(o.Name) || o.ID == "" || ids[o.ID] || names[o.Name] || (o.Color != "" && !hexColor.MatchString(o.Color)) {
			return errors.New("枚举选项无效或重复")
		}
		ids[o.ID], names[o.Name] = true, true
	}
	seen := map[string]bool{}
	for _, scope := range d.Scopes {
		kind, value, _ := strings.Cut(scope, ":")
		if (kind != "category" && kind != "type") || !validText(value) || strings.Contains(value, ":") || seen[scope] {
			return errors.New("标签适用范围无效或重复")
		}
		seen[scope] = true
	}
	return nil
}

func (d Definition) issue(asset jumpserver.Asset, values []string) string {
	if len(d.Scopes) > 0 && !slices.Contains(d.Scopes, "category:"+strings.ToLower(asset.Category.Value)) && !slices.Contains(d.Scopes, "type:"+strings.ToLower(asset.Type.Value)) {
		return "资产不在标签适用范围内"
	}
	if len(values) == 0 {
		return "请填写标签值"
	}
	if !d.Multi && len(values) > 1 {
		return "该标签只允许一个值"
	}
	if d.Type == "flag" {
		if values[0] != "" {
			return "标记应当无值"
		}
		return ""
	}
	seen := map[string]bool{}
	for _, value := range values {
		if !validText(value) {
			return "标签值不能为空或包含控制字符"
		}
		if seen[value] {
			return "标签值不能重复"
		}
		seen[value] = true
		switch d.Type {
		case "boolean":
			if value != "true" && value != "false" {
				return "布尔值必须是 true 或 false"
			}
		case "number":
			if !number.MatchString(value) {
				return "请填写有效数值"
			}
		case "enum":
			if !slices.ContainsFunc(d.Options, func(o Option) bool { return o.Name == value }) {
				return "标签值不在枚举选项中"
			}
		}
	}
	return ""
}

func (c Catalog) ForAsset(asset jumpserver.Asset) []Group {
	records := c.Records[strings.ToLower(asset.ID)]
	groups := make([]Group, 0, len(records))
	if len(records) == 0 {
		return groups
	}
	for _, def := range c.Definitions {
		if values, ok := records[def.ID]; ok {
			groups = append(groups, Group{ID: def.ID, Name: def.Name, Type: def.Type, Values: values, Issue: def.issue(asset, values)})
		}
	}
	return groups
}

func (c Catalog) DefinitionByName(name string) (Definition, bool) {
	key := strings.ToLower(strings.TrimSpace(name))
	for _, d := range c.Definitions {
		if strings.ToLower(d.Name) == key {
			return d, true
		}
	}
	return Definition{}, false
}

func (c Catalog) index(id string) int {
	return slices.IndexFunc(c.Definitions, func(d Definition) bool { return d.ID == id })
}

func (c *Catalog) saveDefinition(input Definition) (Definition, error) {
	d := input
	d.Name = strings.TrimSpace(d.Name)
	if d.Type == "flag" {
		d.ShowName = true
	}
	if d.Color == "" {
		d.Color = "#357CE9"
	}
	d.Scopes = append([]string{}, input.Scopes...)
	d.Options = append([]Option{}, input.Options...)
	for i, scope := range d.Scopes {
		d.Scopes[i] = strings.ToLower(strings.TrimSpace(scope))
	}
	for _, existing := range c.Definitions {
		if d.ID != existing.ID && strings.ToLower(d.Name) == strings.ToLower(existing.Name) {
			return Definition{}, errors.New("标签名称已存在")
		}
	}
	index := c.index(d.ID)
	previous := map[string]string{}
	if d.ID == "" {
		d.ID = rand.Text()
	} else if index < 0 {
		return Definition{}, errors.New("标签不存在")
	} else {
		for _, option := range c.Definitions[index].Options {
			previous[option.ID] = option.Name
		}
	}
	renamed := map[string]string{}
	for i := range d.Options {
		option := &d.Options[i]
		option.Name = strings.TrimSpace(option.Name)
		if option.ID == "" {
			option.ID = rand.Text()
		} else if old, ok := previous[option.ID]; !ok {
			return Definition{}, errors.New("枚举选项不存在")
		} else if old != option.Name {
			renamed[old] = option.Name
		}
	}
	if err := d.validate(); err != nil {
		return Definition{}, err
	}
	if index < 0 {
		c.Definitions = append(c.Definitions, d)
	} else {
		c.Definitions[index] = d
	}
	// 同一次保存中允许交换选项名，每条原文只映射一次。移除选项保留原文。
	if len(renamed) > 0 {
		for _, byTag := range c.Records {
			for i, v := range byTag[d.ID] {
				if next, ok := renamed[v]; ok {
					byTag[d.ID][i] = next
				}
			}
		}
	}
	return d, nil
}

func (c *Catalog) remove(assetID, tagID string) {
	delete(c.Records[assetID], tagID)
	if len(c.Records[assetID]) == 0 {
		delete(c.Records, assetID)
	}
}

func (c *Catalog) apply(change Change, asset jumpserver.Asset) error {
	if change.Revision != c.Revision {
		return ErrConflict
	}
	index := c.index(change.TagID)
	switch change.Action {
	case "save":
		if change.Definition == nil {
			return errors.New("缺少标签定义")
		}
		_, err := c.saveDefinition(*change.Definition)
		return err
	case "delete":
		if index < 0 {
			return errors.New("标签不存在")
		}
		c.Definitions = slices.Delete(c.Definitions, index, index+1)
		for assetID := range c.Records {
			c.remove(assetID, change.TagID)
		}
		return nil
	case "set", "remove":
		if !ValidAssetID(asset.ID) || !strings.EqualFold(asset.ID, change.AssetID) {
			return errors.New("资产 UUID 不匹配")
		}
	default:
		return errors.New("未知标签操作")
	}
	id := strings.ToLower(asset.ID)
	if change.Action == "remove" {
		if _, ok := c.Records[id][change.TagID]; !ok {
			return ErrNotAssigned
		}
		c.remove(id, change.TagID)
		return nil
	}
	var d Definition
	if change.Definition != nil {
		if change.TagID != "" || change.Definition.ID != "" {
			return errors.New("请指定已有标签或新建标签")
		}
		var err error
		if d, err = c.saveDefinition(*change.Definition); err != nil {
			return err
		}
	} else {
		if index < 0 {
			return errors.New("标签不存在")
		}
		d = c.Definitions[index]
	}
	values := change.Values
	if d.Type == "flag" && len(values) == 0 {
		values = []string{""}
	}
	if issue := d.issue(asset, values); issue != "" {
		return &ValueError{Name: d.Name, Issue: issue}
	}
	if c.Records[id] == nil {
		c.Records[id] = map[string][]string{}
	}
	c.Records[id][d.ID] = slices.Clone(values)
	return nil
}

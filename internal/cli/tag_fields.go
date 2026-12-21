package cli

import (
	"fmt"
	"slices"
	"strings"

	"github.com/cmstar/jumpaccess/internal/tags"
	"github.com/spf13/cobra"
)

// tagFields 供全局定义和首次打标共用。更新时只覆盖明确给出的字段。
type tagFields struct {
	name, kind, color       string
	multi, showName         bool
	scopes, options, colors []string
	rename, to              string
}

func (f *tagFields) bind(cmd *cobra.Command) {
	flags := cmd.Flags()
	flags.StringVar(&f.kind, "type", "string", "value type: string, number, boolean, flag, or enum")
	flags.StringVar(&f.color, "color", "", "default color (#RRGGBB)")
	flags.BoolVar(&f.multi, "multi", false, "allow multiple values (defaults to true for new string tags)")
	flags.BoolVar(&f.showName, "show-name", true, "show the tag name before its value in the GUI (flags always show their name)")
	flags.StringArrayVar(&f.scopes, "scope", nil, "replace asset scopes: category:host, type:linux, etc. (repeatable), or all")
	flags.StringArrayVar(&f.options, "option", nil, "replace enum choices (repeat for each choice)")
	flags.StringArrayVar(&f.colors, "option-color", nil, "set an enum color with name=#RRGGBB or inherit with name= (repeatable)")
}

func (f tagFields) apply(cmd *cobra.Command, d *tags.Definition) error {
	changed := cmd.Flags().Changed
	if changed("name") {
		d.Name = f.name
	}
	if d.ID == "" || changed("type") {
		d.Type = f.kind
		if d.Type != "enum" {
			d.Options = nil
		}
		if d.ID == "" {
			d.Multi = d.Type == "string"
		}
		if d.Type == "boolean" || d.Type == "flag" {
			d.Multi = false
		}
	}
	if changed("multi") {
		d.Multi = f.multi
	}
	if d.ID == "" || changed("show-name") {
		d.ShowName = f.showName
	}
	if changed("color") {
		d.Color = f.color
	}
	if changed("scope") {
		d.Scopes = f.scopes
		if len(f.scopes) == 1 && f.scopes[0] == "all" {
			d.Scopes = nil
		}
	}
	if changed("option") {
		// 保留同名选项的 ID 和颜色。移除选项只改变定义，旧值交由核心判定是否异常。
		old := make(map[string]tags.Option, len(d.Options))
		for _, option := range d.Options {
			old[option.Name] = option
		}
		d.Options = nil
		for _, name := range f.options {
			name = strings.TrimSpace(name)
			option := old[name]
			option.Name = name
			d.Options = append(d.Options, option)
		}
	}
	if changed("rename-option") {
		i := slices.IndexFunc(d.Options, func(o tags.Option) bool { return o.Name == f.rename })
		if i < 0 {
			return fmt.Errorf("enum option %q does not exist", f.rename)
		}
		d.Options[i].Name = strings.TrimSpace(f.to)
	}
	for _, pair := range f.colors {
		sep := strings.LastIndexByte(pair, '=')
		if sep < 1 {
			return fmt.Errorf("--option-color requires name=#RRGGBB or name=")
		}
		name := strings.TrimSpace(pair[:sep])
		i := slices.IndexFunc(d.Options, func(o tags.Option) bool { return o.Name == name })
		if i < 0 {
			return fmt.Errorf("enum option %q does not exist", name)
		}
		d.Options[i].Color = pair[sep+1:]
	}
	return nil
}

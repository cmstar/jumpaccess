package cli

import (
	"fmt"
	"strings"

	"github.com/cmstar/jumpaccess/internal/tags"
	"github.com/spf13/cobra"
)

func newAssetTagCommand(deps Dependencies, store tags.Store, action string) *cobra.Command {
	var target assetTarget
	var assetID string
	var values []string
	var create bool
	var fields tagFields
	cmd := &cobra.Command{Use: action + " <name>", Args: cobra.ExactArgs(1)}
	target.bind(cmd)
	cmd.Flags().StringVar(&assetID, "asset", "", "permitted asset UUID (required)")
	_ = cmd.MarkFlagRequired("asset")
	switch action {
	case "show":
		cmd.Use, cmd.Short, cmd.Args = "show", "Show local tags, values, and validation issues for an asset", cobra.NoArgs
	case "set":
		cmd.Short = "Replace all values of one tag on an asset"
		cmd.Flags().StringArrayVar(&values, "value", nil, "tag value (repeatable, omit for a flag)")
		cmd.Flags().BoolVar(&create, "create", false, "create a new global definition and assign it atomically")
		fields.bind(cmd)
	case "remove":
		cmd.Short = "Remove one tag and all its values from an asset"
	}
	cmd.RunE = func(cmd *cobra.Command, args []string) error {
		if !tags.ValidAssetID(assetID) {
			return fmt.Errorf("--asset requires an asset UUID")
		}
		if action == "set" && !create {
			for _, flag := range []string{"type", "multi", "show-name", "color", "scope", "option", "option-color"} {
				if cmd.Flags().Changed(flag) {
					return fmt.Errorf("--%s requires --create, use tag update for existing definitions", flag)
				}
			}
		}
		service, err := requireResources(deps)
		if err != nil {
			return err
		}
		_, err = target.resolve(deps.Store)
		if err != nil {
			return err
		}
		detail, err := service.FindAsset(cmd.Context(), target.profile, target.organization, strings.ToLower(assetID))
		if err != nil {
			return err
		}
		if !strings.EqualFold(detail.ID, assetID) {
			return fmt.Errorf("asset response ID does not match request")
		}
		catalog, err := store.Load()
		if err != nil {
			return err
		}
		if action == "show" {
			var rows [][]string
			for _, group := range catalog.ForAsset(detail.Asset) {
				for _, value := range group.Values {
					rows = append(rows, []string{group.Name, group.Type, value, group.Issue})
				}
			}
			return writeTable(cmd.OutOrStdout(), []string{"NAME", "TYPE", "VALUE", "ISSUE"}, rows)
		}
		change := tags.Change{Revision: catalog.Revision, Action: action, AssetID: detail.ID, Values: values}
		if create {
			change.Definition = &tags.Definition{Name: args[0]}
			if err := fields.apply(cmd, change.Definition); err != nil {
				return err
			}
		} else {
			d, err := findTag(catalog, args[0])
			if err != nil {
				return err
			}
			change.TagID = d.ID
		}
		_, err = store.Apply(cmd.Context(), change, detail.Asset)
		return err
	}
	return cmd
}

func compactTags(groups []tags.Group) string {
	var labels []string
	for _, group := range groups {
		for _, value := range group.Values {
			label := group.Name
			if value != "" {
				label += "=" + value
			}
			if group.Issue != "" {
				label = "!" + label
			}
			labels = append(labels, label)
		}
	}
	return strings.Join(labels, ", ")
}

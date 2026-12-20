package cli

import (
	"fmt"
	"strconv"
	"strings"

	"github.com/cmstar/jumpaccess/internal/jumpserver"
	"github.com/cmstar/jumpaccess/internal/tags"
	"github.com/spf13/cobra"
)

func newTagCommand(deps Dependencies) *cobra.Command {
	store := tags.ForConfig(deps.Store.Path)
	command := &cobra.Command{Use: "tag", Short: "Manage local tags shared by all profiles"}
	command.AddCommand(newTagListCommand(store), newTagSaveCommand(store, false), newTagSaveCommand(store, true))
	command.AddCommand(&cobra.Command{
		Use: "delete <name>", Short: "Permanently delete a tag and all its values across profiles", Args: cobra.ExactArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			catalog, err := store.Load()
			if err != nil {
				return err
			}
			d, err := findTag(catalog, args[0])
			if err != nil {
				return err
			}
			assets, values := tagUsage(catalog, d.ID)
			if _, err := fmt.Fprintf(cmd.ErrOrStderr(), "Deleting tag %q across all profiles removes the definition and %d value(s) on %d asset(s). This cannot be undone. Type yes to confirm: ", d.Name, values, assets); err != nil {
				return err
			}
			confirmed, err := confirmDeletion(deps.Stdin)
			if err != nil {
				return err
			}
			if !confirmed {
				_, err := fmt.Fprintln(cmd.ErrOrStderr(), "tag deletion cancelled")
				return err
			}
			_, err = store.Apply(cmd.Context(), tags.Change{Revision: catalog.Revision, Action: "delete", TagID: d.ID}, jumpserver.Asset{})
			return err
		},
	})
	command.AddCommand(newAssetTagCommand(deps, store, "show"), newAssetTagCommand(deps, store, "set"), newAssetTagCommand(deps, store, "remove"))
	return command
}

func findTag(catalog tags.Catalog, name string) (tags.Definition, error) {
	for _, d := range catalog.Definitions {
		if strings.ToLower(d.Name) == strings.ToLower(strings.TrimSpace(name)) {
			return d, nil
		}
	}
	return tags.Definition{}, fmt.Errorf("tag %q does not exist", name)
}

func tagUsage(catalog tags.Catalog, id string) (assets, values int) {
	for _, record := range catalog.Records {
		if group, ok := record[id]; ok {
			assets++
			values += len(group)
		}
	}
	return assets, values
}

func newTagListCommand(store tags.Store) *cobra.Command {
	return &cobra.Command{
		Use: "list", Short: "List global tag definitions and asset counts", Args: cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			catalog, err := store.Load()
			if err != nil {
				return err
			}
			rows := make([][]string, 0, len(catalog.Definitions))
			for _, d := range catalog.Definitions {
				scopes := strings.Join(d.Scopes, ", ")
				if scopes == "" {
					scopes = "all"
				}
				var options []string
				for _, o := range d.Options {
					label := o.Name
					if o.Color != "" {
						label += " (" + o.Color + ")"
					}
					options = append(options, label)
				}
				assets, _ := tagUsage(catalog, d.ID)
				rows = append(rows, []string{d.Name, d.Type, strconv.FormatBool(d.Multi), d.Color, scopes, strconv.Itoa(assets), strings.Join(options, ", ")})
			}
			return writeTable(cmd.OutOrStdout(), []string{"NAME", "TYPE", "MULTI", "COLOR", "SCOPES", "ASSETS", "OPTIONS"}, rows)
		},
	}
}

func newTagSaveCommand(store tags.Store, update bool) *cobra.Command {
	var fields tagFields
	cmd := &cobra.Command{
		Use: "add <name>", Short: "Create a global tag definition", Args: cobra.ExactArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			catalog, err := store.Load()
			if err != nil {
				return err
			}
			d := tags.Definition{Name: args[0]}
			if update {
				d, err = findTag(catalog, args[0])
				if err != nil {
					return err
				}
			}
			if err := fields.apply(cmd, &d); err != nil {
				return err
			}
			_, err = store.Apply(cmd.Context(), tags.Change{Revision: catalog.Revision, Action: "save", Definition: &d}, jumpserver.Asset{})
			return err
		},
	}
	fields.bind(cmd)
	if update {
		cmd.Use, cmd.Short = "update <name>", "Update a global tag definition and preserve existing assignments"
		cmd.Flags().StringVar(&fields.name, "name", "", "new tag name")
		cmd.Flags().StringVar(&fields.rename, "rename-option", "", "existing enum option to rename")
		cmd.Flags().StringVar(&fields.to, "to", "", "new enum option name")
		cmd.MarkFlagsRequiredTogether("rename-option", "to")
		cmd.MarkFlagsMutuallyExclusive("rename-option", "option")
	}
	return cmd
}

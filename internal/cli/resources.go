package cli

import (
	"fmt"
	"sort"

	"github.com/cmstar/jumpaccess/internal/application/assetquery"
	"github.com/cmstar/jumpaccess/internal/config"
	"github.com/cmstar/jumpaccess/internal/jumpserver"
	"github.com/cmstar/jumpaccess/internal/tags"
	"github.com/spf13/cobra"
)

func newResourceCommands(deps Dependencies) []*cobra.Command {
	return []*cobra.Command{
		newOrganizationCommand(deps),
		newAssetCommand(deps),
		newAccountCommand(deps),
	}
}

func newOrganizationCommand(deps Dependencies) *cobra.Command {
	var profile string
	command := &cobra.Command{Use: "organization", Aliases: []string{"org"}, Short: "Inspect permitted JumpServer organizations"}
	list := &cobra.Command{
		Use:   "list",
		Short: "List permitted organizations",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			service, err := requireResources(deps)
			if err != nil {
				return err
			}
			organizations, err := service.ListOrganizations(cmd.Context(), profile)
			if err != nil {
				return err
			}
			sort.Slice(organizations, func(i, j int) bool {
				if organizations[i].Name == organizations[j].Name {
					return organizations[i].ID < organizations[j].ID
				}
				return organizations[i].Name < organizations[j].Name
			})
			rows := make([][]string, 0, len(organizations))
			for _, organization := range organizations {
				rows = append(rows, []string{displayName(organization.Name), organization.ID})
			}
			return writeTable(cmd.OutOrStdout(), []string{"NAME", "ID"}, rows)
		},
	}
	list.Flags().StringVar(&profile, "profile", "", "profile name (defaults to current profile)")
	command.AddCommand(list)
	return command
}

type assetTarget struct {
	profile, organization string
}

func (t *assetTarget) bind(cmd *cobra.Command) {
	cmd.Flags().StringVar(&t.profile, "profile", "", "profile name (defaults to current profile)")
	cmd.Flags().StringVar(&t.organization, "organization", "", "JumpServer organization ID")
}

func (t *assetTarget) resolve(store config.Store) (map[string]config.Alias, error) {
	cfg, err := store.Load()
	if err != nil {
		return nil, err
	}
	if t.profile == "" {
		t.profile = cfg.CurrentProfile
	}
	selected := cfg.Profiles[t.profile]
	if t.organization == "" {
		t.organization = selected.Organization
	}
	return selected.Aliases, nil
}

func newAssetCommand(deps Dependencies) *cobra.Command {
	var target assetTarget
	var search string
	var showTags bool
	var offset int
	var limit int
	command := &cobra.Command{Use: "asset", Short: "Inspect permitted JumpServer assets"}
	list := &cobra.Command{
		Use:   "list",
		Short: "List permitted assets",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			if offset < 0 {
				return fmt.Errorf("--offset must be greater than or equal to 0")
			}
			if limit <= 0 {
				return fmt.Errorf("--limit must be greater than 0")
			}
			service, err := requireResources(deps)
			if err != nil {
				return err
			}
			terms, incomplete := tags.ParseSearch(search)
			if incomplete {
				return fmt.Errorf("--search contains an unclosed double quote")
			}
			var catalog tags.Catalog
			var aliases map[string]config.Alias
			if showTags || len(terms) > 0 {
				aliases, err = target.resolve(deps.Store)
				if err != nil {
					return err
				}
				catalog, err = tags.ForConfig(deps.Store.Path).Load()
				if err != nil {
					return err
				}
			}
			page, err := assetquery.List(cmd.Context(), service, target.profile, target.organization, search, offset, limit, aliases, catalog)
			if err != nil {
				return err
			}
			if len(terms) == 0 {
				sort.Slice(page.Results, func(i, j int) bool { return page.Results[i].Name < page.Results[j].Name })
			}
			headers := []string{"NAME", "ADDRESS", "TYPE"}
			if showTags {
				headers = append(headers, "TAGS")
			}
			rows := make([][]string, 0, len(page.Results))
			for _, asset := range page.Results {
				row := []string{displayName(asset.Name), asset.Address, asset.Type.Value}
				if showTags {
					row = append(row, compactTags(catalog.ForAsset(asset)))
				}
				rows = append(rows, append(row, asset.ID))
			}
			return writeTable(cmd.OutOrStdout(), append(headers, "ID"), rows)
		},
	}
	target.bind(list)
	list.Flags().StringVar(&search, "search", "", "match all terms across names, addresses, IDs, aliases and tags (double-quote phrases)")
	list.Flags().BoolVar(&showTags, "tags", false, "include local tags (! marks a validation issue)")
	list.Flags().IntVar(&offset, "offset", 0, "number of matching assets to skip")
	list.Flags().IntVar(&limit, "limit", 100, "maximum number of matching assets to return")
	command.AddCommand(list)
	return command
}

func newAccountCommand(deps Dependencies) *cobra.Command {
	var profile string
	var organization string
	command := &cobra.Command{Use: "account", Short: "Inspect permitted JumpServer accounts"}
	list := &cobra.Command{
		Use:   "list <asset>",
		Short: "List permitted accounts for one exact asset",
		Args:  cobra.ExactArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			service, err := requireResources(deps)
			if err != nil {
				return err
			}
			asset, err := service.FindAsset(cmd.Context(), profile, organization, args[0])
			if err != nil {
				return err
			}
			accounts := append([]jumpserver.Account(nil), asset.Accounts...)
			sort.Slice(accounts, func(i, j int) bool { return accountIdentity(accounts[i]) < accountIdentity(accounts[j]) })
			rows := make([][]string, 0, len(accounts))
			for _, account := range accounts {
				rows = append(rows, []string{displayName(account.Name), account.Username, account.ID})
			}
			return writeTable(cmd.OutOrStdout(), []string{"NAME", "USERNAME", "ID"}, rows)
		},
	}
	list.Flags().StringVar(&profile, "profile", "", "profile name (defaults to current profile)")
	list.Flags().StringVar(&organization, "organization", "", "JumpServer organization ID")
	command.AddCommand(list)
	return command
}

func requireResources(deps Dependencies) (ResourceService, error) {
	if deps.Resources == nil {
		return nil, fmt.Errorf("JumpServer resource service is unavailable")
	}
	return deps.Resources, nil
}

func accountIdentity(account jumpserver.Account) string {
	if account.Username != "" {
		return account.Username
	}
	if account.Name != "" {
		return account.Name
	}
	return account.ID
}

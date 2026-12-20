package cli

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"strings"

	"github.com/cmstar/jumpaccess/internal/application/agentmcp"
	authapp "github.com/cmstar/jumpaccess/internal/application/auth"
	connectapp "github.com/cmstar/jumpaccess/internal/application/connect"
	projectconfig "github.com/cmstar/jumpaccess/internal/config"
	"github.com/cmstar/jumpaccess/internal/jumpserver"
	"github.com/spf13/cobra"
)

type Dependencies struct {
	Version       string
	Licenses      string
	ConfigPath    string
	Store         projectconfig.Store
	OpenFile      func(string) error
	Stdin         io.Reader
	Stdout        io.Writer
	Stderr        io.Writer
	Credentials   CredentialRemover
	Auth          AuthService
	Resources     ResourceService
	Connect       ConnectionPreparer
	MCP           *agentmcp.Runtime
	MCPSettings   agentmcp.Settings
	RunSSH        func(context.Context, connectapp.Prepared, SSHOptions) error
	RunProxy      func(context.Context, connectapp.Prepared) error
	SelectAccount func([]jumpserver.Account) (jumpserver.Account, error)
}

type SSHOptions struct{ DownloadDirectory string }

type CredentialRemover interface {
	Delete(string) error
}

type AuthService interface {
	Login(ctx context.Context, profile string, options authapp.LoginOptions) (authapp.Status, error)
	Status(profile string) (authapp.Status, error)
	Refresh(ctx context.Context, profile string) (authapp.Status, error)
	Logout(ctx context.Context, profile string) error
}

type ConnectionPreparer interface {
	Prepare(context.Context, connectapp.Options) (connectapp.Prepared, error)
}

type ResourceService interface {
	ListOrganizations(context.Context, string) ([]jumpserver.Organization, error)
	ListAssets(context.Context, string, string, string, int, int) (jumpserver.AssetPage, error)
	FindAsset(context.Context, string, string, string) (jumpserver.AssetDetail, error)
}

func NewRoot(deps Dependencies) *cobra.Command {
	if deps.Stdout == nil {
		deps.Stdout = io.Discard
	}
	if deps.Stderr == nil {
		deps.Stderr = io.Discard
	}

	root := &cobra.Command{
		Use:           "jumpctl",
		Short:         "Access JumpServer assets from the command line",
		SilenceErrors: true,
		SilenceUsage:  true,
	}
	root.SetOut(deps.Stdout)
	root.SetErr(deps.Stderr)
	root.AddCommand(&cobra.Command{
		Use:   "version",
		Short: "Print the jumpctl version",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			_, err := fmt.Fprintf(cmd.OutOrStdout(), "jumpctl %s\n", deps.Version)
			return err
		},
	})
	root.AddCommand(&cobra.Command{
		Use:     "licenses",
		Aliases: []string{"license"},
		Short:   "Print project and third-party software licenses",
		Args:    cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			_, err := fmt.Fprint(cmd.OutOrStdout(), deps.Licenses)
			return err
		},
	})
	configCommand := &cobra.Command{
		Use:   "config",
		Short: "Inspect and edit the JumpAccess configuration",
	}
	configCommand.AddCommand(&cobra.Command{
		Use:   "path",
		Short: "Print the config.toml path",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			_, err := fmt.Fprintln(cmd.OutOrStdout(), deps.ConfigPath)
			return err
		},
	})
	configCommand.AddCommand(&cobra.Command{
		Use:   "edit",
		Short: "Open config.toml in the system editor",
		Args:  cobra.NoArgs,
		RunE: func(_ *cobra.Command, _ []string) error {
			if _, err := os.Stat(deps.ConfigPath); errors.Is(err, fs.ErrNotExist) {
				if err := deps.Store.Save(projectconfig.Default()); err != nil {
					return err
				}
			} else if err != nil {
				return fmt.Errorf("inspect config: %w", err)
			}
			if deps.OpenFile == nil {
				return fmt.Errorf("config editor is unavailable")
			}
			return deps.OpenFile(deps.ConfigPath)
		},
	})
	configCommand.AddCommand(&cobra.Command{
		Use:   "validate",
		Short: "Validate config.toml",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			if _, err := deps.Store.Load(); err != nil {
				return err
			}
			_, err := fmt.Fprintln(cmd.OutOrStdout(), "config valid")
			return err
		},
	})
	root.AddCommand(configCommand)
	root.AddCommand(newProfileCommand(deps))
	root.AddCommand(newAliasCommand(deps))
	root.AddCommand(newTagCommand(deps))
	root.AddCommand(newAuthCommand(deps))
	root.AddCommand(newSSHCommand(deps))
	root.AddCommand(newProxyCommand(deps))
	root.AddCommand(newMCPCommand(deps))
	for _, command := range newResourceCommands(deps) {
		root.AddCommand(command)
	}
	configureCommandPrefixes(root)
	return root
}

func confirmDeletion(input io.Reader) (bool, error) {
	if input == nil {
		return false, nil
	}
	answer, err := bufio.NewReader(input).ReadString('\n')
	if err != nil && !errors.Is(err, io.EOF) {
		return false, fmt.Errorf("read deletion confirmation: %w", err)
	}
	return strings.TrimRight(answer, "\r\n") == "yes", nil
}

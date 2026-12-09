package main

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"runtime/debug"

	jumpaccess "github.com/cmstar/jumpaccess"
	"github.com/cmstar/jumpaccess/internal/appdir"
	authapp "github.com/cmstar/jumpaccess/internal/application/auth"
	connectapp "github.com/cmstar/jumpaccess/internal/application/connect"
	"github.com/cmstar/jumpaccess/internal/bootstrap"
	"github.com/cmstar/jumpaccess/internal/cli"
	"github.com/cmstar/jumpaccess/internal/credential"
	"github.com/cmstar/jumpaccess/internal/jumpserver"
	"github.com/cmstar/jumpaccess/internal/oauth"
	"github.com/cmstar/jumpaccess/internal/proxyconsole"
	"github.com/cmstar/jumpaccess/internal/sshclient"
	"github.com/cmstar/jumpaccess/internal/sshhostkey"
	"github.com/cmstar/jumpaccess/internal/sshproxy"
	"github.com/cmstar/jumpaccess/internal/sshupstream"
	"github.com/cmstar/jumpaccess/internal/stdioconn"
	"github.com/cmstar/jumpaccess/internal/systemopen"
	"github.com/cmstar/jumpaccess/internal/terminalprompt"
)

var version = "dev"

var releaseVersion = regexp.MustCompile(`^v[0-9]+\.[0-9]+\.[0-9]+$`)

func resolveVersion(injected string, info *debug.BuildInfo) string {
	if injected != "dev" {
		return injected
	}
	// 本地构建也可能带有 Git 标签，但主模块没有校验和。
	if info == nil || info.Main.Sum == "" || !releaseVersion.MatchString(info.Main.Version) {
		return "dev"
	}
	return info.Main.Version[1:]
}

func main() {
	os.Exit(run())
}

func run() int {
	rootDir, err := appdir.Root()
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	core, err := bootstrap.New(bootstrap.Options{RootDir: rootDir})
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	configuration := core.Configuration
	nativeCredentials, err := credential.NewNativeBackendForRoot(rootDir)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	manager := core.AuthManager
	authService := core.Auth
	authService.ManualLoginFlow = func(ctx context.Context, site string, options authapp.LoginOptions) (credential.Token, error) {
		return (oauth.ManualFlow{
			HTTPClient:  core.HTTPClient,
			RedirectURI: oauth.NativeRedirectURI,
			OpenBrowser: systemopen.Open,
			NoBrowser:   options.NoBrowser,
			Input:       os.Stdin,
			Output:      os.Stderr,
		}).Login(ctx, site)
	}
	buildInfo, _ := debug.ReadBuildInfo()
	command := cli.NewRoot(cli.Dependencies{
		Version:     resolveVersion(version, buildInfo),
		Licenses:    jumpaccess.Licenses(),
		ConfigPath:  core.ConfigPath,
		Store:       core.Store,
		OpenFile:    systemopen.Open,
		Stdin:       os.Stdin,
		Stdout:      os.Stdout,
		Stderr:      os.Stderr,
		Credentials: core.Tokens,
		Auth:        authService,
		Connect:     core.Connect,
		Resources:   core.Resources,
		MCP:         core.NewMCP("cli"),
		MCPSettings: core.MCPSettings,
		SelectAccount: func(accounts []jumpserver.Account) (jumpserver.Account, error) {
			return terminalprompt.SelectAccount(os.Stdin, os.Stderr, accounts)
		},
		RunSSH: func(ctx context.Context, prepared connectapp.Prepared, options cli.SSHOptions) error {
			hostKeys := sshhostkey.Store{
				Path: filepath.Join(rootDir, "known_hosts"),
				Confirm: func(host, fingerprint string) (bool, error) {
					return terminalprompt.ConfirmHostKey(os.Stdin, os.Stderr, host, fingerprint)
				},
			}
			callback, err := hostKeys.Callback(ctx, true)
			if err != nil {
				return err
			}
			refreshContext, stopRefresh := context.WithCancel(context.Background())
			defer stopRefresh()
			go manager.Supervise(refreshContext, prepared.Selection.Profile, configuration.Behavior.RefreshCheckInterval.Duration, func(err error) {
				fmt.Fprintf(os.Stderr, "warning: OAuth refresh failed: %v\n", err)
			})
			return (sshclient.Runner{
				Stdin: os.Stdin, Stdout: os.Stdout, Stderr: os.Stderr,
				HostKeyCallback:   callback,
				DownloadDirectory: options.DownloadDirectory,
				Timeout:           configuration.Behavior.ConnectTimeout.Duration,
			}).Run(ctx, prepared.Connection)
		},
		RunProxy: func(ctx context.Context, prepared connectapp.Prepared) error {
			callback, err := (sshhostkey.Store{Path: filepath.Join(rootDir, "known_hosts")}).Callback(ctx, false)
			if err != nil {
				return err
			}
			upstream, err := (sshupstream.Dialer{
				HostKeyCallback: callback,
				Timeout:         configuration.Behavior.ConnectTimeout.Duration,
			}).Dial(ctx, prepared.Connection)
			if err != nil {
				return err
			}
			defer upstream.Close()
			signer, err := (sshhostkey.SignerStore{
				Backend: nativeCredentials,
				LockDir: filepath.Join(rootDir, "locks"),
			}).LoadOrCreate(ctx)
			if err != nil {
				return err
			}
			refreshContext, stopRefresh := context.WithCancel(context.Background())
			defer stopRefresh()
			go manager.Supervise(refreshContext, prepared.Selection.Profile, configuration.Behavior.RefreshCheckInterval.Duration, func(err error) {
				fmt.Fprintf(os.Stderr, "warning: OAuth refresh failed: %v\n", err)
			})
			transport := stdioconn.New(os.Stdin, os.Stdout, nil)
			return (sshproxy.Server{
				OnConnected: func() {
					proxyconsole.ConfigureSession(os.Stdin, os.Stdout)
				},
			}).Run(ctx, transport, signer, upstream)
		},
	})
	if err := command.Execute(); err != nil {
		if !cli.ErrorReported(err) {
			fmt.Fprintln(os.Stderr, err)
		}
		return 1
	}
	return 0
}

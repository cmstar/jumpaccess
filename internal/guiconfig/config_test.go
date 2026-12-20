package guiconfig

import (
	"fmt"
	"testing"
)

func TestTerminalColorSchemeDefaultsAndValidation(t *testing.T) {
	value := Default()
	if value.Terminal.ColorScheme != "nord" {
		t.Fatalf("default color scheme = %q", value.Terminal.ColorScheme)
	}
	value.Terminal.ColorScheme = "catppuccin-latte"
	if err := value.Validate(); err != nil {
		t.Fatal(err)
	}
	value.Terminal.ColorScheme = "unknown-scheme"
	if err := value.Validate(); err == nil {
		t.Fatal("accepted unknown color scheme")
	}
}

func TestDecodeAddsColorSchemeWithoutLosingVersionFourPreferences(t *testing.T) {
	got, err := Decode([]byte("version = 4\n[terminal]\nfont_family = \"Consolas\"\nfont_size = 18\nright_click_action = \"context_menu\"\nwarn_on_multi_line_paste = false\n"))
	if err != nil {
		t.Fatal(err)
	}
	if got.Version != CurrentVersion || got.Terminal.ColorScheme != "nord" || got.Terminal.FontFamily != "Consolas" || got.Terminal.FontSize != 18 || got.Terminal.WarnOnMultiLinePaste || got.Terminal.RightClickAction != "context_menu" {
		t.Fatalf("unexpected preferences: %#v", got)
	}
}

func TestDefaultUsesTwelvePointTerminalFont(t *testing.T) {
	if got := Default().Terminal.FontSize; got != 12 {
		t.Fatalf("Default terminal font size = %d, want 12", got)
	}
}

func TestDefaultUsesSystemMonospaceFont(t *testing.T) {
	if got := Default().Terminal.FontFamily; got != "monospace" {
		t.Fatalf("Default terminal font family = %q, want monospace", got)
	}
}

func TestDefaultPastesOnTerminalRightClick(t *testing.T) {
	if got := Default().Terminal.RightClickAction; got != "paste" {
		t.Fatalf("Default terminal right-click action = %q, want paste", got)
	}
}

func TestDefaultWarnsBeforeMultiLineTerminalPaste(t *testing.T) {
	if !Default().Terminal.WarnOnMultiLinePaste {
		t.Fatal("Default terminal multi-line paste warning = false, want true")
	}
}

func TestDecodeMigratesVersionThreeMultiLinePasteWarning(t *testing.T) {
	got, err := Decode([]byte("" +
		"version = 3\n" +
		"[appearance]\n" +
		"theme = \"dark\"\n" +
		"[terminal]\n" +
		"font_family = \"Cascadia Mono\"\n" +
		"font_size = 14\n" +
		"right_click_action = \"context_menu\"\n" +
		"[tabs]\n" +
		"confirm_close_active_session = false\n" +
		"show_close_buttons = false\n"))
	if err != nil {
		t.Fatal(err)
	}
	if got.Version != CurrentVersion || !got.Terminal.WarnOnMultiLinePaste {
		t.Fatalf("migrated terminal preferences = %#v", got.Terminal)
	}
	if got.Terminal.FontFamily != "Cascadia Mono" || got.Terminal.FontSize != 14 || got.Terminal.RightClickAction != "context_menu" {
		t.Fatalf("migrated terminal preferences = %#v", got.Terminal)
	}
}

func TestDecodeMigratesVersionTwoPreferenceGroups(t *testing.T) {
	got, err := Decode([]byte("" +
		"version = 2\n" +
		"[appearance]\n" +
		"theme = \"dark\"\n" +
		"terminal_font_family = \"Cascadia Mono\"\n" +
		"terminal_font_size = 14\n" +
		"[behavior]\n" +
		"confirm_close_active_session = false\n" +
		"show_tab_close_buttons = false\n"))
	if err != nil {
		t.Fatal(err)
	}
	if got.Version != CurrentVersion || got.Appearance.Theme != "dark" {
		t.Fatalf("migrated application appearance = %#v", got.Appearance)
	}
	if got.Terminal.FontFamily != "Cascadia Mono" || got.Terminal.FontSize != 14 || got.Terminal.RightClickAction != "paste" {
		t.Fatalf("migrated terminal preferences = %#v", got.Terminal)
	}
	if got.Tabs.ConfirmCloseActiveSession || got.Tabs.ShowCloseButtons {
		t.Fatalf("migrated Tab preferences = %#v", got.Tabs)
	}
}

func TestDefaultShowsTabCloseButtons(t *testing.T) {
	if !Default().Tabs.ShowCloseButtons {
		t.Fatal("Default ShowTabCloseButtons = false, want true")
	}
}

func TestDefaultUsesUnsavedStandardWindowPlacement(t *testing.T) {
	got := Default().Window
	if got.HasBounds || got.Maximized || got.Width != 1280 || got.Height != 800 {
		t.Fatalf("Default window placement = %#v", got)
	}
}

func TestDefaultInitializesEmptyWorkspaceTabs(t *testing.T) {
	if got := Default().Workspace.Tabs; got == nil || len(got) != 0 {
		t.Fatalf("Default workspace tabs = %#v, want non-nil empty slice", got)
	}
}

func TestDecodeOldGUIConfigUsesDefaultWindowPlacement(t *testing.T) {
	got, err := Decode([]byte("" +
		"version = 1\n" +
		"[appearance]\n" +
		"theme = \"dark\"\n" +
		"terminal_font_family = \"Cascadia Mono\"\n" +
		"terminal_font_size = 14\n" +
		"[behavior]\n" +
		"confirm_close_active_session = false\n"))
	if err != nil {
		t.Fatal(err)
	}
	if got.Window != Default().Window {
		t.Fatalf("Window placement = %#v, want %#v", got.Window, Default().Window)
	}
	if got.Version != CurrentVersion {
		t.Fatalf("Version = %d, want migrated current version %d", got.Version, CurrentVersion)
	}
	if !got.Tabs.ShowCloseButtons {
		t.Fatal("ShowTabCloseButtons = false, want true for old GUI config")
	}
}

func TestDecodeMigratesVersionOneWindowCoordinatesWithoutInventingDisplay(t *testing.T) {
	got, err := Decode([]byte("" +
		"version = 1\n" +
		"[window]\n" +
		"has_bounds = true\n" +
		"x = -1200\n" +
		"y = 80\n" +
		"width = 1100\n" +
		"height = 700\n"))
	if err != nil {
		t.Fatal(err)
	}
	if got.Version != CurrentVersion || got.Window.Display != "" || got.Window.X != -1200 || got.Window.Y != 80 {
		t.Fatalf("migrated config = %#v", got)
	}
}

func TestDecodeAcceptsPersistedWorkspaceTabs(t *testing.T) {
	_, err := Decode([]byte("" +
		"version = 1\n" +
		"[workspace]\n" +
		"active_tab_id = \"ssh-1\"\n" +
		"[[workspace.tabs]]\n" +
		"id = \"assets\"\n" +
		"type = \"assets\"\n" +
		"[[workspace.tabs]]\n" +
		"id = \"ssh-1\"\n" +
		"type = \"ssh\"\n" +
		"profile = \"production\"\n" +
		"organization = \"org-1\"\n" +
		"target = \"production-web\"\n" +
		"account = \"account-1\"\n" +
		"asset_id = \"asset-1\"\n" +
		"asset_name = \"prod-web-01\"\n" +
		"alias = \"production-web\"\n"))
	if err != nil {
		t.Fatalf("Decode returned error: %v", err)
	}
}

func TestTagsWorkspaceSingleton(t *testing.T) {
	cfg := Default()
	cfg.Workspace = Workspace{ActiveTabID: "system:tags", Tabs: []WorkspaceTab{{ID: "system:tags", Type: "tags"}}}
	if err := cfg.Validate(); err != nil {
		t.Fatal(err)
	}
	cfg.Workspace.Tabs = append(cfg.Workspace.Tabs, WorkspaceTab{ID: "other", Type: "tags"})
	if err := cfg.Validate(); err == nil {
		t.Fatal("标签管理必须为单例 Tab")
	}
}

func TestMCPWorkspaceSingleton(t *testing.T) {
	cfg := Default()
	cfg.Workspace = Workspace{ActiveTabID: "system:mcp", Tabs: []WorkspaceTab{{ID: "system:mcp", Type: "mcp"}}}
	if err := cfg.Validate(); err != nil {
		t.Fatal(err)
	}
	cfg.Workspace.Tabs = append(cfg.Workspace.Tabs, WorkspaceTab{ID: "other", Type: "mcp"})
	if err := cfg.Validate(); err == nil {
		t.Fatal("MCP 必须为单例 Tab")
	}
}

func TestDecodeIgnoresUnknownFieldsAcrossVersions(t *testing.T) {
	for _, version := range []int{1, 2, 3, CurrentVersion, CurrentVersion + 1} {
		_, err := Decode([]byte(fmt.Sprintf("version = %d\nunknown = true\n[mcp]\nauto_start = false\n", version)))
		if err != nil {
			t.Fatalf("version %d: %v", version, err)
		}
	}
}

func TestDecodeAcceptsNewerVersionWithCompatibleKnownFields(t *testing.T) {
	got, err := Decode([]byte("" +
		fmt.Sprintf("version = %d\n", CurrentVersion+1) +
		"[future]\n" +
		"future = true\n"))
	if err != nil || got.Version != CurrentVersion+1 {
		t.Fatalf("version = %d, error = %v", got.Version, err)
	}
	for _, raw := range []string{"version = 0", "version = -1", "version = 99\n[terminal]\nfont_size = \"large\"", "version = 99\n[terminal]\nfont_size = -1"} {
		if _, err := Decode([]byte(raw)); err == nil {
			t.Fatal("accepted invalid known field")
		}
	}
}

func TestConfigRejectsInvalidAppearance(t *testing.T) {
	tests := []struct {
		name  string
		value Config
	}{
		{name: "theme", value: Config{Version: CurrentVersion, Appearance: Appearance{Theme: "sepia"}, Terminal: Terminal{FontFamily: "JetBrains Mono", FontSize: 13, RightClickAction: TerminalRightClickPaste}}},
		{name: "font size", value: Config{Version: CurrentVersion, Appearance: Appearance{Theme: "system"}, Terminal: Terminal{FontFamily: "JetBrains Mono", FontSize: 7, RightClickAction: TerminalRightClickPaste}}},
		{name: "right click", value: Config{Version: CurrentVersion, Appearance: Appearance{Theme: "system"}, Terminal: Terminal{FontFamily: "JetBrains Mono", FontSize: 13, RightClickAction: "execute"}}},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			if err := test.value.Validate(); err == nil {
				t.Fatal("Validate error = nil, want invalid appearance error")
			}
		})
	}
}

func TestConfigRejectsWindowBelowMinimumSize(t *testing.T) {
	value := Default()
	value.Window.HasBounds = true
	value.Window.Width = 800

	if err := value.Validate(); err == nil {
		t.Fatal("Validate error = nil, want invalid window size error")
	}
}

func TestConfigRejectsInvalidWorkspace(t *testing.T) {
	tests := []struct {
		name      string
		workspace Workspace
	}{
		{
			name:      "active tab is missing",
			workspace: Workspace{ActiveTabID: "settings", Tabs: []WorkspaceTab{{ID: "assets", Type: "assets"}}},
		},
		{
			name: "duplicate tab id",
			workspace: Workspace{ActiveTabID: "assets", Tabs: []WorkspaceTab{
				{ID: "assets", Type: "assets"},
				{ID: "assets", Type: "profiles"},
			}},
		},
		{
			name: "duplicate singleton",
			workspace: Workspace{ActiveTabID: "assets-1", Tabs: []WorkspaceTab{
				{ID: "assets-1", Type: "assets"},
				{ID: "assets-2", Type: "assets"},
			}},
		},
		{
			name:      "unknown tab type",
			workspace: Workspace{ActiveTabID: "unknown", Tabs: []WorkspaceTab{{ID: "unknown", Type: "unknown"}}},
		},
		{
			name: "incomplete SSH descriptor",
			workspace: Workspace{ActiveTabID: "ssh-1", Tabs: []WorkspaceTab{{
				ID: "ssh-1", Type: "ssh", Profile: "production", Target: "asset-1",
			}}},
		},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			value := Default()
			value.Workspace = test.workspace
			if err := value.Validate(); err == nil {
				t.Fatal("Validate error = nil, want invalid workspace error")
			}
		})
	}
}

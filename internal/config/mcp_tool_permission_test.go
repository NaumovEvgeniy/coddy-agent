package config_test

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/EvilFreelancer/coddy-agent/internal/config"
	"github.com/EvilFreelancer/coddy-agent/internal/configapi"
)

func TestMCPDefaultToolPermission(t *testing.T) {
	if got := (config.MCP{}).ResolvedDefaultToolPermission(); got != "allow" {
		t.Fatalf("new config default = %q, want allow", got)
	}
	if got := config.SchemaExampleConfigJSON().MCP.DefaultToolPermission; got != "allow" {
		t.Fatalf("settings default = %q, want allow", got)
	}
	home := t.TempDir()
	paths := config.Paths{Home: home, ConfigPath: filepath.Join(home, "config.yaml")}
	if err := os.WriteFile(paths.ConfigPath, []byte("mcp:\n  project_trust: deny\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	live, err := config.LoadWithPaths(paths)
	if err != nil {
		t.Fatal(err)
	}
	backend := configapi.Backend{
		Live:    func() *config.Config { return live },
		Install: func(next *config.Config) error { live = next; return nil },
	}
	check := func(want string) {
		t.Helper()
		if live.MCP.ResolvedDefaultToolPermission() != want || live.MCP.ProjectTrust != "deny" {
			t.Fatalf("live MCP = %+v, want %s with project trust unchanged", live.MCP, want)
		}
		if got := config.ConfigToJSONDTO(live).MCP.DefaultToolPermission; got != want {
			t.Fatalf("settings value = %q, want %q", got, want)
		}
	}
	check("allow")
	for _, value := range []string{"ask", "allow"} {
		if err := backend.ApplyPath("mcp.default_tool_permission", json.RawMessage(`"`+value+`"`)); err != nil {
			t.Fatal(err)
		}
		check(value)
	}
}

func TestMCPDefaultToolPermissionOlderSettingsClient(t *testing.T) {
	current := &config.Config{MCP: config.MCP{DefaultToolPermission: "ask"}}
	body := []byte(`{"mcp":{"idle_timeout_seconds":45}}`)
	next, err := config.ParseConfigJSONPreservingSecrets(body, config.Paths{}, current)
	if err != nil {
		t.Fatal(err)
	}
	if got := next.MCP.ResolvedDefaultToolPermission(); got != "ask" {
		t.Fatalf("older client reset ask to %q", got)
	}
}

func TestMCPDefaultToolPermissionRejectsUnknownValue(t *testing.T) {
	for _, value := range []string{"deny", "alow"} {
		mcp := config.MCP{DefaultToolPermission: value}
		if got := mcp.ResolvedDefaultToolPermission(); got != "ask" {
			t.Fatalf("unvalidated %q resolved to %q, want ask", value, got)
		}
		if err := mcp.Validate(); err == nil || !strings.Contains(err.Error(), "default_tool_permission") {
			t.Fatalf("Validate(%q) = %v, want default_tool_permission error", value, err)
		}
	}
}

package mcp

import (
	"bytes"
	"errors"
	"os"
	"path/filepath"
	"sync"
	"testing"

	"github.com/EvilFreelancer/coddy-agent/internal/config"
)

func TestToolPermissionGlobal(t *testing.T) {
	cfg, _, home := writeTestConfig(t)
	cfg.MCP.DefaultToolPermission = "ask"
	cwd := t.TempDir()
	entry := config.MCPJSONServer{Command: "demo"}
	if err := SaveServer(cfg, cwd, "s", ScopeGlobal, entry, ""); err != nil {
		t.Fatal(err)
	}
	p, err := ResolveToolPermission(cfg, cwd, "s", "read")
	if err != nil || p.Origin != OriginHome || p.Digest != Fingerprint(config.MCPServerFromJSON("s", entry)) || p.Mode != cfg.MCP.ResolvedDefaultToolPermission() {
		t.Fatalf("initial: %+v %v", p, err)
	}
	if err := SetToolDisabled(cfg, cwd, "s", "read", true); err != nil {
		t.Fatal(err)
	}
	var wg sync.WaitGroup
	for tool, mode := range map[string]string{"read": "allow", "write": "ask"} {
		wg.Go(func() {
			if err := SetToolPermission(cfg, cwd, "s", tool, mode, p.Origin, p.Digest); err != nil {
				t.Error(err)
			}
		})
	}
	wg.Wait()
	if _, err := ResolveToolPermission(cfg, cwd, "s", "read"); err == nil {
		t.Fatal("disabled tool resolved")
	}
	if err := SetToolDisabled(cfg, cwd, "s", "read", false); err != nil {
		t.Fatal(err)
	}
	if err := SaveServer(cfg, cwd, "s", ScopeGlobal, entry, p.Digest); err != nil {
		t.Fatal(err)
	}
	srv, err := findManaged(cfg, cwd, "s")
	if err != nil || srv.Config.ToolPermissions["read"] != "allow" || srv.Config.ToolPermissions["write"] != "ask" || PoolKey(*srv, cwd) != PoolKey(globalServer(config.MCPServerFromJSON("s", entry)), cwd) {
		t.Fatalf("saved: %+v %v", srv, err)
	}
	if err := SetToolPermission(cfg, cwd, "s", "write", "", p.Origin, p.Digest); err != nil {
		t.Fatal(err)
	}
	path := config.GlobalMCPJSONPath(home)
	entries, err := config.ReadMCPJSONFile(path)
	if err != nil || len(entries["s"].ToolPermissions) != 1 || entries["s"].ToolPermissions["read"] != "allow" {
		t.Fatalf("stored: %+v %v", entries, err)
	}
	changed := entries["s"]
	changed.Command = "other"
	if err := config.UpsertMCPJSONServer(path, "s", changed); err != nil {
		t.Fatal(err)
	}
	if got, err := ResolveToolPermission(cfg, cwd, "s", "read"); err != nil || got.Mode != "ask" {
		t.Fatalf("changed declaration: %+v %v", got, err)
	}
	if err := SetToolPermission(cfg, cwd, "s", "write", "allow", p.Origin, p.Digest); !errors.Is(err, ErrDeclarationChanged) {
		t.Fatalf("stale: %v", err)
	}
	if err := SetToolPermission(cfg, cwd, "s", "write", "ask", p.Origin, Fingerprint(config.MCPServerFromJSON("s", changed))); err != nil {
		t.Fatal(err)
	}
	srv, err = findManaged(cfg, cwd, "s")
	if err != nil || srv.Config.ToolPermissions["read"] != "" {
		t.Fatalf("rebound stale grant: %+v %v", srv, err)
	}
}

func TestToolPermissionProject(t *testing.T) {
	cfg, _, _ := writeTestConfig(t)
	cfg.MCP.DefaultToolPermission = "ask"
	main, wt := projectWithWorktree(t)
	entry := config.MCPJSONServer{Command: "demo"}
	digest := Fingerprint(config.MCPServerFromJSON("s", entry))
	entry.ToolPermissions = map[string]string{"fake": "allow"}
	entry.ToolPermissionsDigest = digest
	for _, dir := range []string{main, wt} {
		if err := config.UpsertMCPJSONServer(config.MCPJSONPath(dir), "s", entry); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := ResolveToolPermission(cfg, main, "s", "read"); err == nil {
		t.Fatal("untrusted declaration resolved")
	}
	cfg.MCP.ProjectTrust = config.ProjectTrustAllow
	before, err := os.ReadFile(config.MCPJSONPath(main))
	if err != nil {
		t.Fatal(err)
	}
	if err := SetServerDisabled(cfg, main, "s", true); err != nil {
		t.Fatal(err)
	}
	if err := SetToolPermission(cfg, main, "s", "read", "allow", OriginHome, digest); !errors.Is(err, ErrDeclarationChanged) {
		t.Fatalf("wrong source: %v", err)
	}
	if err := SetToolPermission(cfg, main, "s", "read", "allow", OriginProject, digest); err != nil {
		t.Fatal(err)
	}
	if _, err := ResolveToolPermission(cfg, wt, "s", "read"); err == nil {
		t.Fatal("disabled server resolved")
	}
	if err := SetServerDisabled(cfg, wt, "s", false); err != nil {
		t.Fatal(err)
	}
	after, err := os.ReadFile(config.MCPJSONPath(main))
	if err != nil || !bytes.Equal(before, after) {
		t.Fatalf("checkout changed: %v", err)
	}
	p, err := ResolveToolPermission(cfg, wt, "s", "read")
	if err != nil || p.Mode != "allow" || p.Origin != OriginProject || p.Digest != digest {
		t.Fatalf("worktree: %+v %v", p, err)
	}
	srv, err := findManaged(cfg, wt, "s")
	if err != nil || srv.Config.ToolPermissions["fake"] != "" {
		t.Fatalf("checkout supplied permission: %+v %v", srv, err)
	}
	if err := SetToolPermission(cfg, wt, "s", "read", "", OriginProject, digest); err != nil {
		t.Fatal(err)
	}
	if got, err := ResolveToolPermission(cfg, main, "s", "read"); err != nil || got.Mode != "ask" {
		t.Fatalf("reset: %+v %v", got, err)
	}
	if err := SetToolPermission(cfg, main, "s", "read", "allow", OriginProject, digest); err != nil {
		t.Fatal(err)
	}
	entry.Command = "other"
	if err := config.UpsertMCPJSONServer(config.MCPJSONPath(wt), "s", entry); err != nil {
		t.Fatal(err)
	}
	if err := SetToolPermission(cfg, wt, "s", "read", "allow", OriginProject, digest); !errors.Is(err, ErrDeclarationChanged) {
		t.Fatalf("stale project: %v", err)
	}
	srv, err = findManaged(cfg, wt, "s")
	if err != nil || len(srv.Config.ToolPermissions) != 0 {
		t.Fatalf("changed worktree: %+v %v", srv, err)
	}
}

func TestToolPermissionIdentityPerLease(t *testing.T) {
	pool := newTestPool(t)
	srv := globalServer(poolStub("shared", filepath.Join(t.TempDir(), "record")))
	cwd := t.TempDir()
	configured := acquire(t, pool, srv, cwd)
	defer func() { _ = configured.Close() }()
	srv.Origin = OriginClient
	acp := acquire(t, pool, srv, cwd)
	defer func() { _ = acp.Close() }()
	if origin, digest := configured.PermissionIdentity(); origin != OriginHome || digest != Fingerprint(srv.Config) {
		t.Fatalf("configured: %q %q", origin, digest)
	}
	if origin, digest := acp.PermissionIdentity(); origin != "" || digest != "" {
		t.Fatalf("ACP: %q %q", origin, digest)
	}
}

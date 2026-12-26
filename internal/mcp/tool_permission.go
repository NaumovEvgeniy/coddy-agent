package mcp

import (
	"fmt"
	"slices"
	"strings"

	"github.com/EvilFreelancer/coddy-agent/internal/config"
)

// ToolPermission is the effective decision for one tool of a configured server.
// Compare both Origin and Digest to the client before dispatching the call.
type ToolPermission struct {
	Origin string
	Digest string
	Mode   string
}

// ResolveToolPermission reads the current declaration, including its switches
// and project approval. The client supplies the live tool catalog.
func ResolveToolPermission(cfg *config.Config, cwd, server, tool string) (ToolPermission, error) {
	if cfg == nil || strings.TrimSpace(tool) == "" {
		return ToolPermission{}, fmt.Errorf("mcp: configuration and tool name are required")
	}
	srv, err := findManaged(cfg, cwd, server)
	if err != nil {
		return ToolPermission{}, err
	}
	if err := NewTrustGate(cfg).Check(cwd, *srv); err != nil {
		return ToolPermission{}, err
	}
	if srv.Config.Disabled || slices.Contains(srv.Config.DisabledTools, tool) {
		return ToolPermission{}, fmt.Errorf("mcp %s: server or tool %q is disabled", server, tool)
	}
	mode, ok := srv.Config.ToolPermissions[tool]
	if !ok {
		mode = cfg.MCP.ResolvedDefaultToolPermission()
	}
	if mode != config.MCPToolPermissionAsk && mode != config.MCPToolPermissionAllow {
		return ToolPermission{}, fmt.Errorf("mcp %s: invalid permission for tool %q", server, tool)
	}
	return ToolPermission{Origin: srv.Origin, Digest: Fingerprint(srv.Config), Mode: mode}, nil
}

// SetToolPermission changes a switch, not the trust or availability of the
// server. An empty mode restores the default. Check the winning declaration
// inside the write lock and bind the decision to the digest the caller saw.
func SetToolPermission(cfg *config.Config, cwd, server, tool, mode, origin, digest string) error {
	if cfg == nil || cfg.Paths.Home == "" || strings.TrimSpace(tool) == "" {
		return fmt.Errorf("mcp: home directory and tool name are required")
	}
	if mode != "" && mode != config.MCPToolPermissionAllow && mode != config.MCPToolPermissionAsk {
		return fmt.Errorf("mcp: invalid tool permission %q", mode)
	}
	changed := fmt.Errorf("mcp %s: %w", server, ErrDeclarationChanged)
	if digest == "" || (origin != OriginHome && origin != OriginProject) {
		return changed
	}
	// The project wins a name. Read it under the destination lock: either
	// it must still be the declaration shown, or it must not shadow the
	// global entry being updated below.
	checkProject := func() error {
		project, err := config.ReadMCPJSONFile(config.MCPJSONPath(cwd))
		if err != nil {
			return err
		}
		entry, exists := project[server]
		if exists != (origin == OriginProject) || (exists && Fingerprint(config.MCPServerFromJSON(server, entry)) != digest) {
			return changed
		}
		return nil
	}
	if origin == OriginProject {
		return updateProjectSwitchChecked(cfg, cwd, server, func(s *projectSwitches) error {
			if err := checkProject(); err != nil {
				return err
			}
			s.ToolPermissions, s.ToolPermissionsDigest = changeToolPermission(s.ToolPermissions, s.ToolPermissionsDigest, digest, tool, mode)
			return nil
		})
	}
	path := config.GlobalMCPJSONPath(cfg.Paths.Home)
	return updateStateFile(path, func() error {
		if err := checkProject(); err != nil {
			return err
		}
		_, err := config.UpdateMCPJSONServer(path, server, func(entry config.MCPJSONServer, exists bool) (config.MCPJSONServer, error) {
			if !exists || Fingerprint(config.MCPServerFromJSON(server, entry)) != digest {
				return config.MCPJSONServer{}, changed
			}
			entry.ToolPermissions, entry.ToolPermissionsDigest = changeToolPermission(entry.ToolPermissions, entry.ToolPermissionsDigest, digest, tool, mode)
			return entry, nil
		})
		return err
	})
}

// Never rebind a previous declaration's grants when changing another tool.
func changeToolPermission(modes map[string]string, stored, digest, tool, mode string) (map[string]string, string) {
	if stored != digest {
		if mode == "" {
			return modes, stored
		}
		modes = nil
	}
	if mode == "" {
		delete(modes, tool)
	} else {
		if modes == nil {
			modes = make(map[string]string)
		}
		modes[tool] = mode
	}
	if len(modes) == 0 {
		return nil, ""
	}
	return modes, digest
}

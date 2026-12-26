package agent

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"

	"github.com/EvilFreelancer/coddy-agent/internal/acp"
	"github.com/EvilFreelancer/coddy-agent/internal/config"
	"github.com/EvilFreelancer/coddy-agent/internal/llm"
	"github.com/EvilFreelancer/coddy-agent/internal/mcp"
	"github.com/EvilFreelancer/coddy-agent/internal/permission"
	"github.com/EvilFreelancer/coddy-agent/internal/session"
)

// The handle, not just server__tool, identifies who will receive the arguments.
// In particular an ACP server can have the name of a configured server.
type mcpCall struct {
	client                       *mcp.Client
	tool, description, cwd, home string
	binding                      string
	ask, persistent, approved    bool
}

func (a *Agent) liveMCPPermission(client *mcp.Client, tool string) (string, error) {
	if !a.state.GetMCPToolFilter()(client.Name(), tool) {
		return "", fmt.Errorf("MCP tool %s__%s is disabled", client.Name(), tool)
	}
	cfg := a.auxiliaryConfig()
	origin, digest := client.PermissionIdentity()
	if origin == "" {
		return cfg.MCP.ResolvedDefaultToolPermission(), nil
	}
	p, err := mcp.ResolveToolPermission(cfg, a.state.GetCWD(), client.Name(), tool)
	if err != nil {
		return "", err
	}
	if p.Origin != origin || p.Digest != digest {
		return "", mcp.ErrDeclarationChanged
	}
	return p.Mode, nil
}

func (a *Agent) prepareMCPCall(tc llm.ToolCall, forced bool) (*mcpCall, error) {
	server, tool, _ := strings.Cut(tc.Name, "__")
	foundServer := false
	for _, client := range a.state.GetMCPClients() {
		if client.Name() != server {
			continue
		}
		foundServer = true
		idx := slices.IndexFunc(client.Tools(), func(info mcp.ToolInfo) bool { return info.Name == tool })
		if idx < 0 {
			continue
		}
		mode, err := a.liveMCPPermission(client, tool)
		if err != nil {
			return nil, err
		}
		origin, _ := client.PermissionIdentity()
		call := &mcpCall{
			client:      client,
			tool:        tool,
			description: client.Tools()[idx].Description,
			cwd:         a.state.GetCWD(),
			home:        a.auxiliaryConfig().Paths.Home,
			ask:         mode == config.MCPToolPermissionAsk,
			persistent:  origin != "" && !forced && !askAlwaysTurn(a.state),
		}
		if call.ask || forced {
			call.binding, err = call.approvalBinding(tc)
		}
		return call, err
	}
	if !foundServer {
		return nil, fmt.Errorf("MCP server not found: %s", server)
	}
	return nil, fmt.Errorf("MCP tool not available: %s", tc.Name)
}

// The bundle pretty-prints arguments. Compact them without converting numbers
// to floats or merging duplicate keys. Never bind an answer to masked text.
func (c *mcpCall) approvalBinding(tc llm.ToolCall) (string, error) {
	var args bytes.Buffer
	if tc.InputJSON != "" {
		if err := json.Compact(&args, []byte(tc.InputJSON)); err != nil {
			return "", fmt.Errorf("invalid MCP arguments: %w", err)
		}
	}
	origin, _ := c.client.PermissionIdentity()
	binding, err := json.Marshal([]string{tc.ID, tc.Name, args.String(), origin, c.client.Declared(), c.client.PoolKey(), c.description, c.cwd, c.home})
	if err != nil {
		return "", err
	}
	return fmt.Sprintf("%x", sha256.Sum256(binding)), nil
}

func (c *mcpCall) options() []acp.PermissionOption {
	options := []acp.PermissionOption{{OptionID: permission.OptionAllow, Name: "Allow once", Kind: "allow_once"}}
	if c.persistent {
		options = append(options, acp.PermissionOption{OptionID: permission.OptionAllowAlways, Name: "Always allow", Kind: "allow_always"})
	}
	return append(options, acp.PermissionOption{OptionID: permission.OptionReject, Name: "Reject", Kind: "reject_once"})
}

func (c *mcpCall) validate(a *Agent) error {
	if c.cwd != a.state.GetCWD() || c.home != a.auxiliaryConfig().Paths.Home || !slices.Contains(a.state.GetMCPClients(), c.client) {
		return mcp.ErrDeclarationChanged
	}
	mode, err := a.liveMCPPermission(c.client, c.tool)
	if err != nil {
		return err
	}
	if mode == config.MCPToolPermissionAsk && !c.approved {
		return errors.New("MCP tool requires approval; call it again")
	}
	return nil
}

func offeredMCPApproval(options []acp.PermissionOption, id string) bool {
	return slices.ContainsFunc(options, func(o acp.PermissionOption) bool {
		return o.OptionID == id && (o.Kind == "allow_once" || o.Kind == "allow_always")
	})
}

func (c *mcpCall) approve(ctx context.Context, a *Agent, res *acp.PermissionResult) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	if res == nil || (res.Outcome != "selected" && res.Outcome != "allow") || !offeredMCPApproval(c.options(), res.OptionID) {
		return errors.New("no valid approval for this MCP call")
	}
	c.approved = true
	if err := c.validate(a); err != nil {
		return err
	}
	if res.OptionID == permission.OptionAllowAlways {
		origin, digest := c.client.PermissionIdentity()
		if err := mcp.SetToolPermission(a.auxiliaryConfig(), c.cwd, c.client.Name(), c.tool, config.MCPToolPermissionAllow, origin, digest); err != nil {
			return fmt.Errorf("could not save MCP tool permission; call not executed: %w", err)
		}
	}
	return nil
}

// The HTTP bridge persists the binding with the prompt, not on the wire.
// A resumed answer must still match after hooks and mode checks have run.
type mcpResumeKey struct{}
type mcpResume struct {
	pending *session.PendingPermissionRecord
	answer  *acp.PermissionResult
}

func (c *mcpCall) resume(ctx context.Context, a *Agent) error {
	r, ok := ctx.Value(mcpResumeKey{}).(mcpResume)
	origin, _ := c.client.PermissionIdentity()
	if !ok || origin == "" || r.pending == nil || r.answer == nil || r.pending.MCPBinding == "" {
		return errors.New("missing MCP approval")
	}
	if c.binding == "" {
		return errors.New("MCP policy changed; request the tool again")
	}
	if r.pending.MCPBinding != c.binding || !offeredMCPApproval(r.pending.Options, r.answer.OptionID) {
		return errors.New("MCP approval expired; request the tool again")
	}
	return c.approve(ctx, a, r.answer)
}

func (a *Agent) checkEvalMCP(client *mcp.Client, tool string) error {
	mode, err := a.liveMCPPermission(client, tool)
	if err != nil {
		return err
	}
	if mode == config.MCPToolPermissionAsk {
		return fmt.Errorf("%s__%s requires approval; call it directly", client.Name(), tool)
	}
	return nil
}

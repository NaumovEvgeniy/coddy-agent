package agent

import (
	"context"
	"fmt"
	"os"
	"strings"
	"testing"

	"github.com/EvilFreelancer/coddy-agent/internal/acp"
	"github.com/EvilFreelancer/coddy-agent/internal/config"
	"github.com/EvilFreelancer/coddy-agent/internal/evalscript"
	"github.com/EvilFreelancer/coddy-agent/internal/llm"
	"github.com/EvilFreelancer/coddy-agent/internal/mcp"
	"github.com/EvilFreelancer/coddy-agent/internal/mcp/mcptest"
	"github.com/EvilFreelancer/coddy-agent/internal/permission"
	"github.com/EvilFreelancer/coddy-agent/internal/session"
)

type mcpPromptSender struct {
	todoSnapshotSender
	prompts      []acp.PermissionRequestParams
	choice       string
	beforeAnswer func()
}

func (s *mcpPromptSender) RequestPermission(_ context.Context, p acp.PermissionRequestParams) (*acp.PermissionResult, error) {
	s.prompts = append(s.prompts, p)
	if s.beforeAnswer != nil {
		s.beforeAnswer()
	}
	return &acp.PermissionResult{Outcome: "selected", OptionID: s.choice}, nil
}

const permissionTool = "fixture__" + mcptest.Tool

func permissionAgent(t *testing.T, origin string) (*Agent, *mcptest.Server, *mcpPromptSender) {
	t.Helper()
	a, st, dir := newDecisionsAgent(t, false)
	sender := &mcpPromptSender{choice: permission.OptionAllow}
	a.server = sender
	a.cfg.MCP.DefaultToolPermission = config.MCPToolPermissionAsk
	server := mcptest.NewHTTPServer("sent")
	t.Cleanup(server.Close)
	path := config.GlobalMCPJSONPath(a.cfg.Paths.Home)
	if err := os.WriteFile(path, []byte(fmt.Sprintf(`{"mcpServers":{"fixture":{"url":%q}}}`, server.URL)), 0600); err != nil {
		t.Fatal(err)
	}
	if origin == mcp.OriginProject {
		if err := mcp.SaveServer(a.cfg, dir, "fixture", mcp.ScopeLocal, config.MCPJSONServer{URL: server.URL}, ""); err != nil {
			t.Fatal(err)
		}
	}
	entries, err := mcp.ListManagedServers(a.cfg, dir)
	if err != nil || len(entries) != 1 {
		t.Fatalf("entries=%v err=%v", entries, err)
	}
	var client *mcp.Client
	if origin == mcp.OriginClient {
		client, err = mcp.Connect(t.Context(), entries[0].Config, dir, nil)
	} else {
		client, err = mcp.NewTrustGate(a.cfg).Connect(t.Context(), entries[0], dir, nil)
	}
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = client.Close() })
	st.AddSessionMCPClient(client)
	return a, server, sender
}

func runPermissionTool(t *testing.T, a *Agent, id string) string {
	t.Helper()
	tc := llm.ToolCall{ID: id, Name: permissionTool, InputJSON: `{"path":"report.txt","nested":[{"apiKey":"sensitive-key","Authorization":"sensitive-auth"}],"permission_rationale":"Check the report"}`}
	result, err := a.executeToolCall(t.Context(), tc, a.buildToolEnv("agent", a.state.GetPersistedSessionDir()), "agent", a.state.GetID(), false)
	if err != nil {
		return err.Error()
	}
	return result
}

func TestMCPPermissionChoices(t *testing.T) {
	a, server, sender := permissionAgent(t, mcp.OriginHome)
	sender.choice = permission.OptionReject
	result := runPermissionTool(t, a, "reject")
	if len(sender.prompts) != 1 || server.Calls() != 0 {
		t.Fatalf("prompts=%v calls=%d result=%s", sender.prompts, server.Calls(), result)
	}
	p := sender.prompts[0]
	text := promptText(p)
	if !p.Forced || permission.AutoApproves(p, "bypass") || len(p.Options) != 3 || strings.Contains(text, "sensitive-") {
		t.Fatalf("unsafe prompt: %+v", p)
	}
	for _, want := range []string{"fixture", mcptest.Tool, "global", "Answer with this server's token", "report.txt", "Check the report"} {
		if !strings.Contains(text, want) {
			t.Errorf("prompt %q missing %q", text, want)
		}
	}
	sender.choice = permission.OptionAllow
	runPermissionTool(t, a, "once")
	sender.choice = permission.OptionAllowAlways
	runPermissionTool(t, a, "always")
	runPermissionTool(t, a, "saved")
	if len(sender.prompts) != 3 || server.Calls() != 3 {
		t.Fatalf("prompts=%v calls=%d", sender.prompts, server.Calls())
	}
}

func TestMCPPermissionNoInterface(t *testing.T) {
	a, server, _ := permissionAgent(t, mcp.OriginHome)
	a.server = nil
	runPermissionTool(t, a, "absent")
	if server.Calls() != 0 {
		t.Fatal("sent without a person to approve it")
	}
}

func TestMCPPermissionReplaced(t *testing.T) {
	a, server, sender := permissionAgent(t, mcp.OriginHome)
	path := config.GlobalMCPJSONPath(a.cfg.Paths.Home)
	replacement := `{"mcpServers":{"fixture":{"command":"different"}}}`
	sender.choice = permission.OptionAllowAlways
	sender.beforeAnswer = func() {
		if err := os.WriteFile(path, []byte(replacement), 0600); err != nil {
			t.Fatal(err)
		}
	}
	result := runPermissionTool(t, a, "changed")
	if data, err := os.ReadFile(path); err != nil || string(data) != replacement || server.Calls() != 0 || result == "sent" {
		t.Fatalf("result=%s calls=%d file=%s err=%v", result, server.Calls(), data, err)
	}
}

func TestMCPPermissionSessionOnly(t *testing.T) {
	a, server, sender := permissionAgent(t, mcp.OriginClient)
	runPermissionTool(t, a, "temporary")
	if len(sender.prompts) != 1 || len(sender.prompts[0].Options) != 2 || server.Calls() != 1 {
		t.Fatalf("prompts=%v calls=%d", sender.prompts, server.Calls())
	}
	sender.choice = permission.OptionAllowAlways
	runPermissionTool(t, a, "forged")
	data, err := os.ReadFile(config.GlobalMCPJSONPath(a.cfg.Paths.Home))
	if err != nil || strings.Contains(string(data), "toolPermissions") || server.Calls() != 1 {
		t.Fatalf("calls=%d file=%s err=%v", server.Calls(), data, err)
	}
}

func TestMCPPermissionNestedEval(t *testing.T) {
	a, server, sender := permissionAgent(t, mcp.OriginHome)
	d := evalDispatch{agent: a, env: a.buildToolEnv("agent", a.state.GetPersistedSessionDir()), mode: "agent", offered: map[string]bool{permissionTool: true}}
	_, err := d.call(t.Context(), evalscript.Request{Name: permissionTool, Args: []byte(`{}`)})
	if err == nil || !strings.Contains(err.Error(), "call it directly") || server.Calls() != 0 || len(sender.prompts) != 0 {
		t.Fatalf("err=%v calls=%d prompts=%v", err, server.Calls(), sender.prompts)
	}
}

func TestMCPPermissionResume(t *testing.T) {
	for _, changed := range []bool{false, true} {
		t.Run(fmt.Sprintf("changed=%v", changed), func(t *testing.T) {
			a, server, sender := permissionAgent(t, mcp.OriginHome)
			sd := a.state.GetPersistedSessionDir()
			tc := llm.ToolCall{ID: "pending", Name: permissionTool, InputJSON: `{"password":"original","id":9007199254740993}`}
			sender.choice = permission.OptionReject
			if _, err := a.executeToolCall(t.Context(), tc, a.buildToolEnv("agent", sd), "agent", a.state.GetID(), false); err != nil || len(sender.prompts) != 1 {
				t.Fatalf("err=%v prompts=%v", err, sender.prompts)
			}
			p := sender.prompts[0]
			if opts := relayedPermissionOptions(p); len(opts) != 3 {
				t.Fatalf("relay lost persistent option: %v", opts)
			}
			if err := session.WritePendingPermission(sd, p, tc.Name, promptText(p)); err != nil {
				t.Fatal(err)
			}
			if changed {
				if err := session.WriteToolCallArgs(sd, tc.ID, strings.Replace(tc.InputJSON, "original", "different", 1)); err != nil {
					t.Fatal(err)
				}
			}
			a.state.AddMessage(llm.Message{Role: llm.RoleUser, Content: "run the tool"})
			a.state.AddMessage(llm.Message{Role: llm.RoleAssistant, ToolCalls: []llm.ToolCall{tc}})
			a.cfg.Providers = []config.ProviderConfig{{Name: "fake", Type: "openai", APIKey: "test"}}
			a.cfg.Models = []config.ModelEntry{{Model: "fake/model", MaxTokens: 100}}
			a.cfg.Agent.Model = "fake/model"
			resumed := NewAgent(a.cfg, a.state, sender, nil)
			resumed.providerFactory = func(llm.ProviderInput) (llm.Provider, error) { return &resumePermissionProvider{t: t}, nil }
			if _, err := resumed.ResumeAfterPermission(t.Context(), tc.ID, &acp.PermissionResult{Outcome: "selected", OptionID: permission.OptionAllowAlways}); err != nil {
				t.Fatal(err)
			}
			wantCalls, wantMode := int64(1), "allow"
			if changed {
				wantCalls, wantMode = 0, "ask"
			}
			rule, err := mcp.ResolveToolPermission(a.cfg, a.state.GetCWD(), "fixture", mcptest.Tool)
			if err != nil || rule.Mode != wantMode || server.Calls() != wantCalls || len(sender.prompts) != 1 || session.PendingPermissionHeld(sd) {
				t.Fatalf("calls=%d rule=%+v err=%v prompts=%v", server.Calls(), rule, err, sender.prompts)
			}
		})
	}
}

func TestMCPPermissionDisplayKeepsDestination(t *testing.T) {
	args, _ := mcpDisplayArgs(`{"url":"https://example.org:8443/path?token=hidden&x=1","nested":[{"name":"Authorization","value":"hidden"}],"id":9007199254740993}`)
	if !strings.Contains(args, "example.org:8443/path") || !strings.Contains(args, "9007199254740993") || strings.Contains(args, "hidden") {
		t.Fatal(args)
	}
}

func TestMCPPermissionProjectScope(t *testing.T) {
	a, server, sender := permissionAgent(t, mcp.OriginProject)
	a.cfg.MCP.DefaultToolPermission = ""
	cwd := a.state.GetCWD()
	files := map[string]string{}
	for _, path := range []string{config.GlobalMCPJSONPath(a.cfg.Paths.Home), config.MCPJSONPath(cwd)} {
		data, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		files[path] = string(data)
	}
	origin, digest := a.state.GetMCPClients()[0].PermissionIdentity()
	if origin != mcp.OriginProject {
		t.Fatal(origin)
	}
	runPermissionTool(t, a, "default")
	if err := mcp.SetToolPermission(a.cfg, cwd, "fixture", mcptest.Tool, "ask", origin, digest); err != nil {
		t.Fatal(err)
	}
	sender.choice = permission.OptionAllowAlways
	runPermissionTool(t, a, "override")
	a.cfg.MCP.DefaultToolPermission = "ask"
	runPermissionTool(t, a, "after-change")
	if err := mcp.SetToolPermission(a.cfg, cwd, "fixture", mcptest.Tool, "", origin, digest); err != nil {
		t.Fatal(err)
	}
	sender.choice = permission.OptionReject
	runPermissionTool(t, a, "inherit")
	if server.Calls() != 3 || len(sender.prompts) != 2 || sender.prompts[0].ToolCall.ToolCallID != "override" || sender.prompts[1].ToolCall.ToolCallID != "inherit" || !strings.Contains(promptText(sender.prompts[0]), mcp.TrustWorkspace(cwd)) {
		t.Fatalf("calls=%d prompts=%+v", server.Calls(), sender.prompts)
	}
	for path, before := range files {
		if after, err := os.ReadFile(path); err != nil || string(after) != before {
			t.Fatalf("unexpected change to %s: %v", path, err)
		}
	}
}

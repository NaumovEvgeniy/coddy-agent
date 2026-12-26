package serve

import (
	"testing"

	"github.com/EvilFreelancer/coddy-agent/internal/acp"
	"github.com/EvilFreelancer/coddy-agent/internal/config"
)

func TestDefaultSenderRefusesForcedMCPInBypass(t *testing.T) {
	cfg := &config.Config{}
	cfg.Tools.PermissionMode = config.PermModeBypass
	sender := &defaultSender{live: func() *config.Config { return cfg }}
	params := acp.PermissionRequestParams{
		ToolCall: acp.PermissionToolCall{Name: "issues__close", Title: "Run: issues__close"},
		Forced:   true,
	}
	if got, err := sender.RequestPermission(t.Context(), params); err != nil || got == nil || got.Outcome != "cancelled" || got.OptionID != "reject" {
		t.Fatalf("unattended forced prompt: %+v, %v", got, err)
	}
	ordinary := acp.PermissionRequestParams{ToolCall: acp.PermissionToolCall{Name: "write"}}
	if got, err := sender.RequestPermission(t.Context(), ordinary); err != nil || got == nil || got.OptionID != "allow" {
		t.Fatalf("ordinary request in bypass: %+v, %v", got, err)
	}
}

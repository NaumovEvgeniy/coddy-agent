//go:build gateway || gateway.pachca

package pachca

import (
	"errors"
	"testing"

	"github.com/EvilFreelancer/coddy-agent/internal/acp"
	"github.com/EvilFreelancer/coddy-agent/internal/agent"
	"github.com/EvilFreelancer/coddy-agent/internal/config"
)

func TestForcedMCPWithoutChatCannotApproveBypass(t *testing.T) {
	params := acp.PermissionRequestParams{
		Forced: true, EffectivePermissionMode: config.PermModeBypass, SessionPermissionMode: config.PermModeAsk,
		ToolCall: acp.PermissionToolCall{Name: "issues__close", Title: "Run: issues__close"},
	}
	var bot Bot
	if res, err := bot.RequestDetachedPermission(t.Context(), agent.DetachedPermissionRequest{Params: params}); res != nil || !errors.Is(err, agent.ErrNoDetachedApprover) {
		t.Errorf("disconnected bot answered %+v, %v", res, err)
	}
	var sender Sender
	if res, err := sender.RequestPermission(t.Context(), params); err != nil || res == nil || res.OptionID != "reject" {
		t.Errorf("unconnected sender answered %+v, %v", res, err)
	}
}

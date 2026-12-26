package remote

import (
	"testing"
	"time"

	"github.com/EvilFreelancer/coddy-agent/internal/acp"
)

func TestRemoteMCPPermissionRequiresAnExplicitChoice(t *testing.T) {
	const request = `{
		"sessionId":"sess_parent",
		"toolCall":{"toolCallId":"call_1","name":"issues__close","title":"Run: issues__close",
			"content":[{"type":"content","content":{"type":"text","text":"Project: close issue, token=***"}}]},
		"options":[
			{"optionId":"allow","name":"Allow once","kind":"allow_once"},
			{"optionId":"allow_always","name":"Always allow","kind":"allow_always"},
			{"optionId":"reject","name":"Reject","kind":"reject_once"}
		]
	}`
	for _, source := range []string{"live", "follow", "detached"} {
		t.Run(source, func(t *testing.T) {
			srv := newPromptEventsServer(t)
			sender := newAskingSender(true)
			h := startPromptHandler(t, srv, sender, "sess_parent")
			sender.release <- &acp.PermissionResult{Outcome: "selected", OptionID: "allow_always"}
			id := "sess_parent"
			if source == "detached" {
				id = "sess_child"
				h.applyDetachedPromptEvent(`{"phase":"asked","parentSessionId":"sess_parent","childSessionId":"sess_child","toolCallId":"call_1","request":` + request + `}`)
			} else {
				stream := turnStream{ctx: t.Context(), h: h, sender: sender, sessionID: id, follow: source == "follow"}
				if err := stream.onFrame(sseFrame{event: "permission", data: request}); err != nil {
					t.Fatal(err)
				}
			}
			select {
			case p := <-sender.asked:
				if !p.Forced || p.SessionID != id || p.ToolCall.Name != "issues__close" ||
					len(p.ToolCall.Content) != 1 || p.ToolCall.Content[0].Content.Text != "Project: close issue, token=***" ||
					len(p.Options) != 3 || p.Options[1].Name != "Always allow" || p.Options[1].OptionID != "allow_always" {
					t.Errorf("remote permission lost its human gate or prompt: %+v", p)
				}
			case <-time.After(promptWait):
				t.Fatal("permission not forwarded")
			}
			select {
			case got := <-srv.answers:
				h.detachedWG.Wait()
				if got != (postedAnswer{id, "call_1", "allow_always"}) {
					t.Errorf("answer = %+v", got)
				}
			case <-time.After(promptWait):
				t.Fatal("permission not answered")
			}
		})
	}
}

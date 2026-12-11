//go:build http

package httpserver

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"
)

// TestDashboardStatusPriority holds the column order: the reader's attention
// first, then work, then a failure, then the rest.
func TestDashboardStatusPriority(t *testing.T) {
	for _, tc := range []struct {
		name       string
		turnActive bool
		background int
		permission bool
		question   bool
		lastError  uint64
		want       string
	}{
		{"finished", false, 0, false, false, 0, dashboardIdle},
		{"failed", false, 0, false, false, 2, dashboardError},
		{"turn running", true, 0, false, false, 0, dashboardWorking},
		{"background work", false, 2, false, false, 0, dashboardWorking},
		{"permission waits", true, 0, true, false, 0, dashboardWaiting},
		{"question waits", true, 1, false, true, 0, dashboardWaiting},
		{"waiting wins over an old failure", false, 0, true, false, 3, dashboardWaiting},
		{"work wins over an old failure", true, 0, false, false, 3, dashboardWorking},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got := dashboardStatus(tc.turnActive, tc.background, tc.permission, tc.question, tc.lastError)
			if got != tc.want {
				t.Fatalf("status = %q, want %q", got, tc.want)
			}
		})
	}
}

// TestDashboardListsRootSessionsWithinTheIdleWindow reads the real handler: a
// subagent is never a card of its own, a finished session older than the window
// drops out, the unread flag and the todo progress are on the row, and the
// limit pages the sorted listing.
func TestDashboardListsRootSessionsWithinTheIdleWindow(t *testing.T) {
	_, srv, root := testHTTPServerPersist(t)
	write := func(rel string, meta map[string]interface{}) {
		t.Helper()
		dir := filepath.Join(root, rel)
		if err := os.MkdirAll(dir, 0o755); err != nil {
			t.Fatal(err)
		}
		meta["version"] = 1
		meta["id"] = filepath.Base(rel)
		meta["pinned"] = true
		b, err := json.Marshal(meta)
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dir, "session.json"), b, 0o644); err != nil {
			t.Fatal(err)
		}
	}
	ago := func(d time.Duration) string { return time.Now().UTC().Add(-d).Format(time.RFC3339) }
	write("sess_unread", map[string]interface{}{
		"updatedAt":       ago(10 * time.Minute),
		"activitySeq":     5,
		"readActivitySeq": 0,
	})
	write("sess_recent", map[string]interface{}{"updatedAt": ago(time.Hour)})
	write("sess_old", map[string]interface{}{"updatedAt": ago(48 * time.Hour)})
	write(filepath.Join("sess_unread", "subagents", "sess_child"), map[string]interface{}{
		"updatedAt":   ago(5 * time.Minute),
		"subagentRun": true,
	})
	todos := filepath.Join(root, "sess_unread", "todos")
	if err := os.MkdirAll(todos, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(todos, "active.md"), []byte("- [x] one\n- [ ] two\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	read := func(query string) (ids []string, byID map[string]map[string]interface{}) {
		t.Helper()
		rec := httptest.NewRecorder()
		srv.Handler().ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/coddy/dashboard"+query, nil))
		if rec.Code != http.StatusOK {
			t.Fatalf("status %d: %s", rec.Code, rec.Body.String())
		}
		var body struct {
			Sessions []map[string]interface{} `json:"sessions"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
			t.Fatal(err)
		}
		byID = make(map[string]map[string]interface{}, len(body.Sessions))
		for _, row := range body.Sessions {
			id, _ := row["id"].(string)
			ids = append(ids, id)
			byID[id] = row
		}
		return ids, byID
	}

	ids, rows := read("")
	if len(ids) != 2 || ids[0] != "sess_unread" || ids[1] != "sess_recent" {
		t.Fatalf("listed %v, want the two sessions inside the window, newest first", ids)
	}
	unread := rows["sess_unread"]
	if unread["status"] != dashboardIdle || unread["unread"] != true {
		t.Fatalf("sess_unread row = %v", unread)
	}
	if unread["todoDone"] != float64(1) || unread["todoTotal"] != float64(2) {
		t.Fatalf("todo progress = %v/%v, want 1/2", unread["todoDone"], unread["todoTotal"])
	}

	if got, _ := read("?limit=1"); len(got) != 1 || got[0] != "sess_unread" {
		t.Fatalf("limited listing = %v, want just sess_unread", got)
	}
}

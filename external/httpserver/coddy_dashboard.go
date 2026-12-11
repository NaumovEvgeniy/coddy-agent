//go:build http

package httpserver

import (
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"time"

	"github.com/EvilFreelancer/coddy-agent/internal/config"
	"github.com/EvilFreelancer/coddy-agent/internal/session"
	"github.com/EvilFreelancer/coddy-agent/internal/tools/todo"
)

// The dashboard columns, in the order the screen shows them: what needs the
// reader first, then what runs, then what failed, then the rest.
const (
	dashboardWaiting = "waiting"
	dashboardWorking = "working"
	dashboardError   = "error"
	dashboardIdle    = "idle"
)

// dashboardStatus places a session in its column. A turn held open by a
// permission or a question prompt waits on the reader, so that wins over the
// turn it keeps active.
func dashboardStatus(turnActive bool, backgroundRunning int, permissionPending, questionPending bool, lastErrorSeq uint64) string {
	switch {
	case permissionPending || questionPending:
		return dashboardWaiting
	case turnActive || backgroundRunning > 0:
		return dashboardWorking
	case lastErrorSeq > 0:
		return dashboardError
	default:
		return dashboardIdle
	}
}

// dashboardStatusRank is the column order, lowest first.
func dashboardStatusRank(status string) int {
	switch status {
	case dashboardWaiting:
		return 0
	case dashboardWorking:
		return 1
	case dashboardError:
		return 2
	default:
		return 3
	}
}

// coddyDashboard handles GET /coddy/dashboard: the sessions of this server in
// their columns, newest first inside a column, with the idle column cut at the
// configured window. It reads the same scan as GET /coddy/sessions and adds
// only what a card shows.
func (s *Server) coddyDashboard(w http.ResponseWriter, r *http.Request) {
	fs := s.coddyRequireStore(w)
	if fs == nil {
		return
	}
	windowHours := config.DefaultDashboardIdleWindowHours
	if cfg := s.activeCfg(); cfg != nil && cfg.Dashboard.IdleWindowHours > 0 {
		windowHours = cfg.Dashboard.IdleWindowHours
	}
	window := time.Duration(windowHours) * time.Hour

	snap, err := s.scanSessionList(fs, session.ListOptions{
		Archived:     session.ArchiveExclude,
		IncludeEmpty: true,
	})
	if err != nil {
		s.log.Error("coddy dashboard", "error", err)
		http.Error(w, `{"error":{"message":"list failed"}}`, http.StatusInternalServerError)
		return
	}

	now := time.Now()
	type dashboardRow struct {
		ent    map[string]interface{}
		status string
		at     time.Time
	}
	rows := make([]dashboardRow, 0, len(snap.rows))
	repoRoots := make(map[string]string)
	for _, row := range snap.rows {
		dir := fs.SessionPath(row.SessionID)
		turnActive := snap.turnActive(row.SessionID)
		background := snap.backgroundRunning[row.SessionID]
		actSeq, readSeq, lastErrorSeq, _ := fs.ReadDiskActivity(row.SessionID)
		permission := session.PendingPermissionHeld(dir)
		question := QuestionPending(row.SessionID)
		status := dashboardStatus(turnActive, background, permission, question, lastErrorSeq)

		at, err := time.Parse(time.RFC3339, row.UpdatedAt)
		atKnown := err == nil
		// Only the finished column is cut: a failure stays until a later
		// successful turn clears it, as in History.
		if status == dashboardIdle && atKnown && now.Sub(at) > window {
			continue
		}

		ent := map[string]interface{}{
			"id":                row.SessionID,
			"status":            status,
			"turnActive":        turnActive,
			"backgroundRunning": background,
			"permissionPending": permission,
			"questionPending":   question,
			"unread":            actSeq > readSeq && !turnActive,
		}
		if row.Title != "" {
			ent["title"] = row.Title
		}
		if row.UpdatedAt != "" {
			ent["updatedAt"] = row.UpdatedAt
		}
		if row.CWD != "" {
			ent["cwd"] = row.CWD
			root, seen := repoRoots[row.CWD]
			if !seen {
				root = sessionRepoRoot(row.CWD)
				repoRoots[row.CWD] = root
			}
			if root != "" {
				ent["repoRoot"] = root
			}
		}
		if row.Model != "" {
			ent["model"] = row.Model
		}
		if row.Pinned {
			ent["pinned"] = true
		}
		if done, total := dashboardTodoProgress(dir); total > 0 {
			ent["todoDone"] = done
			ent["todoTotal"] = total
		}
		// The turn's clock is kept by this process; a turn held by another
		// one leaves it out and the card falls back to updatedAt.
		if started, ok := s.mgr.TurnStartedAt(row.SessionID); ok {
			ent["turnStartedAt"] = started.UTC().Format(time.RFC3339)
			ent["turnElapsedMs"] = now.Sub(started).Milliseconds()
		}
		rows = append(rows, dashboardRow{ent: ent, status: status, at: at})
	}

	sort.SliceStable(rows, func(i, j int) bool {
		ri, rj := dashboardStatusRank(rows[i].status), dashboardStatusRank(rows[j].status)
		if ri != rj {
			return ri < rj
		}
		return rows[i].at.After(rows[j].at)
	})

	limit, _ := parseLimitCursor(r.URL.Query())
	end := limit
	if end > len(rows) {
		end = len(rows)
	}
	sessions := make([]map[string]interface{}, 0, end)
	for _, row := range rows[:end] {
		sessions = append(sessions, row.ent)
	}

	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]interface{}{
		"object":          "coddy.dashboard",
		"generatedAt":     now.UTC().Format(time.RFC3339),
		"activeCount":     snap.activeCount,
		"idleWindowHours": windowHours,
		"sessions":        sessions,
	})
}

// dashboardTodoProgress counts the todo checklist of a session bundle: the
// completed entries and the total. A bundle without a checklist has none.
func dashboardTodoProgress(dir string) (done, total int) {
	b, err := os.ReadFile(filepath.Join(dir, "todos", "active.md"))
	if err != nil {
		return 0, 0
	}
	for _, entry := range todo.ParsePlanMarkdown(string(b)) {
		total++
		if entry.Status == "completed" {
			done++
		}
	}
	return done, total
}

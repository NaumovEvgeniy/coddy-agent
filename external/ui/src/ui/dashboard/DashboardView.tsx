import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useT } from "../i18n/I18nProvider";
import { CoddyWorkIndicator } from "../messages/CoddyWorkIndicator";
import { fetchDashboard } from "./api";
import { NewChatDialog } from "./NewChatDialog";
import { ProviderStrip } from "./ProviderStrip";
import { knownStatus, SessionCard } from "./SessionCard";
import type {
  DashboardAnswer,
  DashboardSession,
  DashboardStatus,
  NewChatComposer,
} from "./types";

/** How often the board reads the server while the tab is visible. */
export const DASHBOARD_POLL_MS = 10_000;

/**
 * The columns in the order the screen shows them: what is running, what waits
 * for the person, what failed, what is done. The server sorts inside each.
 */
const COLUMNS: readonly DashboardStatus[] = [
  "working",
  "waiting",
  "error",
  "idle",
];

function IconPlus() {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      aria-hidden
    >
      <path d="M12 5v14M5 12h14" />
    </svg>
  );
}

/**
 * The session board: four columns of sessions, the provider strip over them
 * and the new-chat dialog. It reads `GET /coddy/dashboard` every ten seconds
 * while the tab is visible, and the provider limits only when their refresh
 * button is pressed.
 */
export default function DashboardView({
  onClose,
  onOpenSession,
  onOpenSettings,
  enabled,
  composer,
}: {
  onClose: () => void;
  onOpenSession: (id: string) => void;
  onOpenSettings: () => void;
  /** dashboard.enable of the server's configuration. */
  enabled: boolean;
  composer: NewChatComposer;
}) {
  const { t, tp } = useT();
  const [answer, setAnswer] = useState<DashboardAnswer | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [now, setNow] = useState(() => Date.now());
  const [newChatOpen, setNewChatOpen] = useState(false);
  const request = useRef<AbortController | null>(null);

  const read = useCallback(async () => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    try {
      const next = await fetchDashboard(undefined, controller.signal);
      if (controller.signal.aborted) return;
      setAnswer(next);
      setError("");
      setNow(Date.now());
    } catch (e) {
      if (controller.signal.aborted) return;
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (request.current === controller) request.current = null;
      if (!controller.signal.aborted) setLoading(false);
    }
  }, []);

  // Off, the screen reads nothing at all: there is nothing to show until the
  // person turns it on in Settings.
  useEffect(() => {
    if (!enabled) {
      return undefined;
    }
    void read();
    const timer = setInterval(() => {
      if (!document.hidden) void read();
    }, DASHBOARD_POLL_MS);
    return () => {
      clearInterval(timer);
      request.current?.abort();
    };
  }, [enabled, read]);

  const byStatus = useMemo(() => {
    const groups: Record<DashboardStatus, DashboardSession[]> = {
      waiting: [],
      working: [],
      error: [],
      idle: [],
    };
    for (const session of answer?.sessions ?? []) {
      groups[knownStatus(session.status)].push(session);
    }
    return groups;
  }, [answer]);

  const activeCount = answer?.activeCount ?? 0;

  return (
    <div className="dashboard-view" data-testid="dashboard-view">
      <header className="sessions-head dashboard-head">
        <div className="dashboard-head-titles">
          <h2 className="dashboard-title">{t("dashboard.title")}</h2>
          <p className="dashboard-subtitle">{t("dashboard.subtitle")}</p>
        </div>
        <div className="dashboard-actions">
          {enabled && answer ? (
            <span className="dashboard-active" data-testid="dashboard-active">
              {tp("dashboard.active", activeCount)}
            </span>
          ) : null}
          {enabled ? (
            <button
              type="button"
              className="settings-btn dashboard-new-chat"
              onClick={() => setNewChatOpen(true)}
              data-testid="dashboard-new-chat"
            >
              <IconPlus />
              <span>{t("dashboard.newChat")}</span>
            </button>
          ) : null}
          <button
            type="button"
            className="sessions-close"
            aria-label={t("dashboard.close")}
            onClick={onClose}
            data-testid="dashboard-close"
          >
            ×
          </button>
        </div>
      </header>

      {!enabled ? (
        <div className="dashboard-body">
          <div className="dashboard-disabled" data-testid="dashboard-disabled">
            <h3>{t("dashboard.disabled.title")}</h3>
            <p>{t("dashboard.disabled.text")}</p>
            <button
              type="button"
              className="settings-btn"
              onClick={onOpenSettings}
              data-testid="dashboard-open-settings"
            >
              {t("dashboard.disabled.action")}
            </button>
          </div>
        </div>
      ) : (
        <div className="dashboard-body">
          <ProviderStrip />
          {error ? (
            <div className="dashboard-error" role="alert">
              <span>{t("dashboard.error.title")}</span>
              {answer ? (
                <span className="dashboard-error-note">
                  {t("dashboard.error.note")}
                </span>
              ) : (
                <button
                  type="button"
                  className="settings-btn"
                  onClick={() => void read()}
                  data-testid="dashboard-retry"
                >
                  {t("dashboard.retry")}
                </button>
              )}
            </div>
          ) : null}
          {!answer && loading ? (
            <div className="dashboard-loading" role="status">
              <CoddyWorkIndicator />
              <span>{t("dashboard.loading")}</span>
            </div>
          ) : null}
          {answer ? (
            <div className="dashboard-columns" data-testid="dashboard-columns">
              {COLUMNS.map((status) => {
                const rows = byStatus[status];
                const label = t(`dashboard.column.${status}`);
                return (
                  <section
                    className={`dashboard-column is-${status}`}
                    key={status}
                    aria-label={t("dashboard.column.aria", {
                      column: label,
                      count: rows.length,
                    })}
                    data-testid={`dashboard-column-${status}`}
                  >
                    <h3 className="dashboard-column-head">
                      <span className={`dashboard-status is-${status}`}>
                        {label}
                      </span>
                      <span
                        className="dashboard-column-count"
                        aria-hidden
                        data-testid={`dashboard-column-${status}-count`}
                      >
                        {rows.length}
                      </span>
                    </h3>
                    {status === "idle" && answer.idleWindowHours ? (
                      <p className="dashboard-column-note">
                        {t("dashboard.column.idleWindow", {
                          hours: answer.idleWindowHours,
                        })}
                      </p>
                    ) : null}
                    <div className="dashboard-column-list">
                      {rows.map((session) => (
                        <SessionCard
                          key={session.id}
                          session={session}
                          now={now}
                          onOpen={onOpenSession}
                        />
                      ))}
                      {rows.length === 0 ? (
                        <p className="dashboard-column-empty">
                          {t("dashboard.column.empty")}
                        </p>
                      ) : null}
                    </div>
                  </section>
                );
              })}
            </div>
          ) : null}
        </div>
      )}

      {newChatOpen ? (
        <NewChatDialog
          composer={composer}
          onClose={() => setNewChatOpen(false)}
        />
      ) : null}
    </div>
  );
}

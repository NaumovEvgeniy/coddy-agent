import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useConfirm } from "../components/useConfirm";
import { useT } from "../i18n/I18nProvider";
import { CoddyWorkIndicator } from "../messages/CoddyWorkIndicator";
import { fetchDashboard } from "./api";
import { NewChatDialog } from "./NewChatDialog";
import { ProviderStrip } from "./ProviderStrip";
import { knownStatus, SessionCard } from "./SessionCard";
import type {
  DashboardAnswer,
  DashboardCreatedSession,
  DashboardSession,
  DashboardStatus,
  NewChatComposer,
} from "./types";

/** How often the board reads the server while the tab is visible. */
export const DASHBOARD_POLL_MS = 10_000;

/**
 * How long to wait before reading again when a chat the dialog just started
 * was not in the read taken as the server accepted it.
 */
export const DASHBOARD_CREATE_RETRY_MS = 500;

/**
 * The columns in the order the screen shows them: a running turn, background
 * work that outlives it, what waits for the person, what failed, what is done.
 * The server sorts inside each.
 */
const COLUMNS: readonly DashboardStatus[] = [
  "working",
  "background",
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
 * The session board: five columns of sessions, the provider strip over them
 * and the new-chat dialog. It reads `GET /coddy/dashboard` every ten seconds
 * while the tab is visible, and again as soon as a chat started from the
 * dialog is accepted. The provider limits are read only when their refresh
 * button is pressed.
 */
export default function DashboardView({
  onClose,
  onOpenSession,
  onOpenSettings,
  enabled,
  composer,
  createdSession,
  onRenameSession,
  onDeleteSession,
  onArchiveSession,
  onStopSession,
}: {
  onClose: () => void;
  onOpenSession: (id: string) => void;
  onOpenSettings: () => void;
  /** dashboard.enable of the server's configuration. */
  enabled: boolean;
  composer: NewChatComposer;
  /** Set when the dialog's send has been taken by the server. */
  createdSession?: DashboardCreatedSession | null;
  onRenameSession?: (id: string, title: string) => void;
  onDeleteSession?: (id: string) => void | Promise<void>;
  onArchiveSession?: (id: string) => void | Promise<void>;
  /** Ends that session's turn, the same way the composer's Stop does. */
  onStopSession?: (id: string) => void | Promise<void>;
}) {
  const { t, tp } = useT();
  const confirm = useConfirm();
  const [answer, setAnswer] = useState<DashboardAnswer | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [now, setNow] = useState(() => Date.now());
  const [newChatOpen, setNewChatOpen] = useState(false);
  const request = useRef<AbortController | null>(null);

  const patchSessions = useCallback(
    (change: (rows: DashboardSession[]) => DashboardSession[]) => {
      setAnswer((prev) => {
        if (!prev) return prev;
        return { ...prev, sessions: change(prev.sessions ?? []) };
      });
    },
    [],
  );

  const renameSession = useCallback(
    (id: string, title: string) => {
      patchSessions((rows) =>
        rows.map((row) => (row.id === id ? { ...row, title } : row)),
      );
      onRenameSession?.(id, title);
    },
    [onRenameSession, patchSessions],
  );

  const deleteSession = useCallback(
    async (id: string) => {
      const ok = await confirm({
        title: t("confirm.session.deleteChat.title"),
        message: t("confirm.session.deleteChat.message"),
        confirmLabel: t("common.delete"),
        variant: "danger",
        initialFocus: "confirm",
      });
      if (!ok) return;
      await onDeleteSession?.(id);
      patchSessions((rows) => rows.filter((row) => row.id !== id));
    },
    [confirm, onDeleteSession, patchSessions, t],
  );

  const archiveSession = useCallback(
    async (id: string) => {
      const ok = await confirm({
        title: t("confirm.session.archiveChat.title"),
        message: t("confirm.session.archiveChat.message"),
        confirmLabel: t("sessions.archive"),
        initialFocus: "confirm",
      });
      if (!ok) return;
      await onArchiveSession?.(id);
      patchSessions((rows) => rows.filter((row) => row.id !== id));
    },
    [confirm, onArchiveSession, patchSessions, t],
  );

  const stopRetry = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (stopRetry.current !== null) clearTimeout(stopRetry.current);
    },
    [],
  );

  const read = useCallback(async (): Promise<DashboardAnswer | undefined> => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    try {
      const next = await fetchDashboard(undefined, controller.signal);
      if (controller.signal.aborted) return undefined;
      setAnswer(next);
      setError("");
      setNow(Date.now());
      return next;
    } catch (e) {
      if (controller.signal.aborted) return undefined;
      setError(e instanceof Error ? e.message : String(e));
      return undefined;
    } finally {
      if (request.current === controller) request.current = null;
      if (!controller.signal.aborted) setLoading(false);
    }
  }, []);

  // A chat started from this screen: read it at once, and once more if that
  // answer did not have it yet. The ten-second poll is too slow to be the
  // first time the new card appears.
  useEffect(() => {
    if (!enabled || !createdSession) return undefined;
    const id = createdSession.id;
    let cancelled = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    void (async () => {
      const first = await read();
      if (cancelled || !first) return;
      if ((first.sessions ?? []).some((session) => session.id === id)) return;
      retry = setTimeout(() => {
        if (!cancelled) void read();
      }, DASHBOARD_CREATE_RETRY_MS);
    })();
    return () => {
      cancelled = true;
      if (retry !== undefined) clearTimeout(retry);
    };
  }, [enabled, createdSession, read]);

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

  const stopSession = useCallback(
    (id: string) => {
      void (async () => {
        await onStopSession?.(id);
        const next = await read();
        if (stopRetry.current !== null) clearTimeout(stopRetry.current);
        const still = (next?.sessions ?? []).some(
          (row) => row.id === id && row.turnActive,
        );
        if (!still) return;
        stopRetry.current = setTimeout(() => {
          stopRetry.current = null;
          void read();
        }, DASHBOARD_CREATE_RETRY_MS);
      })();
    },
    [onStopSession, read],
  );

  const byStatus = useMemo(() => {
    const groups: Record<DashboardStatus, DashboardSession[]> = {
      waiting: [],
      working: [],
      background: [],
      error: [],
      idle: [],
    };
    for (const session of answer?.sessions ?? []) {
      groups[knownStatus(session.status)].push(session);
    }
    return groups;
  }, [answer]);

  const activeCount = answer?.activeCount ?? 0;

  // The tab keeps the chat it was opened from unless this screen names it.
  // The count is the same phrase as the badge, so a background tab says
  // whether anything is still running. Loading and a switched-off board
  // have no count yet.
  useLayoutEffect(() => {
    document.title =
      enabled && answer
        ? `${t("dashboard.title")} · ${tp("dashboard.active", activeCount)}`
        : t("dashboard.title");
  }, [enabled, answer, activeCount, t, tp]);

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
                          onRename={renameSession}
                          onDelete={(id) => void deleteSession(id)}
                          onArchive={(id) => void archiveSession(id)}
                          {...(onStopSession ? { onStop: stopSession } : {})}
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

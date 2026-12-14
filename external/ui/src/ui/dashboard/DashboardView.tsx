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
import { useRailEscapeStep } from "../nav/railEscape";
import { ATTENTION_EVENT } from "../pwa/notifications";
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
  /** The cards picked for a batch action, by session id. */
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  /** The card a shift-click extends the range from. */
  const selectAnchor = useRef<string | null>(null);
  /** The board itself, where focus lands when a selection goes away. */
  const boardRef = useRef<HTMLDivElement | null>(null);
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

  // A notification means a session changed state while this tab was out of
  // sight, and coming back changes what the poll does: read at once instead of
  // waiting for the next ten-second tick.
  useEffect(() => {
    if (!enabled) return undefined;
    const onVisible = () => {
      if (!document.hidden) void read();
    };
    const onAttention = () => void read();
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener(ATTENTION_EVENT, onAttention);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener(ATTENTION_EVENT, onAttention);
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

  // --- The board's selection: a ctrl/cmd click toggles a card, a shift click
  // extends a range from the anchor, and the checkbox adds one card without a
  // modifier. Ranges follow the order the board draws, column after column.
  const boardOrder = useMemo(
    () => COLUMNS.flatMap((status) => byStatus[status].map((row) => row.id)),
    [byStatus],
  );
  const boardOrderRef = useRef(boardOrder);
  useLayoutEffect(() => {
    boardOrderRef.current = boardOrder;
  }, [boardOrder]);

  const clearSelection = useCallback(() => {
    selectAnchor.current = null;
    setSelectedIds((prev) => (prev.size ? new Set<string>() : prev));
    // The focused control is one of the cards or a button of the bar, and
    // both stop being what the reader is acting on (the bar goes away with
    // the selection): keep the focus on the board rather than on a card that
    // no longer reads as picked, or on nothing at all.
    const active = document.activeElement as HTMLElement | null;
    if (
      active &&
      (active.closest(".dashboard-selection") ||
        active.closest(".dashboard-card.is-selected"))
    ) {
      boardRef.current?.focus({ preventScroll: true });
    }
  }, []);

  const toggleSelected = useCallback((id: string) => {
    selectAnchor.current = id;
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  }, []);

  const extendSelection = useCallback((id: string) => {
    const order = boardOrderRef.current;
    const to = order.indexOf(id);
    if (to < 0) return;
    const anchor = selectAnchor.current;
    const from = anchor ? order.indexOf(anchor) : -1;
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (from < 0) {
        selectAnchor.current = id;
        next.add(id);
        return next;
      }
      const [lo, hi] = from <= to ? [from, to] : [to, from];
      for (let i = lo; i <= hi; i++) {
        const rowId = order[i];
        if (rowId) next.add(rowId);
      }
      return next;
    });
  }, []);

  // A card that left the board (archived, deleted, or read away) leaves the
  // selection too, so the bar never counts a chat that is no longer there.
  useEffect(() => {
    const present = new Set(boardOrder);
    if (selectAnchor.current && !present.has(selectAnchor.current)) {
      selectAnchor.current = null;
    }
    setSelectedIds((prev) => {
      if (prev.size === 0) return prev;
      let dropped = false;
      const next = new Set<string>();
      for (const id of prev) {
        if (present.has(id)) next.add(id);
        else dropped = true;
      }
      return dropped ? next : prev;
    });
  }, [boardOrder]);

  const selectedRows = useMemo(
    () => boardOrder.filter((id) => selectedIds.has(id)),
    [boardOrder, selectedIds],
  );

  const archiveSelected = useCallback(async () => {
    if (selectedRows.length === 0) return;
    const ok = await confirm({
      title: t("dashboard.selection.archive.title"),
      message: tp("dashboard.selection.archive.message", selectedRows.length),
      confirmLabel: t("sessions.archive"),
      initialFocus: "confirm",
    });
    if (!ok) return;
    const ids = new Set(selectedRows);
    for (const id of selectedRows) await onArchiveSession?.(id);
    patchSessions((rows) => rows.filter((row) => !ids.has(row.id)));
    clearSelection();
  }, [
    clearSelection,
    confirm,
    onArchiveSession,
    patchSessions,
    selectedRows,
    t,
    tp,
  ]);

  const deleteSelected = useCallback(async () => {
    if (selectedRows.length === 0) return;
    const ok = await confirm({
      title: t("dashboard.selection.delete.title"),
      message: tp("dashboard.selection.delete.message", selectedRows.length),
      confirmLabel: t("sessions.delete"),
      variant: "danger",
      initialFocus: "confirm",
    });
    if (!ok) return;
    const ids = new Set(selectedRows);
    for (const id of selectedRows) await onDeleteSession?.(id);
    patchSessions((rows) => rows.filter((row) => !ids.has(row.id)));
    clearSelection();
  }, [
    clearSelection,
    confirm,
    onDeleteSession,
    patchSessions,
    selectedRows,
    t,
    tp,
  ]);

  // Escape takes the selection first: the board stays, the next Escape closes
  // it. A dialog over it claims the key before this step is reached.
  useRailEscapeStep("dashboard", selectedIds.size > 0 ? clearSelection : null);

  const activeCount = answer?.activeCount ?? 0;
  /** Card counts of the columns, in the order the board shows them. */
  const columnCounts = COLUMNS.map((status) => byStatus[status].length);
  const columnCountsLabel = columnCounts.join("/");

  // The tab keeps the chat it was opened from unless this screen names it.
  // The counts say what is on the board at a glance, and follow every card
  // that moves between columns as the board is read again.
  useLayoutEffect(() => {
    document.title =
      enabled && answer ? columnCountsLabel : t("dashboard.title");
  }, [enabled, answer, columnCountsLabel, t]);

  return (
    <div
      className="dashboard-view"
      ref={boardRef}
      tabIndex={-1}
      data-testid="dashboard-view"
    >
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
                          selected={selectedIds.has(session.id)}
                          selecting={selectedIds.size > 0}
                          onSelectToggle={toggleSelected}
                          onSelectRange={extendSelection}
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

      {selectedIds.size > 0 ? (
        <div
          className="dashboard-selection"
          role="toolbar"
          aria-label={t("dashboard.selection.aria")}
          data-testid="dashboard-selection"
        >
          <span className="dashboard-selection-count" role="status">
            {tp("dashboard.selection.count", selectedIds.size)}
          </span>
          <div className="dashboard-selection-actions">
            <button
              type="button"
              className="dashboard-selection-btn"
              data-testid="dashboard-selection-archive"
              onClick={() => void archiveSelected()}
            >
              {t("sessions.archive")}
            </button>
            <button
              type="button"
              className="dashboard-selection-btn is-danger"
              data-testid="dashboard-selection-delete"
              onClick={() => void deleteSelected()}
            >
              {t("sessions.delete")}
            </button>
            <button
              type="button"
              className="dashboard-selection-btn"
              data-testid="dashboard-selection-cancel"
              onClick={clearSelection}
            >
              {t("dashboard.selection.cancel")}
            </button>
          </div>
        </div>
      ) : null}

      {newChatOpen ? (
        <NewChatDialog
          composer={composer}
          onClose={() => setNewChatOpen(false)}
        />
      ) : null}
    </div>
  );
}

import { useT } from "../i18n/I18nProvider";
import type { DashboardSession, DashboardStatus } from "./types";

/** A span of milliseconds in the reader's units: seconds, minutes, hours. */
export function formatDuration(ms: number, locale: string): string {
  const unit = (
    value: number,
    name: "second" | "minute" | "hour",
    digits = 0,
  ) =>
    new Intl.NumberFormat(locale, {
      style: "unit",
      unit: name,
      unitDisplay: "narrow",
      maximumFractionDigits: digits,
    }).format(value);
  const sec = Math.max(0, Math.round(ms / 1000));
  if (sec < 60) return unit(sec, "second");
  const min = Math.floor(sec / 60);
  if (min < 60) return unit(min, "minute");
  const hours = Math.floor(min / 60);
  const rest = min % 60;
  return rest
    ? `${unit(hours, "hour")} ${unit(rest, "minute")}`
    : unit(hours, "hour");
}

/** When a timestamp was, from now, as the reader's locale says it. */
export function formatAgo(iso: string, now: number, locale: string): string {
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return "";
  const rtf = new Intl.RelativeTimeFormat(locale, {
    numeric: "auto",
    style: "short",
  });
  const diff = Math.round((at - now) / 1000);
  const abs = Math.abs(diff);
  if (abs < 60) return rtf.format(diff, "second");
  if (abs < 3600) return rtf.format(Math.round(diff / 60), "minute");
  if (abs < 86400) return rtf.format(Math.round(diff / 3600), "hour");
  return rtf.format(Math.round(diff / 86400), "day");
}

const STATUSES: readonly DashboardStatus[] = [
  "waiting",
  "working",
  "error",
  "idle",
];

/** A row's status as this page knows it; an unknown one reads as idle. */
export function knownStatus(status: string): DashboardStatus {
  return (STATUSES as readonly string[]).includes(status)
    ? (status as DashboardStatus)
    : "idle";
}

function PinIcon() {
  return (
    <svg
      width="13"
      height="13"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d="M9 3h6l-1 6 3 3v2H7v-2l3-3z" />
      <path d="M12 14v7" />
    </svg>
  );
}

/** One session of a column: what it is doing, where, and what waits on it. */
export function SessionCard({
  session,
  now,
  onOpen,
}: {
  session: DashboardSession;
  now: number;
  onOpen: (id: string) => void;
}) {
  const { t, locale } = useT();
  const status = knownStatus(session.status);
  const name = session.title?.trim() || t("dashboard.card.noTitle");
  const where = session.repoRoot || session.cwd || "";
  const whereName = where
    ? where
        .replace(/[\\/]+$/, "")
        .split(/[\\/]/)
        .pop() || where
    : "";
  const updated = session.updatedAt
    ? formatAgo(session.updatedAt, now, locale)
    : "";
  const elapsed =
    session.turnActive && session.turnElapsedMs !== undefined
      ? formatDuration(session.turnElapsedMs, locale)
      : "";
  const background = session.backgroundRunning ?? 0;
  const todos = session.todoTotal ?? 0;
  const badges = [
    session.permissionPending ? t("dashboard.card.permission") : "",
    session.questionPending ? t("dashboard.card.question") : "",
    background > 0 ? t("dashboard.card.background", { count: background }) : "",
    todos > 0
      ? t("dashboard.card.todos", {
          done: session.todoDone ?? 0,
          total: todos,
        })
      : "",
    elapsed ? t("dashboard.card.elapsed", { time: elapsed }) : "",
  ].filter(Boolean);

  return (
    <article className={`dashboard-card${session.unread ? " is-unread" : ""}`}>
      <button
        type="button"
        className="dashboard-card-hit"
        onClick={() => onOpen(session.id)}
        aria-label={
          session.unread
            ? t("dashboard.card.openUnread", { title: name })
            : t("dashboard.card.open", { title: name })
        }
        data-testid="dashboard-card"
        data-status={status}
      >
        <span className="dashboard-card-head">
          {session.pinned ? (
            <span
              className="dashboard-card-pin"
              role="img"
              aria-label={t("dashboard.card.pinned")}
            >
              <PinIcon />
            </span>
          ) : null}
          {session.unread ? (
            <span
              className="dashboard-card-unread"
              data-testid="dashboard-unread"
            >
              <span className="sr-only">{t("dashboard.card.unread")}</span>
            </span>
          ) : null}
        </span>
        <span className="dashboard-card-title">{name}</span>
        <span className="dashboard-card-meta">
          {session.model ? (
            <span className="dashboard-card-model">{session.model}</span>
          ) : null}
          {whereName ? (
            <span className="dashboard-card-repo" title={where}>
              {whereName}
            </span>
          ) : null}
          {updated ? (
            <span className="dashboard-card-time">{updated}</span>
          ) : null}
        </span>
        {badges.length > 0 ? (
          <span className="dashboard-card-badges">
            {badges.map((label) => (
              <span className="dashboard-badge" key={label}>
                {label}
              </span>
            ))}
          </span>
        ) : null}
      </button>
    </article>
  );
}

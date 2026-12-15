import { Fragment, useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { useT } from "../i18n/I18nProvider";
import { useEscapeCloses } from "../components/useEscapeCloses";
import type { DashboardStatus } from "./types";

/**
 * The dashboard's guide, opened from the question mark beside its title: what
 * each column holds, what a card's menu does and how a batch of cards is
 * picked. It reads nothing from the server - the column order the board draws
 * is handed in, so the guide and the board cannot disagree about it.
 */
export function DashboardHelpDialog({
  columns,
  onClose,
}: {
  columns: readonly DashboardStatus[];
  onClose: () => void;
}) {
  const { t } = useT();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  // Claims Escape before the board's own step (a selection) hears it, and
  // gives the focus back to the question mark on close.
  useEscapeCloses(true, onClose);
  useLayoutEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    const dialog = dialogRef.current;
    if (dialog && !dialog.contains(document.activeElement)) {
      dialog.focus({ preventScroll: true });
    }
    return () => {
      if (opener && opener.isConnected) opener.focus();
    };
  }, []);

  return createPortal(
    <div
      className="dashboard-dialog-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="dashboard-dialog dashboard-help"
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={t("dashboard.help.title")}
        data-testid="dashboard-help-dialog"
        onKeyDown={(event) => {
          if (event.key !== "Tab" || event.defaultPrevented) return;
          const dialog = event.currentTarget;
          const stops = dialog.querySelectorAll<HTMLElement>(
            'button:not(:disabled), input:not(:disabled):not([tabindex="-1"]), textarea:not(:disabled), select:not(:disabled), [href], [tabindex]:not([tabindex="-1"])',
          );
          const first = stops[0];
          const last = stops[stops.length - 1];
          if (
            (event.shiftKey &&
              (event.target === first || event.target === dialog)) ||
            (!event.shiftKey && event.target === last)
          ) {
            event.preventDefault();
            (event.shiftKey ? last : first)?.focus();
          }
        }}
      >
        <div className="dashboard-dialog-head">
          <h2 className="dashboard-dialog-title">
            {t("dashboard.help.title")}
          </h2>
          <button
            type="button"
            className="sessions-close"
            aria-label={t("dashboard.help.close")}
            onClick={onClose}
            data-testid="dashboard-help-close"
          >
            ×
          </button>
        </div>
        <div className="dashboard-help-body">
          <p className="dashboard-help-intro">{t("dashboard.help.intro")}</p>

          <section className="dashboard-help-section">
            <h3>{t("dashboard.help.columns.title")}</h3>
            <dl className="dashboard-help-list">
              {columns.map((status) => (
                <Fragment key={status}>
                  <dt>
                    <span className={`dashboard-status is-${status}`}>
                      {t(`dashboard.column.${status}`)}
                    </span>
                  </dt>
                  <dd>{t(`dashboard.help.column.${status}`)}</dd>
                </Fragment>
              ))}
            </dl>
          </section>

          <section className="dashboard-help-section">
            <h3>{t("dashboard.help.menu.title")}</h3>
            <p className="dashboard-help-lead">
              {t("dashboard.help.menu.intro")}
            </p>
            <dl className="dashboard-help-list">
              <dt>{t("dashboard.card.stop")}</dt>
              <dd>{t("dashboard.help.menu.stop")}</dd>
              <dt>{t("sessions.rename")}</dt>
              <dd>{t("dashboard.help.menu.rename")}</dd>
              <dt>{t("sessions.archive")}</dt>
              <dd>{t("dashboard.help.menu.archive")}</dd>
              <dt>{t("sessions.delete")}</dt>
              <dd>{t("dashboard.help.menu.delete")}</dd>
            </dl>
          </section>

          <section className="dashboard-help-section">
            <h3>{t("dashboard.help.selection.title")}</h3>
            <p className="dashboard-help-lead">
              {t("dashboard.help.selection.intro")}
            </p>
            <ul className="dashboard-help-tips">
              <li>{t("dashboard.help.selection.toggle")}</li>
              <li>{t("dashboard.help.selection.range")}</li>
              <li>{t("dashboard.help.selection.escape")}</li>
              <li>{t("dashboard.help.selection.bar")}</li>
            </ul>
          </section>
        </div>
      </div>
    </div>,
    document.body,
  );
}

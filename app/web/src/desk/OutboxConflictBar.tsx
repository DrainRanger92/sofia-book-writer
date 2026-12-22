/**
 * Панель конфликта офлайн-очереди «Стола» (T-032).
 *
 * Появляется, когда автодосылка получила `409` (главу/лист успели изменить):
 * данные не перезаписываются молча, запись и введённый текст остаются в
 * очереди. Пользователь выбирает «Повторить» (явная попытка с актуальной
 * версией), «Скопировать текст» или «Убрать из очереди» — удаление только
 * после отдельного подтверждения «Убрать»/«Отмена».
 */
import { useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { OutboxActionOutcome } from "../offline/sync";
import { useDeskOffline, type DeskOffline, type DeskOutboxConflict } from "./offline";

export const OUTBOX_CONFLICT_RETRY_LABEL = "Повторить";
export const OUTBOX_CONFLICT_COPY_LABEL = "Скопировать текст";
export const OUTBOX_CONFLICT_REMOVE_LABEL = "Убрать из очереди";
export const OUTBOX_CONFLICT_REMOVE_CONFIRM_MESSAGE =
  "Убрать запись из очереди? Текст больше не отправится.";
export const OUTBOX_CONFLICT_REMOVE_CONFIRM_LABEL = "Убрать";
export const OUTBOX_CONFLICT_REMOVE_CANCEL_LABEL = "Отмена";
export const OUTBOX_CONFLICT_HINT =
  "Текст сохранён в очереди. Повторите отправку или скопируйте его.";

function ConflictPanel({
  conflict,
  offline,
}: {
  readonly conflict: DeskOutboxConflict;
  readonly offline: DeskOffline;
}): ReactNode {
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);

  const runAction = async (
    action: () => Promise<OutboxActionOutcome>,
  ): Promise<void> => {
    if (busy) {
      return;
    }
    setBusy(true);
    setActionError(null);
    try {
      const outcome = await action();
      if (!outcome.ok && outcome.code !== "not_found") {
        setActionError(outcome.message);
      }
    } catch {
      setActionError("Не удалось выполнить действие. Попробуйте ещё раз.");
    } finally {
      setBusy(false);
    }
  };

  const remove = async (): Promise<void> => {
    if (busy) {
      return;
    }
    setBusy(true);
    setActionError(null);
    try {
      const removed = await offline.removeConflict(conflict.id);
      if (!removed) {
        setActionError("Не удалось убрать запись. Попробуйте ещё раз.");
      }
    } finally {
      setBusy(false);
      setConfirmRemove(false);
    }
  };

  return (
    <div
      className="confirm-bar desk-outbox-conflict"
      role="alert"
      aria-label="Запись не отправлена"
      data-conflict-kind={conflict.kind}
    >
      <p className="confirm-bar__text">{conflict.message}</p>
      <p className="desk-outbox-conflict__hint">{OUTBOX_CONFLICT_HINT}</p>
      {actionError !== null ? (
        <p className="desk-outbox-conflict__error" role="status">
          {actionError}
        </p>
      ) : null}
      {confirmRemove ? (
        <>
          <p className="desk-outbox-conflict__hint">
            {OUTBOX_CONFLICT_REMOVE_CONFIRM_MESSAGE}
          </p>
          <div className="confirm-bar__actions">
            <button
              type="button"
              className="desk-button desk-button--ghost confirm-bar__button"
              disabled={busy}
              onClick={() => {
                setConfirmRemove(false);
              }}
            >
              {OUTBOX_CONFLICT_REMOVE_CANCEL_LABEL}
            </button>
            <button
              type="button"
              className="desk-button desk-button--danger confirm-bar__button"
              disabled={busy}
              aria-busy={busy ? "true" : undefined}
              onClick={() => {
                void remove();
              }}
            >
              {OUTBOX_CONFLICT_REMOVE_CONFIRM_LABEL}
            </button>
          </div>
        </>
      ) : (
        <div className="confirm-bar__actions desk-outbox-conflict__actions">
          <button
            type="button"
            className="desk-button desk-button--ghost confirm-bar__button"
            disabled={busy}
            onClick={() => {
              setConfirmRemove(true);
            }}
          >
            {OUTBOX_CONFLICT_REMOVE_LABEL}
          </button>
          <button
            type="button"
            className="desk-button desk-button--ghost confirm-bar__button"
            disabled={busy}
            onClick={() => {
              void runAction(() => offline.copyConflictText(conflict.id));
            }}
          >
            {OUTBOX_CONFLICT_COPY_LABEL}
          </button>
          <button
            type="button"
            className="desk-button desk-button--sheet confirm-bar__button"
            disabled={busy}
            aria-busy={busy ? "true" : undefined}
            onClick={() => {
              void runAction(() => offline.retryConflict(conflict.id));
            }}
          >
            {OUTBOX_CONFLICT_RETRY_LABEL}
          </button>
        </div>
      )}
    </div>
  );
}

export function DeskOutboxConflictBar(): ReactNode {
  const offline = useDeskOffline();
  const conflict = offline?.conflicts[0] ?? null;
  if (offline === null || conflict === null) {
    return null;
  }
  const panel = (
    <ConflictPanel key={conflict.id} conflict={conflict} offline={offline} />
  );
  if (typeof document === "undefined") {
    return panel;
  }
  return createPortal(panel, document.body);
}

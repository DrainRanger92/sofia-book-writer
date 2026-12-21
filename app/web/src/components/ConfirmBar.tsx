import type { ReactNode } from "react";

export type ConfirmBarTone = "default" | "danger";

export interface ConfirmBarProps {
  /** Текст подтверждения, например «Удалить «Глава 1»?». */
  readonly message: string;
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
  readonly confirmLabel?: string | undefined;
  readonly cancelLabel?: string | undefined;
  /** `danger` окрашивает подтверждающую кнопку и рамку как удаление. */
  readonly tone?: ConfirmBarTone | undefined;
  /** Идёт запрос: обе кнопки блокируются, подтверждение помечается `aria-busy`. */
  readonly pending?: boolean | undefined;
  readonly className?: string | undefined;
}

/**
 * Нижняя панель подтверждения «Стола»: текст и две кнопки (отмена/подтверждение),
 * danger-вариант для удаления, зоны ≥44×44 px, safe-area и видимый фокус.
 * Бизнес-логики нет: решение и блокировку передаёт экран.
 */
export function ConfirmBar({
  message,
  onConfirm,
  onCancel,
  confirmLabel = "Да",
  cancelLabel = "Отмена",
  tone = "default",
  pending = false,
  className,
}: ConfirmBarProps): ReactNode {
  const classes = [
    "confirm-bar",
    tone === "danger" ? "confirm-bar--danger" : "",
    className ?? "",
  ]
    .filter((value) => value !== "")
    .join(" ");
  const confirmClasses = [
    "desk-button",
    "confirm-bar__button",
    tone === "danger" ? "desk-button--danger" : "",
  ]
    .filter((value) => value !== "")
    .join(" ");
  return (
    <div className={classes} role="group" aria-label={message}>
      <p className="confirm-bar__text">{message}</p>
      <div className="confirm-bar__actions">
        <button
          type="button"
          className="desk-button desk-button--ghost confirm-bar__button"
          onClick={onCancel}
          disabled={pending}
        >
          {cancelLabel}
        </button>
        <button
          type="button"
          className={confirmClasses}
          onClick={onConfirm}
          disabled={pending}
          aria-busy={pending ? "true" : undefined}
        >
          {confirmLabel}
        </button>
      </div>
    </div>
  );
}

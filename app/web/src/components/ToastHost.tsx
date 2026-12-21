import { useCallback, useEffect, useRef, type ReactNode } from "react";

/** Длительности тостов «Стола» §6.12: обычный, служебный и с действием. */
export const TOAST_DURATION_MS = 2200;
export const TOAST_SERVICE_DURATION_MS = 3200;
export const TOAST_ACTION_DURATION_MS = 6500;

export type ToastHostTone = "info" | "service" | "error";

export interface ToastMessage {
  /** Идентификатор сообщения: смена id перезапускает таймер. */
  readonly id: string;
  readonly text: string;
  /** `error` озвучивается как `alert`, остальные — как `status`. */
  readonly tone?: ToastHostTone | undefined;
  /** Подпись действия; по умолчанию «Отменить», если задан `onAction`. */
  readonly actionLabel?: string | undefined;
  readonly onAction?: (() => void) | undefined;
  /** Явная длительность; по умолчанию 2,2 / 3,2 / 6,5 с по типу тоста. */
  readonly durationMs?: number | undefined;
}

export interface ToastHostProps {
  /** Текущий тост; `null`/`undefined` — слот пуст. */
  readonly toast?: ToastMessage | null | undefined;
  /** Вызывается после таймера, нажатия действия или закрытия тоста. */
  readonly onDismiss?: ((id: string) => void) | undefined;
  readonly className?: string | undefined;
}

/** Длительность показа тоста по его типу и наличию действия. */
export function resolveToastDuration(toast: ToastMessage): number {
  if (toast.durationMs !== undefined) {
    return toast.durationMs;
  }
  if (toast.onAction !== undefined || toast.actionLabel !== undefined) {
    return TOAST_ACTION_DURATION_MS;
  }
  if (toast.tone === "service") {
    return TOAST_SERVICE_DURATION_MS;
  }
  return TOAST_DURATION_MS;
}

/**
 * Слот тостов «Стола»: тёмная пилюля над нижними кнопками с таймером
 * 2,2 с / 3,2 с (служебный) / 6,5 с (с действием), подчёркнутой кнопкой
 * «Отменить», `role="alert"`/`status`, очисткой таймеров при смене тоста,
 * нажатии действия и размонтировании. API и бизнес-логики нет.
 */
export function ToastHost({
  toast,
  onDismiss,
  className,
}: ToastHostProps): ReactNode {
  const timerRef = useRef<number | null>(null);
  const onDismissRef = useRef(onDismiss);

  useEffect(() => {
    onDismissRef.current = onDismiss;
  }, [onDismiss]);

  const clearTimer = useCallback((): void => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const toastId = toast?.id ?? null;
  const duration = toast ? resolveToastDuration(toast) : null;

  useEffect(() => {
    clearTimer();
    if (toastId === null || duration === null) {
      return;
    }
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      onDismissRef.current?.(toastId);
    }, duration);
    return clearTimer;
  }, [toastId, duration, clearTimer]);

  if (!toast) {
    return null;
  }

  const classes = ["toast-host", className ?? ""]
    .filter((value) => value !== "")
    .join(" ");
  const tone = toast.tone ?? "info";
  const hasAction =
    toast.onAction !== undefined || toast.actionLabel !== undefined;
  const actionLabel = toast.actionLabel ?? "Отменить";

  const handleAction = (): void => {
    clearTimer();
    toast.onAction?.();
    onDismissRef.current?.(toast.id);
  };

  return (
    <div className={classes}>
      <div
        className="desk-toast toast-host__toast"
        role={tone === "error" ? "alert" : "status"}
        aria-live={tone === "error" ? "assertive" : "polite"}
      >
        <span className="desk-toast__text">{toast.text}</span>
        {hasAction ? (
          <button
            type="button"
            className="desk-toast__action"
            onClick={handleAction}
          >
            {actionLabel}
          </button>
        ) : null}
      </div>
    </div>
  );
}

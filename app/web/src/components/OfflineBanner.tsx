import type { ReactNode } from "react";

/** Дословный текст офлайн-плашки из макета «Стол» (§6.13). */
export const OFFLINE_BANNER_TEXT =
  "Нет сети · всё сохраняется локально и отправится позже";

export interface OfflineBannerProps {
  /** Плашка показывается, пока нет сети; по умолчанию видима. */
  readonly visible?: boolean | undefined;
  readonly className?: string | undefined;
}

/**
 * Офлайн-плашка «Стола» под системной строкой статуса: точный текст макета,
 * `role="status"`, safe-area и токены «Рукописи». Состояние сети передаёт экран.
 */
export function OfflineBanner({
  visible = true,
  className,
}: OfflineBannerProps): ReactNode {
  if (!visible) {
    return null;
  }
  const classes = ["offline-banner", className ?? ""]
    .filter((value) => value !== "")
    .join(" ");
  return (
    <div className={classes} role="status" aria-live="polite">
      {OFFLINE_BANNER_TEXT}
    </div>
  );
}

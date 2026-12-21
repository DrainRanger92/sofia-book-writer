import type { ReactNode } from "react";
import { useLampMode } from "../theme/context";
import { Icon } from "./Icon";

export interface LampToggleProps {
  className?: string | undefined;
}

/**
 * Переключатель «Лампа» (T-009, T-004 спеки 010): ручной режим
 * Evening Lamp / Daylight.
 *
 * Кнопка показывает иконку лампы и видимую подпись «Лампа», сообщает
 * состояние через `aria-pressed` (истина в `evening`), меняет режим только
 * через `useLampMode` (локальный `data-lamp` + `sessionStorage`) и не делает
 * сетевых запросов. В вечере «Свеча» включён класс макета `lamp-toggle-on`
 * (пламя заливается `--accent`), в дневной «Бумаге» по умолчанию — обычное
 * состояние `theme-desk-btn`; иконка использует `theme-desk-icon`.
 */
export function LampToggle({ className }: LampToggleProps): ReactNode {
  const { mode, toggle } = useLampMode();
  const isEvening = mode === "evening";
  const classes = [
    "lamp-toggle",
    isEvening ? "lamp-toggle-on" : "theme-desk-btn",
    className ?? "",
  ]
    .filter((value) => value !== "")
    .join(" ");
  return (
    <button
      type="button"
      className={classes}
      aria-label="Переключить свет лампы"
      aria-pressed={isEvening}
      onClick={toggle}
    >
      <Icon name="lamp" className="lamp-toggle__icon theme-desk-icon" />
      <span className="lamp-toggle__label">Лампа</span>
    </button>
  );
}

import type { ReactNode } from "react";

export interface WaveformProps {
  /** Количество декоративных полос (1…16), по умолчанию 14 из макета «Рукопись». */
  bars?: number | undefined;
  /** Идёт запись: полосы пульсируют (кроме паузы и reduced-motion). */
  active?: boolean | undefined;
  /** Пауза записи: полосы замирают на текущем кадре (`animation-play-state: paused`). */
  paused?: boolean | undefined;
  className?: string | undefined;
}

/**
 * Декоративная волна записи «Рукописи»: 14 полос по умолчанию, только
 * CSS-анимация `wave` из токена `--motion-wave`; на паузе полосы стоят
 * (`animation-play-state: paused`), при `prefers-reduced-motion: reduce`
 * статичны и видимы (CSS-правило в `components.css`). Скрыта от скринридеров.
 */
export function Waveform({
  bars = 14,
  active = true,
  paused = false,
  className,
}: WaveformProps): ReactNode {
  const count = Math.max(1, Math.min(16, Math.floor(bars)));
  const classes = [
    "waveform",
    "desk-wave",
    active ? "wave-recording desk-wave--recording" : "waveform--static",
    paused ? "waveform--paused desk-wave--paused" : "",
    className ?? "",
  ]
    .filter((value) => value !== "")
    .join(" ");
  return (
    <div
      className={classes}
      aria-hidden="true"
      data-paused={paused ? "true" : undefined}
    >
      {Array.from({ length: count }, (_, index) => (
        <span
          key={index}
          className="waveform__bar desk-wave__bar wave-bar"
        />
      ))}
    </div>
  );
}

import type { ReactNode, RefObject } from "react";
import { Icon } from "./Icon";
import { LampToggle } from "./LampToggle";

export interface TmaHeaderProps {
  /** Название активной книги из сессии; пусто/ошибка → фолбэк «София». */
  bookTitle?: string | null | undefined;
  menuOpen: boolean;
  onOpenMenu: () => void;
  menuButtonRef?: RefObject<HTMLButtonElement | null> | undefined;
}

export const TMA_FALLBACK_TITLE = "София";

/**
 * Глобальная шапка TMA (T-009, T-004 спеки 010): круглая кнопка меню
 * блокнота, название активной книги (Lora headline-md, обрезка длинного
 * текста, фолбэк «София») и переключатель «Лампа» справа. Разметка и классы
 * повторяют макет `code.html`; лишних подписей и элементов нет.
 *
 * Презентационная: данные и открытие меню приходят пропсами из `AppLayout`.
 */
export function TmaHeader({
  bookTitle,
  menuOpen,
  onOpenMenu,
  menuButtonRef,
}: TmaHeaderProps): ReactNode {
  const title =
    typeof bookTitle === "string" && bookTitle.trim() !== ""
      ? bookTitle.trim()
      : TMA_FALLBACK_TITLE;
  return (
    <header className="tma-header theme-header">
      <div className="tma-header__lead">
        <button
          ref={menuButtonRef}
          type="button"
          className="tma-header__menu theme-desk-btn"
          aria-label="Открыть меню блокнота"
          aria-haspopup="dialog"
          aria-expanded={menuOpen}
          aria-controls="binding-drawer"
          onClick={onOpenMenu}
        >
          <Icon name="menu" className="tma-header__menu-icon theme-desk-ink" />
        </button>
        <p className="tma-header__book theme-desk-ink" title={title}>
          {title}
        </p>
      </div>
      <LampToggle />
    </header>
  );
}

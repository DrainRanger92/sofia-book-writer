/**
 * Нижняя шторка «Стола» на стилях «Рукописи» (specs/012-sofia-desk-fixes
 * plan.md §2.4, design-system.md §5, §6.9).
 *
 * Замена legacy `components/BottomSheet` (`.sheet__panel`, `.theme-menu`,
 * кремовый `--menu-bg`) для живых шторок «Стола»: «Название и действия»,
 * «Перенести главу в книгу», «Новая книга»/«Добавить главу». Разметка и
 * стили — `.desk-overlay`/`.desk-overlay__panel`/`.desk-overlay__header`/
 * `.desk-overlay__title`/`.desk-overlay__content` на токенах «Рукописи»:
 * поверхность `--surface`, текст `--ink`, границы `--line`, подложка
 * `--scrim`, верхние радиусы `--radius-sheet` и заголовок
 * `--font-size-sheet-title`.
 *
 * Поведение прежнее: `role="dialog"`, `aria-modal="true"`,
 * `aria-labelledby`, ловушка фокуса, начальный фокус (в т. ч.
 * `initialFocusRef`), возврат фокуса, закрытие Escape/фоном/кнопкой,
 * блокировка прокрутки фона и прокрутка содержимого. Компонент
 * презентационный: открытое состояние и действие закрытия задаёт экран.
 */
import { useEffect, useId, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Icon } from "../components/Icon";

export interface DeskSheetProps {
  readonly open: boolean;
  readonly title: string;
  readonly onClose: () => void;
  readonly children: ReactNode;
  readonly titleId?: string | undefined;
  readonly closeLabel?: string | undefined;
  readonly className?: string | undefined;
  /** Поле/кнопка, на которое перевести фокус при открытии (например, поле формы). */
  readonly initialFocusRef?:
    | { readonly current: HTMLElement | null }
    | undefined;
}

const FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  '[tabindex]:not([tabindex="-1"])',
].join(", ");

function focusableWithin(container: HTMLElement): HTMLElement[] {
  return Array.from(
    container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
  ).filter(
    (element) =>
      element.closest("[hidden]") === null &&
      element.closest('[aria-hidden="true"]') === null,
  );
}

export function DeskSheet({
  open,
  title,
  onClose,
  children,
  titleId,
  closeLabel = "Закрыть",
  className,
  initialFocusRef,
}: DeskSheetProps): ReactNode {
  const generatedId = useId();
  const headingId = titleId ?? `${generatedId}-title`;
  const panelRef = useRef<HTMLDivElement | null>(null);
  const onCloseRef = useRef(onClose);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    if (!open) {
      return;
    }
    const previousFocus =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    const panel = panelRef.current;
    if (panel) {
      const preferred = initialFocusRef?.current;
      const initial =
        preferred && panel.contains(preferred)
          ? preferred
          : (focusableWithin(panel)[0] ?? panel);
      initial.focus();
    }

    const handleKeyDown = (event: globalThis.KeyboardEvent): void => {
      if (event.key === "Escape") {
        event.preventDefault();
        onCloseRef.current();
        return;
      }
      if (event.key !== "Tab") {
        return;
      }
      const currentPanel = panelRef.current;
      if (!currentPanel) {
        return;
      }
      const focusable = focusableWithin(currentPanel);
      if (focusable.length === 0) {
        event.preventDefault();
        currentPanel.focus();
        return;
      }
      const first = focusable[0]!;
      const last = focusable[focusable.length - 1]!;
      const active = document.activeElement;
      const insidePanel =
        active instanceof Node && currentPanel.contains(active);
      if (event.shiftKey) {
        if (
          active === first ||
          active === currentPanel ||
          !insidePanel
        ) {
          event.preventDefault();
          last.focus();
        }
      } else if (active === last || !insidePanel) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      document.body.style.overflow = previousOverflow;
      if (previousFocus && previousFocus.isConnected) {
        previousFocus.focus();
      }
    };
  }, [open]);

  if (!open) {
    return null;
  }

  const classes = ["desk-overlay", className ?? ""]
    .filter((item) => item !== "")
    .join(" ");

  return createPortal(
    <div className={classes}>
      <div
        className="desk-overlay__backdrop"
        aria-hidden="true"
        onClick={() => {
          onCloseRef.current();
        }}
      />
      <div
        ref={panelRef}
        className="desk-overlay__panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby={headingId}
        tabIndex={-1}
      >
        <div className="desk-overlay__header">
          <h2 className="desk-overlay__title" id={headingId}>
            {title}
          </h2>
          <button
            type="button"
            className="desk-overlay__close"
            onClick={() => {
              onCloseRef.current();
            }}
            aria-label={closeLabel}
          >
            <Icon name="close" />
          </button>
        </div>
        <div className="desk-overlay__content">{children}</div>
      </div>
    </div>,
    document.body,
  );
}

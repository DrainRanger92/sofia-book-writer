import { useEffect, useRef, type ReactNode, type RefObject } from "react";
import { BottomSheet } from "./BottomSheet";

export type ActionSheetTone = "default" | "danger";

export interface ActionSheetItem {
  readonly id: string;
  readonly label: string;
  readonly onSelect: () => void;
  readonly tone?: ActionSheetTone | undefined;
  readonly disabled?: boolean | undefined;
  /** Пункт выполняет запрос: блокируется и объявляется `aria-busy="true"`. */
  readonly pending?: boolean | undefined;
}

export interface ActionSheetProps {
  readonly open: boolean;
  /** Заголовок шторки — реальная подпись (название книги/главы) или текст экрана. */
  readonly title: string;
  readonly items: readonly ActionSheetItem[];
  readonly onClose: () => void;
  /** Шторка в ожидании запроса: все пункты блокируются. */
  readonly pending?: boolean | undefined;
  /** Триггер, на который вернуть фокус после закрытия. */
  readonly returnFocusRef?: RefObject<HTMLElement | null> | undefined;
  /** Доступный фолбэк, если триггер удалён во время открытой шторки. */
  readonly fallbackFocusRef?: RefObject<HTMLElement | null> | undefined;
  readonly closeLabel?: string | undefined;
  readonly className?: string | undefined;
}

const FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  '[tabindex]:not([tabindex="-1"])',
].join(", ");

function firstAvailableFocus(): HTMLElement | null {
  if (typeof document === "undefined") {
    return null;
  }
  const root =
    document.querySelector<HTMLElement>("main, [role='main']") ??
    document.body;
  const candidate = Array.from(
    root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
  ).find((element) => element.closest("[hidden]") === null);
  if (candidate) {
    return candidate;
  }
  const heading = root.querySelector<HTMLElement>(
    "h1, h2, h3, [role='heading']",
  );
  if (heading) {
    if (!heading.hasAttribute("tabindex")) {
      heading.setAttribute("tabindex", "-1");
    }
    return heading;
  }
  return null;
}

function restoreFocus(
  trigger: HTMLElement | null,
  fallbackRef: RefObject<HTMLElement | null> | undefined,
): void {
  if (trigger && trigger.isConnected) {
    trigger.focus();
    return;
  }
  const explicitFallback = fallbackRef?.current;
  if (explicitFallback && explicitFallback.isConnected) {
    explicitFallback.focus();
    return;
  }
  firstAvailableFocus()?.focus();
}

/**
 * Нижняя шторка действий поверх `BottomSheet` (`theme-menu`): пункты во всю
 * ширину с зонами ≥44×44 px, `disabled`/`pending`-состояния, danger-тон,
 * заголовок из переданной подписи, закрытие фоном/Escape/кнопкой, фокус-ловушка
 * и возврат фокуса на триггер (или доступный фолбэк, если триггер удалён).
 *
 * Компонент презентационный: выбор пункта вызывает `onSelect`, а закрытие —
 * решение контейнера через `onClose`.
 */
export function ActionSheet({
  open,
  title,
  items,
  onClose,
  pending = false,
  returnFocusRef,
  fallbackFocusRef,
  closeLabel,
  className,
}: ActionSheetProps): ReactNode {
  const stateRef = useRef<{
    wasOpen: boolean;
    trigger: HTMLElement | null;
    restore: boolean;
  }>({ wasOpen: false, trigger: null, restore: false });

  if (open && !stateRef.current.wasOpen) {
    const active =
      typeof document !== "undefined" &&
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    stateRef.current.trigger = returnFocusRef?.current ?? active;
    stateRef.current.restore = true;
  }
  stateRef.current.wasOpen = open;

  useEffect(() => {
    if (open || !stateRef.current.restore) {
      return;
    }
    stateRef.current.restore = false;
    restoreFocus(stateRef.current.trigger, fallbackFocusRef);
  }, [open, fallbackFocusRef]);

  useEffect(
    () => () => {
      if (!stateRef.current.restore) {
        return;
      }
      stateRef.current.restore = false;
      restoreFocus(stateRef.current.trigger, fallbackFocusRef);
    },
    [fallbackFocusRef],
  );

  const sheetClassName = ["action-sheet", className ?? ""]
    .filter((value) => value !== "")
    .join(" ");

  return (
    <BottomSheet
      open={open}
      title={title}
      onClose={onClose}
      className={sheetClassName}
      closeLabel={closeLabel}
    >
      <ul
        className="action-sheet__list"
        aria-busy={pending ? "true" : undefined}
      >
        {items.map((item) => {
          const itemPending = item.pending === true;
          const itemBusy = pending || itemPending;
          const blocked = itemBusy || item.disabled === true;
          const itemClasses = [
            "action-sheet__item",
            item.tone === "danger" ? "action-sheet__item--danger" : "",
            itemPending ? "action-sheet__item--pending" : "",
          ]
            .filter((value) => value !== "")
            .join(" ");
          return (
            <li key={item.id} className="action-sheet__list-item">
              <button
                type="button"
                className={itemClasses}
                disabled={blocked}
                aria-busy={itemBusy ? "true" : undefined}
                onClick={() => {
                  if (blocked) {
                    return;
                  }
                  item.onSelect();
                }}
              >
                {item.label}
              </button>
            </li>
          );
        })}
      </ul>
    </BottomSheet>
  );
}

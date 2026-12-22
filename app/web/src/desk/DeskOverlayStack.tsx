import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { Icon } from "../components/Icon";
import { useTelegram } from "../telegram/context";
import { FOCUSABLE_SELECTOR, focusAvailableFallback } from "./focusFallback";

/**
 * Стек оверлеев «Стола» (specs/011-sofia-desk/plan.md §2.3, T-017).
 *
 * - хранит стек открытых слоёв и отдаёт верхний (`top`);
 * - поддерживает открытие, закрытие верхнего, замену и закрытие всех слоёв;
 * - синхронизируется с историей браузера (`pushState`/`replaceState`/
 *   `popstate`) и Telegram BackButton: BackButton, Escape, фон, «✕» и «‹»
 *   закрывают только верхний оверлей, а при пустом стеке BackButton старых
 *   экранов не перехватывается;
 * - держит фокус-ловушку внутри верхнего диалога, скрывает фоновый контент от
 *   скринридеров (`aria-hidden`) и возвращает фокус на триггер или доступный
 *   fallback (например, если триггер исчез);
 * - `role="dialog"`, `aria-modal="true"`, `aria-labelledby` — как у `Sheet` и
 *   `BottomSheet`, поверхность и движение — на токенах «Рукописи».
 */
export type DeskOverlayCloseKind = "close" | "back" | "both";

export interface DeskOverlayOpenOptions {
  /** Заголовок диалога; по умолчанию — `id`. */
  readonly title?: string | undefined;
  /** Чем закрывается слой: «✕» справа, «‹» слева или оба. */
  readonly closeKind?: DeskOverlayCloseKind | undefined;
  /** Куда вернуть фокус после закрытия; по умолчанию — активный элемент. */
  readonly returnFocus?: HTMLElement | null | undefined;
  /** Доступный fallback, если триггер исчез из DOM. */
  readonly fallbackFocus?: HTMLElement | null | undefined;
  readonly className?: string | undefined;
  /**
   * Вызывается вместо `history.back()` при закрытии слоя. Нужен слоям,
   * открытым маршрутом: закрытие возвращает URL к родительскому состоянию.
   */
  readonly onClose?: (() => void) | undefined;
}

export interface DeskOverlayEntry {
  readonly id: string;
  readonly title: string;
  readonly closeKind: DeskOverlayCloseKind;
  /** Глубина слоя, 1 — первый оверлей. */
  readonly depth: number;
  readonly className?: string | undefined;
}

/**
 * Слой, заданный маршрутом (deep link). `syncRouteStack` кладёт его в стек
 * без новой записи истории: текущая запись истории уже представляет URL.
 */
export interface DeskRouteOverlay {
  readonly id: string;
  readonly title: string;
  readonly closeKind: DeskOverlayCloseKind;
  readonly className?: string | undefined;
  readonly onClose?: (() => void) | undefined;
}

export interface DeskOverlays {
  readonly stack: readonly DeskOverlayEntry[];
  readonly top: DeskOverlayEntry | null;
  open(id: string, options?: DeskOverlayOpenOptions): void;
  replace(id: string, options?: DeskOverlayOpenOptions): void;
  closeTop(): void;
  closeAll(): void;
  isOpen(id: string): boolean;
  /**
   * Проверка перед закрытием слоя (например, несохранённая правка листа):
   * `false` отменяет закрытие, чтобы оверлей показал панель подтверждения.
   * `null` снимает проверку.
   */
  setBeforeClose(id: string, guard: (() => boolean) | null): void;
  /**
   * Дополнительная кнопка в шапке слоя (например, удаление листа). `null`
   * убирает её. Элемент рисует стек в своём `.desk-overlay__header`.
   */
  setHeaderAction(id: string, action: ReactNode | null): void;
  /**
   * Синхронизирует стек со слоями, заданными текущим маршрутом, не добавляя
   * записей в историю. Маркер глубины в `history.state` выставляется равным
   * числу слоёв, чтобы `popstate`/BackButton закрывал ровно верхний слой.
   */
  syncRouteStack(layers: readonly DeskRouteOverlay[]): void;
  /** Обновляет заголовок слоя после загрузки названия сущности. */
  setTitle(id: string, title: string): void;
}

export type DeskOverlayRenderer = (entry: DeskOverlayEntry) => ReactNode;

export interface DeskOverlayStackProps {
  children: ReactNode;
  renderOverlay?: DeskOverlayRenderer | undefined;
  className?: string | undefined;
}

interface InternalEntry extends DeskOverlayEntry {
  readonly trigger: HTMLElement | null;
  readonly fallback: HTMLElement | null;
  readonly route?: boolean | undefined;
  readonly onClose?: (() => void) | undefined;
}

interface FocusIntent {
  readonly kind: "initial" | "restore";
  readonly entry?: InternalEntry | undefined;
}

/**
 * Маркер глубины слоя в `history.state`. Не заменяет поля роутера/приложения:
 * существующий объект состояния копируется, а при возврате читается только
 * наш числовой маркер.
 */
export const DESK_OVERLAY_HISTORY_KEY = "sofiaDeskOverlayDepth" as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function readHistoryDepth(state: unknown): number {
  if (!isRecord(state)) {
    return 0;
  }
  const marker = state[DESK_OVERLAY_HISTORY_KEY];
  return typeof marker === "number" && Number.isFinite(marker)
    ? Math.max(0, Math.trunc(marker))
    : 0;
}

function withHistoryDepth(state: unknown, depth: number): Record<string, unknown> {
  const base = isRecord(state) ? { ...state } : {};
  base[DESK_OVERLAY_HISTORY_KEY] = depth;
  return base;
}

function focusableWithin(container: HTMLElement): HTMLElement[] {
  return Array.from(
    container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
  ).filter(
    (element) =>
      element.closest("[hidden]") === null &&
      element.closest('[aria-hidden="true"]') === null,
  );
}

function focusInitial(panel: HTMLElement): void {
  const preferred = panel.querySelector<HTMLElement>("[data-autofocus]");
  const target =
    preferred !== null &&
    preferred.closest("[hidden]") === null &&
    preferred.closest('[aria-hidden="true"]') === null &&
    !preferred.hasAttribute("disabled")
      ? preferred
      : (focusableWithin(panel)[0] ?? panel);
  target.focus();
}

function isVisibleFocusable(element: HTMLElement | null): element is HTMLElement {
  return (
    element !== null &&
    element.isConnected &&
    element.closest("[hidden]") === null &&
    element.closest('[aria-hidden="true"]') === null
  );
}

function restoreFocus(entry: InternalEntry, currentPanel: HTMLElement | null): void {
  if (isVisibleFocusable(entry.trigger)) {
    entry.trigger.focus();
    return;
  }
  if (isVisibleFocusable(entry.fallback)) {
    entry.fallback.focus();
    return;
  }
  if (currentPanel) {
    const target = focusableWithin(currentPanel)[0] ?? currentPanel;
    target.focus();
    return;
  }
  focusAvailableFallback();
}

const DeskOverlayContext = createContext<DeskOverlays | null>(null);

export function useDeskOverlays(): DeskOverlays {
  const value = useContext(DeskOverlayContext);
  if (!value) {
    throw new Error("useDeskOverlays используется вне DeskOverlayStack");
  }
  return value;
}

/** Псевдоним для кода зон «Стола», которым важна семантика стека. */
export const useDeskOverlayStack = useDeskOverlays;

export function DeskOverlayStack({
  children,
  renderOverlay,
  className,
}: DeskOverlayStackProps): ReactNode {
  const telegram = useTelegram();
  const headingBaseId = useId();
  const [stack, setStack] = useState<InternalEntry[]>([]);
  const stackRef = useRef<InternalEntry[]>([]);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const focusIntentRef = useRef<FocusIntent | null>(null);
  const closeTopRef = useRef<() => void>(() => undefined);
  const renderOverlayRef = useRef(renderOverlay);
  const beforeCloseRef = useRef(new Map<string, () => boolean>());
  const [headerActions, setHeaderActionsState] = useState<
    Readonly<Record<string, ReactNode>>
  >({});

  useEffect(() => {
    renderOverlayRef.current = renderOverlay;
  }, [renderOverlay]);

  const applyStack = useCallback((next: InternalEntry[]): void => {
    stackRef.current = next;
    const nextIds = new Set(next.map((entry) => entry.id));
    for (const id of [...beforeCloseRef.current.keys()]) {
      if (!nextIds.has(id)) {
        beforeCloseRef.current.delete(id);
      }
    }
    setStack(next);
  }, []);

  const open = useCallback(
    (id: string, options?: DeskOverlayOpenOptions): void => {
      const trigger =
        options?.returnFocus !== undefined
          ? options.returnFocus
          : typeof document !== "undefined" &&
              document.activeElement instanceof HTMLElement
            ? document.activeElement
            : null;
      const current = stackRef.current;
      const depth = current.length + 1;
      const entry: InternalEntry = {
        id,
        title: options?.title ?? id,
        closeKind: options?.closeKind ?? "close",
        depth,
        trigger,
        fallback: options?.fallbackFocus ?? null,
        className: options?.className,
        onClose: options?.onClose,
      };
      const next = [...current, entry];
      focusIntentRef.current = { kind: "initial" };
      applyStack(next);
      if (typeof window !== "undefined") {
        try {
          window.history.pushState(
            withHistoryDepth(window.history.state, depth),
            "",
          );
        } catch {
          // История недоступна (ограничения WebView) — стек всё равно работает.
        }
      }
    },
    [applyStack],
  );

  const replace = useCallback(
    (id: string, options?: DeskOverlayOpenOptions): void => {
      const current = stackRef.current;
      if (current.length === 0) {
        open(id, options);
        return;
      }
      const previous = current[current.length - 1]!;
      const entry: InternalEntry = {
        id,
        title: options?.title ?? previous.title,
        closeKind: options?.closeKind ?? previous.closeKind,
        depth: previous.depth,
        trigger:
          options?.returnFocus !== undefined
            ? options.returnFocus
            : previous.trigger,
        fallback: options?.fallbackFocus ?? previous.fallback,
        className: options?.className ?? previous.className,
        route: previous.route,
        onClose: options?.onClose ?? previous.onClose,
      };
      beforeCloseRef.current.delete(previous.id);
      setHeaderActionsState((previousActions) => {
        if (!(previous.id in previousActions)) {
          return previousActions;
        }
        const next = { ...previousActions };
        delete next[previous.id];
        return next;
      });
      const next = [...current.slice(0, -1), entry];
      focusIntentRef.current = { kind: "initial" };
      applyStack(next);
      if (typeof window !== "undefined") {
        try {
          window.history.replaceState(
            withHistoryDepth(window.history.state, entry.depth),
            "",
          );
        } catch {
          // История недоступна — заменяем только слой стека.
        }
      }
    },
    [applyStack, open],
  );

  const closeTop = useCallback((): void => {
    const current = stackRef.current;
    if (current.length === 0) {
      return;
    }
    const closed = current[current.length - 1]!;
    const guard = beforeCloseRef.current.get(closed.id);
    if (guard !== undefined && !guard()) {
      return;
    }
    beforeCloseRef.current.delete(closed.id);
    const next = current.slice(0, -1);
    focusIntentRef.current = { kind: "restore", entry: closed };
    applyStack(next);
    if (closed.onClose !== undefined) {
      closed.onClose();
      return;
    }
    if (typeof window !== "undefined") {
      const currentDepth = readHistoryDepth(window.history.state);
      // Один `back` на закрытие: если предыдущий переход истории ещё не
      // завершился (`currentDepth > current.length`), лишние записи доберёт
      // `popstate`, а не второй параллельный `back` (иначе можно выйти со стола).
      if (currentDepth === closed.depth) {
        try {
          window.history.back();
        } catch {
          // Без истории закрытие слоя всё равно состоялось.
        }
      }
    }
  }, [applyStack]);

  const closeAll = useCallback((): void => {
    const current = stackRef.current;
    if (current.length === 0) {
      return;
    }
    // Возврат фокуса — на триггер нижнего слоя: он живёт на экране, а триггеры
    // верхних слоёв исчезают вместе с закрытыми диалогами.
    focusIntentRef.current = { kind: "restore", entry: current[0]! };
    const routeClose = current.find((entry) => entry.onClose !== undefined)?.onClose;
    applyStack([]);
    if (routeClose !== undefined) {
      routeClose();
      return;
    }
    if (typeof window !== "undefined") {
      const currentDepth = readHistoryDepth(window.history.state);
      if (currentDepth > 0) {
        try {
          window.history.go(-Math.min(currentDepth, current.length));
        } catch {
          // История недоступна — все слои уже закрыты в состоянии.
        }
      }
    }
  }, [applyStack]);

  closeTopRef.current = closeTop;

  const isOpen = useCallback(
    (id: string): boolean => stack.some((entry) => entry.id === id),
    [stack],
  );

  const syncRouteStack = useCallback(
    (layers: readonly DeskRouteOverlay[]): void => {
      const current = stackRef.current;
      const same =
        current.length === layers.length &&
        layers.every((layer, index) => {
          const entry = current[index];
          return (
            entry !== undefined &&
            entry.id === layer.id &&
            entry.title === layer.title &&
            entry.closeKind === layer.closeKind &&
            entry.className === layer.className &&
            entry.route === true
          );
        });
      if (!same) {
        const desired: InternalEntry[] = layers.map((layer, index) => ({
          id: layer.id,
          title: layer.title,
          closeKind: layer.closeKind,
          depth: index + 1,
          trigger: null,
          fallback: null,
          className: layer.className,
          route: true,
          onClose: layer.onClose,
        }));
        focusIntentRef.current = { kind: "initial" };
        applyStack(desired);
      }
      if (typeof window !== "undefined") {
        try {
          window.history.replaceState(
            withHistoryDepth(window.history.state, layers.length),
            "",
          );
        } catch {
          // История недоступна (ограничения WebView) — стек всё равно задан.
        }
      }
    },
    [applyStack],
  );

  const setTitle = useCallback((id: string, title: string): void => {
    const current = stackRef.current;
    const index = current.findIndex((entry) => entry.id === id);
    if (index === -1) {
      return;
    }
    const target = current[index]!;
    if (target.title === title) {
      return;
    }
    const next = current.slice();
    next[index] = { ...target, title };
    stackRef.current = next;
    setStack(next);
  }, []);

  const setBeforeClose = useCallback(
    (id: string, guard: (() => boolean) | null): void => {
      if (guard === null) {
        beforeCloseRef.current.delete(id);
        return;
      }
      beforeCloseRef.current.set(id, guard);
    },
    [],
  );

  const setHeaderAction = useCallback(
    (id: string, action: ReactNode | null): void => {
      setHeaderActionsState((previous) => {
        if (action === null) {
          if (!(id in previous)) {
            return previous;
          }
          const next = { ...previous };
          delete next[id];
          return next;
        }
        if (previous[id] === action) {
          return previous;
        }
        return { ...previous, [id]: action };
      });
    },
    [],
  );

  const contextValue = useMemo<DeskOverlays>(
    () => ({
      stack,
      top: stack.length > 0 ? stack[stack.length - 1]! : null,
      open,
      replace,
      closeTop,
      closeAll,
      isOpen,
      setBeforeClose,
      setHeaderAction,
      syncRouteStack,
      setTitle,
    }),
    [
      stack,
      open,
      replace,
      closeTop,
      closeAll,
      isOpen,
      setBeforeClose,
      setHeaderAction,
      syncRouteStack,
      setTitle,
    ],
  );

  const top = contextValue.top;

  // Синхронизация с кнопкой «назад» браузера: popstate уменьшает стек до
  // глубины из history.state, а записи, оставшиеся впереди стека после закрытий
  // через UI, добирает обратными переходами (без повторного открытия слоёв).
  useEffect(() => {
    if (typeof window === "undefined") {
      return;
    }
    const handlePopState = (event: PopStateEvent): void => {
      const targetDepth = readHistoryDepth(event.state);
      const current = stackRef.current;
      if (targetDepth > current.length) {
        // История впереди стека (например, после двух быстрых закрытий через
        // UI): убираем лишние записи слоёв, не открывая их заново.
        try {
          window.history.go(-(targetDepth - current.length));
        } catch {
          // История недоступна — стек уже соответствует UI.
        }
        return;
      }
      if (targetDepth === current.length) {
        return;
      }
      if (targetDepth < current.length) {
        const closingTop = current[current.length - 1];
        const guard =
          closingTop === undefined
            ? undefined
            : beforeCloseRef.current.get(closingTop.id);
        if (guard !== undefined && !guard()) {
          // Несохранённые изменения: возвращаем запись истории, стек не
          // меняется, а оверлей показывает панель подтверждения.
          try {
            window.history.pushState(
              withHistoryDepth(event.state, current.length),
              "",
            );
          } catch {
            // История недоступна — стек всё равно остаётся прежним.
          }
          return;
        }
      }
      const closed = current.slice(targetDepth);
      const lowestClosed = closed[0];
      if (lowestClosed) {
        focusIntentRef.current = { kind: "restore", entry: lowestClosed };
      }
      applyStack(current.slice(0, targetDepth));
    };
    window.addEventListener("popstate", handlePopState);
    return () => {
      window.removeEventListener("popstate", handlePopState);
    };
  }, [applyStack]);

  // Фокус: при открытии/замене — внутрь нового диалога, при закрытии — на
  // триггер или доступный fallback. Эффект срабатывает после коммита DOM.
  useEffect(() => {
    const intent = focusIntentRef.current;
    if (!intent) {
      return;
    }
    focusIntentRef.current = null;
    const panel = panelRef.current;
    if (intent.kind === "initial") {
      if (panel) {
        focusInitial(panel);
      }
      return;
    }
    if (intent.entry) {
      restoreFocus(intent.entry, panel);
    }
  }, [stack]);

  // Telegram BackButton: подписываемся только пока стек не пуст, поэтому
  // пустой «Стол» не трогает BackButton других экранов; после закрытия
  // последнего слоя и размонтирования подписка и кнопка снимаются.
  const hasOverlay = top !== null;
  useEffect(() => {
    if (!hasOverlay) {
      return;
    }
    telegram.showBackButton(true);
    const unsubscribe = telegram.onBackButton(() => {
      closeTopRef.current();
    });
    return () => {
      unsubscribe();
      telegram.showBackButton(false);
    };
  }, [hasOverlay, telegram]);

  // Escape и фокус-ловушка верхнего диалога.
  useEffect(() => {
    if (!hasOverlay || typeof document === "undefined") {
      return;
    }
    const handleKeyDown = (event: globalThis.KeyboardEvent): void => {
      if (event.key === "Escape") {
        event.preventDefault();
        closeTopRef.current();
        return;
      }
      if (event.key !== "Tab") {
        return;
      }
      const panel = panelRef.current;
      if (!panel) {
        return;
      }
      const focusable = focusableWithin(panel);
      if (focusable.length === 0) {
        event.preventDefault();
        panel.focus();
        return;
      }
      const first = focusable[0]!;
      const last = focusable[focusable.length - 1]!;
      const active = document.activeElement;
      const inside = active instanceof Node && panel.contains(active);
      if (event.shiftKey) {
        if (active === first || active === panel || !inside) {
          event.preventDefault();
          last.focus();
        }
      } else if (active === last || !inside) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [hasOverlay]);

  const wrapperClasses = ["desk-overlay-stack", className ?? ""]
    .filter((value) => value !== "")
    .join(" ");
  const panelClasses = [
    "desk-overlay__panel",
    top?.className ?? "",
  ]
    .filter((value) => value !== "")
    .join(" ");
  const headingId = `${headingBaseId}-heading`;

  return (
    <DeskOverlayContext.Provider value={contextValue}>
      <div className={wrapperClasses}>
        <div
          className="desk-overlay-stack__content"
          aria-hidden={hasOverlay ? "true" : undefined}
        >
          {children}
        </div>
        {top
          ? createPortal(
              <div className="desk-overlay" data-overlay-id={top.id}>
                <div
                  className="desk-overlay__backdrop"
                  aria-hidden="true"
                  data-overlay-backdrop="true"
                  onClick={closeTop}
                />
                <div
                  ref={panelRef}
                  className={panelClasses}
                  role="dialog"
                  aria-modal="true"
                  aria-labelledby={headingId}
                  tabIndex={-1}
                >
                  <div className="desk-overlay__header">
                    {top.closeKind === "back" || top.closeKind === "both" ? (
                      <button
                        type="button"
                        className="desk-overlay__back"
                        aria-label="Назад"
                        onClick={closeTop}
                      >
                        <Icon name="back" />
                      </button>
                    ) : null}
                    <h2 className="desk-overlay__title" id={headingId}>
                      {top.title}
                    </h2>
                    {headerActions[top.id] ?? null}
                    {top.closeKind === "close" || top.closeKind === "both" ? (
                      <button
                        type="button"
                        className="desk-overlay__close"
                        aria-label="Закрыть"
                        onClick={closeTop}
                      >
                        <Icon name="close" />
                      </button>
                    ) : null}
                  </div>
                  <div className="desk-overlay__content" key={top.id}>
                    {renderOverlayRef.current?.(top) ?? null}
                  </div>
                </div>
              </div>,
              document.body,
            )
          : null}
      </div>
    </DeskOverlayContext.Provider>
  );
}

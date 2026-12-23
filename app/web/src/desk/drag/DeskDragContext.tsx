import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  DESK_DRAG_GHOST_CLASS,
  DESK_DRAG_SOURCE_CLASS,
  DESK_DROP_OVER_CLASS,
  DESK_INSERT_AFTER_CLASS,
  DESK_INSERT_BEFORE_CLASS,
  autoScrollAt,
  chapterRowBodyForHandle,
  resolveDropTarget,
  type DeskDragItem,
  type DeskDropTarget,
} from "./dragGeometry";
import { DragLayer } from "./DragLayer";
import { useTelegram } from "../../telegram/context";
import type {
  DeskDragController,
  DeskDragState,
  DeskDropResult,
} from "./types";

const DeskDragControllerContext = createContext<DeskDragController | null>(
  null,
);
const DeskDragActiveContext = createContext(false);

/** Стабильный контроллер жестов или `null` вне `DeskDragProvider`. */
export function useDeskDragController(): DeskDragController | null {
  return useContext(DeskDragControllerContext);
}

/** Идёт ли перетаскивание прямо сейчас (для `data-dragging` и скрытия лупы). */
export function useDeskDragging(): boolean {
  return useContext(DeskDragActiveContext);
}

function readElementBookId(element: HTMLElement): string | null {
  const value =
    element.closest<HTMLElement>("[data-book-id]")?.dataset.bookId?.trim() ?? "";
  return value === "" ? null : value;
}

interface SourceSnapshot {
  readonly element: HTMLElement;
  readonly addedClass: boolean;
  readonly previousOpacity: string;
  readonly previousPriority: string;
}

export interface DeskDragProviderProps {
  readonly children: ReactNode;
  /** Drop-действия подключаются отдельными задачами (T-030/T-031). */
  readonly onDrop?: ((result: DeskDropResult) => void) | undefined;
}

/**
 * Менеджер перетаскивания «Стола» (specs/011-sofia-desk/spec.md §7,
 * plan.md §3.1, T-029).
 *
 * Хранит активный drag, вешает/снимает служебные классы (`drag-src`,
 * `over`, `ins-before`/`ins-after`), определяет зону броска по координатам,
 * автопрокручивает список у краёв и рендерит портальный `DragLayer` с
 * ghost-копией, корзиной и зоной «в чат». При отмене, потере указателя,
 * Escape, скрытии вкладки, закрытии оверлея или размонтировании состояние и
 * DOM-эффекты полностью очищаются: исходник восстанавливает `opacity`,
 * скролл и фокус не трогаются; разметка не вставляется через строки.
 */
export function DeskDragProvider({
  children,
  onDrop,
}: DeskDragProviderProps): ReactNode {
  const [drag, setDrag] = useState<DeskDragState | null>(null);
  const [active, setActive] = useState(false);
  const stateRef = useRef<DeskDragState | null>(null);
  const hoveredRef = useRef<HTMLElement | null>(null);
  const sourceRef = useRef<SourceSnapshot | null>(null);
  const nonceRef = useRef(0);
  const mountedRef = useRef(true);
  const onDropRef = useRef(onDrop);
  const telegram = useTelegram();
  const telegramRef = useRef(telegram);
  const swipesLockedRef = useRef(false);

  useEffect(() => {
    onDropRef.current = onDrop;
  });

  useEffect(() => {
    telegramRef.current = telegram;
  });

  /**
   * На время активного drag отключаем вертикальные свайпы Telegram, чтобы
   * жест не конфликтовал со штатным сворачиванием TMA. Вне drag метод не
   * вызывается; парный unlock гарантирует возврат `enableVerticalSwipes()`.
   */
  const lockVerticalSwipes = useCallback((): void => {
    if (swipesLockedRef.current) {
      return;
    }
    swipesLockedRef.current = true;
    try {
      telegramRef.current.disableVerticalSwipes();
    } catch {
      // Сбой оболочки не должен ломать drag; unlock всё равно парный.
    }
  }, []);

  const unlockVerticalSwipes = useCallback((): void => {
    if (!swipesLockedRef.current) {
      return;
    }
    swipesLockedRef.current = false;
    try {
      telegramRef.current.enableVerticalSwipes();
    } catch {
      // Отсутствующий/сломанный метод оболочки — no-op.
    }
  }, []);

  const clearHover = useCallback((): void => {
    const previous = hoveredRef.current;
    if (previous !== null) {
      previous.classList.remove(
        DESK_DROP_OVER_CLASS,
        DESK_INSERT_BEFORE_CLASS,
        DESK_INSERT_AFTER_CLASS,
      );
      hoveredRef.current = null;
    }
  }, []);

  const restoreSource = useCallback((): void => {
    const snapshot = sourceRef.current;
    if (snapshot === null) {
      return;
    }
    sourceRef.current = null;
    if (snapshot.addedClass) {
      snapshot.element.classList.remove(DESK_DRAG_SOURCE_CLASS);
    }
    if (snapshot.previousOpacity === "") {
      snapshot.element.style.removeProperty("opacity");
    } else {
      snapshot.element.style.setProperty(
        "opacity",
        snapshot.previousOpacity,
        snapshot.previousPriority,
      );
    }
  }, []);

  const cleanupDom = useCallback((): void => {
    clearHover();
    restoreSource();
  }, [clearHover, restoreSource]);

  const applyHover = useCallback((target: DeskDropTarget | null): void => {
    const element = target?.element ?? null;
    const previous = hoveredRef.current;
    if (previous !== null && previous !== element) {
      previous.classList.remove(
        DESK_DROP_OVER_CLASS,
        DESK_INSERT_BEFORE_CLASS,
        DESK_INSERT_AFTER_CLASS,
      );
      hoveredRef.current = null;
    }
    if (element === null) {
      if (previous !== null) {
        previous.classList.remove(
          DESK_DROP_OVER_CLASS,
          DESK_INSERT_BEFORE_CLASS,
          DESK_INSERT_AFTER_CLASS,
        );
      }
      hoveredRef.current = null;
      return;
    }
    hoveredRef.current = element;
    // Зоны самого DragLayer рисуют подсветку из состояния React.
    if (element.closest("[data-desk-drag-layer]") !== null) {
      return;
    }
    element.classList.remove(
      DESK_INSERT_BEFORE_CLASS,
      DESK_INSERT_AFTER_CLASS,
    );
    element.classList.add(DESK_DROP_OVER_CLASS);
    if (target?.insert === "before") {
      element.classList.add(DESK_INSERT_BEFORE_CLASS);
    } else if (target?.insert === "after") {
      element.classList.add(DESK_INSERT_AFTER_CLASS);
    }
  }, []);

  const cancelDrag = useCallback((): void => {
    unlockVerticalSwipes();
    cleanupDom();
    stateRef.current = null;
    if (mountedRef.current) {
      setDrag(null);
      setActive(false);
    }
  }, [cleanupDom, unlockVerticalSwipes]);

  const startDrag = useCallback(
    (
      item: DeskDragItem,
      source: HTMLElement,
      x: number,
      y: number,
    ): void => {
      if (stateRef.current !== null) {
        cleanupDom();
      }
      const handle = item.handle === true;
      // Ghost за ручку — вся строка главы (тело той же строки, как при drag
      // за тело), а не кнопка-ручка с точками.
      const ghostSource =
        handle ? (chapterRowBodyForHandle(source) ?? source) : source;
      const rect = ghostSource.getBoundingClientRect();
      const width = rect.width > 0 ? rect.width : ghostSource.offsetWidth;
      const height = rect.height > 0 ? rect.height : ghostSource.offsetHeight;
      const requestedBookId = item.bookId?.trim() ?? "";
      const bookId =
        requestedBookId === "" ? readElementBookId(source) : requestedBookId;
      const previousOpacity = source.style.getPropertyValue("opacity");
      const previousPriority = source.style.getPropertyPriority("opacity");
      const hadClass = source.classList.contains(DESK_DRAG_SOURCE_CLASS);
      source.classList.add(DESK_DRAG_SOURCE_CLASS);
      source.style.setProperty("opacity", "0.32");
      sourceRef.current = {
        element: source,
        addedClass: !hadClass,
        previousOpacity,
        previousPriority,
      };
      nonceRef.current += 1;
      const next: DeskDragState = {
        kind: item.kind,
        id: item.id,
        title: item.title,
        handle,
        bookId,
        source,
        ghostSource,
        x,
        y,
        offsetX: x - rect.left,
        offsetY: y - rect.top,
        width,
        height,
        drop: null,
        nonce: nonceRef.current,
      };
      stateRef.current = next;
      if (mountedRef.current) {
        lockVerticalSwipes();
        setDrag(next);
        setActive(true);
      }
    },
    [cleanupDom, lockVerticalSwipes],
  );

  const moveDrag = useCallback(
    (x: number, y: number): DeskDropTarget | null => {
      const current = stateRef.current;
      if (current === null) {
        return null;
      }
      const drop = resolveDropTarget(x, y, {
        kind: current.kind,
        id: current.id,
        handle: current.handle,
        bookId: current.bookId,
      });
      applyHover(drop);
      autoScrollAt(x, y);
      const next: DeskDragState = { ...current, x, y, drop };
      stateRef.current = next;
      if (mountedRef.current) {
        setDrag(next);
      }
      return drop;
    },
    [applyHover],
  );

  const endDrag = useCallback(
    (x: number, y: number): DeskDropResult | null => {
      const current = stateRef.current;
      if (current === null) {
        return null;
      }
      const drop = resolveDropTarget(x, y, {
        kind: current.kind,
        id: current.id,
        handle: current.handle,
        bookId: current.bookId,
      });
      unlockVerticalSwipes();
      cleanupDom();
      stateRef.current = null;
      if (mountedRef.current) {
        setDrag(null);
        setActive(false);
      }
      if (drop === null) {
        return null;
      }
      const result: DeskDropResult = {
        item: {
          kind: current.kind,
          id: current.id,
          title: current.title,
          handle: current.handle,
          bookId: current.bookId,
        },
        drop,
        x,
        y,
        source: current.source,
      };
      onDropRef.current?.(result);
      return result;
    },
    [cleanupDom, unlockVerticalSwipes],
  );

  const controller = useMemo<DeskDragController>(
    () => ({
      getState: () => stateRef.current,
      startDrag,
      moveDrag,
      endDrag,
      cancelDrag,
    }),
    [cancelDrag, endDrag, moveDrag, startDrag],
  );

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      unlockVerticalSwipes();
      cleanupDom();
      stateRef.current = null;
    };
  }, [cleanupDom, unlockVerticalSwipes]);

  useEffect(() => {
    if (!active) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        event.preventDefault();
        cancelDrag();
      }
    };
    const onBlur = (): void => {
      cancelDrag();
    };
    const onVisibility = (): void => {
      if (document.visibilityState === "hidden") {
        cancelDrag();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("blur", onBlur);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("blur", onBlur);
      document.removeEventListener("visibilitychange", onVisibility);
      unlockVerticalSwipes();
    };
  }, [active, cancelDrag, unlockVerticalSwipes]);

  return (
    <DeskDragControllerContext.Provider value={controller}>
      <DeskDragActiveContext.Provider value={active}>
        {children}
        <DragLayer drag={drag} />
      </DeskDragActiveContext.Provider>
    </DeskDragControllerContext.Provider>
  );
}

/** Класс ghost нужен и CSS, и тестам; реэкспорт без дубля константы. */
export const DESK_DRAG_GHOST = DESK_DRAG_GHOST_CLASS;

import { useEffect, useRef } from "react";
import type {
  FocusEvent as ReactFocusEvent,
  KeyboardEvent as ReactKeyboardEvent,
  MouseEvent as ReactMouseEvent,
  PointerEvent as ReactPointerEvent,
} from "react";

/** Задержка долгого нажатия: ≈500 мс по механике скрытых действий (010, FR-9). */
export const LONG_PRESS_DELAY_MS = 500;
/** Смещение основного указателя в px, после которого удержание отменяется. */
export const LONG_PRESS_MOVE_TOLERANCE_PX = 10;
/**
 * Класс зоны удержания: отключает системное выделение и callout на триггере,
 * но не переопределяет `touch-action`, поэтому прокрутка списков остаётся живой.
 */
export const LONG_PRESS_CLASS = "long-press-target";

/** Точка старта перетаскивания после пересечения порога смещения. */
export interface LongPressDragStartInfo {
  readonly trigger: HTMLElement;
  readonly pointerId: number | undefined;
  readonly clientX: number;
  readonly clientY: number;
}

export interface LongPressDragMoveInfo {
  readonly pointerId: number | undefined;
  readonly clientX: number;
  readonly clientY: number;
}

export interface UseLongPressOptions {
  /** Открыть шторку действий; получает элемент-триггер для возврата фокуса. */
  readonly onOpen: (trigger: HTMLElement | null) => void;
  /** Основное действие строки (например, переход к главе). */
  readonly primaryAction?: (() => void) | undefined;
  /**
   * Есть ли у элемента основное действие. По умолчанию — если передан
   * `primaryAction`: короткий Enter/Space сохраняет основное действие, долгое
   * удержание (≥500 мс) открывает шторку. Без основного действия Enter/Space
   * сразу открывает шторку.
   */
  readonly hasPrimaryAction?: boolean | undefined;
  readonly disabled?: boolean | undefined;
  readonly delayMs?: number | undefined;
  readonly moveTolerancePx?: number | undefined;
  /** Порог смещения, после которого стартует drag (по умолчанию — как удержание). */
  readonly dragThresholdPx?: number | undefined;
  /** Старт перетаскивания при смещении основного указателя больше порога. */
  readonly onDragStart?: ((info: LongPressDragStartInfo) => void) | undefined;
  readonly onDragMove?: ((info: LongPressDragMoveInfo) => void) | undefined;
  readonly onDragEnd?: ((info: LongPressDragMoveInfo) => void) | undefined;
  readonly onDragCancel?: (() => void) | undefined;
}

export interface LongPressTriggerProps {
  readonly onPointerDown: (event: ReactPointerEvent<HTMLElement>) => void;
  readonly onPointerMove: (event: ReactPointerEvent<HTMLElement>) => void;
  readonly onPointerUp: (event: ReactPointerEvent<HTMLElement>) => void;
  readonly onPointerCancel: (event: ReactPointerEvent<HTMLElement>) => void;
  readonly onPointerLeave: (event: ReactPointerEvent<HTMLElement>) => void;
  readonly onContextMenu: (event: ReactMouseEvent<HTMLElement>) => void;
  readonly onKeyDown: (event: ReactKeyboardEvent<HTMLElement>) => void;
  readonly onKeyUp: (event: ReactKeyboardEvent<HTMLElement>) => void;
  readonly onBlur: (event: ReactFocusEvent<HTMLElement>) => void;
  /** Подавляет следующий одиночный `click` после долгого нажатия/перетаскивания. */
  readonly onClickCapture: (event: ReactMouseEvent<HTMLElement>) => void;
}

export interface UseLongPressResult {
  /** Обработчики для элемента-триггера (раскрываются на него как props). */
  readonly triggerProps: LongPressTriggerProps;
}

type TimerHandle = ReturnType<typeof globalThis.setTimeout>;

interface DragWindowHandlers {
  readonly move: (event: Event) => void;
  readonly up: (event: Event) => void;
  readonly cancel: (event: Event) => void;
  readonly lost: (event: Event) => void;
  readonly blur: () => void;
  readonly visibility: () => void;
}

const isActivationKey = (event: ReactKeyboardEvent<HTMLElement>): boolean =>
  event.key === "Enter" ||
  event.key === " " ||
  event.key === "Spacebar" ||
  event.code === "Space";

const isContextMenuKey = (event: ReactKeyboardEvent<HTMLElement>): boolean =>
  event.key === "ContextMenu" || (event.shiftKey && event.key === "F10");

/**
 * `pointerId` события или `undefined` для синтетических/legacy-событий:
 * конструктор `PointerEvent` без `pointerId` (jsdom) отдаёт 0, поэтому 0
 * считается отсутствующим идентификатором и не фильтруется.
 */
const pointerNumber = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) && value !== 0
    ? value
    : undefined;

/**
 * Переиспользуемый клиентский помощник скрытых действий без видимых кнопок.
 *
 * - Основной указатель: `pointerdown` запускает таймер ≈500 мс; `pointerup`,
 *   `pointercancel`, `pointerleave`, потеря указателя и смещение больше порога
 *   (~10 px) отменяют его. По истечении таймера вызывается `onOpen`, а
 *   следующий одиночный `click` подавляется; короткий тап/клик доходит до
 *   прежнего основного действия. Прокрутка не блокируется: `pointerdown` не
 *   вызывает `preventDefault`, `touch-action` не переопределяется.
 * - Перетаскивание (опционально, `onDragStart`/`onDragMove`/`onDragEnd`/
 *   `onDragCancel`): смещение основного указателя больше порога отменяет
 *   long-press и переводит жест в drag; дальнейшие `pointermove`/`pointerup`/
 *   `pointercancel`/потеря указателя приходят с `window` и завершают drag.
 *   События других указателей (второй палец) игнорируются по `pointerId`.
 *   `pointerleave` активный drag не отменяет, `click` после drag подавляется.
 * - Контекстное меню: `contextmenu` (правая кнопка, клавиша «Меню»/Shift+F10)
 *   и `keydown` ContextMenu/Shift+F10 открывают шторку; нативное меню
 *   предотвращается.
 * - Клавиатура: на элементе без основного действия Enter/Space открывает
 *   шторку; на строке с основным действием короткий Enter/Space выполняет
 *   `primaryAction` (или нативный `click` элемента), а удержание ≥500 мс
 *   открывает шторку.
 *
 * Хук не делает API-вызовов и не содержит бизнес-логики: только распознавание
 * жестов и клавиш и вызов переданных обработчиков.
 */
export function useLongPress(options: UseLongPressOptions): UseLongPressResult {
  const {
    onOpen,
    primaryAction,
    hasPrimaryAction,
    disabled = false,
    delayMs = LONG_PRESS_DELAY_MS,
    moveTolerancePx = LONG_PRESS_MOVE_TOLERANCE_PX,
    dragThresholdPx,
    onDragStart,
    onDragMove,
    onDragEnd,
    onDragCancel,
  } = options;

  const onOpenRef = useRef(onOpen);
  const primaryActionRef = useRef(primaryAction);
  const disabledRef = useRef(disabled);
  const delayRef = useRef(delayMs);
  const toleranceRef = useRef(moveTolerancePx);
  const dragThresholdRef = useRef(dragThresholdPx ?? moveTolerancePx);
  const dragEnabledRef = useRef(onDragStart !== undefined);
  const onDragStartRef = useRef(onDragStart);
  const onDragMoveRef = useRef(onDragMove);
  const onDragEndRef = useRef(onDragEnd);
  const onDragCancelRef = useRef(onDragCancel);
  const withPrimaryRef = useRef(
    hasPrimaryAction ?? primaryAction !== undefined,
  );

  const triggerRef = useRef<HTMLElement | null>(null);
  const suppressClickRef = useRef(false);
  const pointerStartRef = useRef<{ readonly x: number; readonly y: number } | null>(
    null,
  );
  const activePointerIdRef = useRef<number | undefined>(undefined);
  const dragActiveRef = useRef(false);
  const attachedHandlersRef = useRef<DragWindowHandlers | null>(null);
  const lastNativeEventRef = useRef<Event | null>(null);
  const pointerTimerRef = useRef<TimerHandle | null>(null);
  const keyboardHeldRef = useRef(false);
  const keyboardOpenedRef = useRef(false);
  const keyboardTimerRef = useRef<TimerHandle | null>(null);

  useEffect(() => {
    onOpenRef.current = onOpen;
    primaryActionRef.current = primaryAction;
    disabledRef.current = disabled;
    delayRef.current = delayMs;
    toleranceRef.current = moveTolerancePx;
    dragThresholdRef.current = dragThresholdPx ?? moveTolerancePx;
    dragEnabledRef.current = onDragStart !== undefined;
    onDragStartRef.current = onDragStart;
    onDragMoveRef.current = onDragMove;
    onDragEndRef.current = onDragEnd;
    onDragCancelRef.current = onDragCancel;
    withPrimaryRef.current = hasPrimaryAction ?? primaryAction !== undefined;
  });

  /**
   * События жеста обрабатываются только для активного указателя: второй
   * палец не стартует/не двигает drag и не отменяет long-press первого.
   * Отсутствие `pointerId` (синтетические/legacy-события) не фильтруется.
   */
  const matchesActivePointer = (pointerId: number | undefined): boolean => {
    const active = activePointerIdRef.current;
    if (active === undefined || pointerId === undefined) {
      return true;
    }
    return pointerId === active;
  };

  const clearPointerTimer = (): void => {
    if (pointerTimerRef.current !== null) {
      globalThis.clearTimeout(pointerTimerRef.current);
      pointerTimerRef.current = null;
    }
  };

  const clearKeyboardTimer = (): void => {
    if (keyboardTimerRef.current !== null) {
      globalThis.clearTimeout(keyboardTimerRef.current);
      keyboardTimerRef.current = null;
    }
  };

  const detachDragWindowListeners = (): void => {
    const handlers = attachedHandlersRef.current;
    if (handlers === null) {
      return;
    }
    attachedHandlersRef.current = null;
    if (typeof window !== "undefined") {
      window.removeEventListener("pointermove", handlers.move);
      window.removeEventListener("pointerup", handlers.up);
      window.removeEventListener("pointercancel", handlers.cancel);
      window.removeEventListener("lostpointercapture", handlers.lost, true);
      window.removeEventListener("blur", handlers.blur);
    }
    if (typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", handlers.visibility);
    }
  };

  const processPointerMove = (
    clientX: number,
    clientY: number,
    pointerId: number | undefined,
  ): void => {
    if (disabledRef.current || !matchesActivePointer(pointerId)) {
      return;
    }
    if (dragActiveRef.current) {
      onDragMoveRef.current?.({ pointerId, clientX, clientY });
      return;
    }
    const start = pointerStartRef.current;
    if (start === null || pointerTimerRef.current === null) {
      return;
    }
    const dx = clientX - start.x;
    const dy = clientY - start.y;
    const threshold = dragThresholdRef.current;
    if (dx * dx + dy * dy <= threshold * threshold) {
      return;
    }
    if (dragEnabledRef.current && onDragStartRef.current !== undefined) {
      const trigger = triggerRef.current;
      clearPointerTimer();
      pointerStartRef.current = null;
      if (trigger === null) {
        detachDragWindowListeners();
        return;
      }
      dragActiveRef.current = true;
      suppressClickRef.current = true;
      onDragStartRef.current({ trigger, pointerId, clientX, clientY });
      onDragMoveRef.current?.({ pointerId, clientX, clientY });
      return;
    }
    cancelPointerPress();
  };

  const processPointerUp = (
    clientX: number,
    clientY: number,
    pointerId: number | undefined,
  ): void => {
    if (!matchesActivePointer(pointerId)) {
      return;
    }
    if (dragActiveRef.current) {
      dragActiveRef.current = false;
      activePointerIdRef.current = undefined;
      pointerStartRef.current = null;
      clearPointerTimer();
      detachDragWindowListeners();
      onDragEndRef.current?.({ pointerId, clientX, clientY });
      return;
    }
    if (pointerStartRef.current === null) {
      detachDragWindowListeners();
      return;
    }
    cancelPointerPress();
    detachDragWindowListeners();
  };

  const processPointerCancel = (pointerId?: number): void => {
    if (!matchesActivePointer(pointerId)) {
      return;
    }
    const wasDragging = dragActiveRef.current;
    dragActiveRef.current = false;
    activePointerIdRef.current = undefined;
    clearPointerTimer();
    pointerStartRef.current = null;
    detachDragWindowListeners();
    if (wasDragging) {
      onDragCancelRef.current?.();
    }
  };

  const attachDragWindowListeners = (): void => {
    if (typeof window === "undefined" || attachedHandlersRef.current !== null) {
      return;
    }
    const move = (event: Event): void => {
      if (event === lastNativeEventRef.current) {
        lastNativeEventRef.current = null;
        return;
      }
      const pointer = event as PointerEvent;
      processPointerMove(
        pointerNumber(pointer.clientX) ?? 0,
        pointerNumber(pointer.clientY) ?? 0,
        pointerNumber(pointer.pointerId),
      );
    };
    const up = (event: Event): void => {
      if (event === lastNativeEventRef.current) {
        lastNativeEventRef.current = null;
        return;
      }
      const pointer = event as PointerEvent;
      processPointerUp(
        pointerNumber(pointer.clientX) ?? 0,
        pointerNumber(pointer.clientY) ?? 0,
        pointerNumber(pointer.pointerId),
      );
    };
    const cancel = (event: Event): void => {
      if (event === lastNativeEventRef.current) {
        lastNativeEventRef.current = null;
        return;
      }
      const pointer = event as PointerEvent;
      processPointerCancel(pointerNumber(pointer.pointerId));
    };
    const lost = (event: Event): void => {
      const pointer = event as PointerEvent;
      processPointerCancel(pointerNumber(pointer.pointerId));
    };
    const blur = (): void => {
      processPointerCancel();
    };
    const visibility = (): void => {
      if (document.visibilityState === "hidden") {
        processPointerCancel();
      }
    };
    const handlers: DragWindowHandlers = {
      move,
      up,
      cancel,
      lost,
      blur,
      visibility,
    };
    attachedHandlersRef.current = handlers;
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("lostpointercapture", lost, true);
    window.addEventListener("blur", blur);
    document.addEventListener("visibilitychange", visibility);
  };

  useEffect(() => {
    if (!disabled) {
      return;
    }
    clearPointerTimer();
    clearKeyboardTimer();
    pointerStartRef.current = null;
    activePointerIdRef.current = undefined;
    keyboardHeldRef.current = false;
    keyboardOpenedRef.current = false;
    const wasDragging = dragActiveRef.current;
    dragActiveRef.current = false;
    detachDragWindowListeners();
    if (wasDragging) {
      onDragCancelRef.current?.();
    }
  }, [disabled]);

  useEffect(
    () => () => {
      clearPointerTimer();
      clearKeyboardTimer();
      pointerStartRef.current = null;
      activePointerIdRef.current = undefined;
      keyboardHeldRef.current = false;
      keyboardOpenedRef.current = false;
      const wasDragging = dragActiveRef.current;
      dragActiveRef.current = false;
      detachDragWindowListeners();
      if (wasDragging) {
        onDragCancelRef.current?.();
      }
    },
    [],
  );

  const openFromTrigger = (trigger: HTMLElement | null): void => {
    if (typeof window !== "undefined") {
      try {
        window.getSelection()?.removeAllRanges();
      } catch {
        // Среда без Selection не должна мешать открытию шторки.
      }
    }
    onOpenRef.current(trigger);
  };

  const handlePointerDown = (event: ReactPointerEvent<HTMLElement>): void => {
    if (disabledRef.current) {
      return;
    }
    const button = event.button as number | undefined;
    if (button !== undefined && button !== 0) {
      return;
    }
    if (event.isPrimary === false) {
      return;
    }
    const pointerId = pointerNumber(event.pointerId);
    const activeId = activePointerIdRef.current;
    if (activeId !== undefined && pointerId !== undefined && pointerId !== activeId) {
      return;
    }
    clearPointerTimer();
    detachDragWindowListeners();
    pointerStartRef.current = { x: event.clientX, y: event.clientY };
    activePointerIdRef.current = pointerId;
    triggerRef.current = event.currentTarget;
    suppressClickRef.current = false;
    dragActiveRef.current = false;
    lastNativeEventRef.current = null;
    if (dragEnabledRef.current) {
      attachDragWindowListeners();
    }
    pointerTimerRef.current = globalThis.setTimeout(() => {
      pointerTimerRef.current = null;
      if (disabledRef.current || pointerStartRef.current === null) {
        return;
      }
      pointerStartRef.current = null;
      activePointerIdRef.current = undefined;
      detachDragWindowListeners();
      suppressClickRef.current = true;
      openFromTrigger(triggerRef.current);
    }, delayRef.current);
  };

  const cancelPointerPress = (): void => {
    clearPointerTimer();
    pointerStartRef.current = null;
    activePointerIdRef.current = undefined;
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLElement>): void => {
    const pointerId = pointerNumber(event.pointerId);
    if (!matchesActivePointer(pointerId)) {
      return;
    }
    if (dragEnabledRef.current) {
      lastNativeEventRef.current = event.nativeEvent;
    }
    processPointerMove(event.clientX, event.clientY, pointerId);
  };

  const handlePointerUp = (event: ReactPointerEvent<HTMLElement>): void => {
    const pointerId = pointerNumber(event.pointerId);
    if (!matchesActivePointer(pointerId)) {
      return;
    }
    if (dragEnabledRef.current) {
      lastNativeEventRef.current = event.nativeEvent;
    }
    processPointerUp(event.clientX, event.clientY, pointerId);
  };

  const handlePointerCancel = (
    event: ReactPointerEvent<HTMLElement>,
  ): void => {
    const pointerId = pointerNumber(event.pointerId);
    if (!matchesActivePointer(pointerId)) {
      return;
    }
    if (dragEnabledRef.current) {
      lastNativeEventRef.current = null;
    }
    processPointerCancel(pointerId);
  };

  const handlePointerLeave = (
    event: ReactPointerEvent<HTMLElement>,
  ): void => {
    if (!matchesActivePointer(pointerNumber(event.pointerId))) {
      return;
    }
    if (dragActiveRef.current) {
      return;
    }
    cancelPointerPress();
    detachDragWindowListeners();
  };

  const handleContextMenu = (event: ReactMouseEvent<HTMLElement>): void => {
    event.preventDefault();
    if (disabledRef.current) {
      return;
    }
    cancelPointerPress();
    detachDragWindowListeners();
    triggerRef.current = event.currentTarget;
    openFromTrigger(triggerRef.current);
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLElement>): void => {
    if (isContextMenuKey(event)) {
      event.preventDefault();
      if (disabledRef.current || event.repeat) {
        return;
      }
      triggerRef.current = event.currentTarget;
      openFromTrigger(triggerRef.current);
      return;
    }
    if (!isActivationKey(event)) {
      return;
    }
    if (disabledRef.current) {
      return;
    }
    if (!withPrimaryRef.current) {
      event.preventDefault();
      if (event.repeat) {
        return;
      }
      triggerRef.current = event.currentTarget;
      suppressClickRef.current = true;
      openFromTrigger(triggerRef.current);
      return;
    }
    event.preventDefault();
    if (event.repeat || keyboardHeldRef.current) {
      return;
    }
    triggerRef.current = event.currentTarget;
    suppressClickRef.current = false;
    keyboardHeldRef.current = true;
    keyboardOpenedRef.current = false;
    clearKeyboardTimer();
    keyboardTimerRef.current = globalThis.setTimeout(() => {
      keyboardTimerRef.current = null;
      if (disabledRef.current || !keyboardHeldRef.current) {
        return;
      }
      keyboardHeldRef.current = false;
      keyboardOpenedRef.current = true;
      suppressClickRef.current = true;
      openFromTrigger(triggerRef.current);
    }, delayRef.current);
  };

  const handleKeyUp = (event: ReactKeyboardEvent<HTMLElement>): void => {
    if (!isActivationKey(event)) {
      return;
    }
    if (!withPrimaryRef.current) {
      event.preventDefault();
      return;
    }
    if (!keyboardHeldRef.current && !keyboardOpenedRef.current) {
      return;
    }
    event.preventDefault();
    const opened = keyboardOpenedRef.current;
    keyboardOpenedRef.current = false;
    if (opened) {
      keyboardHeldRef.current = false;
      clearKeyboardTimer();
      return;
    }
    if (!keyboardHeldRef.current) {
      return;
    }
    keyboardHeldRef.current = false;
    clearKeyboardTimer();
    const primary = primaryActionRef.current;
    if (primary) {
      primary();
    } else {
      event.currentTarget.click();
    }
  };

  const handleBlur = (): void => {
    if (!keyboardHeldRef.current) {
      return;
    }
    keyboardHeldRef.current = false;
    clearKeyboardTimer();
  };

  const handleClickCapture = (event: ReactMouseEvent<HTMLElement>): void => {
    if (!suppressClickRef.current) {
      return;
    }
    suppressClickRef.current = false;
    event.preventDefault();
    event.stopPropagation();
  };

  return {
    triggerProps: {
      onPointerDown: handlePointerDown,
      onPointerMove: handlePointerMove,
      onPointerUp: handlePointerUp,
      onPointerCancel: handlePointerCancel,
      onPointerLeave: handlePointerLeave,
      onContextMenu: handleContextMenu,
      onKeyDown: handleKeyDown,
      onKeyUp: handleKeyUp,
      onBlur: handleBlur,
      onClickCapture: handleClickCapture,
    },
  };
}

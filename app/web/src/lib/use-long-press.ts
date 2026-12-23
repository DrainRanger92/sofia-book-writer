import { useEffect, useRef } from "react";
import type {
  FocusEvent as ReactFocusEvent,
  KeyboardEvent as ReactKeyboardEvent,
  MouseEvent as ReactMouseEvent,
  PointerEvent as ReactPointerEvent,
  TouchEvent as ReactTouchEvent,
} from "react";

/** Задержка долгого нажатия: ≈500 мс по механике скрытых действий (010, FR-9). */
export const LONG_PRESS_DELAY_MS = 500;
/** Смещение основного указателя в px, после которого удержание отменяется. */
export const LONG_PRESS_MOVE_TOLERANCE_PX = 10;
/**
 * Короткое удержание пальца перед началом touch-drag (150–250 мс): отделяет
 * намерение тащить от быстрого свайпа-прокрутки и остаётся ниже порога меню
 * 500/520 мс. До его срабатывания смещение >8 px считается прокруткой.
 */
export const TOUCH_DRAG_HOLD_MS = 200;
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
  readonly onTouchStart: (event: ReactTouchEvent<HTMLElement>) => void;
  readonly onTouchMove: (event: ReactTouchEvent<HTMLElement>) => void;
  readonly onTouchEnd: (event: ReactTouchEvent<HTMLElement>) => void;
  readonly onTouchCancel: (event: ReactTouchEvent<HTMLElement>) => void;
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
  readonly keydown: (event: Event) => void;
}

interface TouchWindowHandlers {
  readonly move: ((event: Event) => void) | null;
  readonly end: (event: Event) => void;
  readonly cancel: (event: Event) => void;
}

interface TouchPressState {
  readonly source: "pointer" | "touch";
  holdReady: boolean;
}

interface TouchLike {
  readonly clientX?: unknown;
  readonly clientY?: unknown;
  readonly identifier?: unknown;
}

interface TouchEventLike {
  readonly touches?: unknown;
  readonly changedTouches?: unknown;
}

function readTouchList(list: unknown): readonly TouchLike[] {
  if (list === null || list === undefined) {
    return [];
  }
  if (Array.isArray(list)) {
    return list as readonly TouchLike[];
  }
  if (typeof list === "object" && "length" in list) {
    return Array.from(list as ArrayLike<TouchLike>);
  }
  return [];
}

function touchIdentifier(touch: TouchLike): number | undefined {
  return typeof touch.identifier === "number" &&
    Number.isFinite(touch.identifier)
    ? touch.identifier
    : undefined;
}

function touchCoordinates(
  touch: TouchLike,
): { readonly x: number; readonly y: number } | null {
  const x =
    typeof touch.clientX === "number" && Number.isFinite(touch.clientX)
      ? touch.clientX
      : undefined;
  const y =
    typeof touch.clientY === "number" && Number.isFinite(touch.clientY)
      ? touch.clientY
      : undefined;
  if (x === undefined && y === undefined) {
    return null;
  }
  return { x: x ?? 0, y: y ?? 0 };
}

function selectTouch(
  eventLike: TouchEventLike,
  activeIdentifier: number | undefined,
): TouchLike | null {
  const touches = readTouchList(eventLike.touches);
  const changed = readTouchList(eventLike.changedTouches);
  if (activeIdentifier !== undefined) {
    for (const touch of [...touches, ...changed]) {
      if (touchIdentifier(touch) === activeIdentifier) {
        return touch;
      }
    }
    return null;
  }
  return touches[0] ?? changed[0] ?? null;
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
 * - Тач-указатель (`pointerType === "touch"` или `TouchEvent`) идёт отдельным
 *   путём: после касания запускается короткое удержание
 *   `TOUCH_DRAG_HOLD_MS` (150–250 мс, ниже порога меню). Смещение > порога до
 *   удержания считается быстрым свайпом-прокруткой: drag не стартует,
 *   `preventDefault` не вызывается, long-press отменяется, слушатели
 *   снимаются. После удержания смещение > порога начинает drag; на время
 *   касания висит non-passive `touchmove` на `window`, который до активации
 *   drag не вмешивается, а при активном touch-drag вызывает `preventDefault`
 *   и двигает ghost. `touch-action` не переопределяется, поэтому быстрый
 *   свайп списков остаётся нативной прокруткой. `touchend`/`touchcancel`/
 *   `pointercancel`/Escape/потеря указателя/blur/скрытие вкладки/размонтирование
 *   очищают состояние и снимают слушатели.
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
  const attachedTouchHandlersRef = useRef<TouchWindowHandlers | null>(null);
  const lastNativeEventRef = useRef<Event | null>(null);
  const pointerTimerRef = useRef<TimerHandle | null>(null);
  const touchHoldTimerRef = useRef<TimerHandle | null>(null);
  const touchPressRef = useRef<TouchPressState | null>(null);
  const activeTouchIdentifierRef = useRef<number | undefined>(undefined);
  const isTouchDragRef = useRef(false);
  const lastTouchPointRef = useRef<{
    readonly x: number;
    readonly y: number;
  } | null>(null);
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

  const clearTouchHoldTimer = (): void => {
    if (touchHoldTimerRef.current !== null) {
      globalThis.clearTimeout(touchHoldTimerRef.current);
      touchHoldTimerRef.current = null;
    }
  };

  const clearKeyboardTimer = (): void => {
    if (keyboardTimerRef.current !== null) {
      globalThis.clearTimeout(keyboardTimerRef.current);
      keyboardTimerRef.current = null;
    }
  };

  const detachTouchWindowListeners = (): void => {
    const handlers = attachedTouchHandlersRef.current;
    if (handlers === null) {
      return;
    }
    attachedTouchHandlersRef.current = null;
    if (typeof window !== "undefined") {
      if (handlers.move !== null) {
        window.removeEventListener("touchmove", handlers.move);
      }
      window.removeEventListener("touchend", handlers.end);
      window.removeEventListener("touchcancel", handlers.cancel);
    }
  };

  const resetTouchPress = (): void => {
    clearTouchHoldTimer();
    touchPressRef.current = null;
    activeTouchIdentifierRef.current = undefined;
    lastTouchPointRef.current = null;
    isTouchDragRef.current = false;
    detachTouchWindowListeners();
  };

  const detachDragWindowListeners = (): void => {
    const handlers = attachedHandlersRef.current;
    if (handlers !== null) {
      attachedHandlersRef.current = null;
      if (typeof window !== "undefined") {
        window.removeEventListener("pointermove", handlers.move);
        window.removeEventListener("pointerup", handlers.up);
        window.removeEventListener("pointercancel", handlers.cancel);
        window.removeEventListener("lostpointercapture", handlers.lost, true);
        window.removeEventListener("blur", handlers.blur);
        window.removeEventListener("keydown", handlers.keydown);
      }
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", handlers.visibility);
      }
    }
    detachTouchWindowListeners();
  };

  const startDragFromGesture = (
    trigger: HTMLElement | null,
    pointerId: number | undefined,
    clientX: number,
    clientY: number,
    fromTouch: boolean,
  ): void => {
    clearPointerTimer();
    pointerStartRef.current = null;
    if (trigger === null) {
      resetTouchPress();
      detachDragWindowListeners();
      return;
    }
    dragActiveRef.current = true;
    suppressClickRef.current = true;
    isTouchDragRef.current = fromTouch;
    if (fromTouch) {
      lastTouchPointRef.current = { x: clientX, y: clientY };
    }
    onDragStartRef.current?.({ trigger, pointerId, clientX, clientY });
    onDragMoveRef.current?.({ pointerId, clientX, clientY });
  };

  const abortTouchScrollGesture = (): void => {
    clearPointerTimer();
    pointerStartRef.current = null;
    activePointerIdRef.current = undefined;
    lastNativeEventRef.current = null;
    resetTouchPress();
    detachDragWindowListeners();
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
      if (isTouchDragRef.current) {
        const last = lastTouchPointRef.current;
        if (last !== null && last.x === clientX && last.y === clientY) {
          return;
        }
        lastTouchPointRef.current = { x: clientX, y: clientY };
      }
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
    if (touchPressRef.current !== null && dragEnabledRef.current) {
      if (!touchPressRef.current.holdReady) {
        // Быстрый свайп-прокрутка: drag не стартует, preventDefault не
        // вызывается, long-press отменяется, слушатели снимаются.
        abortTouchScrollGesture();
        return;
      }
      startDragFromGesture(
        triggerRef.current,
        pointerId,
        clientX,
        clientY,
        true,
      );
      return;
    }
    if (dragEnabledRef.current && onDragStartRef.current !== undefined) {
      startDragFromGesture(
        triggerRef.current,
        pointerId,
        clientX,
        clientY,
        false,
      );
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
      resetTouchPress();
      detachDragWindowListeners();
      onDragEndRef.current?.({ pointerId, clientX, clientY });
      return;
    }
    if (pointerStartRef.current === null) {
      resetTouchPress();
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
    resetTouchPress();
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
    const keydown = (event: Event): void => {
      const keyboard = event as KeyboardEvent;
      if (keyboard.key !== "Escape") {
        return;
      }
      if (!dragActiveRef.current && touchPressRef.current === null) {
        return;
      }
      processPointerCancel(activePointerIdRef.current);
    };
    const handlers: DragWindowHandlers = {
      move,
      up,
      cancel,
      lost,
      blur,
      visibility,
      keydown,
    };
    attachedHandlersRef.current = handlers;
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("lostpointercapture", lost, true);
    window.addEventListener("blur", blur);
    window.addEventListener("keydown", keydown);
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
    resetTouchPress();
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
      resetTouchPress();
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

  const startTouchHoldTimer = (): void => {
    clearTouchHoldTimer();
    touchHoldTimerRef.current = globalThis.setTimeout(() => {
      touchHoldTimerRef.current = null;
      const press = touchPressRef.current;
      if (
        disabledRef.current ||
        press === null ||
        pointerStartRef.current === null
      ) {
        return;
      }
      press.holdReady = true;
    }, TOUCH_DRAG_HOLD_MS);
  };

  const startLongPressTimer = (): void => {
    clearPointerTimer();
    pointerTimerRef.current = globalThis.setTimeout(() => {
      pointerTimerRef.current = null;
      if (disabledRef.current || pointerStartRef.current === null) {
        return;
      }
      pointerStartRef.current = null;
      activePointerIdRef.current = undefined;
      resetTouchPress();
      detachDragWindowListeners();
      suppressClickRef.current = true;
      openFromTrigger(triggerRef.current);
    }, delayRef.current);
  };

  const finishTouchGesture = (eventLike: TouchEventLike): void => {
    if (touchPressRef.current === null) {
      return;
    }
    const activeId = activeTouchIdentifierRef.current;
    const changed = readTouchList(eventLike.changedTouches);
    if (activeId !== undefined && changed.length > 0) {
      const matching = changed.find(
        (touch) => touchIdentifier(touch) === activeId,
      );
      if (matching === undefined) {
        // Завершился другой палец (второй указатель) — игнорируем.
        return;
      }
    }
    const ended =
      (activeId !== undefined
        ? changed.find((touch) => touchIdentifier(touch) === activeId)
        : undefined) ??
      changed[0] ??
      selectTouch(eventLike, activeId);
    const coords = ended === undefined || ended === null
      ? null
      : touchCoordinates(ended);
    const fallback = lastTouchPointRef.current;
    const x = coords?.x ?? fallback?.x ?? 0;
    const y = coords?.y ?? fallback?.y ?? 0;
    processPointerUp(x, y, activePointerIdRef.current);
  };

  const cancelTouchGesture = (eventLike: TouchEventLike): void => {
    if (touchPressRef.current === null) {
      return;
    }
    const activeId = activeTouchIdentifierRef.current;
    const changed = readTouchList(eventLike.changedTouches);
    if (
      activeId !== undefined &&
      changed.length > 0 &&
      !changed.some((touch) => touchIdentifier(touch) === activeId)
    ) {
      return;
    }
    processPointerCancel(activePointerIdRef.current);
  };

  const attachTouchWindowListeners = (includeMove: boolean): void => {
    if (
      typeof window === "undefined" ||
      attachedTouchHandlersRef.current !== null
    ) {
      return;
    }
    const move = (event: Event): void => {
      const touchEvent = event as TouchEvent;
      if (touchPressRef.current === null && !dragActiveRef.current) {
        return;
      }
      const touch = selectTouch(
        touchEvent,
        activeTouchIdentifierRef.current,
      );
      const coords = touch === null ? null : touchCoordinates(touch);
      if (coords !== null) {
        processPointerMove(coords.x, coords.y, activePointerIdRef.current);
      }
      if (dragActiveRef.current && isTouchDragRef.current) {
        if (touchEvent.cancelable !== false) {
          touchEvent.preventDefault();
        }
      }
    };
    const end = (event: Event): void => {
      finishTouchGesture(event as unknown as TouchEventLike);
    };
    const cancel = (event: Event): void => {
      cancelTouchGesture(event as unknown as TouchEventLike);
    };
    const handlers: TouchWindowHandlers = {
      move: includeMove ? move : null,
      end,
      cancel,
    };
    attachedTouchHandlersRef.current = handlers;
    if (includeMove) {
      // non-passive нужен только потому, что при активном touch-drag здесь
      // вызывается preventDefault; до активации drag обработчик не вмешивается.
      window.addEventListener("touchmove", move, { passive: false });
    }
    window.addEventListener("touchend", end);
    window.addEventListener("touchcancel", cancel);
  };

  const beginTouchPress = (
    touch: TouchLike,
    trigger: HTMLElement,
    source: "pointer" | "touch",
    pointerId: number | undefined,
  ): void => {
    clearPointerTimer();
    resetTouchPress();
    detachDragWindowListeners();
    const coords = touchCoordinates(touch) ?? { x: 0, y: 0 };
    pointerStartRef.current = { x: coords.x, y: coords.y };
    activePointerIdRef.current = pointerId;
    triggerRef.current = trigger;
    suppressClickRef.current = false;
    dragActiveRef.current = false;
    isTouchDragRef.current = false;
    lastNativeEventRef.current = null;
    touchPressRef.current = { source, holdReady: false };
    activeTouchIdentifierRef.current = touchIdentifier(touch);
    if (dragEnabledRef.current) {
      attachDragWindowListeners();
      startTouchHoldTimer();
    }
    attachTouchWindowListeners(dragEnabledRef.current);
    startLongPressTimer();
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
    const isTouch = event.pointerType === "touch";
    clearPointerTimer();
    resetTouchPress();
    detachDragWindowListeners();
    pointerStartRef.current = { x: event.clientX, y: event.clientY };
    activePointerIdRef.current = pointerId;
    triggerRef.current = event.currentTarget;
    suppressClickRef.current = false;
    dragActiveRef.current = false;
    isTouchDragRef.current = false;
    lastNativeEventRef.current = null;
    if (isTouch) {
      // Для тач-указателя короткое удержание отделяет drag от свайпа-скролла;
      // long-press 500/520 мс продолжает идти своим таймером до меню.
      touchPressRef.current = { source: "pointer", holdReady: false };
      activeTouchIdentifierRef.current = undefined;
    }
    if (dragEnabledRef.current) {
      attachDragWindowListeners();
      if (isTouch) {
        startTouchHoldTimer();
      }
    }
    if (isTouch) {
      attachTouchWindowListeners(dragEnabledRef.current);
    }
    startLongPressTimer();
  };

  const cancelPointerPress = (): void => {
    clearPointerTimer();
    pointerStartRef.current = null;
    activePointerIdRef.current = undefined;
    resetTouchPress();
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

  const handleTouchStart = (event: ReactTouchEvent<HTMLElement>): void => {
    if (disabledRef.current) {
      return;
    }
    const touch = selectTouch(event.nativeEvent as unknown as TouchEventLike, undefined);
    if (touch === null) {
      return;
    }
    const existing = touchPressRef.current;
    if (existing !== null) {
      if (
        existing.source === "pointer" &&
        activeTouchIdentifierRef.current === undefined
      ) {
        const touches = readTouchList(
          (event.nativeEvent as unknown as TouchEventLike).touches,
        );
        if (touches.length <= 1) {
          const started = readTouchList(
            (event.nativeEvent as unknown as TouchEventLike).changedTouches,
          )[0] ?? touch;
          activeTouchIdentifierRef.current = touchIdentifier(started);
        }
      }
      return;
    }
    if (pointerStartRef.current !== null) {
      return;
    }
    beginTouchPress(touch, event.currentTarget, "touch", undefined);
  };

  const handleTouchMove = (event: ReactTouchEvent<HTMLElement>): void => {
    if (touchPressRef.current === null) {
      return;
    }
    const touch = selectTouch(
      event.nativeEvent as unknown as TouchEventLike,
      activeTouchIdentifierRef.current,
    );
    const coords = touch === null ? null : touchCoordinates(touch);
    if (coords === null) {
      return;
    }
    processPointerMove(
      coords.x,
      coords.y,
      activePointerIdRef.current,
    );
  };

  const handleTouchEnd = (event: ReactTouchEvent<HTMLElement>): void => {
    finishTouchGesture(event.nativeEvent as unknown as TouchEventLike);
  };

  const handleTouchCancel = (event: ReactTouchEvent<HTMLElement>): void => {
    cancelTouchGesture(event.nativeEvent as unknown as TouchEventLike);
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
      onTouchStart: handleTouchStart,
      onTouchMove: handleTouchMove,
      onTouchEnd: handleTouchEnd,
      onTouchCancel: handleTouchCancel,
      onContextMenu: handleContextMenu,
      onKeyDown: handleKeyDown,
      onKeyUp: handleKeyUp,
      onBlur: handleBlur,
      onClickCapture: handleClickCapture,
    },
  };
}

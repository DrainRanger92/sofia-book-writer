import { useEffect, useRef, useState } from "react";
import type {
  FocusEvent as ReactFocusEvent,
  KeyboardEvent as ReactKeyboardEvent,
  MouseEvent as ReactMouseEvent,
  PointerEvent as ReactPointerEvent,
  TouchEvent as ReactTouchEvent,
} from "react";

/** Исторический порог удержания; меню действий по нему больше не открывается. */
export const LONG_PRESS_DELAY_MS = 500;
/** Смещение основного указателя, после которого удержание отменяется. */
export const LONG_PRESS_MOVE_TOLERANCE_PX = 10;
/**
 * Короткое удержание пальца перед началом touch-drag (150–250 мс): отделяет
 * намерение тащить от быстрого свайпа-прокрутки. До его срабатывания
 * смещение >8 px считается прокруткой.
 */
export const TOUCH_DRAG_HOLD_MS = 200;
/**
 * Класс зоны удержания: отключает системное выделение и callout на триггере,
 * но не переопределяет `touch-action`, поэтому прокрутка списков остаётся живой.
 */
export const LONG_PRESS_CLASS = "long-press-target";
/** Атрибут визуального подъёма источника после короткого удержания (тач). */
export const LONG_PRESS_LIFT_ATTR = "data-lift";

/**
 * Интерактивные потомки (карандаш, кнопки, поля ввода), которые не запускают
 * drag и обрабатывают собственный клик/жест.
 */
const INTERACTIVE_DESCENDANT_SELECTOR = [
  "button",
  "a[href]",
  "input",
  "select",
  "textarea",
  "label",
  "summary",
  "[contenteditable]",
  "[role='button']",
  "[role='link']",
  "[data-drag-ignore]",
].join(", ");

function isInteractiveDescendant(
  target: EventTarget | null,
  currentTarget: HTMLElement,
): boolean {
  if (
    typeof Element === "undefined" ||
    !(target instanceof Element) ||
    target === currentTarget
  ) {
    return false;
  }
  const interactive = target.closest(INTERACTIVE_DESCENDANT_SELECTOR);
  return interactive !== null && interactive !== currentTarget;
}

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
  /** Основное действие строки: короткий тап/клик/Enter/Space. */
  readonly primaryAction?: (() => void) | undefined;
  readonly disabled?: boolean | undefined;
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
  readonly onKeyDown: (event: ReactKeyboardEvent<HTMLElement>) => void;
  readonly onKeyUp: (event: ReactKeyboardEvent<HTMLElement>) => void;
  readonly onBlur: (event: ReactFocusEvent<HTMLElement>) => void;
  /** Подавляет следующий одиночный `click` после перетаскивания. */
  readonly onClickCapture: (event: ReactMouseEvent<HTMLElement>) => void;
  /** Видимое состояние подъёма после короткого удержания на таче. */
  readonly "data-lift": "true" | undefined;
  /** Доступное состояние подъёма для вспомогательных технологий. */
  readonly "aria-grabbed": boolean | undefined;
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
 * Жест строки «Стола»: drag по смещению указателя и основное действие по
 * короткому тапу/клику/Enter/Space.
 *
 * - Мышь/десктоп: смещение основного указателя больше порога (`8 px`)
 *   начинает drag; `pointerup`/`pointercancel`/потеря указателя/Escape/
 *   скрытие вкладки/blur/размонтирование очищают состояние. `click` после
 *   drag подавляется.
 * - Тач-указатель: после касания запускается короткое удержание
 *   `TOUCH_DRAG_HOLD_MS` (200 мс). Смещение > порога до удержания считается
 *   быстрым свайпом-прокруткой: drag не стартует, `preventDefault` не
 *   вызывается, удержание отменяется. После удержания смещение > порога
 *   начинает drag; при активном touch-drag `touchmove` подавляет прокрутку
 *   (`preventDefault`). `touch-action` не переопределяется.
 * - События других указателей (второй палец) игнорируются по `pointerId`.
 * - Меню/шторки по удержанию, контекстному меню, Shift+F10/«Меню» и долгим
 *   Enter/Space не открываются; короткий Enter/Space выполняет прежнее
 *   основное действие. Хук не делает API-вызовов и не содержит бизнес-логики.
 */
export function useLongPress(options: UseLongPressOptions): UseLongPressResult {
  const {
    primaryAction,
    disabled = false,
    moveTolerancePx = LONG_PRESS_MOVE_TOLERANCE_PX,
    dragThresholdPx,
    onDragStart,
    onDragMove,
    onDragEnd,
    onDragCancel,
  } = options;

  const primaryActionRef = useRef(primaryAction);
  const disabledRef = useRef(disabled);
  const dragThresholdRef = useRef(dragThresholdPx ?? moveTolerancePx);
  const dragEnabledRef = useRef(onDragStart !== undefined);
  const onDragStartRef = useRef(onDragStart);
  const onDragMoveRef = useRef(onDragMove);
  const onDragEndRef = useRef(onDragEnd);
  const onDragCancelRef = useRef(onDragCancel);

  const [lifted, setLifted] = useState(false);
  const liftedRef = useRef(false);
  const mountedRef = useRef(true);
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
  const touchHoldTimerRef = useRef<TimerHandle | null>(null);
  const touchPressRef = useRef<TouchPressState | null>(null);
  const activeTouchIdentifierRef = useRef<number | undefined>(undefined);
  const isTouchDragRef = useRef(false);
  const lastTouchPointRef = useRef<{
    readonly x: number;
    readonly y: number;
  } | null>(null);
  const keyboardHeldRef = useRef(false);

  const setLiftState = (next: boolean): void => {
    if (liftedRef.current === next) {
      return;
    }
    liftedRef.current = next;
    if (mountedRef.current) {
      setLifted(next);
    }
  };

  useEffect(() => {
    primaryActionRef.current = primaryAction;
    disabledRef.current = disabled;
    dragThresholdRef.current = dragThresholdPx ?? moveTolerancePx;
    dragEnabledRef.current = onDragStart !== undefined;
    onDragStartRef.current = onDragStart;
    onDragMoveRef.current = onDragMove;
    onDragEndRef.current = onDragEnd;
    onDragCancelRef.current = onDragCancel;
  });

  /**
   * События жеста обрабатываются только для активного указателя: второй
   * палец не стартует/не двигает drag. Отсутствие `pointerId`
   * (синтетические/legacy-события) не фильтруется.
   */
  const matchesActivePointer = (pointerId: number | undefined): boolean => {
    const active = activePointerIdRef.current;
    if (active === undefined || pointerId === undefined) {
      return true;
    }
    return pointerId === active;
  };

  const clearTouchHoldTimer = (): void => {
    if (touchHoldTimerRef.current !== null) {
      globalThis.clearTimeout(touchHoldTimerRef.current);
      touchHoldTimerRef.current = null;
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
    setLiftState(false);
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
    pointerStartRef.current = null;
    activePointerIdRef.current = undefined;
    lastNativeEventRef.current = null;
    resetTouchPress();
    detachDragWindowListeners();
  };

  const cancelPointerPress = (): void => {
    pointerStartRef.current = null;
    activePointerIdRef.current = undefined;
    resetTouchPress();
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
    if (start === null) {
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
        // вызывается, удержание отменяется, слушатели снимаются.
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
    pointerStartRef.current = null;
    activePointerIdRef.current = undefined;
    keyboardHeldRef.current = false;
    const wasDragging = dragActiveRef.current;
    dragActiveRef.current = false;
    resetTouchPress();
    detachDragWindowListeners();
    if (wasDragging) {
      onDragCancelRef.current?.();
    }
  }, [disabled]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      pointerStartRef.current = null;
      activePointerIdRef.current = undefined;
      keyboardHeldRef.current = false;
      const wasDragging = dragActiveRef.current;
      dragActiveRef.current = false;
      resetTouchPress();
      detachDragWindowListeners();
      if (wasDragging) {
        onDragCancelRef.current?.();
      }
    };
  }, []);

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
      setLiftState(true);
    }, TOUCH_DRAG_HOLD_MS);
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
    const coords =
      ended === undefined || ended === null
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
  };

  const handlePointerDown = (event: ReactPointerEvent<HTMLElement>): void => {
    if (disabledRef.current) {
      return;
    }
    if (isInteractiveDescendant(event.target, event.currentTarget)) {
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
    if (
      activeId !== undefined &&
      pointerId !== undefined &&
      pointerId !== activeId
    ) {
      return;
    }
    const isTouch = event.pointerType === "touch";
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
      // Для тач-указателя короткое удержание отделяет drag от свайпа-скролла.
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
    if (isInteractiveDescendant(event.target, event.currentTarget)) {
      return;
    }
    const touch = selectTouch(
      event.nativeEvent as unknown as TouchEventLike,
      undefined,
    );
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
          const started =
            readTouchList(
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
    processPointerMove(coords.x, coords.y, activePointerIdRef.current);
  };

  const handleTouchEnd = (event: ReactTouchEvent<HTMLElement>): void => {
    finishTouchGesture(event.nativeEvent as unknown as TouchEventLike);
  };

  const handleTouchCancel = (event: ReactTouchEvent<HTMLElement>): void => {
    cancelTouchGesture(event.nativeEvent as unknown as TouchEventLike);
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLElement>): void => {
    if (!isActivationKey(event) || disabledRef.current) {
      return;
    }
    event.preventDefault();
    if (event.repeat) {
      return;
    }
    keyboardHeldRef.current = true;
  };

  const handleKeyUp = (event: ReactKeyboardEvent<HTMLElement>): void => {
    if (!isActivationKey(event)) {
      return;
    }
    event.preventDefault();
    if (!keyboardHeldRef.current) {
      return;
    }
    keyboardHeldRef.current = false;
    if (disabledRef.current) {
      return;
    }
    const primary = primaryActionRef.current;
    if (primary !== undefined) {
      primary();
    } else {
      event.currentTarget.click();
    }
  };

  const handleBlur = (): void => {
    keyboardHeldRef.current = false;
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
      onKeyDown: handleKeyDown,
      onKeyUp: handleKeyUp,
      onBlur: handleBlur,
      onClickCapture: handleClickCapture,
      "data-lift": lifted ? "true" : undefined,
      "aria-grabbed": lifted ? true : undefined,
    },
  };
}

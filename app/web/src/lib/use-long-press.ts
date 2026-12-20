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
  /** Подавляет следующий одиночный `click` после долгого нажатия. */
  readonly onClickCapture: (event: ReactMouseEvent<HTMLElement>) => void;
}

export interface UseLongPressResult {
  /** Обработчики для элемента-триггера (раскрываются на него как props). */
  readonly triggerProps: LongPressTriggerProps;
}

type TimerHandle = ReturnType<typeof globalThis.setTimeout>;

const isActivationKey = (event: ReactKeyboardEvent<HTMLElement>): boolean =>
  event.key === "Enter" ||
  event.key === " " ||
  event.key === "Spacebar" ||
  event.code === "Space";

const isContextMenuKey = (event: ReactKeyboardEvent<HTMLElement>): boolean =>
  event.key === "ContextMenu" || (event.shiftKey && event.key === "F10");

/**
 * Переиспользуемый клиентский помощник скрытых действий без видимых кнопок.
 *
 * - Основной указатель: `pointerdown` запускает таймер ≈500 мс; `pointerup`,
 *   `pointercancel`, `pointerleave` и смещение больше порога (~10 px) отменяют
 *   его. По истечении таймера вызывается `onOpen`, а следующий одиночный
 *   `click` подавляется; короткий тап/клик доходит до прежнего основного
 *   действия. Прокрутка не блокируется: `pointerdown` не вызывает
 *   `preventDefault`, `touch-action` не переопределяется.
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
  } = options;

  const onOpenRef = useRef(onOpen);
  const primaryActionRef = useRef(primaryAction);
  const disabledRef = useRef(disabled);
  const delayRef = useRef(delayMs);
  const toleranceRef = useRef(moveTolerancePx);
  const withPrimaryRef = useRef(
    hasPrimaryAction ?? primaryAction !== undefined,
  );

  const triggerRef = useRef<HTMLElement | null>(null);
  const suppressClickRef = useRef(false);
  const pointerStartRef = useRef<{ readonly x: number; readonly y: number } | null>(
    null,
  );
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
    withPrimaryRef.current = hasPrimaryAction ?? primaryAction !== undefined;
  });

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

  useEffect(() => {
    if (!disabled) {
      return;
    }
    clearPointerTimer();
    clearKeyboardTimer();
    pointerStartRef.current = null;
    keyboardHeldRef.current = false;
    keyboardOpenedRef.current = false;
  }, [disabled]);

  useEffect(
    () => () => {
      clearPointerTimer();
      clearKeyboardTimer();
      pointerStartRef.current = null;
      keyboardHeldRef.current = false;
      keyboardOpenedRef.current = false;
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
    clearPointerTimer();
    pointerStartRef.current = { x: event.clientX, y: event.clientY };
    triggerRef.current = event.currentTarget;
    suppressClickRef.current = false;
    pointerTimerRef.current = globalThis.setTimeout(() => {
      pointerTimerRef.current = null;
      if (disabledRef.current || pointerStartRef.current === null) {
        return;
      }
      pointerStartRef.current = null;
      suppressClickRef.current = true;
      openFromTrigger(triggerRef.current);
    }, delayRef.current);
  };

  const cancelPointerPress = (): void => {
    clearPointerTimer();
    pointerStartRef.current = null;
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLElement>): void => {
    const start = pointerStartRef.current;
    if (start === null || pointerTimerRef.current === null) {
      return;
    }
    const dx = event.clientX - start.x;
    const dy = event.clientY - start.y;
    const tolerance = toleranceRef.current;
    if (dx * dx + dy * dy > tolerance * tolerance) {
      cancelPointerPress();
    }
  };

  const handlePointerUp = (): void => {
    if (pointerStartRef.current === null) {
      return;
    }
    cancelPointerPress();
  };

  const handlePointerCancel = (): void => {
    cancelPointerPress();
  };

  const handlePointerLeave = (): void => {
    cancelPointerPress();
  };

  const handleContextMenu = (event: ReactMouseEvent<HTMLElement>): void => {
    event.preventDefault();
    if (disabledRef.current) {
      return;
    }
    cancelPointerPress();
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

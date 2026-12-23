import {
  useLongPress,
  type LongPressTriggerProps,
} from "../../lib/use-long-press";
import {
  DESK_DRAG_LONG_PRESS_MS,
  DESK_DRAG_THRESHOLD_PX,
  type DeskDragKind,
} from "./dragGeometry";
import { useDeskDragController } from "./DeskDragContext";

export interface UseDeskDragOptions {
  readonly kind: DeskDragKind;
  readonly id: string;
  readonly title?: string | undefined;
  /** Долгое нажатие 520 мс / правая кнопка / контекстное меню / клавиатура. */
  readonly onOpen: (trigger: HTMLElement | null) => void;
  /** Короткий тап/Enter/Space — прежнее основное действие строки. */
  readonly primaryAction?: (() => void) | undefined;
  readonly hasPrimaryAction?: boolean | undefined;
  readonly disabled?: boolean | undefined;
  readonly delayMs?: number | undefined;
  readonly moveTolerancePx?: number | undefined;
  readonly dragThresholdPx?: number | undefined;
}

export interface UseDeskDragResult {
  readonly triggerProps: LongPressTriggerProps;
}

/**
 * Жест строки «Стола»: long-press 520 мс без смещения открывает шторку
 * действий, смещение >8 px переводит в drag через менеджер
 * `DeskDragProvider`, короткий тап сохраняет основное действие, следующий
 * `click` после drag/long-press подавляется. Для тач-указателя drag стартует
 * после короткого удержания 150–250 мс (`TOUCH_DRAG_HOLD_MS`) и смещения
 * >8 px, чтобы быстрый свайп оставался нативной прокруткой; при активном
 * touch-drag прокрутка подавляется non-passive `touchmove`. Вне провайдера
 * (изолированные компонентные тесты) остаётся прежнее поведение long-press
 * без drag.
 */
export function useDeskDrag(options: UseDeskDragOptions): UseDeskDragResult {
  const controller = useDeskDragController();
  const {
    kind,
    id,
    title,
    onOpen,
    primaryAction,
    hasPrimaryAction,
    disabled,
    delayMs,
    moveTolerancePx,
    dragThresholdPx,
  } = options;

  const { triggerProps } = useLongPress({
    onOpen,
    primaryAction,
    hasPrimaryAction,
    disabled,
    delayMs: delayMs ?? DESK_DRAG_LONG_PRESS_MS,
    moveTolerancePx: moveTolerancePx ?? DESK_DRAG_THRESHOLD_PX,
    dragThresholdPx: dragThresholdPx ?? DESK_DRAG_THRESHOLD_PX,
    onDragStart:
      controller === null
        ? undefined
        : (info) => {
            controller.startDrag(
              { kind, id, title },
              info.trigger,
              info.clientX,
              info.clientY,
            );
          },
    onDragMove:
      controller === null
        ? undefined
        : (info) => {
            controller.moveDrag(info.clientX, info.clientY);
          },
    onDragEnd:
      controller === null
        ? undefined
        : (info) => {
            controller.endDrag(info.clientX, info.clientY);
          },
    onDragCancel:
      controller === null
        ? undefined
        : () => {
            controller.cancelDrag();
          },
  });

  return { triggerProps };
}

import {
  useLongPress,
  type LongPressTriggerProps,
} from "../../lib/use-long-press";
import {
  DESK_DRAG_THRESHOLD_PX,
  type DeskDragKind,
} from "./dragGeometry";
import { useDeskDragController } from "./DeskDragContext";

export interface UseDeskDragOptions {
  readonly kind: DeskDragKind;
  readonly id: string;
  readonly title?: string | undefined;
  /** Короткий тап/клик/Enter/Space — прежнее основное действие строки. */
  readonly primaryAction?: (() => void) | undefined;
  readonly disabled?: boolean | undefined;
  /** Перетаскивание за ручку порядка: только `ins-before`/`ins-after` в своей книге. */
  readonly handle?: boolean | undefined;
  /** Книга главы для ручки порядка. */
  readonly bookId?: string | null | undefined;
  readonly moveTolerancePx?: number | undefined;
  readonly dragThresholdPx?: number | undefined;
}

export interface UseDeskDragResult {
  readonly triggerProps: LongPressTriggerProps;
}

/**
 * Жест строки «Стола»: смещение указателя >8 px переводит в drag через
 * менеджер `DeskDragProvider`, короткий тап/клик/Enter/Space сохраняет
 * основное действие, следующий `click` после drag подавляется. Для
 * тач-указателя drag стартует после короткого удержания 150–250 мс
 * (`TOUCH_DRAG_HOLD_MS`) и смещения >8 px, чтобы быстрый свайп оставался
 * нативной прокруткой; при активном touch-drag прокрутка подавляется
 * non-passive `touchmove`. Меню/шторки по удержанию, контекстному меню и
 * клавиатуре не открываются. Вне провайдера (изолированные компонентные
 * тесты) остаётся только основное действие.
 */
export function useDeskDrag(options: UseDeskDragOptions): UseDeskDragResult {
  const controller = useDeskDragController();
  const {
    kind,
    id,
    title,
    primaryAction,
    disabled,
    handle,
    bookId,
    moveTolerancePx,
    dragThresholdPx,
  } = options;

  const { triggerProps } = useLongPress({
    primaryAction,
    disabled,
    moveTolerancePx: moveTolerancePx ?? DESK_DRAG_THRESHOLD_PX,
    dragThresholdPx: dragThresholdPx ?? DESK_DRAG_THRESHOLD_PX,
    onDragStart:
      controller === null
        ? undefined
        : (info) => {
            controller.startDrag(
              { kind, id, title, handle, bookId },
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

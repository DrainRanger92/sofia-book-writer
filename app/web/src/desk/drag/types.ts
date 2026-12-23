import type {
  DeskDragItem,
  DeskDragKind,
  DeskDropTarget,
} from "./dragGeometry";

/** Текущее состояние активного перетаскивания для ghost-слоя. */
export interface DeskDragState {
  readonly kind: DeskDragKind;
  readonly id: string;
  readonly title: string | undefined;
  /** Ручка порядка главы (только вставка в своей книге). */
  readonly handle: boolean;
  /** Книга главы для проверки own-book у ручки порядка. */
  readonly bookId: string | null;
  readonly source: HTMLElement;
  /** Элемент-образец ghost: у ручки — тело той же строки главы. */
  readonly ghostSource: HTMLElement;
  readonly x: number;
  readonly y: number;
  readonly offsetX: number;
  readonly offsetY: number;
  readonly width: number;
  readonly height: number;
  readonly drop: DeskDropTarget | null;
  /** Номер перетаскивания: меняется при каждом новом drag (клон ghost). */
  readonly nonce: number;
}

/** Результат броска: кому и в какую зону (drop-действия подключают T-030/T-031). */
export interface DeskDropResult {
  readonly item: DeskDragItem;
  readonly drop: DeskDropTarget;
  readonly x: number;
  readonly y: number;
  /** Элемент-источник drag: куда вернуть фокус после drop-действия. */
  readonly source?: HTMLElement | undefined;
}

/** Стабильный контроллер жестов «Стола» (не пересоздаётся на движениях). */
export interface DeskDragController {
  readonly getState: () => DeskDragState | null;
  readonly startDrag: (
    item: DeskDragItem,
    source: HTMLElement,
    x: number,
    y: number,
  ) => void;
  readonly moveDrag: (x: number, y: number) => DeskDropTarget | null;
  readonly endDrag: (x: number, y: number) => DeskDropResult | null;
  readonly cancelDrag: () => void;
}

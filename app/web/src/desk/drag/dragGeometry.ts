/**
 * Чистая геометрия перетаскивания «Стола» (specs/011-sofia-desk/spec.md §7,
 * plan.md §3.1, T-029).
 *
 * Здесь нет React и сети: пороги жеста, поиск зоны броска по координатам,
 * допустимые зоны по виду элемента (книга — только корзина и «В чат»),
 * отсутствие вставки `ins-before`/`ins-after` у тела главы (порядок — ручка
 * T-003) и автопрокрутка списка у краёв.
 * В браузере зона определяется `document.elementFromPoint` (верхний элемент
 * под пальцем) с приоритетом геометрии зон `DragLayer` (они лежат под
 * `pointer-events: none`), а в jsdom/тестах — по прямоугольникам
 * `[data-drop]`, поэтому логика проверяема без настоящего layout.
 */
export const DESK_DRAG_THRESHOLD_PX = 8;
export const DESK_DRAG_LONG_PRESS_MS = 520;
export const DESK_DRAG_LIFT_PX = 46;
export const DESK_DRAG_AUTOSCROLL_EDGE_PX = 46;
export const DESK_DRAG_AUTOSCROLL_STEP_PX = 16;
export const DESK_DRAG_AUTOSCROLL_MARGIN_PX = 24;

export const DESK_DROP_ZONES = [
  "chapter",
  "book",
  "drafts",
  "trash",
  "send",
  "cloud",
  "newbook",
] as const;

export type DeskDropZone = (typeof DESK_DROP_ZONES)[number];
export type DeskDragKind = "book" | "chapter" | "sheet";
export type DeskInsertSide = "before" | "after";

export const DESK_DRAG_KINDS: readonly DeskDragKind[] = [
  "book",
  "chapter",
  "sheet",
];

export function isDeskDropZone(value: unknown): value is DeskDropZone {
  return (
    typeof value === "string" &&
    (DESK_DROP_ZONES as readonly string[]).includes(value)
  );
}

export function isDeskInsertSide(value: unknown): value is DeskInsertSide {
  return value === "before" || value === "after";
}

export interface DeskDragItem {
  readonly kind: DeskDragKind;
  readonly id: string;
  readonly title?: string | undefined;
  /** Перетаскивание за ручку порядка: только `ins-before`/`ins-after` в своей книге. */
  readonly handle?: boolean | undefined;
  /** Книга главы для ручки порядка (если не задана — берётся из `[data-book-id]`). */
  readonly bookId?: string | null | undefined;
}

export interface DeskDropTarget {
  readonly zone: DeskDropZone;
  readonly element: HTMLElement;
  readonly id: string | null;
  readonly insert: DeskInsertSide | null;
}

export interface DeskRectLike {
  readonly top: number;
  readonly bottom: number;
  readonly left: number;
  readonly right: number;
  readonly width: number;
  readonly height: number;
}

/** Маркер строки главы (ручка и тело лежат в одном контейнере). */
export const DESK_CHAPTER_ROW_ATTR = "data-chapter-row";

/**
 * Тело главы той же строки, что и кнопка-ручка `⋮⋮`: цель `chapter` для
 * координаты над колонкой ручки и источник ghost «как при drag за тело».
 * В реальной разметке строка помечена `[data-chapter-row]`; для разметки без
 * маркера берётся ближайший родитель с телом главы.
 */
export function chapterRowBodyForHandle(
  handle: HTMLElement,
): HTMLElement | null {
  const row = handle.closest<HTMLElement>(`[${DESK_CHAPTER_ROW_ATTR}]`);
  const scope = row ?? handle.parentElement;
  if (scope === null) {
    return null;
  }
  const body = scope.querySelector<HTMLElement>(
    '[data-drop="chapter"][data-id]',
  );
  if (body === null || body === handle) {
    return null;
  }
  return body;
}

function rectContains(rect: DeskRectLike, x: number, y: number): boolean {
  if (rect.width <= 0 || rect.height <= 0) {
    return false;
  }
  return (
    x >= rect.left &&
    x <= rect.right &&
    y >= rect.top &&
    y <= rect.bottom
  );
}

function isHiddenElement(element: HTMLElement): boolean {
  return (
    element.closest("[hidden]") !== null ||
    element.closest('[aria-hidden="true"]') !== null
  );
}

/**
 * Допустимые зоны для вида перетаскиваемого элемента. Книга бросается только
 * в корзину и «В чат»; ручка порядка главы — только на позицию главы своей
 * книги (`ins-before`/`ins-after`), поэтому остальные зоны для неё
 * игнорируются и не подсвечиваются. Тело главы и лист сохраняют прежние зоны
 * (тело главы порядок не меняет).
 */
function isZoneAllowedForKind(
  zone: DeskDropZone,
  kind: DeskDragKind | undefined,
  handle: boolean,
): boolean {
  if (handle) {
    return zone === "chapter";
  }
  if (kind === "book") {
    return zone === "trash" || zone === "send";
  }
  return true;
}

export interface ResolveDropTargetOptions {
  readonly kind?: DeskDragKind | undefined;
  readonly id?: string | undefined;
  /** Ручка порядка главы: только позиции глав своей книги (`ins-*`). */
  readonly handle?: boolean | undefined;
  /** Книга перетаскиваемой главы для проверки «своя книга». */
  readonly bookId?: string | null | undefined;
  /** Корень поиска (по умолчанию `document`). */
  readonly root?: ParentNode | null | undefined;
}

function normalizeBookId(value: string | null | undefined): string | null {
  const trimmed = value?.trim() ?? "";
  return trimmed === "" ? null : trimmed;
}

function elementBookId(element: HTMLElement): string | null {
  return normalizeBookId(
    element.closest<HTMLElement>("[data-book-id]")?.dataset.bookId,
  );
}

function insertSideAt(y: number, rect: DeskRectLike): DeskInsertSide {
  return y < rect.top + rect.height / 2 ? "before" : "after";
}

function targetFromElement(
  element: HTMLElement,
  options: ResolveDropTargetOptions,
  rect: DeskRectLike,
  y: number,
): DeskDropTarget | null {
  const zone = element.dataset.drop;
  const handle = options.handle === true;
  if (!isDeskDropZone(zone) || !isZoneAllowedForKind(zone, options.kind, handle)) {
    return null;
  }
  const sourceId = normalizeBookId(options.id);
  const targetId = normalizeBookId(element.dataset.id);
  let insert: DeskInsertSide | null = null;
  if (handle) {
    // Ручка переставляет только внутри своей книги и не бросается на себя.
    if (sourceId !== null && targetId === sourceId) {
      return null;
    }
    const sourceBookId = normalizeBookId(options.bookId);
    const targetBookId = elementBookId(element);
    if (
      (sourceBookId !== null || targetBookId !== null) &&
      sourceBookId !== targetBookId
    ) {
      return null;
    }
    insert = insertSideAt(y, rect);
  } else if (zone === "chapter" && options.kind === "chapter") {
    // Тело главы порядок не меняет: строка своей книги и собственная строка —
    // no-op, цель не подсвечивается и ins-before/ins-after не получает.
    // Перенос на главу другой книги остаётся целью (move-to-book).
    if (sourceId !== null && targetId === sourceId) {
      return null;
    }
    const sourceBookId = normalizeBookId(options.bookId);
    const targetBookId = elementBookId(element);
    if (
      sourceBookId !== null &&
      targetBookId !== null &&
      sourceBookId === targetBookId
    ) {
      return null;
    }
  }
  return {
    zone,
    element,
    id: targetId,
    // Тело главы переносит (книга/лента/чат/корзина), но порядок не меняет и
    // не показывает ins-before/ins-after: перестановка — ручка T-003.
    insert,
  };
}

const DRAG_LAYER_SELECTOR = "[data-desk-drag-layer]";

interface GeometryHit {
  readonly element: HTMLElement;
  readonly rect: DeskRectLike;
  readonly area: number;
}

/**
 * Зона броска под точкой `(x, y)`: `chapter`, `book`, `drafts`, `trash`,
 * `send`, `cloud` или `newbook`. Скрытые (`hidden`/`aria-hidden`) зоны не
 * рассматриваются; при нескольких кандидатах выбирается самая маленькая
 * видимая область (вложенные строки/зоны приоритетнее контейнеров).
 *
 * Зоны `DragLayer` (корзина и «в чат») живут в слое с `pointer-events: none`,
 * поэтому `document.elementFromPoint` их не видит и возвращает строку/ленту
 * под ними. Их геометрия проверяется приоритетно: если точка внутри такой
 * зоны, выбирается она, а не элемент под слоем. Для остальных зон в браузере
 * верхний элемент под пальцем имеет приоритет, а в jsdom/тестах остаётся
 * перебор прямоугольников.
 */
export function resolveDropTarget(
  x: number,
  y: number,
  options: ResolveDropTargetOptions = {},
): DeskDropTarget | null {
  const root = options.root ?? (typeof document === "undefined" ? null : document);
  if (root === null) {
    return null;
  }

  const handle = options.handle === true;
  let best: GeometryHit | null = null;
  let bestLayer: GeometryHit | null = null;
  const candidates = root.querySelectorAll<HTMLElement>(
    handle
      ? '[data-drop], [data-drag-handle="chapter"], [data-chapter-row]'
      : "[data-drop]",
  );

  for (const element of Array.from(candidates)) {
    if (isHiddenElement(element)) {
      continue;
    }
    let targetElement = element;
    let zone = element.dataset.drop;
    if (!isDeskDropZone(zone)) {
      const isHandleRow =
        handle &&
        (element.getAttribute("data-drag-handle") === "chapter" ||
          element.hasAttribute(DESK_CHAPTER_ROW_ATTR));
      if (isHandleRow) {
        // Колонка ручки `⋮⋮`/строка главы — цель `chapter` её тела.
        const body = chapterRowBodyForHandle(element);
        if (body === null || isHiddenElement(body)) {
          continue;
        }
        targetElement = body;
        zone = body.dataset.drop;
      } else {
        continue;
      }
    }
    if (!isDeskDropZone(zone)) {
      continue;
    }
    const rect = element.getBoundingClientRect();
    if (!rectContains(rect, x, y)) {
      continue;
    }
    const area = rect.width * rect.height;
    // Зоны слоя `DragLayer` (`trash`/`send`) лежат под `pointer-events: none`,
    // поэтому любое попадание в них перехватывает бросок: недопустимая для
    // вида/ручки зона отменяет drop, а не проваливается на строку под слоем.
    if (element.closest(DRAG_LAYER_SELECTOR) !== null) {
      if (bestLayer === null || area <= bestLayer.area) {
        bestLayer = { element, rect, area };
      }
      continue;
    }
    if (!isZoneAllowedForKind(zone, options.kind, handle)) {
      continue;
    }
    if (targetFromElement(targetElement, options, rect, y) === null) {
      continue;
    }
    const hit: GeometryHit = { element: targetElement, rect, area };
    if (best === null || area <= best.area) {
      best = hit;
    }
  }

  if (bestLayer !== null) {
    return targetFromElement(
      bestLayer.element,
      options,
      bestLayer.rect,
      y,
    );
  }

  // Браузер: верхний элемент под пальцем (ghost имеет pointer-events: none).
  if (
    typeof document !== "undefined" &&
    typeof document.elementFromPoint === "function"
  ) {
    let topmost: Element | null = null;
    try {
      topmost = document.elementFromPoint(x, y);
    } catch {
      topmost = null;
    }
    if (topmost !== null) {
      const closest = topmost.closest("[data-drop]");
      if (closest instanceof HTMLElement && !isHiddenElement(closest)) {
        const zone = closest.dataset.drop;
        if (
          !isDeskDropZone(zone) ||
          !isZoneAllowedForKind(zone, options.kind, handle)
        ) {
          return null;
        }
        return targetFromElement(
          closest,
          options,
          closest.getBoundingClientRect(),
          y,
        );
      }
      if (handle) {
        const handleElement =
          topmost.closest<HTMLElement>('[data-drag-handle="chapter"]') ??
          topmost.closest<HTMLElement>(`[${DESK_CHAPTER_ROW_ATTR}]`);
        if (handleElement !== null && !isHiddenElement(handleElement)) {
          const body = chapterRowBodyForHandle(handleElement);
          if (body === null || isHiddenElement(body)) {
            return null;
          }
          return targetFromElement(
            body,
            options,
            handleElement.getBoundingClientRect(),
            y,
          );
        }
      }
    }
  }

  if (best === null) {
    return null;
  }
  return targetFromElement(best.element, options, best.rect, y);
}

export interface AutoScrollHit {
  readonly container: HTMLElement;
  readonly direction: -1 | 1;
  readonly delta: number;
}

const SCROLLABLE_SELECTOR =
  ".desk-booklist, .desk-tray__panel, [data-desk-scroll]";

/**
 * Автопрокрутка списка под пальцем у верхнего/нижнего края: шаг 16 px за
 * событие движения, как в макете. На краю списка `scrollTop` не уходит в
 * отрицательные значения; вне горизонтальной области списка не трогаем.
 */
export function autoScrollAt(
  x: number,
  y: number,
  root: ParentNode | null | undefined = typeof document === "undefined"
    ? null
    : document,
): AutoScrollHit | null {
  if (root === null || root === undefined) {
    return null;
  }
  let hit: AutoScrollHit | null = null;
  for (const container of Array.from(
    root.querySelectorAll<HTMLElement>(SCROLLABLE_SELECTOR),
  )) {
    if (isHiddenElement(container)) {
      continue;
    }
    const rect = container.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) {
      continue;
    }
    if (
      x < rect.left - DESK_DRAG_AUTOSCROLL_MARGIN_PX ||
      x > rect.right + DESK_DRAG_AUTOSCROLL_MARGIN_PX
    ) {
      continue;
    }
    let direction: -1 | 1 | null = null;
    if (
      y >= rect.top &&
      y <= rect.top + DESK_DRAG_AUTOSCROLL_EDGE_PX
    ) {
      direction = -1;
    } else if (
      y >= rect.bottom - DESK_DRAG_AUTOSCROLL_EDGE_PX &&
      y <= rect.bottom + DESK_DRAG_AUTOSCROLL_MARGIN_PX
    ) {
      direction = 1;
    }
    if (direction === null) {
      continue;
    }
    const delta = direction * DESK_DRAG_AUTOSCROLL_STEP_PX;
    const next = Math.max(0, container.scrollTop + delta);
    container.scrollTop = next;
    hit = { container, direction, delta };
  }
  return hit;
}

/** Класс активной подсветки зоны броска. */
export const DESK_DROP_OVER_CLASS = "over";
/** Классы индикатора вставки главы. */
export const DESK_INSERT_BEFORE_CLASS = "ins-before";
export const DESK_INSERT_AFTER_CLASS = "ins-after";
/** Класс приглушённого исходника во время drag. */
export const DESK_DRAG_SOURCE_CLASS = "drag-src";
/** Класс ghost-копии в портале. */
export const DESK_DRAG_GHOST_CLASS = "drag-ghost";

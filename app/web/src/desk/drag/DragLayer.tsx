import { useEffect, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Icon } from "../../components/Icon";
import { DESK_DRAG_LIFT_PX, DESK_DRAG_SOURCE_CLASS } from "./dragGeometry";
import type { DeskDragState } from "./types";

export const DESK_DRAG_TRASH_LABEL = "удалить";
export const DESK_DRAG_SEND_LABEL = "в чат";
export const DESK_DRAG_LAYER_ATTR = "data-desk-drag-layer";
export const DESK_DRAG_GHOST_ATTR = "data-drag-ghost";

const FOCUSABLE_CLONE_SELECTOR = [
  "button",
  "input",
  "select",
  "textarea",
  "a[href]",
  "[tabindex]",
].join(", ");

/**
 * Убирает из клона id/зоны/фокус и состояние приглушения исходника
 * (`drag-src` + inline `opacity`), чтобы ghost не была целью drop, не ловила
 * Tab и рендерилась приподнятой видимой копией, а не полупрозрачной.
 */
function sanitizeGhostClone(clone: HTMLElement): void {
  clone.classList.remove(DESK_DRAG_SOURCE_CLASS);
  clone.style.removeProperty("opacity");
  clone.removeAttribute("id");
  clone.setAttribute("aria-hidden", "true");
  clone.setAttribute("inert", "");
  clone.removeAttribute("data-drop");
  clone.removeAttribute("data-drag");
  clone.removeAttribute("data-drag-handle");
  clone.removeAttribute("data-id");
  clone.removeAttribute("data-book-id");
  clone.removeAttribute("data-chapter-id");
  clone.removeAttribute("data-chapter-row");
  for (const element of Array.from(
    clone.querySelectorAll<HTMLElement>(
      "[id],[data-drop],[data-drag],[data-drag-handle],[data-id],[data-book-id],[data-chapter-id],[data-chapter-row]",
    ),
  )) {
    element.removeAttribute("id");
    element.removeAttribute("data-drop");
    element.removeAttribute("data-drag");
    element.removeAttribute("data-drag-handle");
    element.removeAttribute("data-id");
    element.removeAttribute("data-book-id");
    element.removeAttribute("data-chapter-id");
    element.removeAttribute("data-chapter-row");
  }
  for (const element of Array.from(
    clone.querySelectorAll<HTMLElement>(`.${DESK_DRAG_SOURCE_CLASS}`),
  )) {
    element.classList.remove(DESK_DRAG_SOURCE_CLASS);
    element.style.removeProperty("opacity");
  }
  for (const element of Array.from(
    clone.querySelectorAll<HTMLElement>(FOCUSABLE_CLONE_SELECTOR),
  )) {
    element.tabIndex = -1;
  }
}

export interface DragLayerProps {
  readonly drag: DeskDragState | null;
}

/**
 * Портальный слой перетаскивания: ghost-копия исходного элемента (подъём
 * −46 px от пальца), корзина внизу (`right: 104px`) и зона «в чат» сверху
 * справа. Копия строится безопасным `cloneNode(true)` без небезопасной
 * вставки разметки; исходные данные/`initData` не дублируются, id и
 * drop-атрибуты снимаются.
 * Подсветка активной зоны — класс `over` и `data-zone-active`.
 */
export function DragLayer({ drag }: DragLayerProps): ReactNode {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const nonce = drag?.nonce ?? null;
  const source = drag?.ghostSource ?? drag?.source ?? null;

  useEffect(() => {
    const host = hostRef.current;
    if (host === null || source === null) {
      return;
    }
    const clone = source.cloneNode(true) as HTMLElement;
    sanitizeGhostClone(clone);
    clone.classList.add("desk-drag-ghost__content");
    host.replaceChildren(clone);
    return () => {
      host.replaceChildren();
    };
  }, [nonce, source]);

  if (typeof document === "undefined" || drag === null) {
    return null;
  }

  const left = drag.x - drag.offsetX;
  const top = drag.y - drag.offsetY - DESK_DRAG_LIFT_PX;
  // Ручка порядка переставляет только внутри своей книги: корзина и «в чат»
  // для неё не рендерятся и не становятся целями. Тело, лист и книга
  // сохраняют прежние зоны.
  const showZones = drag.handle !== true;
  const trashOver = showZones && drag.drop?.zone === "trash";
  const sendOver = showZones && drag.drop?.zone === "send";
  const sendClass = sendOver
    ? "desk-dropzone desk-dropzone--send over"
    : "desk-dropzone desk-dropzone--send";
  const trashClass = trashOver
    ? "desk-dropzone desk-dropzone--trash over"
    : "desk-dropzone desk-dropzone--trash";

  return createPortal(
    <div className="desk-drag-layer" data-desk-drag-layer="">
      {showZones ? (
        <>
          <div
            className={sendClass}
            data-drop="send"
            data-zone-active={sendOver ? "true" : undefined}
            role="presentation"
          >
            <Icon name="send" />
            <span>{DESK_DRAG_SEND_LABEL}</span>
          </div>
          <div
            className={trashClass}
            data-drop="trash"
            data-zone-active={trashOver ? "true" : undefined}
            role="presentation"
          >
            <Icon name="delete" />
            <span>{DESK_DRAG_TRASH_LABEL}</span>
          </div>
        </>
      ) : null}
      <div
        ref={hostRef}
        className="drag-ghost desk-drag-ghost"
        data-drag-ghost={drag.kind}
        data-drag-kind={drag.kind}
        data-drag-id={drag.id}
        data-lift="true"
        aria-hidden="true"
        style={{
          left: `${String(left)}px`,
          top: `${String(top)}px`,
          width: drag.width > 0 ? `${String(drag.width)}px` : undefined,
          height: drag.height > 0 ? `${String(drag.height)}px` : undefined,
        }}
      />
    </div>,
    document.body,
  );
}

/**
 * Общие фейковые touch-жесты для компонентных тестов «Стола» (спека 012,
 * T-003): касание с pointer-событием типа `touch` и параллельным
 * `TouchEvent`, короткое удержание, движение, отпускание и быстрый свайп.
 *
 * Сеть и реальный layout не нужны: координаты и прямоугольники элементов
 * задаются `mockRect`, время — фейковыми таймерами вызывающего теста.
 */
import { act, fireEvent } from "@testing-library/react";
import { vi } from "vitest";

export const TOUCH_ID = 1;

export interface TouchPointLike {
  readonly identifier: number;
  readonly clientX: number;
  readonly clientY: number;
  readonly pageX: number;
  readonly pageY: number;
}

export function touchPoint(
  x: number,
  y: number,
  identifier = TOUCH_ID,
): TouchPointLike {
  return {
    identifier,
    clientX: x,
    clientY: y,
    pageX: x,
    pageY: y,
  };
}

export function mockRect(
  element: Element,
  rect: { left: number; top: number; width: number; height: number },
): void {
  const full: DOMRect = {
    x: rect.left,
    y: rect.top,
    left: rect.left,
    top: rect.top,
    width: rect.width,
    height: rect.height,
    right: rect.left + rect.width,
    bottom: rect.top + rect.height,
    toJSON: () => ({}),
  };
  vi.spyOn(element, "getBoundingClientRect").mockReturnValue(full);
}

export function pointerTouchDown(
  target: Element,
  x: number,
  y: number,
  pointerId = TOUCH_ID,
): boolean {
  return fireEvent.pointerDown(target, {
    button: 0,
    isPrimary: true,
    pointerId,
    pointerType: "touch",
    clientX: x,
    clientY: y,
  });
}

export function pointerTouchMove(
  target: Element | Window,
  x: number,
  y: number,
  pointerId = TOUCH_ID,
): boolean {
  return fireEvent.pointerMove(target, {
    pointerId,
    pointerType: "touch",
    clientX: x,
    clientY: y,
  });
}

export function pointerTouchUp(
  target: Element | Window,
  x: number,
  y: number,
  pointerId = TOUCH_ID,
): boolean {
  return fireEvent.pointerUp(target, {
    pointerId,
    pointerType: "touch",
    clientX: x,
    clientY: y,
  });
}

export function touchStart(
  target: Element | Window,
  x: number,
  y: number,
  identifier = TOUCH_ID,
): boolean {
  const point = touchPoint(x, y, identifier);
  return fireEvent.touchStart(target, {
    touches: [point],
    targetTouches: [point],
    changedTouches: [point],
  });
}

export function touchMove(
  target: Element | Window,
  x: number,
  y: number,
  identifier = TOUCH_ID,
): boolean {
  const point = touchPoint(x, y, identifier);
  return fireEvent.touchMove(target, {
    touches: [point],
    targetTouches: [point],
    changedTouches: [point],
  });
}

export function touchEnd(
  target: Element | Window,
  x: number,
  y: number,
  identifier = TOUCH_ID,
): boolean {
  const point = touchPoint(x, y, identifier);
  return fireEvent.touchEnd(target, {
    touches: [],
    targetTouches: [],
    changedTouches: [point],
  });
}

export function touchCancel(
  target: Element | Window,
  x: number,
  y: number,
  identifier = TOUCH_ID,
): boolean {
  const point = touchPoint(x, y, identifier);
  return fireEvent.touchCancel(target, {
    touches: [],
    targetTouches: [],
    changedTouches: [point],
  });
}

export async function advanceTimers(ms: number): Promise<void> {
  await act(async () => {
    vi.advanceTimersByTime(ms);
  });
}

/**
 * Реалистичное начало касания: браузер шлёт `pointerdown` с
 * `pointerType: "touch"` и `touchstart`.
 */
export function touchPress(
  target: Element,
  x: number,
  y: number,
): { readonly pointerDownAllowed: boolean; readonly touchStartAllowed: boolean } {
  const pointerDownAllowed = pointerTouchDown(target, x, y);
  const touchStartAllowed = touchStart(target, x, y);
  return { pointerDownAllowed, touchStartAllowed };
}

/**
 * Начало удержания: касание + ожидание короткого удержания T-002
 * (`TOUCH_DRAG_HOLD_MS`). После этого смещение >8 px переводит жест в drag.
 */
export async function beginTouchHold(
  target: Element,
  x: number,
  y: number,
  holdMs: number,
): Promise<void> {
  touchPress(target, x, y);
  await advanceTimers(holdMs);
}

/**
 * Движение пальца: браузер шлёт `pointermove`, затем `touchmove`.
 * Возвращает результаты `dispatchEvent`: `false` означает, что обработчик
 * вызвал `preventDefault` (прокрутка подавлена).
 */
export function touchDragMove(
  x: number,
  y: number,
): { readonly pointerMoveAllowed: boolean; readonly touchMoveAllowed: boolean } {
  const pointerMoveAllowed = pointerTouchMove(window, x, y);
  const touchMoveAllowed = touchMove(window, x, y);
  return { pointerMoveAllowed, touchMoveAllowed };
}

/** Завершение касания: `pointerup`, затем `touchend`. */
export function touchRelease(x: number, y: number): void {
  pointerTouchUp(window, x, y);
  touchEnd(window, x, y);
}

/**
 * Быстрый вертикальный свайп до короткого удержания: касание, небольшое
 * ожидание (< удержания) и смещение >8 px. Не должен запускать drag и
 * вызывать `preventDefault`.
 */
export async function quickTouchSwipe(
  target: Element,
  startX: number,
  startY: number,
  endX: number,
  endY: number,
  beforeMoveMs = 60,
): Promise<{
  readonly pointerDownAllowed: boolean;
  readonly touchStartAllowed: boolean;
  readonly pointerMoveAllowed: boolean;
  readonly touchMoveAllowed: boolean;
}> {
  const press = touchPress(target, startX, startY);
  await advanceTimers(beforeMoveMs);
  const move = touchDragMove(endX, endY);
  return {
    pointerDownAllowed: press.pointerDownAllowed,
    touchStartAllowed: press.touchStartAllowed,
    pointerMoveAllowed: move.pointerMoveAllowed,
    touchMoveAllowed: move.touchMoveAllowed,
  };
}

export function dragLayer(): HTMLElement | null {
  return document.querySelector<HTMLElement>("[data-desk-drag-layer]");
}

export function ghostContent(): HTMLElement | null {
  return document.querySelector<HTMLElement>(
    "[data-desk-drag-layer] .desk-drag-ghost__content",
  );
}

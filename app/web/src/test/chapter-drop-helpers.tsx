/**
 * Общие помощники тестов drop-действий главы «Стола» (T-031): фейковый
 * сервер с тремя главами в активной книге, рендер «Стола» без сети,
 * прямоугольники/жесты указателя и проверка порядка глав.
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { expect, vi } from "vitest";
import type { ChapterTextResponse } from "@contracts";
import { ApiClient } from "../api/client";
import { ApiClientProvider } from "../api/context";
import { createAppQueryClient, queryKeys } from "../api/query";
import { TelegramProvider } from "../telegram/context";
import { fakeTelegramWithBack, TEST_INIT_DATA } from "./fakes";
import {
  ACTION_BOOK_A,
  DeskActionFakeServer,
  actionFakeBooks,
} from "./desk-actions-fakes";
import { testChapter } from "./drafts-fakes";
import { DeskScreen } from "../desk/DeskScreen";
import { DeskOverlayStack } from "../desk/DeskOverlayStack";
import {
  DeskOfflineProvider,
  type DeskOfflineEnvironment,
} from "../desk/offline";
import {
  useChapterDropActions,
  type ChapterDropActions,
} from "../desk/chapterDropActions";
import type { PushDeskToast } from "../desk/attachFlow";
import { DESK_PATH } from "../desk/paths";

export const ACTION_CHAPTER_A3 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3";
export const TEST_OWNER_SCOPE = "v1-chapter-drop-owner";
export const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
export const UNAVAILABLE = "Сервис временно недоступен.";
export const CONFLICT_MESSAGE = "Глава уже изменилась. Попробуйте ещё раз.";

export interface SimpleRect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

export function makeServer(): DeskActionFakeServer {
  const { books, chaptersByBook } = actionFakeBooks();
  const bookAChapters = chaptersByBook.get(ACTION_BOOK_A) ?? [];
  bookAChapters.push(
    testChapter(
      ACTION_CHAPTER_A3,
      "Третья глава",
      2,
      "Текст третьей главы.",
    ),
  );
  return new DeskActionFakeServer({ books, chaptersByBook });
}

export function renderDesk(
  server: DeskActionFakeServer,
  offlineEnvironment?: DeskOfflineEnvironment,
) {
  const telegram = {
    ...fakeTelegramWithBack(TEST_INIT_DATA),
    ownerScope: TEST_OWNER_SCOPE,
  };
  const client = new ApiClient({
    getInitData: () => TEST_INIT_DATA,
    fetchImpl: server.fetch as typeof fetch,
  });
  const queryClient = createAppQueryClient();
  const result = render(
    <TelegramProvider context={telegram}>
      <ApiClientProvider client={client}>
        <QueryClientProvider client={queryClient}>
          <MemoryRouter initialEntries={[DESK_PATH]}>
            <DeskScreen offlineEnvironment={offlineEnvironment} />
          </MemoryRouter>
        </QueryClientProvider>
      </ApiClientProvider>
    </TelegramProvider>,
  );
  return { ...result, queryClient, server };
}

export type TestToast = Parameters<PushDeskToast>[0];

interface ChapterDropProbeProps {
  readonly onActions: (actions: ChapterDropActions) => void;
  readonly pushToast: (toast: TestToast) => void;
}

function ChapterDropProbe({
  onActions,
  pushToast,
}: ChapterDropProbeProps): ReactNode {
  const actions = useChapterDropActions({ pushToast });
  onActions(actions);
  return null;
}

/**
 * Прямой харнесс `useChapterDropActions` для проверки drop-логики главы без
 * UI-источника drag: используется для перестановки по `ins-before`/`ins-after`
 * (ручка порядка — T-003), пока тело главы порядок не меняет.
 */
export function renderChapterDropActions(
  server: DeskActionFakeServer,
  offlineEnvironment?: DeskOfflineEnvironment,
) {
  const telegram = {
    ...fakeTelegramWithBack(TEST_INIT_DATA),
    ownerScope: TEST_OWNER_SCOPE,
  };
  const client = new ApiClient({
    getInitData: () => TEST_INIT_DATA,
    fetchImpl: server.fetch as typeof fetch,
  });
  const queryClient = createAppQueryClient();
  const toasts: TestToast[] = [];
  let current: ChapterDropActions | null = null;
  const result = render(
    <TelegramProvider context={telegram}>
      <ApiClientProvider client={client}>
        <QueryClientProvider client={queryClient}>
          <DeskOverlayStack renderOverlay={() => null}>
            <DeskOfflineProvider
              environment={offlineEnvironment}
              onToast={(toast) => {
                toasts.push(toast);
              }}
            >
              <ChapterDropProbe
                onActions={(actions) => {
                  current = actions;
                }}
                pushToast={(toast) => {
                  toasts.push(toast);
                }}
              />
            </DeskOfflineProvider>
          </DeskOverlayStack>
        </QueryClientProvider>
      </ApiClientProvider>
    </TelegramProvider>,
  );
  return {
    ...result,
    server,
    queryClient,
    toasts,
    actions: (): ChapterDropActions => {
      if (current === null) {
        throw new Error("Харнесс drop-действий главы не отрисован");
      }
      return current;
    },
  };
}

/** Кэш структуры книги из состояния фейкового сервера (для прямого drop). */
export function seedStructureCache(
  queryClient: ReturnType<typeof createAppQueryClient>,
  server: DeskActionFakeServer,
  bookId: string,
): void {
  const book = server.books.find((entry) => entry.id === bookId);
  if (book === undefined) {
    throw new Error(`Нет книги ${bookId}`);
  }
  const chapters = [...(server.chaptersByBook.get(bookId) ?? [])]
    .sort((left, right) => left.position - right.position)
    .map((chapter) => ({
      id: chapter.id,
      title: chapter.title,
      position: chapter.position,
      wordCount: chapter.wordCount,
    }));
  queryClient.setQueryData(queryKeys.structure(bookId), {
    book: { ...book, isActive: book.id === server.activeBookId },
    activeChapterId: server.activeChapterByBook.get(bookId) ?? null,
    chapters,
    totalWords: chapters.reduce((sum, chapter) => sum + chapter.wordCount, 0),
  });
}

/** Синтетический результат drop ручки главы на позицию вставки (T-003). */
export function chapterDropOnPosition(
  chapterId: string,
  targetId: string,
  insert: "before" | "after",
  bookId = ACTION_BOOK_A,
): Parameters<ChapterDropActions["handleDrop"]>[0] {
  const source = document.createElement("button");
  source.dataset.bookId = bookId;
  const target = document.createElement("button");
  target.dataset.bookId = bookId;
  target.dataset.id = targetId;
  target.dataset.chapterId = targetId;
  return {
    item: { kind: "chapter", id: chapterId, title: "Глава", handle: true },
    drop: {
      zone: "chapter",
      element: target,
      id: targetId,
      insert,
    },
    x: 0,
    y: 0,
    source,
  };
}

export function mockRect(element: Element, rect: SimpleRect): void {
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

export async function openBooks(): Promise<void> {
  const cloud = await screen.findByRole("button", { name: "Книги и главы" });
  if (cloud.getAttribute("aria-expanded") !== "true") {
    fireEvent.click(cloud);
  }
  await screen.findByRole("button", { name: "1. Первая глава" });
}

export function chapterButton(position: number, title: string): HTMLElement {
  return screen.getByRole("button", { name: `${position}. ${title}` });
}

/** Кнопка-ручка порядка у строки главы: «Переставить главу «…»». */
export function chapterHandleButton(title: string): HTMLElement {
  return screen.getByRole("button", {
    name: `Переставить главу «${title}»`,
  });
}

export async function bookHead(title: string): Promise<HTMLElement> {
  const node = await screen.findByText(title, {
    selector: ".desk-book__title",
  });
  const head = node.closest("button");
  if (!(head instanceof HTMLElement)) {
    throw new Error(`Нет заголовка книги ${title}`);
  }
  return head;
}

export function startChapterDrag(source: HTMLElement): void {
  mockRect(source, { left: 10, top: 500, width: 300, height: 44 });
  fireEvent.pointerDown(source, {
    button: 0,
    isPrimary: true,
    pointerId: 1,
    clientX: 30,
    clientY: 515,
  });
  fireEvent.pointerMove(window, {
    pointerId: 1,
    clientX: 60,
    clientY: 515,
  });
  expect(document.querySelector("[data-desk-drag-layer]")).not.toBeNull();
}

/** Drop ручки порядка на позицию главы своей книги (ждёт ins-before/after). */
export function dropChapterHandleOnChapter(
  source: HTMLElement,
  target: HTMLElement,
  side: "before" | "after",
  targetRect: SimpleRect = { left: 0, top: 200, width: 300, height: 44 },
): void {
  startChapterDrag(source);
  mockRect(target, targetRect);
  const x = targetRect.left + targetRect.width / 2;
  const y =
    side === "before"
      ? targetRect.top + 8
      : targetRect.top + targetRect.height - 8;
  fireEvent.pointerMove(window, { pointerId: 1, clientX: x, clientY: y });
  expect(target).toHaveClass("over", `ins-${side}`);
  fireEvent.pointerUp(window, { pointerId: 1, clientX: x, clientY: y });
  expect(document.querySelector("[data-desk-drag-layer]")).toBeNull();
}

/** Drop ручки на запрещённую зону: без подсветки/индикаторов и без действий. */
export function dropChapterHandleOnForbiddenRect(
  source: HTMLElement,
  selector: string,
  rect: SimpleRect,
): void {
  startChapterDrag(source);
  const x = rect.left + rect.width / 2;
  const y = rect.top + rect.height / 2;
  const target = document.querySelector<HTMLElement>(selector);
  if (target === null) {
    // При drag за ручку зоны корзины и «в чат» не рендерятся вовсе: проверяем
    // их отсутствие в слое и отмену броска в их координатах.
    expect(
      selector === '[data-drop="trash"]' || selector === '[data-drop="send"]',
      selector,
    ).toBe(true);
    const layer = document.querySelector<HTMLElement>(
      "[data-desk-drag-layer]",
    );
    expect(layer).not.toBeNull();
    expect(layer?.querySelector(selector)).toBeNull();
    fireEvent.pointerMove(window, { pointerId: 1, clientX: x, clientY: y });
    fireEvent.pointerUp(window, { pointerId: 1, clientX: x, clientY: y });
    expect(document.querySelector("[data-desk-drag-layer]")).toBeNull();
    return;
  }
  mockRect(target, rect);
  fireEvent.pointerMove(window, { pointerId: 1, clientX: x, clientY: y });
  expect(target).not.toHaveClass("over");
  expect(target).not.toHaveClass("ins-before");
  expect(target).not.toHaveClass("ins-after");
  fireEvent.pointerUp(window, { pointerId: 1, clientX: x, clientY: y });
  expect(document.querySelector("[data-desk-drag-layer]")).toBeNull();
}

export function dropChapterOnChapter(
  source: HTMLElement,
  target: HTMLElement,
  side: "before" | "after",
  targetRect: SimpleRect = { left: 0, top: 200, width: 300, height: 44 },
  expectOver = true,
): void {
  startChapterDrag(source);
  mockRect(target, targetRect);
  const x = targetRect.left + targetRect.width / 2;
  const y =
    side === "before"
      ? targetRect.top + 8
      : targetRect.top + targetRect.height - 8;
  fireEvent.pointerMove(window, { pointerId: 1, clientX: x, clientY: y });
  // Тело главы не показывает ins-before/ins-after (перестановка доступна
  // только ручке T-003), а цель chapter своей книги — no-op без подсветки.
  if (expectOver) {
    expect(target).toHaveClass("over");
  } else {
    expect(target).not.toHaveClass("over");
  }
  expect(target).not.toHaveClass("ins-before");
  expect(target).not.toHaveClass("ins-after");
  fireEvent.pointerUp(window, { pointerId: 1, clientX: x, clientY: y });
  expect(document.querySelector("[data-desk-drag-layer]")).toBeNull();
}

function releaseDropOnElement(target: HTMLElement, rect: SimpleRect): void {
  mockRect(target, rect);
  const x = rect.left + rect.width / 2;
  const y = rect.top + rect.height / 2;
  fireEvent.pointerMove(window, { pointerId: 1, clientX: x, clientY: y });
  expect(target).toHaveClass("over");
  fireEvent.pointerUp(window, { pointerId: 1, clientX: x, clientY: y });
  expect(document.querySelector("[data-desk-drag-layer]")).toBeNull();
}

export function dropChapterOnElement(
  source: HTMLElement,
  target: HTMLElement,
  rect: SimpleRect,
): void {
  startChapterDrag(source);
  releaseDropOnElement(target, rect);
}

export function dropChapterOnRect(
  source: HTMLElement,
  selector: string,
  rect: SimpleRect,
): void {
  startChapterDrag(source);
  const target = document.querySelector<HTMLElement>(selector);
  expect(target, selector).not.toBeNull();
  releaseDropOnElement(target!, rect);
}

export function serverChapters(server: DeskActionFakeServer, bookId: string) {
  return [...(server.chaptersByBook.get(bookId) ?? [])].sort(
    (left, right) => left.position - right.position,
  );
}

export function findServerChapter(
  server: DeskActionFakeServer,
  chapterId: string,
) {
  for (const chapters of server.chaptersByBook.values()) {
    const chapter = chapters.find((entry) => entry.id === chapterId);
    if (chapter) {
      return chapter;
    }
  }
  return null;
}

export function seedChapterCache(
  queryClient: ReturnType<typeof createAppQueryClient>,
  server: DeskActionFakeServer,
  chapterId: string,
): void {
  const chapter = findServerChapter(server, chapterId);
  if (!chapter) {
    throw new Error(`Нет главы ${chapterId}`);
  }
  const ownerBook = server.books.find((entry) =>
    (server.chaptersByBook.get(entry.id) ?? []).some(
      (item) => item.id === chapterId,
    ),
  );
  if (!ownerBook) {
    throw new Error("Нет книги");
  }
  queryClient.setQueryData<ChapterTextResponse>(queryKeys.chapter(chapterId), {
    book: ownerBook,
    chapter: {
      id: chapter.id,
      title: chapter.title,
      position: chapter.position,
      text: chapter.text,
      wordCount: chapter.wordCount,
      updatedAt: chapter.updatedAt,
    },
    activeChapterId: chapterId,
  });
}

export async function flushMicrotasks(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
  });
}

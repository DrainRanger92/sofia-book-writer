/**
 * Общие помощники тестов drop-действий главы «Стола» (T-031): фейковый
 * сервер с тремя главами в активной книге, рендер «Стола» без сети,
 * прямоугольники/жесты указателя и проверка порядка глав.
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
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
import type { DeskOfflineEnvironment } from "../desk/offline";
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

export function dropChapterOnChapter(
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
  expect(target).toHaveClass(
    "over",
    side === "before" ? "ins-before" : "ins-after",
  );
  expect(target).not.toHaveClass(
    side === "before" ? "ins-after" : "ins-before",
  );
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

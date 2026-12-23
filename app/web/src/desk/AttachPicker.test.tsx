/**
 * Контракт шторки «Куда прикрепить лист?» и потока прикрепления/отмены
 * (specs/011-sofia-desk/spec.md FR-7, design-system.md §6.5, T-023).
 *
 * Проверяются состав и дословные тексты, список книг/глав и пустое
 * состояние, загрузка/ошибка с повтором, прикрепление к существующей/новой
 * главе и новой книге через `POST /api/attachments` (`Idempotency-Key`,
 * вариант текста), исчезновение листа и обновление кэшей, тост с «Отменить»
 * на 6,5 с и `POST /api/operations/:id/undo`, ошибки `409`/`404`/сеть и
 * повтор с тем же ключом без дублей, блокировка пунктов, фокус/Escape/фон,
 * зоны ≥44 px, длинные названия и отсутствие `innerHTML`.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { useCallback, useState, type ReactNode } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  ApiBook,
  ApiChapterText,
  AttachSheetResponse,
  ChapterStructure,
  DictationTextDetail,
  UndoOperationResponse,
} from "@contracts";
import { ApiClient } from "../api/client";
import { ApiClientProvider } from "../api/context";
import {
  dictationTextQueryKey,
  dictationTextsListQueryKey,
} from "../api/dictation-texts";
import { createAppQueryClient, queryKeys } from "../api/query";
import {
  ToastHost,
  TOAST_ACTION_DURATION_MS,
  type ToastMessage,
} from "../components/ToastHost";
import { TelegramProvider } from "../telegram/context";
import {
  apiError,
  deferred,
  fakeTelegramWithBack,
  jsonResponse,
  TEST_INIT_DATA,
  type Deferred,
} from "../test/fakes";
import {
  DRAFT_BOOK_ID_1,
  DRAFT_BOOK_ID_2,
  DRAFT_CHAPTER_ID_1,
  DRAFT_CHAPTER_ID_2,
  DRAFT_CHAPTER_ID_3,
  DRAFT_TEXT_ID_1,
  DraftsFakeServer,
  countWords,
  listItemFromDraftDetail,
  testBook,
  testChapter,
  type RecordedCall,
  type TestBook,
  type TestChapter,
} from "../test/drafts-fakes";
import {
  ATTACH_PICKER_ATTACH_FAILED_MESSAGE,
  ATTACH_PICKER_EMPTY,
  ATTACH_PICKER_LOADING,
  ATTACH_PICKER_RETRY_LABEL,
  ATTACH_PICKER_TITLE,
  ATTACH_TOAST_UNDO_LABEL,
  ATTACH_UNDO_DONE_TOAST,
  AttachPicker,
  attachAddedToastText,
  attachNewChapterLabel,
  attachNewChapterToastText,
} from "./AttachPicker";
import { useAttachFlow } from "./attachFlow";
import { DeskOverlayStack, useDeskOverlays } from "./DeskOverlayStack";
import { DESK_OFFLINE_TOAST, DESK_ONLINE_SENT_TOAST } from "./offline";
import { DeskScreen } from "./DeskScreen";
import { DESK_PATH } from "./paths";
import { SHEET_OVERLAY_RAW, SHEET_OVERLAY_TITLE_ATTACH } from "./SheetOverlay";

const SOURCE = readFileSync(
  join(import.meta.dirname, "AttachPicker.tsx"),
  "utf8",
);
const CSS = readFileSync(
  join(import.meta.dirname, "../styles/components.css"),
  "utf8",
).replace(/\/\*[\s\S]*?\*\//gu, "");

function cssRule(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  const match = new RegExp(`${escaped}\\s*\\{([^}]*)\\}`.replace(/\\ /gu, " "), "u").exec(
    CSS,
  );
  if (!match?.[1]) {
    throw new Error(`Нет правила ${selector}`);
  }
  return match[1];
}

const CREATED_AT = "2026-03-12T14:05:00.000Z";
const UPDATED_AT = "2026-03-12T14:05:00.000Z";
const ATTACHED_AT = "2026-03-12T14:06:00.000Z";
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

interface FakeOperation {
  readonly id: string;
  readonly textId: string;
  readonly detailBefore: DictationTextDetail;
  readonly kind: "chapter" | "newChapter" | "newBook";
  readonly bookId: string;
  readonly chapterId: string;
  readonly beforeText: string | null;
  readonly beforeWordCount: number | null;
  readonly beforeUpdatedAt: string | null;
  readonly previousActiveBookId: string | null;
  undone: boolean;
}

interface FakeAttachBody {
  textId?: unknown;
  variant?: unknown;
  target?: {
    kind?: unknown;
    chapterId?: unknown;
    bookId?: unknown;
    title?: unknown;
    bookTitle?: unknown;
    chapterTitle?: unknown;
  };
}

/**
 * Фейковый сервер прикрепления/отката поверх `DraftsFakeServer`: тот же
 * контракт `POST /api/attachments` и `POST /api/operations/:id/undo`,
 * идемпотентность по ключу, `409`/`404`/сеть и мутации книг/глав/листа.
 */
class AttachFakeServer {
  readonly base: DraftsFakeServer;
  readonly calls: RecordedCall[] = [];
  readonly operations = new Map<string, FakeOperation>();
  readonly confirmedIds = new Set<string>();
  readonly attachIdempotency = new Map<
    string,
    { readonly body: string; readonly response: AttachSheetResponse }
  >();
  readonly undoIdempotency = new Map<
    string,
    { readonly operationId: string; readonly response: UndoOperationResponse }
  >();
  attachGate: Deferred<void> | null = null;
  attachError: Response | null = null;
  attachNetworkFailOnce = false;
  undoMode: "conflict" | "expired" | "network" | null = null;
  lastOperationId: string | null = null;
  private seq = 0;

  constructor(
    options: {
      books?: TestBook[];
      chaptersByBook?: Map<string, TestChapter[]>;
    } = {},
  ) {
    this.base = new DraftsFakeServer(options);
  }

  addDefaultSheet(
    overrides: Partial<{
      id: string;
      title: string | null;
      rawText: string;
      formattedText: string | null;
      formatStatus: "idle" | "queued" | "running" | "ready" | "failed";
      createdAt: string;
      updatedAt: string;
    }> = {},
  ): DictationTextDetail {
    return this.base.addText({
      id: overrides.id ?? DRAFT_TEXT_ID_1,
      title: overrides.title === undefined ? "Поезд" : overrides.title,
      rawText: overrides.rawText ?? "Сырой текст поезда.",
      formattedText:
        overrides.formattedText === undefined
          ? "Готовый текст поезда.\n\nВторой абзац."
          : overrides.formattedText,
      formatStatus: overrides.formatStatus ?? "ready",
      createdAt: overrides.createdAt ?? CREATED_AT,
      updatedAt: overrides.updatedAt ?? UPDATED_AT,
    });
  }

  chapterById(
    chapterId: string,
  ): { book: TestBook; chapter: TestChapter } | null {
    return this.findChapter(chapterId);
  }

  attachCalls(): RecordedCall[] {
    return this.calls.filter(
      (call) => call.path === "/api/attachments" && call.method === "POST",
    );
  }

  undoCall(operationId: string): RecordedCall | undefined {
    return this.calls.find(
      (call) =>
        call.path === `/api/operations/${operationId}/undo` &&
        call.method === "POST",
    );
  }

  fetch = async (
    input: RequestInfo | URL,
    init?: RequestInit,
  ): Promise<Response> => {
    const url = String(input);
    const parsed = new URL(url, "http://attach.test");
    const path = parsed.pathname;
    const method = init?.method ?? "GET";
    const headers = new Headers(init?.headers);
    const body = typeof init?.body === "string" ? init.body : null;
    this.calls.push({ method, url, path, headers, body });

    if (path === "/api/session" && method === "GET") {
      return this.sessionResponse();
    }
    if (path === "/api/attachments" && method === "POST") {
      return this.handleAttach(headers, body);
    }
    const undoMatch = /^\/api\/operations\/([^/]+)\/undo$/u.exec(path);
    if (undoMatch && method === "POST") {
      return this.handleUndo(
        decodeURIComponent(undoMatch[1] ?? ""),
        headers,
      );
    }
    return this.base.fetch(input, init);
  };

  private sessionResponse(): Response {
    const activeBook = this.base.books.find((book) => book.isActive) ?? null;
    const chapters =
      activeBook === null
        ? []
        : (this.base.chaptersByBook.get(activeBook.id) ?? []);
    const activeChapter = chapters[0] ?? null;
    return jsonResponse({
      activeBook:
        activeBook === null
          ? null
          : { id: activeBook.id, title: activeBook.title },
      activeChapter:
        activeChapter === null
          ? null
          : {
              id: activeChapter.id,
              title: activeChapter.title,
              position: activeChapter.position,
            },
      botUsername: "sofia_test_bot",
    });
  }

  private apiBook(book: TestBook): ApiBook {
    return {
      id: book.id,
      title: book.title,
      isActive: book.isActive,
      createdAt: book.createdAt,
    };
  }

  private apiChapter(chapter: TestChapter): ApiChapterText {
    return {
      id: chapter.id,
      title: chapter.title,
      position: chapter.position,
      text: chapter.text,
      wordCount: chapter.wordCount,
      updatedAt: chapter.updatedAt,
    };
  }

  private structure(bookId: string): ChapterStructure | null {
    const book = this.base.books.find((entry) => entry.id === bookId);
    if (!book) {
      return null;
    }
    const chapters = this.base.chaptersByBook.get(bookId) ?? [];
    return {
      book: this.apiBook(book),
      activeChapterId: chapters[0]?.id ?? null,
      chapters: chapters.map((chapter, index) => ({
        id: chapter.id,
        title: chapter.title,
        position: index,
        wordCount: chapter.wordCount,
      })),
      totalWords: chapters.reduce((sum, chapter) => sum + chapter.wordCount, 0),
    };
  }

  private nextUuid(prefix: string): string {
    this.seq += 1;
    return `${prefix}-0001-4000-8000-${String(this.seq).padStart(12, "0")}`;
  }

  private findChapter(
    chapterId: string | undefined,
  ): { book: TestBook; chapter: TestChapter } | null {
    if (chapterId === undefined) {
      return null;
    }
    for (const book of this.base.books) {
      const chapter = (this.base.chaptersByBook.get(book.id) ?? []).find(
        (entry) => entry.id === chapterId,
      );
      if (chapter) {
        return { book, chapter };
      }
    }
    return null;
  }

  private async handleAttach(
    headers: Headers,
    body: string | null,
  ): Promise<Response> {
    const key = headers.get("Idempotency-Key");
    if (key === null || key.trim() === "") {
      return apiError(
        400,
        "idempotency_key_missing",
        "Не хватает ключа идемпотентности.",
      );
    }
    const cached = this.attachIdempotency.get(key);
    if (cached) {
      if (cached.body !== (body ?? "")) {
        return apiError(
          409,
          "idempotency_conflict",
          "Ключ уже использован для другого запроса.",
        );
      }
      return jsonResponse(cached.response);
    }
    if (this.attachGate) {
      await this.attachGate.promise;
    }
    if (this.attachNetworkFailOnce) {
      this.attachNetworkFailOnce = false;
      throw new TypeError("Failed to fetch");
    }
    if (this.attachError) {
      return this.attachError;
    }

    let parsed: FakeAttachBody;
    try {
      parsed = JSON.parse(body ?? "{}") as FakeAttachBody;
    } catch {
      return apiError(400, "validation_error", "Некорректный запрос.");
    }
    const textId = typeof parsed.textId === "string" ? parsed.textId : "";
    const variant = parsed.variant;
    const target = parsed.target;
    if (
      textId === "" ||
      (variant !== "raw" && variant !== "formatted") ||
      target === undefined ||
      target === null ||
      typeof target.kind !== "string"
    ) {
      return apiError(400, "validation_error", "Некорректный запрос.");
    }

    const detailBefore = this.base.details.get(textId);
    if (this.confirmedIds.has(textId)) {
      return apiError(409, "sheet_confirmed", "Лист уже подтверждён.");
    }
    if (
      detailBefore === undefined ||
      !this.base.items.some((item) => item.id === textId)
    ) {
      return apiError(404, "not_found", "Не найдено.");
    }
    const variantText =
      variant === "formatted"
        ? (detailBefore.formattedText ?? "").trim()
        : detailBefore.rawText.trim();
    if (variant === "formatted" && variantText === "") {
      return apiError(
        409,
        "format_not_ready",
        "Форматирование ещё не готово.",
      );
    }
    const addition = variantText
      .split(/\n{2,}/u)
      .map((part) => part.trim())
      .filter((part) => part !== "")
      .join("\n\n");
    if (addition === "") {
      return apiError(
        422,
        "empty_result",
        "Не удалось получить текст. Попробуйте ещё раз.",
      );
    }

    let book: TestBook;
    let chapter: TestChapter;
    let createdBook = false;
    let createdChapter = false;
    let beforeText: string | null = null;
    let beforeWordCount: number | null = null;
    let beforeUpdatedAt: string | null = null;
    const previousActiveBookId =
      this.base.books.find((entry) => entry.isActive)?.id ?? null;

    if (target.kind === "chapter") {
      const chapterId =
        typeof target.chapterId === "string" ? target.chapterId : undefined;
      const found = this.findChapter(chapterId);
      if (!found) {
        return apiError(404, "not_found", "Не найдено.");
      }
      book = found.book;
      chapter = found.chapter;
      beforeText = chapter.text;
      beforeWordCount = chapter.wordCount;
      beforeUpdatedAt = chapter.updatedAt;
      const nextText =
        chapter.text.trim() === ""
          ? addition
          : `${chapter.text}\n\n${addition}`;
      chapter.text = nextText;
      chapter.wordCount = countWords(nextText);
      chapter.updatedAt = ATTACHED_AT;
    } else if (target.kind === "newChapter") {
      const bookId =
        typeof target.bookId === "string" ? target.bookId : undefined;
      const foundBook = this.base.books.find((entry) => entry.id === bookId);
      if (!foundBook) {
        return apiError(404, "not_found", "Не найдено.");
      }
      book = foundBook;
      const chapters = this.base.chaptersByBook.get(book.id) ?? [];
      const explicitTitle =
        typeof target.title === "string" && target.title.trim() !== ""
          ? target.title.trim()
          : null;
      const sheetTitle = detailBefore.title?.trim() ?? "";
      const title =
        explicitTitle ??
        (sheetTitle !== "" ? sheetTitle : `Глава ${chapters.length + 1}`);
      chapter = testChapter(
        this.nextUuid("aaaaaaaa"),
        title,
        chapters.length,
        addition,
      );
      chapter.updatedAt = ATTACHED_AT;
      chapters.push(chapter);
      this.base.chaptersByBook.set(book.id, chapters);
      createdChapter = true;
    } else if (target.kind === "newBook") {
      const bookTitle =
        typeof target.bookTitle === "string" && target.bookTitle.trim() !== ""
          ? target.bookTitle.trim()
          : "Моя первая книга";
      const sheetTitle = detailBefore.title?.trim() ?? "";
      const explicitChapterTitle =
        typeof target.chapterTitle === "string" &&
        target.chapterTitle.trim() !== ""
          ? target.chapterTitle.trim()
          : null;
      const chapterTitle =
        explicitChapterTitle ??
        (sheetTitle !== "" ? sheetTitle : "Глава 1");
      for (const entry of this.base.books) {
        entry.isActive = false;
      }
      book = testBook(this.nextUuid("bbbbbbbb"), bookTitle, true);
      chapter = testChapter(
        this.nextUuid("aaaaaaaa"),
        chapterTitle,
        0,
        addition,
      );
      chapter.updatedAt = ATTACHED_AT;
      this.base.books.push(book);
      this.base.chaptersByBook.set(book.id, [chapter]);
      createdBook = true;
      createdChapter = true;
    } else {
      return apiError(400, "validation_error", "Некорректный запрос.");
    }

    const itemIndex = this.base.items.findIndex((item) => item.id === textId);
    if (itemIndex >= 0) {
      this.base.items.splice(itemIndex, 1);
    }
    this.confirmedIds.add(textId);
    const textAfter: DictationTextDetail = {
      ...detailBefore,
      updatedAt: ATTACHED_AT,
    };
    this.base.details.set(textId, textAfter);

    const operationId = this.nextUuid("99999999");
    const operation: FakeOperation = {
      id: operationId,
      textId,
      detailBefore,
      kind: target.kind,
      bookId: book.id,
      chapterId: chapter.id,
      beforeText,
      beforeWordCount,
      beforeUpdatedAt,
      previousActiveBookId,
      undone: false,
    };
    this.operations.set(operationId, operation);
    this.lastOperationId = operationId;

    const response: AttachSheetResponse = {
      operationId,
      chapter: this.apiChapter(chapter),
      book: this.apiBook(book),
      text: textAfter,
      created: { book: createdBook, chapter: createdChapter },
    };
    this.attachIdempotency.set(key, { body: body ?? "", response });
    return jsonResponse(response);
  }

  private handleUndo(
    operationId: string,
    headers: Headers,
  ): Response {
    const key = headers.get("Idempotency-Key");
    if (key === null || key.trim() === "") {
      return apiError(
        400,
        "idempotency_key_missing",
        "Не хватает ключа идемпотентности.",
      );
    }
    const cached = this.undoIdempotency.get(key);
    if (cached) {
      if (cached.operationId !== operationId) {
        return apiError(
          409,
          "idempotency_conflict",
          "Ключ уже использован для другого запроса.",
        );
      }
      return jsonResponse(cached.response);
    }
    const operation = this.operations.get(operationId);
    if (!operation) {
      return apiError(404, "not_found", "Не найдено.");
    }
    if (operation.undone) {
      return apiError(409, "already_undone", "Операция уже отменена.");
    }
    if (this.undoMode === "network") {
      throw new TypeError("Failed to fetch");
    }
    if (this.undoMode === "conflict") {
      return apiError(
        409,
        "undo_conflict",
        "После операции были изменения. Отмена невозможна.",
      );
    }
    if (this.undoMode === "expired") {
      return apiError(
        409,
        "undo_expired",
        "Срок отмены операции истёк (24 часа).",
      );
    }

    let restoredChapter: ApiChapterText | null = null;
    let restoredBook: ApiBook | null = null;
    let structure: ChapterStructure | null = null;

    if (operation.kind === "chapter") {
      const found = this.findChapter(operation.chapterId);
      if (!found) {
        return apiError(
          409,
          "undo_conflict",
          "После операции были изменения. Отмена невозможна.",
        );
      }
      found.chapter.text = operation.beforeText ?? "";
      found.chapter.wordCount = operation.beforeWordCount ?? 0;
      found.chapter.updatedAt =
        operation.beforeUpdatedAt ?? found.chapter.updatedAt;
      restoredChapter = this.apiChapter(found.chapter);
      restoredBook = this.apiBook(found.book);
      structure = this.structure(found.book.id);
    } else if (operation.kind === "newChapter") {
      const chapters = this.base.chaptersByBook.get(operation.bookId) ?? [];
      const index = chapters.findIndex(
        (chapter) => chapter.id === operation.chapterId,
      );
      if (index >= 0) {
        chapters.splice(index, 1);
      }
      chapters.forEach((chapter, position) => {
        chapter.position = position;
      });
      this.base.chaptersByBook.set(operation.bookId, chapters);
      const book =
        this.base.books.find((entry) => entry.id === operation.bookId) ?? null;
      restoredBook = book ? this.apiBook(book) : null;
      structure = book ? this.structure(book.id) : null;
    } else {
      this.base.books = this.base.books.filter(
        (entry) => entry.id !== operation.bookId,
      );
      this.base.chaptersByBook.delete(operation.bookId);
      for (const entry of this.base.books) {
        entry.isActive = entry.id === operation.previousActiveBookId;
      }
      const previous =
        this.base.books.find(
          (entry) => entry.id === operation.previousActiveBookId,
        ) ?? null;
      restoredBook = previous ? this.apiBook(previous) : null;
      structure = previous ? this.structure(previous.id) : null;
    }

    const restoredDetail: DictationTextDetail = {
      ...operation.detailBefore,
      updatedAt: ATTACHED_AT,
    };
    this.base.details.set(operation.textId, restoredDetail);
    this.confirmedIds.delete(operation.textId);
    if (
      !this.base.items.some((item) => item.id === operation.textId)
    ) {
      this.base.items.unshift(listItemFromDraftDetail(restoredDetail));
    }
    operation.undone = true;

    const response: UndoOperationResponse = {
      operationId,
      kind: "attach",
      chapter: restoredChapter,
      book: restoredBook,
      structure,
      text: restoredDetail,
    };
    this.undoIdempotency.set(key, { operationId, response });
    return jsonResponse(response);
  }
}

function makeServer(
  options: {
    books?: TestBook[];
    chaptersByBook?: Map<string, TestChapter[]>;
    withSheet?: boolean;
    sheet?: Parameters<AttachFakeServer["addDefaultSheet"]>[0];
  } = {},
): AttachFakeServer {
  const server = new AttachFakeServer({
    books: options.books ?? [
      testBook(DRAFT_BOOK_ID_1, "Повесть", true),
      testBook(DRAFT_BOOK_ID_2, "Рассказы", false),
    ],
    chaptersByBook:
      options.chaptersByBook ??
      new Map<string, TestChapter[]>([
        [
          DRAFT_BOOK_ID_1,
          [
            testChapter(DRAFT_CHAPTER_ID_1, "Начало", 0, "Первая строка."),
            testChapter(
              DRAFT_CHAPTER_ID_2,
              "Продолжение",
              1,
              "Вторая глава.",
            ),
          ],
        ],
        [
          DRAFT_BOOK_ID_2,
          [testChapter(DRAFT_CHAPTER_ID_3, "Утро", 0, "Утро.")],
        ],
      ]),
  });
  if (options.withSheet !== false) {
    server.addDefaultSheet(options.sheet);
  }
  return server;
}

function makeClient(server: AttachFakeServer): ApiClient {
  return new ApiClient({
    getInitData: () => TEST_INIT_DATA,
    fetchImpl: server.fetch as typeof fetch,
  });
}

function renderDeskWithServer(server: AttachFakeServer) {
  const telegram = fakeTelegramWithBack(TEST_INIT_DATA);
  const client = makeClient(server);
  const queryClient = createAppQueryClient();
  const result = render(
    <TelegramProvider context={telegram}>
      <ApiClientProvider client={client}>
        <QueryClientProvider client={queryClient}>
          <MemoryRouter initialEntries={[DESK_PATH]}>
            <DeskScreen />
          </MemoryRouter>
        </QueryClientProvider>
      </ApiClientProvider>
    </TelegramProvider>,
  );
  return { ...result, queryClient, server, telegram };
}

interface OpenPickerResult extends ReturnType<typeof renderDeskWithServer> {
  readonly picker: HTMLElement;
}

async function openSheetAndPicker(
  server: AttachFakeServer,
  options: { readonly sheetTitle?: string } = {},
): Promise<OpenPickerResult> {
  const rendered = renderDeskWithServer(server);
  const sheetTitle = options.sheetTitle ?? "Поезд";
  fireEvent.click(screen.getByRole("button", { name: /^Листы/u }));
  const open = await screen.findByRole("button", {
    name: `Открыть лист «${sheetTitle}»`,
  });
  open.focus();
  fireEvent.click(open);
  const sheet = await screen.findByRole("dialog", { name: sheetTitle });
  const attach = await within(sheet).findByRole("button", {
    name: SHEET_OVERLAY_TITLE_ATTACH,
  });
  attach.focus();
  fireEvent.click(attach);
  const picker = await screen.findByRole("dialog", {
    name: ATTACH_PICKER_TITLE,
  });
  return { ...rendered, picker };
}

async function attachToExistingChapter(
  server: AttachFakeServer,
): Promise<{
  readonly operationId: string;
  readonly call: RecordedCall;
}> {
  await openSheetAndPicker(server);
  const picker = screen.getByRole("dialog", { name: ATTACH_PICKER_TITLE });
  fireEvent.click(
    await within(picker).findByRole("button", { name: /Начало/u }),
  );
  await screen.findByText(attachAddedToastText("Начало"));
  const call = server.attachCalls()[0];
  if (!call) {
    throw new Error("Нет вызова POST /api/attachments");
  }
  return { operationId: server.lastOperationId ?? "", call };
}

beforeEach(() => {
  window.history.replaceState(null, "", DESK_PATH);
});

afterEach(() => {
  vi.restoreAllMocks();
  window.history.replaceState(null, "", DESK_PATH);
});

describe("AttachPicker: состав, тексты, загрузка и пустое состояние", () => {
  it("показывает «Куда прикрепить лист?», книги, главы с объёмом, «＋ Новая глава» и «✕»", async () => {
    const server = makeServer();
    const { picker } = await openSheetAndPicker(server);

    expect(picker).toHaveAttribute("aria-modal", "true");
    expect(
      await within(picker).findByRole("heading", {
        level: 3,
        name: "Повесть",
      }),
    ).toBeInTheDocument();
    expect(
      within(picker).getByRole("heading", { level: 3, name: "Рассказы" }),
    ).toBeInTheDocument();

    const start = within(picker).getByRole("button", { name: /Начало/u });
    expect(start).toHaveTextContent("Начало");
    expect(start).toHaveTextContent("2 слова");
    const next = within(picker).getByRole("button", {
      name: /Продолжение/u,
    });
    expect(next).toHaveTextContent("2 слова");
    const morning = within(picker).getByRole("button", { name: /Утро/u });
    expect(morning).toHaveTextContent("1 слово");

    expect(
      within(picker).getByRole("button", {
        name: attachNewChapterLabel("Повесть"),
      }),
    ).toBeInTheDocument();
    expect(
      within(picker).getByRole("button", {
        name: attachNewChapterLabel("Рассказы"),
      }),
    ).toBeInTheDocument();
    expect(within(picker).getByRole("button", { name: "Закрыть" })).toBeInTheDocument();
    expect(within(picker).queryByText(ATTACH_PICKER_EMPTY)).toBeNull();
    expect(picker.querySelector(".attach-picker")).not.toBeNull();
  });

  it("без книг показывает «Сначала создайте книгу.» и не рисует строки/новую главу", async () => {
    const server = makeServer({
      books: [],
      chaptersByBook: new Map(),
    });
    const { picker } = await openSheetAndPicker(server);
    expect(within(picker).getByText(ATTACH_PICKER_EMPTY)).toBeInTheDocument();
    expect(within(picker).queryByRole("heading", { level: 3 })).toBeNull();
    expect(
      within(picker).queryByRole("button", { name: /Новая глава/u }),
    ).toBeNull();
  });

  it("показывает Loading, затем список после загрузки книг и глав", async () => {
    const server = makeServer();
    const gate = deferred<void>();
    server.base.booksGate = gate;
    const { picker } = await openSheetAndPicker(server);
    const status = within(picker).getByRole("status");
    expect(status).toHaveTextContent(ATTACH_PICKER_LOADING);
    expect(within(picker).queryByRole("button", { name: /Начало/u })).toBeNull();

    await act(async () => {
      gate.resolve();
    });
    expect(
      await within(picker).findByRole("button", { name: /Начало/u }),
    ).toBeInTheDocument();
    server.base.booksGate = null;
  });

  it("показывает ошибку загрузки с русским текстом и повтором", async () => {
    const server = makeServer();
    server.base.booksError = apiError(
      503,
      "tma_unavailable",
      "Сервис временно недоступен.",
    );
    const { picker } = await openSheetAndPicker(server);
    const alert = await within(picker).findByRole("alert");
    expect(alert).toHaveTextContent("Сервис временно недоступен.");
    const retry = within(alert).getByRole("button", {
      name: ATTACH_PICKER_RETRY_LABEL,
    });
    const before = server.calls.filter(
      (call) => call.path === "/api/books" && call.method === "GET",
    ).length;
    server.base.booksError = null;
    fireEvent.click(retry);
    expect(
      await within(picker).findByRole("button", { name: /Начало/u }),
    ).toBeInTheDocument();
    const after = server.calls.filter(
      (call) => call.path === "/api/books" && call.method === "GET",
    ).length;
    expect(after).toBeGreaterThan(before);
  });

  it("переносит длинные названия и задаёт зоны ≥44 px, min-width: 0 и токены в CSS", async () => {
    const longBook = `Очень длинная книга ${"слово ".repeat(30)}`.trim();
    const longChapter = `Очень длинная глава ${"буква ".repeat(40)}`.trim();
    const server = makeServer({
      books: [testBook(DRAFT_BOOK_ID_1, longBook, true)],
      chaptersByBook: new Map([
        [
          DRAFT_BOOK_ID_1,
          [testChapter(DRAFT_CHAPTER_ID_1, longChapter, 0, "Текст.")],
        ],
      ]),
    });
    const { picker } = await openSheetAndPicker(server);
    expect(
      await within(picker).findByRole("heading", { level: 3, name: longBook }),
    ).toBeInTheDocument();
    const row = within(picker).getByRole("button", { name: new RegExp("Очень длинная глава", "u") });
    expect(row).toHaveTextContent(longChapter);
    expect(
      within(picker).getByRole("button", {
        name: attachNewChapterLabel(longBook),
      }),
    ).toBeInTheDocument();
    expect(picker.querySelector("[style]")).toBeNull();

    const pickerRule = cssRule(".attach-picker");
    expect(pickerRule).toMatch(/min-width:\s*0/u);
    const rowRule = cssRule(".attach-picker__row");
    expect(rowRule).toMatch(/min-height:\s*var\(--tap-row\)/u);
    expect(rowRule).toMatch(/min-width:\s*0/u);
    expect(rowRule).toMatch(/width:\s*100%/u);
    expect(rowRule).toMatch(/overflow-wrap:\s*anywhere/u);
    expect(cssRule(".attach-picker__row-title")).toMatch(
      /overflow-wrap:\s*anywhere/u,
    );
    expect(cssRule(".attach-picker__book-title")).toMatch(
      /min-width:\s*0/u,
    );
    expect(cssRule(".attach-picker__book-title")).toMatch(
      /overflow-wrap:\s*anywhere/u,
    );
    const retryRule = cssRule(".attach-picker__retry");
    expect(retryRule).toMatch(/min-height:\s*var\(--tap-min\)/u);
    expect(retryRule).toMatch(/min-width:\s*var\(--tap-min\)/u);
    expect(retryRule).toMatch(/color:\s*var\(--accent\)/u);
    expect(retryRule).toMatch(/text-decoration:\s*underline/u);
    expect(SOURCE).not.toMatch(/innerHTML|dangerouslySetInnerHTML|outerHTML/u);
    expect(SOURCE).not.toMatch(/https?:\/\//u);
  });
});

describe("AttachPicker: прикрепление, кэши и тост с отменой", () => {
  it("прикрепляет formatted к выбранной главе, убирает лист и обновляет кэши, тост 6,5 с откатывает операцию", async () => {
    const setTimeoutSpy = vi.spyOn(window, "setTimeout");
    const server = makeServer();
    const { picker, queryClient: qc } = await openSheetAndPicker(server);
    qc.setQueryData(["search", "поезд"], {
      query: "поезд",
      groups: { sheets: [], chapters: [], books: [] },
    });
    await within(picker).findByRole("button", { name: /Начало/u });
    const sheetCallsBefore = server.calls.filter(
      (call) =>
        call.path === "/api/session" ||
        call.path === "/api/books" ||
        call.path === `/api/books/${DRAFT_BOOK_ID_1}/chapters`,
    ).length;

    fireEvent.click(within(picker).getByRole("button", { name: /Начало/u }));
    const toastText = await screen.findByText(
      attachAddedToastText("Начало"),
    );
    expect(toastText.closest(".desk-toast")).toHaveAttribute("role", "status");
    expect(screen.queryByRole("dialog")).toBeNull();

    const call = server.attachCalls()[0];
    expect(call).toBeDefined();
    expect(call!.headers.get("Idempotency-Key")).toMatch(UUID_PATTERN);
    expect(JSON.parse(call!.body ?? "{}")).toEqual({
      textId: DRAFT_TEXT_ID_1,
      variant: "formatted",
      target: { kind: "chapter", chapterId: DRAFT_CHAPTER_ID_1 },
    });
    expect(
      setTimeoutSpy.mock.calls.some(
        ([, delay]) => delay === TOAST_ACTION_DURATION_MS,
      ),
    ).toBe(true);

    // Лист исчез из ленты и деталей; зависимые кэши инвалидированы/обновлены.
    expect(
      server.base.items.some((item) => item.id === DRAFT_TEXT_ID_1),
    ).toBe(false);
    await waitFor(() => {
      const list = qc.getQueryData<{ items: { id: string }[] }>(
        dictationTextsListQueryKey(""),
      );
      expect(list?.items.some((item) => item.id === DRAFT_TEXT_ID_1)).toBe(
        false,
      );
    });
    expect(qc.getQueryData(dictationTextQueryKey(DRAFT_TEXT_ID_1))).toBeUndefined();
    expect(qc.getQueryState(["search", "поезд"])?.isInvalidated).toBe(true);
    await waitFor(() => {
      const structure = qc.getQueryData<ChapterStructure>(
        queryKeys.structure(DRAFT_BOOK_ID_1),
      );
      const start = structure?.chapters.find(
        (chapter) => chapter.id === DRAFT_CHAPTER_ID_1,
      );
      expect(start?.wordCount).toBe(
        countWords("Первая строка.\n\nГотовый текст поезда.\n\nВторой абзац."),
      );
    });
    const sheetCallsAfter = server.calls.filter(
      (call) =>
        call.path === "/api/session" ||
        call.path === "/api/books" ||
        call.path === `/api/books/${DRAFT_BOOK_ID_1}/chapters`,
    ).length;
    expect(sheetCallsAfter).toBeGreaterThan(sheetCallsBefore);
    expect(
      server.chapterById(DRAFT_CHAPTER_ID_1)?.chapter.text,
    ).toBe("Первая строка.\n\nГотовый текст поезда.\n\nВторой абзац.");

    const undoButton = screen.getByRole("button", {
      name: ATTACH_TOAST_UNDO_LABEL,
    });
    expect(undoButton).toHaveClass("desk-toast__action");
    const operationId = server.lastOperationId;
    expect(operationId).toMatch(UUID_PATTERN);
    fireEvent.click(undoButton);

    expect(
      await screen.findByText(ATTACH_UNDO_DONE_TOAST),
    ).toBeInTheDocument();
    const undoCall = server.undoCall(operationId ?? "");
    expect(undoCall).toBeDefined();
    expect(undoCall!.headers.get("Idempotency-Key")).toMatch(UUID_PATTERN);
    expect(server.chapterById(DRAFT_CHAPTER_ID_1)?.chapter.text).toBe(
      "Первая строка.",
    );
    expect(
      server.base.items.some((item) => item.id === DRAFT_TEXT_ID_1),
    ).toBe(true);
    await waitFor(() => {
      const list = qc.getQueryData<{ items: { id: string }[] }>(
        dictationTextsListQueryKey(""),
      );
      expect(list?.items.some((item) => item.id === DRAFT_TEXT_ID_1)).toBe(
        true,
      );
    });
    expect(
      qc.getQueryData<{ text: { id: string } }>(
        dictationTextQueryKey(DRAFT_TEXT_ID_1),
      )?.text.id,
    ).toBe(DRAFT_TEXT_ID_1);
  });

  it("отправляет raw, если в оверлее выбран «Как сказал»", async () => {
    const server = makeServer();
    renderDeskWithServer(server);
    fireEvent.click(screen.getByRole("button", { name: /^Листы/u }));
    const open = await screen.findByRole("button", {
      name: "Открыть лист «Поезд»",
    });
    fireEvent.click(open);
    const sheet = await screen.findByRole("dialog", { name: "Поезд" });
    fireEvent.click(
      await within(sheet).findByRole("tab", { name: SHEET_OVERLAY_RAW }),
    );
    expect(
      await within(sheet).findByText("Сырой текст поезда.", {
        selector: ".sheet-overlay__text",
      }),
    ).toBeInTheDocument();
    fireEvent.click(
      within(sheet).getByRole("button", {
        name: SHEET_OVERLAY_TITLE_ATTACH,
      }),
    );
    const picker = await screen.findByRole("dialog", {
      name: ATTACH_PICKER_TITLE,
    });
    fireEvent.click(
      await within(picker).findByRole("button", { name: /Начало/u }),
    );
    await screen.findByText(attachAddedToastText("Начало"));
    const call = server.attachCalls()[0];
    expect(call).toBeDefined();
    expect(JSON.parse(call!.body ?? "{}")).toEqual({
      textId: DRAFT_TEXT_ID_1,
      variant: "raw",
      target: { kind: "chapter", chapterId: DRAFT_CHAPTER_ID_1 },
    });
    expect(server.chapterById(DRAFT_CHAPTER_ID_1)?.chapter.text).toBe(
      "Первая строка.\n\nСырой текст поезда.",
    );
  });

  it("создаёт новую главу через «＋ Новая глава в «…»» с дефолтным названием и возвращает лист отменой", async () => {
    const server = makeServer({
      books: [testBook(DRAFT_BOOK_ID_1, "Повесть", true)],
      chaptersByBook: new Map([
        [
          DRAFT_BOOK_ID_1,
          [
            testChapter(DRAFT_CHAPTER_ID_1, "Начало", 0, "Первая строка."),
          ],
        ],
      ]),
      sheet: {
        title: null,
        rawText: "Новый абзац.\n\nВторой абзац.",
        formattedText: null,
        formatStatus: "ready",
      },
    });
    await openSheetAndPicker(server, { sheetTitle: "Без названия" });
    const picker = screen.getByRole("dialog", { name: ATTACH_PICKER_TITLE });
    fireEvent.click(
      await within(picker).findByRole("button", {
        name: attachNewChapterLabel("Повесть"),
      }),
    );
    await screen.findByText(attachNewChapterToastText("Повесть"));
    const call = server.attachCalls()[0];
    expect(JSON.parse(call!.body ?? "{}")).toEqual({
      textId: DRAFT_TEXT_ID_1,
      variant: "raw",
      target: { kind: "newChapter", bookId: DRAFT_BOOK_ID_1 },
    });
    const chapters = server.base.chaptersByBook.get(DRAFT_BOOK_ID_1) ?? [];
    expect(chapters).toHaveLength(2);
    expect(chapters[1]?.title).toBe("Глава 2");
    expect(chapters[1]?.text).toBe("Новый абзац.\n\nВторой абзац.");

    fireEvent.click(
      screen.getByRole("button", { name: ATTACH_TOAST_UNDO_LABEL }),
    );
    expect(await screen.findByText(ATTACH_UNDO_DONE_TOAST)).toBeInTheDocument();
    expect(server.base.chaptersByBook.get(DRAFT_BOOK_ID_1)).toHaveLength(1);
    expect(
      server.base.items.some((item) => item.id === DRAFT_TEXT_ID_1),
    ).toBe(true);
  });

  it("создаёт новую книгу через общий поток (newBook) с дефолтными названиями и откатывает её", async () => {
    const server = makeServer({
      books: [],
      chaptersByBook: new Map(),
      sheet: {
        title: null,
        rawText: "Текст первой книги.",
        formattedText: "Текст первой книги.",
        formatStatus: "ready",
      },
    });
    const queryClient = createAppQueryClient();
    queryClient.setQueryData(queryKeys.books, {
      books: [],
      activeBookId: null,
    });
    queryClient.setQueryData(dictationTextsListQueryKey(""), {
      items: server.base.items.map((item) => ({ ...item })),
    });
    let toastSeq = 0;
    function FlowHarness(): ReactNode {
      const [toast, setToast] = useState<ToastMessage | null>(null);
      const pushToast = useCallback(
        (next: Omit<ToastMessage, "id">) => {
          toastSeq += 1;
          setToast({ id: `toast-${String(toastSeq)}`, ...next });
        },
        [],
      );
      const flow = useAttachFlow(pushToast);
      return (
        <div>
          <button
            type="button"
            onClick={() => {
              void flow.runAttach({
                textId: DRAFT_TEXT_ID_1,
                variant: "formatted",
                target: { kind: "newBook" },
              });
            }}
          >
            Прикрепить как новую книгу
          </button>
          <ToastHost
            toast={toast}
            onDismiss={(id) => {
              setToast((current) => (current?.id === id ? null : current));
            }}
          />
        </div>
      );
    }
    const client = makeClient(server);
    render(
      <ApiClientProvider client={client}>
        <QueryClientProvider client={queryClient}>
          <FlowHarness />
        </QueryClientProvider>
      </ApiClientProvider>,
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Прикрепить как новую книгу" }),
    );
    await screen.findByText(attachNewChapterToastText("Моя первая книга"));
    const call = server.attachCalls()[0];
    expect(JSON.parse(call!.body ?? "{}")).toEqual({
      textId: DRAFT_TEXT_ID_1,
      variant: "formatted",
      target: { kind: "newBook" },
    });
    expect(server.base.books).toHaveLength(1);
    expect(server.base.books[0]?.title).toBe("Моя первая книга");
    expect(server.base.books[0]?.isActive).toBe(true);
    expect(
      server.base.chaptersByBook.get(server.base.books[0]?.id ?? "")?.[0]
        ?.title,
    ).toBe("Глава 1");
    expect(
      queryClient.getQueryState(queryKeys.books)?.isInvalidated,
    ).toBe(true);
    expect(
      queryClient.getQueryData<{ items: { id: string }[] }>(
        dictationTextsListQueryKey(""),
      )?.items.some((item) => item.id === DRAFT_TEXT_ID_1),
    ).toBe(false);

    fireEvent.click(
      screen.getByRole("button", { name: ATTACH_TOAST_UNDO_LABEL }),
    );
    expect(await screen.findByText(ATTACH_UNDO_DONE_TOAST)).toBeInTheDocument();
    expect(server.base.books).toHaveLength(0);
    expect(
      server.base.items.some((item) => item.id === DRAFT_TEXT_ID_1),
    ).toBe(true);
  });
});

describe("AttachPicker: ошибки, повтор без дублей и блокировка", () => {
  it("409 chapter_changed не закрывает шторку, сохраняет выбор и повторяет с тем же ключом без дублей", async () => {
    const server = makeServer();
    const { picker } = await openSheetAndPicker(server);
    server.attachError = apiError(
      409,
      "chapter_changed",
      "Глава изменилась. Обновите её и повторите правку.",
    );
    const row = await within(picker).findByRole("button", {
      name: /Начало/u,
    });
    fireEvent.click(row);
    const alert = await within(picker).findByRole("alert");
    expect(alert).toHaveTextContent(
      "Глава изменилась. Обновите её и повторите правку.",
    );
    expect(screen.getByRole("dialog", { name: ATTACH_PICKER_TITLE })).toBe(
      picker,
    );
    expect(row).not.toBeDisabled();
    expect(server.attachCalls()).toHaveLength(1);
    expect(server.base.items.some((item) => item.id === DRAFT_TEXT_ID_1)).toBe(
      true,
    );
    expect(server.chapterById(DRAFT_CHAPTER_ID_1)?.chapter.text).toBe(
      "Первая строка.",
    );

    const firstKey = server.attachCalls()[0]?.headers.get("Idempotency-Key");
    server.attachError = null;
    fireEvent.click(
      within(picker).getByRole("button", {
        name: ATTACH_PICKER_RETRY_LABEL,
      }),
    );
    await screen.findByText(attachAddedToastText("Начало"));
    const calls = server.attachCalls();
    expect(calls).toHaveLength(2);
    expect(calls[1]?.headers.get("Idempotency-Key")).toBe(firstKey);
    const chapterText =
      server.chapterById(DRAFT_CHAPTER_ID_1)?.chapter.text ?? "";
    expect(chapterText.split("Готовый текст поезда.").length - 1).toBe(1);
    expect(chapterText).toBe(
      "Первая строка.\n\nГотовый текст поезда.\n\nВторой абзац.",
    );
  });

  it("404 и сетевая ошибка показывают русские сообщения, повтор с тем же ключом не дублирует абзацы", async () => {
    const server = makeServer();
    const { picker } = await openSheetAndPicker(server);
    server.attachError = apiError(404, "not_found", "Не найдено.");
    const row = await within(picker).findByRole("button", {
      name: /Начало/u,
    });
    fireEvent.click(row);
    expect(
      await within(picker).findByText("Не найдено."),
    ).toBeInTheDocument();
    const firstKey = server.attachCalls()[0]?.headers.get("Idempotency-Key");

    server.attachError = null;
    server.attachNetworkFailOnce = true;
    fireEvent.click(
      within(picker).getByRole("button", {
        name: ATTACH_PICKER_RETRY_LABEL,
      }),
    );
    // Сетевая ошибка не теряет лист: прикрепление уходит в офлайн-очередь,
    // шторка закрывается, а при возврате сети запись досылается с тем же ключом.
    expect(await screen.findByText(DESK_OFFLINE_TOAST)).toBeInTheDocument();
    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: ATTACH_PICKER_TITLE }),
      ).toBeNull();
    });
    act(() => {
      window.dispatchEvent(new Event("online"));
    });
    expect(await screen.findByText(DESK_ONLINE_SENT_TOAST)).toBeInTheDocument();
    await waitFor(() => {
      expect(server.attachCalls()).toHaveLength(3);
    });
    const calls = server.attachCalls();
    for (const call of calls) {
      expect(call.headers.get("Idempotency-Key")).toBe(firstKey);
    }
    await waitFor(() => {
      const chapterText =
        server.chapterById(DRAFT_CHAPTER_ID_1)?.chapter.text ?? "";
      expect(chapterText.split("Готовый текст поезда.").length - 1).toBe(1);
      expect(chapterText).toContain("Готовый текст поезда.");
    });
    expect(ATTACH_PICKER_ATTACH_FAILED_MESSAGE).toBe(
      "Не удалось прикрепить лист. Попробуйте ещё раз.",
    );
  });

  it("блокирует пункты и закрытие во время запроса и не шлёт второй запрос", async () => {
    const server = makeServer();
    const { picker } = await openSheetAndPicker(server);
    const gate = deferred<void>();
    server.attachGate = gate;
    const row = await within(picker).findByRole("button", {
      name: /Начало/u,
    });
    fireEvent.click(row);
    await waitFor(() => {
      expect(row).toBeDisabled();
    });
    for (const button of picker.querySelectorAll<HTMLButtonElement>(
      ".attach-picker__row",
    )) {
      expect(button).toBeDisabled();
    }
    expect(picker.querySelector(".attach-picker")).toHaveAttribute(
      "aria-busy",
      "true",
    );
    // Повторный тап/Escape во время запроса не дублирует запрос и не закрывает слой.
    fireEvent.click(row);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.getByRole("dialog", { name: ATTACH_PICKER_TITLE })).toBe(
      picker,
    );
    expect(server.attachCalls()).toHaveLength(1);

    await act(async () => {
      gate.resolve();
    });
    await screen.findByText(attachAddedToastText("Начало"));
    expect(screen.queryByRole("dialog")).toBeNull();
    server.attachGate = null;
  });
});

describe("AttachPicker: отказ отмены через тост", () => {
  const cases: ReadonlyArray<{
    readonly mode: "conflict" | "expired";
    readonly expected: string;
  }> = [
    {
      mode: "conflict",
      expected: "После операции были изменения. Отмена невозможна.",
    },
    { mode: "expired", expected: "Срок отмены операции истёк (24 часа)." },
  ];

  for (const scenario of cases) {
    it(`показывает русскую ошибку отмены (${scenario.mode}) и не теряет текст главы`, async () => {
      const server = makeServer();
      const { operationId } = await attachToExistingChapter(server);
      server.undoMode = scenario.mode;
      fireEvent.click(
        screen.getByRole("button", { name: ATTACH_TOAST_UNDO_LABEL }),
      );
      const alert = await screen.findByRole("alert");
      expect(alert).toHaveTextContent(scenario.expected);
      expect(server.undoCall(operationId)).toBeDefined();
      // Данные не откатились и не потерялись: глава содержит дописанный текст,
      // лист не вернулся в ленту.
      expect(server.chapterById(DRAFT_CHAPTER_ID_1)?.chapter.text).toBe(
        "Первая строка.\n\nГотовый текст поезда.\n\nВторой абзац.",
      );
      expect(
        server.base.items.some((item) => item.id === DRAFT_TEXT_ID_1),
      ).toBe(false);
      expect(server.confirmedIds.has(DRAFT_TEXT_ID_1)).toBe(true);
      expect(screen.queryByRole("dialog")).toBeNull();
      server.undoMode = null;
    });
  }
});

describe("AttachPicker: сетевая ошибка отмены через офлайн-очередь", () => {
  it("сохраняет operationUndo в очередь и досылает с тем же ключом при возврате сети", async () => {
    const server = makeServer();
    const { operationId } = await attachToExistingChapter(server);
    server.undoMode = "network";
    fireEvent.click(
      screen.getByRole("button", { name: ATTACH_TOAST_UNDO_LABEL }),
    );
    expect(await screen.findByText(DESK_OFFLINE_TOAST)).toBeInTheDocument();
    const undoPath = `/api/operations/${operationId}/undo`;
    const undoAttempts = () =>
      server.calls.filter(
        (call) => call.path === undoPath && call.method === "POST",
      );
    expect(undoAttempts()).toHaveLength(1);
    const firstKey = undoAttempts()[0]?.headers.get("Idempotency-Key");
    expect(firstKey).toMatch(UUID_PATTERN);
    // Операция ещё не отменена: глава с дописанным текстом, лист не вернулся.
    expect(server.chapterById(DRAFT_CHAPTER_ID_1)?.chapter.text).toBe(
      "Первая строка.\n\nГотовый текст поезда.\n\nВторой абзац.",
    );
    expect(
      server.base.items.some((item) => item.id === DRAFT_TEXT_ID_1),
    ).toBe(false);

    server.undoMode = null;
    act(() => {
      window.dispatchEvent(new Event("online"));
    });
    expect(await screen.findByText(DESK_ONLINE_SENT_TOAST)).toBeInTheDocument();
    await waitFor(() => {
      expect(undoAttempts()).toHaveLength(2);
    });
    expect(undoAttempts()[1]?.headers.get("Idempotency-Key")).toBe(firstKey);
    await waitFor(() => {
      expect(server.chapterById(DRAFT_CHAPTER_ID_1)?.chapter.text).toBe(
        "Первая строка.",
      );
    });
    expect(
      server.base.items.some((item) => item.id === DRAFT_TEXT_ID_1),
    ).toBe(true);
  });
});

describe("AttachPicker: фокус, Escape, фон и возврат фокуса", () => {
  it("открывается с фокусом внутри, закрывается Escape/фоном/«✕» и возвращает фокус", async () => {
    const server = makeServer();
    const { picker } = await openSheetAndPicker(server);
    expect(picker.contains(document.activeElement)).toBe(true);

    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: ATTACH_PICKER_TITLE })).toBeNull();
    const sheet = await screen.findByRole("dialog", { name: "Поезд" });
    expect(sheet.contains(document.activeElement)).toBe(true);

    // Фон закрывает только шторку выбора, лист остаётся.
    const attach = within(sheet).getByRole("button", {
      name: SHEET_OVERLAY_TITLE_ATTACH,
    });
    attach.focus();
    fireEvent.click(attach);
    const picker2 = await screen.findByRole("dialog", {
      name: ATTACH_PICKER_TITLE,
    });
    fireEvent.click(
      picker2.parentElement!.querySelector(".desk-overlay__backdrop")!,
    );
    expect(
      await screen.findByRole("dialog", { name: "Поезд" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("dialog", { name: ATTACH_PICKER_TITLE }),
    ).toBeNull();

    // «✕» также закрывает выбор и возвращает к листу.
    const attach2 = within(
      screen.getByRole("dialog", { name: "Поезд" }),
    ).getByRole("button", { name: SHEET_OVERLAY_TITLE_ATTACH });
    attach2.focus();
    fireEvent.click(attach2);
    const picker3 = await screen.findByRole("dialog", {
      name: ATTACH_PICKER_TITLE,
    });
    fireEvent.click(within(picker3).getByRole("button", { name: "Закрыть" }));
    expect(
      await screen.findByRole("dialog", { name: "Поезд" }),
    ).toBeInTheDocument();
  });

  it("возвращает фокус на стабильный триггер после закрытия оверлея", async () => {
    const server = makeServer();
    const queryClient = createAppQueryClient();
    function Trigger(): ReactNode {
      const overlays = useDeskOverlays();
      return (
        <main>
          <button
            type="button"
            onClick={(event) => {
              overlays.open(`attach:${DRAFT_TEXT_ID_1}`, {
                title: ATTACH_PICKER_TITLE,
                closeKind: "close",
                returnFocus: event.currentTarget,
              });
            }}
          >
            Открыть выбор главы
          </button>
        </main>
      );
    }
    const client = makeClient(server);
    render(
      <ApiClientProvider client={client}>
        <QueryClientProvider client={queryClient}>
          <DeskOverlayStack
            renderOverlay={(entry): ReactNode => {
              if (entry.id === `attach:${DRAFT_TEXT_ID_1}`) {
                return (
                  <AttachPicker textId={DRAFT_TEXT_ID_1} variant="formatted" />
                );
              }
              return null;
            }}
          >
            <Trigger />
          </DeskOverlayStack>
        </QueryClientProvider>
      </ApiClientProvider>,
    );
    const trigger = screen.getByRole("button", {
      name: "Открыть выбор главы",
    });
    trigger.focus();
    fireEvent.click(trigger);
    const dialog = await screen.findByRole("dialog", {
      name: ATTACH_PICKER_TITLE,
    });
    expect(dialog.contains(document.activeElement)).toBe(true);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(
      screen.queryByRole("dialog", { name: ATTACH_PICKER_TITLE }),
    ).toBeNull();
    expect(trigger).toHaveFocus();
  });
});

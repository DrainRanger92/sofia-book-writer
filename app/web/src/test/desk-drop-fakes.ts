/**
 * Фейковый сервер drop-действий листа «Стола» для тестов T-030.
 *
 * Расширяет `DraftsFakeServer` контрактами `GET /api/session`,
 * `POST /api/attachments`, `POST /api/operations/:id/undo` и `DELETE` листа
 * (наследуется). Сеть не используется, идемпотентность хранится по ключам,
 * ошибки/задержки задаются полями сервера, состояние меняется в памяти.
 */
import type {
  ApiBook,
  ApiChapterText,
  AttachSheetResponse,
  ChapterStructure,
  DictationTextDetail,
  UndoOperationResponse,
} from "@contracts";
import { apiError, jsonResponse, type Deferred } from "./fakes";
import {
  DraftsFakeServer,
  countWords,
  listItemFromDraftDetail,
  testBook,
  testChapter,
  type RecordedCall,
  type TestBook,
  type TestChapter,
} from "./drafts-fakes";

const ATTACHED_AT = "2026-03-12T14:06:00.000Z";
const NOT_FOUND = "Не найдено.";
const IDEMPOTENCY_MISSING = "Не хватает ключа идемпотентности.";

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
  readonly previousActiveChapterId: string | null;
  undone: boolean;
}

interface AttachBody {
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

export class SheetDropFakeServer {
  readonly base: DraftsFakeServer;
  readonly calls: RecordedCall[] = [];
  readonly operations = new Map<string, FakeOperation>();
  readonly confirmedIds = new Set<string>();
  activeChapterByBook = new Map<string, string | null>();
  attachGate: Deferred<void> | null = null;
  attachError: Response | null = null;
  attachFailOnce = false;
  undoMode: "conflict" | "expired" | "network" | null = null;
  lastOperationId: string | null = null;
  private readonly attachIdempotency = new Map<
    string,
    { readonly signature: string; readonly response: AttachSheetResponse }
  >();
  private readonly undoIdempotency = new Map<
    string,
    { readonly operationId: string; readonly response: UndoOperationResponse }
  >();
  private seq = 0;

  constructor(
    options: {
      books?: TestBook[];
      chaptersByBook?: Map<string, TestChapter[]>;
    } = {},
  ) {
    this.base = new DraftsFakeServer(options);
    for (const [bookId, chapters] of this.base.chaptersByBook) {
      this.activeChapterByBook.set(bookId, chapters[0]?.id ?? null);
    }
  }

  addDefaultSheet(
    overrides: Partial<{
      id: string;
      title: string | null;
      rawText: string;
      formattedText: string | null;
      formatStatus: "idle" | "queued" | "running" | "ready" | "failed";
    }> = {},
  ): DictationTextDetail {
    return this.base.addText(overrides);
  }

  attachCalls(): RecordedCall[] {
    return this.calls.filter(
      (call) => call.path === "/api/attachments" && call.method === "POST",
    );
  }

  undoCalls(): RecordedCall[] {
    return this.calls.filter(
      (call) =>
        call.method === "POST" && /^\/api\/operations\/[^/]+\/undo$/u.test(call.path),
    );
  }

  deleteCalls(): RecordedCall[] {
    return this.calls.filter(
      (call) =>
        call.method === "DELETE" &&
        /^\/api\/dictation\/texts\/[^/]+$/u.test(call.path),
    );
  }

  chapterById(chapterId: string): TestChapter | null {
    for (const chapters of this.base.chaptersByBook.values()) {
      const chapter = chapters.find((entry) => entry.id === chapterId);
      if (chapter) {
        return chapter;
      }
    }
    return null;
  }

  private sessionResponse(): Response {
    const activeBook =
      this.base.books.find((book) => book.isActive) ?? null;
    let activeChapter: {
      id: string;
      title: string;
      position: number;
    } | null = null;
    if (activeBook) {
      const chapterId = this.activeChapterByBook.get(activeBook.id) ?? null;
      const chapter = (this.base.chaptersByBook.get(activeBook.id) ?? []).find(
        (entry) => entry.id === chapterId,
      );
      if (chapter) {
        activeChapter = {
          id: chapter.id,
          title: chapter.title,
          position: chapter.position,
        };
      }
    }
    return jsonResponse({
      activeBook: activeBook
        ? { id: activeBook.id, title: activeBook.title }
        : null,
      activeChapter,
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
    const chapters = [...(this.base.chaptersByBook.get(bookId) ?? [])].sort(
      (left, right) => left.position - right.position,
    );
    const storedActive = this.activeChapterByBook.get(bookId) ?? null;
    return {
      book: this.apiBook(book),
      activeChapterId: chapters.some((chapter) => chapter.id === storedActive)
        ? storedActive
        : null,
      chapters: chapters.map((chapter) => ({
        id: chapter.id,
        title: chapter.title,
        position: chapter.position,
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

  fetch = async (
    input: RequestInfo | URL,
    init?: RequestInit,
  ): Promise<Response> => {
    const url = String(input);
    const parsed = new URL(url, "http://drop.test");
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

  private async handleAttach(
    headers: Headers,
    body: string | null,
  ): Promise<Response> {
    const key = headers.get("Idempotency-Key");
    if (key === null || key.trim() === "") {
      return apiError(400, "validation_error", IDEMPOTENCY_MISSING);
    }
    const cached = this.attachIdempotency.get(key);
    if (cached) {
      if (cached.signature !== (body ?? "")) {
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
    if (this.attachFailOnce) {
      this.attachFailOnce = false;
      throw new TypeError("Failed to fetch");
    }
    if (this.attachError) {
      return this.attachError;
    }

    let parsed: AttachBody;
    try {
      parsed = JSON.parse(body ?? "{}") as AttachBody;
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
      return apiError(404, "not_found", NOT_FOUND);
    }
    const variantText =
      variant === "formatted"
        ? (detailBefore.formattedText ?? "").trim()
        : detailBefore.rawText.trim();
    if (variant === "formatted" && variantText === "") {
      return apiError(409, "format_not_ready", "Форматирование ещё не готово.");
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
    const previousActiveChapterId =
      previousActiveBookId === null
        ? null
        : (this.activeChapterByBook.get(previousActiveBookId) ?? null);

    if (target.kind === "chapter") {
      const chapterId =
        typeof target.chapterId === "string" ? target.chapterId : undefined;
      const found = this.findChapter(chapterId);
      if (!found) {
        return apiError(404, "not_found", NOT_FOUND);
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
      const bookId = typeof target.bookId === "string" ? target.bookId : undefined;
      const foundBook = this.base.books.find((entry) => entry.id === bookId);
      if (!foundBook) {
        return apiError(404, "not_found", NOT_FOUND);
      }
      book = foundBook;
      const chapters = [...(this.base.chaptersByBook.get(book.id) ?? [])].sort(
        (left, right) => left.position - right.position,
      );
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
      this.activeChapterByBook.set(book.id, chapter.id);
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
      this.activeChapterByBook.set(book.id, chapter.id);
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
      previousActiveChapterId,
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
    this.attachIdempotency.set(key, {
      signature: body ?? "",
      response,
    });
    return jsonResponse(response);
  }

  private handleUndo(operationId: string, headers: Headers): Response {
    const key = headers.get("Idempotency-Key");
    if (key === null || key.trim() === "") {
      return apiError(400, "validation_error", IDEMPOTENCY_MISSING);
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
      return apiError(404, "not_found", NOT_FOUND);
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
      return apiError(409, "undo_expired", "Срок отмены операции истёк (24 часа).");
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
      const chapters = [...(this.base.chaptersByBook.get(operation.bookId) ?? [])]
        .filter((chapter) => chapter.id !== operation.chapterId)
        .sort((left, right) => left.position - right.position);
      chapters.forEach((chapter, position) => {
        chapter.position = position;
      });
      this.base.chaptersByBook.set(operation.bookId, chapters);
      this.activeChapterByBook.set(
        operation.bookId,
        operation.previousActiveChapterId !== null &&
          chapters.some(
            (chapter) => chapter.id === operation.previousActiveChapterId,
          )
          ? operation.previousActiveChapterId
          : (chapters[0]?.id ?? null),
      );
      const book =
        this.base.books.find((entry) => entry.id === operation.bookId) ?? null;
      restoredBook = book ? this.apiBook(book) : null;
      structure = book ? this.structure(book.id) : null;
    } else {
      this.base.books = this.base.books.filter(
        (entry) => entry.id !== operation.bookId,
      );
      this.base.chaptersByBook.delete(operation.bookId);
      this.activeChapterByBook.delete(operation.bookId);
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
    if (!this.base.items.some((item) => item.id === operation.textId)) {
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

export function defaultDropBooks(): {
  books: TestBook[];
  chaptersByBook: Map<string, TestChapter[]>;
} {
  return {
    books: [
      testBook(
        "11111111-1111-4111-8111-111111111111",
        "Тихая книга",
        true,
      ),
      testBook(
        "22222222-2222-4222-8222-222222222222",
        "Вторая книга",
        false,
      ),
    ],
    chaptersByBook: new Map<string, TestChapter[]>([
      [
        "11111111-1111-4111-8111-111111111111",
        [
          testChapter(
            "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1",
            "Начало",
            0,
            "Первая строка.",
          ),
          testChapter(
            "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2",
            "Продолжение",
            1,
            "Вторая глава.",
          ),
        ],
      ],
      [
        "22222222-2222-4222-8222-222222222222",
        [
          testChapter(
            "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1",
            "Утро",
            0,
            "Утро.",
          ),
        ],
      ],
    ]),
  };
}

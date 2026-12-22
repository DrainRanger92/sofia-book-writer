/**
 * Фейковый сервер действий «Стола» для тестов T-027
 * (`ActionSheet.test.tsx`, `MoveBookSheet.test.tsx`).
 *
 * Наследует `DraftsFakeServer` (листы/книги/структуры) и добавляет контракты
 * книг/глав: переименование и удаление, `move`, `move-to-book`, `to-sheet`,
 * `operations/:id/undo` и `GET /api/session`. Сеть не используется: `ApiClient`
 * получает `fetchImpl` этого сервера. Идемпотентность хранится по ключам,
 * ошибки/задержки задаются `override`/`before`, состояние меняется в памяти.
 */
import type {
  ApiBook,
  ApiChapterSummary,
  ApiChapterText,
  ChapterStructure,
  ChapterToSheetResponse,
  DictationTextDetail,
  MoveChapterToBookResponse,
  UndoOperationResponse,
} from "@contracts";
import {
  BOOK_TITLE_REQUIRED_MESSAGE,
  BOOK_TITLE_TOO_LONG_MESSAGE,
  CHAPTER_TITLE_REQUIRED_MESSAGE,
  CHAPTER_TITLE_SINGLE_LINE_MESSAGE,
  CHAPTER_TITLE_TOO_LONG_MESSAGE,
  CHAPTER_TO_SHEET_EMPTY_MESSAGE,
  MOVE_DIRECTION_MESSAGE,
  MOVE_TO_BOOK_SAME_BOOK_MESSAGE,
  UNDO_OPERATION_ALREADY_UNDONE_MESSAGE,
  UNDO_OPERATION_CONFLICT_MESSAGE,
  UNDO_OPERATION_EXPIRED_MESSAGE,
} from "../../../src/api/contracts.js";
import { apiError, jsonResponse, type Deferred } from "./fakes";
import {
  DraftsFakeServer,
  testBook,
  testChapter,
  type RecordedCall,
  type TestBook,
  type TestChapter,
} from "./drafts-fakes";

export const ACTION_BOOK_A = "11111111-1111-4111-8111-111111111111";
export const ACTION_BOOK_B = "22222222-2222-4222-8222-222222222222";
export const ACTION_BOOK_C = "33333333-3333-4333-8333-333333333333";
export const ACTION_CHAPTER_A1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";
export const ACTION_CHAPTER_A2 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2";
export const ACTION_CHAPTER_B1 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1";
export const ACTION_SHEET_1 = "cccccccc-cccc-4ccc-8ccc-ccccccccccc1";
export const ACTION_SHEET_2 = "cccccccc-cccc-4ccc-8ccc-ccccccccccc2";

const NOT_FOUND = "Не найдено.";
const IDEMPOTENCY_MISSING = "Не хватает ключа идемпотентности.";
const CONTENT_OPERATION_TTL_MS = 24 * 60 * 60 * 1000;

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

function idFor(index: number): string {
  return `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
}

interface ReplayRecord {
  readonly signature: string;
  readonly status: number;
  readonly body: unknown;
}

interface StoredOperation {
  readonly id: string;
  readonly kind: "chapter_to_sheet";
  readonly sheetId: string;
  readonly bookId: string;
  readonly chapter: TestChapter;
  readonly chapterIndex: number;
  readonly activeBookIdBefore: string | null;
  readonly activeChapterBefore: string | null;
  readonly createdAt: number;
  undone: boolean;
  expired: boolean;
  conflict: boolean;
}

interface MoveBookBody {
  readonly targetBookId?: unknown;
}

interface ToSheetBody {
  readonly removeChapter?: unknown;
}

interface ChapterTitleBody {
  readonly title?: unknown;
}

export interface ActionOverrideContext extends RecordedCall {}

export class DeskActionFakeServer extends DraftsFakeServer {
  activeChapterByBook = new Map<string, string | null>();
  override:
    | ((
        call: ActionOverrideContext,
      ) => Promise<Response | undefined> | Response | undefined)
    | null = null;
  before: ((call: ActionOverrideContext) => Promise<void> | void) | null =
    null;
  activeBookId: string | null = null;
  lastOperationId: string | null = null;
  private nextSheetSeq = 900;
  private nextOperationSeq = 1000;
  private readonly replays = new Map<string, ReplayRecord>();
  readonly operations = new Map<string, StoredOperation>();
  private readonly baseFetch: (
    input: RequestInfo | URL,
    init?: RequestInit,
  ) => Promise<Response>;

  constructor(
    options: {
      books?: TestBook[];
      chaptersByBook?: Map<string, TestChapter[]>;
    } = {},
  ) {
    super(options);
    this.baseFetch = this.fetch.bind(this);
    this.fetch = this.dispatchFetch;
    this.activeBookId =
      this.books.find((book) => book.isActive)?.id ?? null;
    for (const [bookId, chapters] of this.chaptersByBook) {
      this.activeChapterByBook.set(bookId, chapters[0]?.id ?? null);
    }
  }

  addBookWithChapters(
    book: TestBook,
    chapters: readonly TestChapter[] = [],
  ): void {
    this.books.push(book);
    this.chaptersByBook.set(book.id, chapters.map((chapter) => ({ ...chapter })));
    this.activeChapterByBook.set(book.id, chapters[0]?.id ?? null);
    if (book.isActive) {
      this.setActiveBook(book.id);
    }
  }

  addSheet(overrides: Parameters<DraftsFakeServer["addText"]>[0]): DictationTextDetail {
    return this.addText(overrides);
  }

  callsToPath(path: string, method?: string): RecordedCall[] {
    return this.calls.filter(
      (call) =>
        call.path === path && (method === undefined || call.method === method),
    );
  }

  moveMethodCalls(chapterId: string): RecordedCall[] {
    return this.callsToPath(`/api/chapters/${chapterId}/move`, "POST");
  }

  private setActiveBook(bookId: string | null): void {
    this.activeBookId = bookId;
    for (const book of this.books) {
      book.isActive = book.id === bookId;
    }
  }

  private bookDto(book: TestBook): ApiBook {
    return { ...book, isActive: book.id === this.activeBookId };
  }

  private chapterSummary(chapter: TestChapter): ApiChapterSummary {
    return {
      id: chapter.id,
      title: chapter.title,
      position: chapter.position,
      wordCount: chapter.wordCount,
    };
  }

  private chapterText(chapter: TestChapter): ApiChapterText {
    return {
      id: chapter.id,
      title: chapter.title,
      position: chapter.position,
      text: chapter.text,
      wordCount: chapter.wordCount,
      updatedAt: chapter.updatedAt,
    };
  }

  private structureOf(bookId: string): ChapterStructure | null {
    const book = this.books.find((entry) => entry.id === bookId);
    if (!book) {
      return null;
    }
    const chapters = [...(this.chaptersByBook.get(bookId) ?? [])].sort(
      (left, right) => left.position - right.position,
    );
    const storedActive = this.activeChapterByBook.get(bookId) ?? null;
    const activeChapterId = chapters.some((chapter) => chapter.id === storedActive)
      ? storedActive
      : null;
    return {
      book: this.bookDto(book),
      activeChapterId,
      chapters: chapters.map((chapter) => this.chapterSummary(chapter)),
      totalWords: chapters.reduce((sum, chapter) => sum + chapter.wordCount, 0),
    };
  }

  private sessionBody(): Record<string, unknown> {
    const activeBook =
      this.activeBookId === null
        ? null
        : (this.books.find((book) => book.id === this.activeBookId) ?? null);
    let activeChapter: {
      id: string;
      title: string;
      position: number;
    } | null = null;
    if (activeBook) {
      const chapterId = this.activeChapterByBook.get(activeBook.id) ?? null;
      const chapter = (this.chaptersByBook.get(activeBook.id) ?? []).find(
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
    return {
      activeBook: activeBook
        ? { id: activeBook.id, title: activeBook.title }
        : null,
      activeChapter,
      botUsername: "sofia_test_bot",
    };
  }

  private findChapterEntry(
    chapterId: string,
  ): { book: TestBook; chapter: TestChapter; chapters: TestChapter[]; index: number } | null {
    for (const book of this.books) {
      const chapters = this.chaptersByBook.get(book.id) ?? [];
      const sorted = [...chapters].sort(
        (left, right) => left.position - right.position,
      );
      const index = sorted.findIndex((chapter) => chapter.id === chapterId);
      const chapter = sorted[index];
      if (chapter) {
        return { book, chapter, chapters: sorted, index };
      }
    }
    return null;
  }

  private renumberBook(bookId: string): TestChapter[] {
    const chapters = [...(this.chaptersByBook.get(bookId) ?? [])].sort(
      (left, right) => left.position - right.position,
    );
    chapters.forEach((chapter, index) => {
      chapter.position = index;
    });
    this.chaptersByBook.set(bookId, chapters);
    return chapters;
  }

  private parseBody(raw: string | null): unknown {
    if (raw === null) {
      return undefined;
    }
    try {
      return JSON.parse(raw) as unknown;
    } catch {
      return undefined;
    }
  }

  private validateBookTitle(raw: unknown): { ok: true; value: string } | { ok: false; message: string } {
    if (typeof raw !== "string") {
      return { ok: false, message: BOOK_TITLE_REQUIRED_MESSAGE };
    }
    const value = raw.trim();
    if (value === "") {
      return { ok: false, message: BOOK_TITLE_REQUIRED_MESSAGE };
    }
    if ([...value].length > 200) {
      return { ok: false, message: BOOK_TITLE_TOO_LONG_MESSAGE };
    }
    return { ok: true, value };
  }

  private validateChapterTitle(raw: unknown): { ok: true; value: string } | { ok: false; message: string } {
    if (typeof raw !== "string") {
      return { ok: false, message: CHAPTER_TITLE_REQUIRED_MESSAGE };
    }
    if (/[\r\n]/u.test(raw)) {
      return { ok: false, message: CHAPTER_TITLE_SINGLE_LINE_MESSAGE };
    }
    const value = raw.trim();
    if (value === "") {
      return { ok: false, message: CHAPTER_TITLE_REQUIRED_MESSAGE };
    }
    if ([...value].length > 200) {
      return { ok: false, message: CHAPTER_TITLE_TOO_LONG_MESSAGE };
    }
    return { ok: true, value };
  }

  private idempotencyKey(headers: Headers): string | null {
    const key = headers.get("Idempotency-Key");
    if (key === null || key.trim() === "" || !UUID_PATTERN.test(key)) {
      return null;
    }
    return key;
  }

  private replay(key: string, signature: string): Response | null {
    const stored = this.replays.get(key);
    if (stored && stored.signature === signature) {
      return jsonResponse(stored.body, stored.status);
    }
    return null;
  }

  private storeReplay(
    key: string,
    signature: string,
    status: number,
    body: unknown,
  ): void {
    this.replays.set(key, { signature, status, body });
  }

  private isOwnRoute(method: string, path: string): boolean {
    if (method === "GET" && path === "/api/session") {
      return true;
    }
    if (/^\/api\/books\/[^/]+\/chapters$/u.test(path) && method === "GET") {
      return true;
    }
    if (/^\/api\/books\/[^/]+$/u.test(path) && (method === "PATCH" || method === "DELETE")) {
      return true;
    }
    if (/^\/api\/chapters\/[^/]+$/u.test(path) && (method === "PATCH" || method === "DELETE")) {
      return true;
    }
    if (/^\/api\/chapters\/[^/]+\/move$/u.test(path) && method === "POST") {
      return true;
    }
    if (/^\/api\/chapters\/[^/]+\/move-to-book$/u.test(path) && method === "POST") {
      return true;
    }
    if (/^\/api\/chapters\/[^/]+\/to-sheet$/u.test(path) && method === "POST") {
      return true;
    }
    if (/^\/api\/operations\/[^/]+\/undo$/u.test(path) && method === "POST") {
      return true;
    }
    return false;
  }

  private readonly dispatchFetch = async (
    input: RequestInfo | URL,
    init?: RequestInit,
  ): Promise<Response> => {
    const url = String(input);
    const parsed = new URL(url, "http://desk.test");
    const path = parsed.pathname;
    const method = init?.method ?? "GET";
    const headers = new Headers(init?.headers as HeadersInit | undefined);
    const body = typeof init?.body === "string" ? init.body : null;
    const call: RecordedCall = { method, url, path, headers, body };

    if (this.isOwnRoute(method, path)) {
      this.calls.push(call);
      if (this.before) {
        await this.before(call);
      }
      if (this.override) {
        const overridden = await this.override(call);
        if (overridden !== undefined) {
          return overridden;
        }
      }
      return this.handleOwn(call);
    }

    if (this.override) {
      const overridden = await this.override(call);
      if (overridden !== undefined) {
        this.calls.push(call);
        return overridden;
      }
    }
    return this.baseFetch(input, init);
  };

  private async handleOwn(call: RecordedCall): Promise<Response> {
    const { method, path, headers, body } = call;
    if (method === "GET" && path === "/api/session") {
      return jsonResponse(this.sessionBody());
    }

    const structureMatch = /^\/api\/books\/([^/]+)\/chapters$/u.exec(path);
    if (structureMatch && method === "GET") {
      const bookId = decodeURIComponent(structureMatch[1] ?? "");
      const gate: Deferred<void> | undefined = this.structureGates.get(bookId);
      if (gate) {
        await gate.promise;
      }
      const error = this.structureErrors.get(bookId);
      if (error) {
        return error;
      }
      const structure = this.structureOf(bookId);
      if (!structure) {
        return apiError(404, "not_found", NOT_FOUND);
      }
      return jsonResponse(structure);
    }

    const bookMatch = /^\/api\/books\/([^/]+)$/u.exec(path);
    if (bookMatch) {
      const bookId = decodeURIComponent(bookMatch[1] ?? "");
      const book = this.books.find((entry) => entry.id === bookId);
      if (!book) {
        return apiError(404, "not_found", NOT_FOUND);
      }
      if (method === "PATCH") {
        const parsedBody = this.parseBody(body) as ChapterTitleBody | undefined;
        const result = this.validateBookTitle(parsedBody?.title);
        if (!result.ok) {
          return apiError(400, "validation_error", result.message);
        }
        book.title = result.value;
        return jsonResponse({ book: this.bookDto(book) });
      }
      const index = this.books.indexOf(book);
      this.books.splice(index, 1);
      const removedChapters = this.chaptersByBook.get(bookId) ?? [];
      this.chaptersByBook.delete(bookId);
      for (const chapter of removedChapters) {
        this.details.delete(chapter.id);
      }
      this.activeChapterByBook.delete(bookId);
      if (this.activeBookId === bookId) {
        this.setActiveBook(null);
      }
      return { ok: true, status: 204, text: async () => "" } as Response;
    }

    const moveToBookMatch = /^\/api\/chapters\/([^/]+)\/move-to-book$/u.exec(
      path,
    );
    if (moveToBookMatch && method === "POST") {
      return this.moveToBook(
        decodeURIComponent(moveToBookMatch[1] ?? ""),
        headers,
        body,
      );
    }

    const toSheetMatch = /^\/api\/chapters\/([^/]+)\/to-sheet$/u.exec(path);
    if (toSheetMatch && method === "POST") {
      return this.toSheet(
        decodeURIComponent(toSheetMatch[1] ?? ""),
        headers,
        body,
      );
    }

    const undoMatch = /^\/api\/operations\/([^/]+)\/undo$/u.exec(path);
    if (undoMatch && method === "POST") {
      return this.undoOperation(
        decodeURIComponent(undoMatch[1] ?? ""),
        headers,
      );
    }

    const moveMatch = /^\/api\/chapters\/([^/]+)\/move$/u.exec(path);
    if (moveMatch && method === "POST") {
      const chapterId = decodeURIComponent(moveMatch[1] ?? "");
      const found = this.findChapterEntry(chapterId);
      if (!found) {
        return apiError(404, "not_found", NOT_FOUND);
      }
      const parsedBody = this.parseBody(body) as
        | { readonly direction?: unknown }
        | undefined;
      const direction = parsedBody?.direction;
      if (direction !== "up" && direction !== "down") {
        return apiError(400, "validation_error", MOVE_DIRECTION_MESSAGE);
      }
      const chapters = this.renumberBook(found.book.id);
      const index = chapters.findIndex((chapter) => chapter.id === chapterId);
      const targetIndex = direction === "up" ? index - 1 : index + 1;
      if (index >= 0 && targetIndex >= 0 && targetIndex < chapters.length) {
        const current = chapters[index];
        const neighbour = chapters[targetIndex];
        if (current && neighbour) {
          chapters[index] = neighbour;
          chapters[targetIndex] = current;
          chapters.forEach((chapter, position) => {
            chapter.position = position;
          });
          this.chaptersByBook.set(found.book.id, chapters);
        }
      }
      return jsonResponse({ structure: this.structureOf(found.book.id) });
    }

    const chapterMatch = /^\/api\/chapters\/([^/]+)$/u.exec(path);
    if (chapterMatch) {
      const chapterId = decodeURIComponent(chapterMatch[1] ?? "");
      const found = this.findChapterEntry(chapterId);
      if (!found) {
        return apiError(404, "not_found", NOT_FOUND);
      }
      if (method === "PATCH") {
        const parsedBody = this.parseBody(body) as ChapterTitleBody | undefined;
        const result = this.validateChapterTitle(parsedBody?.title);
        if (!result.ok) {
          return apiError(400, "validation_error", result.message);
        }
        found.chapter.title = result.value;
        const structure = this.structureOf(found.book.id);
        return jsonResponse({ structure });
      }
      const chapters = this.renumberBook(found.book.id).filter(
        (chapter) => chapter.id !== chapterId,
      );
      chapters.forEach((chapter, position) => {
        chapter.position = position;
      });
      this.chaptersByBook.set(found.book.id, chapters);
      if (this.activeChapterByBook.get(found.book.id) === chapterId) {
        this.activeChapterByBook.set(found.book.id, null);
      }
      return { ok: true, status: 204, text: async () => "" } as Response;
    }

    return apiError(404, "not_found", NOT_FOUND);
  }

  private moveToBook(
    chapterId: string,
    headers: Headers,
    body: string | null,
  ): Response {
    const key = this.idempotencyKey(headers);
    if (key === null) {
      return apiError(400, "validation_error", IDEMPOTENCY_MISSING);
    }
    const signature = `${chapterId}:${body ?? ""}`;
    const replay = this.replay(key, signature);
    if (replay) {
      return replay;
    }
    const parsedBody = this.parseBody(body) as MoveBookBody | undefined;
    const targetBookId = parsedBody?.targetBookId;
    if (typeof targetBookId !== "string") {
      return apiError(400, "validation_error", "Некорректный запрос.");
    }
    const found = this.findChapterEntry(chapterId);
    if (!found) {
      return apiError(404, "not_found", NOT_FOUND);
    }
    const targetBook = this.books.find((book) => book.id === targetBookId);
    if (!targetBook) {
      return apiError(404, "not_found", NOT_FOUND);
    }
    if (found.book.id === targetBook.id) {
      return apiError(400, "validation_error", MOVE_TO_BOOK_SAME_BOOK_MESSAGE);
    }
    const sourceBook = found.book;
    const activeBookBefore = this.activeBookId;
    const activeSourceBefore = this.activeChapterByBook.get(sourceBook.id) ?? null;

    const sourceChapters = this.renumberBook(sourceBook.id).filter(
      (chapter) => chapter.id !== chapterId,
    );
    sourceChapters.forEach((chapter, position) => {
      chapter.position = position;
    });
    this.chaptersByBook.set(sourceBook.id, sourceChapters);

    const targetChapters = this.renumberBook(targetBook.id).filter(
      (chapter) => chapter.id !== chapterId,
    );
    found.chapter.position = targetChapters.length;
    found.chapter.updatedAt = new Date(
      Date.parse(found.chapter.updatedAt) + 1_000,
    ).toISOString();
    targetChapters.push(found.chapter);
    targetChapters.forEach((chapter, position) => {
      chapter.position = position;
    });
    this.chaptersByBook.set(targetBook.id, targetChapters);

    if (activeSourceBefore === chapterId) {
      if (activeBookBefore === sourceBook.id) {
        this.setActiveBook(targetBook.id);
        this.activeChapterByBook.set(targetBook.id, chapterId);
      }
      const firstRemaining = sourceChapters[0]?.id ?? null;
      this.activeChapterByBook.set(sourceBook.id, firstRemaining);
    }

    const response: MoveChapterToBookResponse = {
      sourceBook: this.structureOf(sourceBook.id)!,
      targetBook: this.structureOf(targetBook.id)!,
      chapter: this.chapterSummary(found.chapter),
      activeBookId: this.activeBookId,
    };
    this.storeReplay(key, signature, 200, response);
    return jsonResponse(response);
  }

  private toSheet(
    chapterId: string,
    headers: Headers,
    body: string | null,
  ): Response {
    const key = this.idempotencyKey(headers);
    if (key === null) {
      return apiError(400, "validation_error", IDEMPOTENCY_MISSING);
    }
    const signature = `${chapterId}:${body ?? ""}`;
    const replay = this.replay(key, signature);
    if (replay) {
      return replay;
    }
    const parsedBody = this.parseBody(body) as ToSheetBody | undefined;
    if (typeof parsedBody?.removeChapter !== "boolean") {
      return apiError(400, "validation_error", "Некорректный запрос.");
    }
    const found = this.findChapterEntry(chapterId);
    if (!found) {
      return apiError(404, "not_found", NOT_FOUND);
    }
    if (found.chapter.text.trim() === "") {
      return apiError(409, "chapter_empty", CHAPTER_TO_SHEET_EMPTY_MESSAGE);
    }
    const book = found.book;
    const createdAt = new Date().toISOString();
    const sheetId = idFor(this.nextSheetSeq++);
    const sheet = this.addText({
      id: sheetId,
      title: found.chapter.title,
      state: "draft",
      formatStatus: "ready",
      rawText: found.chapter.text,
      formattedText: found.chapter.text,
      target: null,
      createdAt,
      updatedAt: createdAt,
    });
    const activeBookBefore = this.activeBookId;
    const activeChapterBefore =
      this.activeChapterByBook.get(book.id) ?? null;
    const originalChapter: TestChapter = { ...found.chapter };
    const chapterIndex = found.chapters.findIndex(
      (chapter) => chapter.id === chapterId,
    );
    if (parsedBody.removeChapter) {
      const chapters = this.renumberBook(book.id).filter(
        (chapter) => chapter.id !== chapterId,
      );
      chapters.forEach((chapter, position) => {
        chapter.position = position;
      });
      this.chaptersByBook.set(book.id, chapters);
      if (this.activeChapterByBook.get(book.id) === chapterId) {
        this.activeChapterByBook.set(book.id, null);
      }
    }
    const operationId = idFor(this.nextOperationSeq++);
    const operation: StoredOperation = {
      id: operationId,
      kind: "chapter_to_sheet",
      sheetId,
      bookId: book.id,
      chapter: originalChapter,
      chapterIndex,
      activeBookIdBefore: activeBookBefore,
      activeChapterBefore,
      createdAt: Date.now(),
      undone: false,
      expired: false,
      conflict: false,
    };
    this.operations.set(operationId, operation);
    this.lastOperationId = operationId;
    const structure = this.structureOf(book.id)!;
    const activeBook =
      this.activeBookId === null
        ? null
        : (() => {
            const active = this.books.find(
              (entry) => entry.id === this.activeBookId,
            );
            return active ? { id: active.id, title: active.title } : null;
          })();
    let activeChapter: {
      id: string;
      title: string;
      position: number;
    } | null = null;
    if (activeBook) {
      const chapterIdActive =
        this.activeChapterByBook.get(activeBook.id) ?? null;
      const chapter = (this.chaptersByBook.get(activeBook.id) ?? []).find(
        (entry) => entry.id === chapterIdActive,
      );
      if (chapter) {
        activeChapter = {
          id: chapter.id,
          title: chapter.title,
          position: chapter.position,
        };
      }
    }
    const response: ChapterToSheetResponse = {
      operationId,
      text: sheet,
      chapterDeleted: parsedBody.removeChapter,
      chapterStructure: structure,
      session: {
        author: { firstName: null, username: null },
        activeBook,
        activeChapter,
      },
    };
    this.storeReplay(key, signature, 200, response);
    return jsonResponse(response);
  }

  private undoOperation(operationId: string, headers: Headers): Response {
    const key = this.idempotencyKey(headers);
    if (key === null) {
      return apiError(400, "validation_error", IDEMPOTENCY_MISSING);
    }
    const signature = operationId;
    const replay = this.replay(key, signature);
    if (replay) {
      return replay;
    }
    const operation = this.operations.get(operationId);
    if (!operation) {
      return apiError(404, "not_found", NOT_FOUND);
    }
    if (operation.undone) {
      return apiError(
        409,
        "already_undone",
        UNDO_OPERATION_ALREADY_UNDONE_MESSAGE,
      );
    }
    if (
      operation.expired ||
      Date.now() - operation.createdAt > CONTENT_OPERATION_TTL_MS
    ) {
      return apiError(409, "undo_expired", UNDO_OPERATION_EXPIRED_MESSAGE);
    }
    if (operation.conflict) {
      return apiError(409, "undo_conflict", UNDO_OPERATION_CONFLICT_MESSAGE);
    }
    const book = this.books.find((entry) => entry.id === operation.bookId);
    if (!book) {
      return apiError(409, "undo_conflict", UNDO_OPERATION_CONFLICT_MESSAGE);
    }
    this.details.delete(operation.sheetId);
    this.items = this.items.filter((item) => item.id !== operation.sheetId);

    const chapters = this.renumberBook(book.id);
    const existingIndex = chapters.findIndex(
      (chapter) => chapter.id === operation.chapter.id,
    );
    if (existingIndex < 0) {
      const restored: TestChapter = {
        ...operation.chapter,
        position: Math.min(operation.chapterIndex, chapters.length),
      };
      chapters.splice(restored.position, 0, restored);
    }
    chapters.forEach((chapter, position) => {
      chapter.position = position;
    });
    this.chaptersByBook.set(book.id, chapters);
    this.setActiveBook(operation.activeBookIdBefore);
    this.activeChapterByBook.set(book.id, operation.activeChapterBefore);
    operation.undone = true;

    const restored =
      chapters.find((chapter) => chapter.id === operation.chapter.id) ??
      operation.chapter;
    const structure = this.structureOf(book.id)!;
    const bookDto = this.bookDto(book);
    const response: UndoOperationResponse = {
      operationId,
      kind: "chapter_to_sheet",
      chapter: this.chapterText(restored),
      book: bookDto,
      structure,
      text: null,
    };
    this.storeReplay(key, signature, 200, response);
    return jsonResponse(response);
  }
}

/** Дополнительные хелперы для тестовых наборов. */
export function actionFakeBooks(): {
  books: TestBook[];
  chaptersByBook: Map<string, TestChapter[]>;
} {
  const chapterA1 = testChapter(
    ACTION_CHAPTER_A1,
    "Первая глава",
    0,
    "Текст первой главы.",
  );
  const chapterA2 = testChapter(
    ACTION_CHAPTER_A2,
    "Вторая глава",
    1,
    "Текст второй главы.",
  );
  const chapterB1 = testChapter(
    ACTION_CHAPTER_B1,
    "Чужая глава",
    0,
    "Текст главы другой книги.",
  );
  const books = [
    testBook(ACTION_BOOK_A, "Тихая книга", true),
    testBook(ACTION_BOOK_B, "Вторая книга", false),
    testBook(ACTION_BOOK_C, "Пустая книга", false),
  ];
  const chaptersByBook = new Map<string, TestChapter[]>([
    [ACTION_BOOK_A, [chapterA1, chapterA2]],
    [ACTION_BOOK_B, [chapterB1]],
    [ACTION_BOOK_C, []],
  ]);
  return { books, chaptersByBook };
}

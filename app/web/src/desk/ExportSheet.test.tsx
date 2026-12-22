/**
 * Контракт шторки «Отправить в чат» «Стола» (specs/011-sofia-desk/spec.md
 * FR-13, design-system.md §6.11, T-026).
 *
 * Проверяются точный состав и дословные тексты, скрытие сегмента «Что
 * отправить» для листа, выбор «Вся книга»/«Эта глава» и Markdown/DOCX,
 * предпросмотр имени по `web/src/lib/export-filename.ts` (включая fallback
 * `sheet`) и его совпадение с квитанцией для той же цели/формата/даты UTC,
 * предвыбор `bookId`/`chapterId`/`sheetId` из query и русская ошибка
 * недоступной цели без потери выбора, отправка `POST /api/export` с
 * `Idempotency-Key`, блокировка на время запроса, тост «Отправлено в чат:
 * <файл>» и закрытие шторки, ошибки `400`/`404`/`409`/`502`/`503`/сеть и
 * повтор с тем же/новым ключом без дубля, пустая книга, доступ из листа и
 * главы, фокус/Escape/фон/возврат фокуса, зоны ≥44 px, длинные имена на
 * 320–430 px и отсутствие `innerHTML`.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { useState, type ReactNode } from "react";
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
  DictationTextDetail,
  ExportRequest,
  ExportResponse,
} from "@contracts";
import { ApiClient, IDEMPOTENCY_HEADER, INIT_DATA_HEADER } from "../api/client";
import { ApiClientProvider } from "../api/context";
import { createAppQueryClient } from "../api/query";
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
  DraftsFakeServer,
  testBook,
  testChapter,
  type TestBook,
  type TestChapter,
} from "../test/drafts-fakes";
import { withTestSession } from "../test/session";
import { exportFileName as serverExportFileName } from "../../../src/adapters/export/common.js";
import { EXPORT_OVERLAY_TITLE } from "./ChapterOverlay";
import { DeskOverlayStack, useDeskOverlays } from "./DeskOverlayStack";
import { DeskScreen } from "./DeskScreen";
import {
  EXPORT_QUERY_OVERLAY_ID,
  EXPORT_SHEET_BOOKS_LOADING,
  EXPORT_SHEET_CHAPTERS_LOADING,
  EXPORT_SHEET_EMPTY_TITLE,
  EXPORT_SHEET_FAILED_MESSAGE,
  EXPORT_SHEET_FAILED_TITLE,
  EXPORT_SHEET_FORMAT_LABEL,
  EXPORT_SHEET_NOT_FOUND_MESSAGE,
  EXPORT_SHEET_NOT_FOUND_TITLE,
  EXPORT_SHEET_PRESELECT_MESSAGE,
  EXPORT_SHEET_SCOPE_BOOK,
  EXPORT_SHEET_SCOPE_CHAPTER,
  EXPORT_SHEET_SCOPE_LABEL,
  EXPORT_SHEET_SHEET_NOT_FOUND_MESSAGE,
  EXPORT_SHEET_SUBMIT_LABEL,
  ExportSheet,
  exportBookOverlayId,
  exportSentToastText,
  exportSheetOverlayId,
  exportSheetPreviewText,
  parseExportOverlayTarget,
  readExportPreselect,
} from "./ExportSheet";
import { exportChapterOverlayId } from "./ChapterOverlay";
import { DESK_PATH } from "./paths";
import {
  SHEET_OVERLAY_NOT_FOUND,
  SHEET_OVERLAY_NOT_FOUND_MESSAGE,
  SHEET_OVERLAY_SHARE_LABEL,
} from "./SheetOverlay";

const SOURCE = readFileSync(
  join(import.meta.dirname, "ExportSheet.tsx"),
  "utf8",
);
const CSS = readFileSync(
  join(import.meta.dirname, "../styles/components.css"),
  "utf8",
).replace(/\/\*[\s\S]*?\*\//gu, "");

function cssRule(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  const match = new RegExp(
    `${escaped}\\s*\\{([^}]*)\\}`.replace(/\\ /gu, " "),
    "u",
  ).exec(CSS);
  if (!match?.[1]) {
    throw new Error(`Нет правила ${selector}`);
  }
  return match[1];
}

const BOOK_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_BOOK_ID = "22222222-2222-4222-8222-222222222222";
const EMPTY_BOOK_ID = "33333333-3333-4333-8333-333333333333";
const CHAPTER_1_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";
const CHAPTER_2_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2";
const OTHER_CHAPTER_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1";
const SHEET_ID = "cccccccc-cccc-4ccc-8ccc-ccccccccccc1";
const MISSING_ID = "99999999-9999-4999-8999-999999999999";
const BOOK_TITLE = "Повесть";
const CHAPTER_1_TITLE = "Начало";
const CHAPTER_2_TITLE = "Поединок";
const SHEET_TITLE = "Поезд";

/** Фиксированная дата UTC: предпросмотр и квитанция детерминированны. */
const FIXED_NOW = new Date("2026-02-14T23:30:00.000Z");
const FIXED_DATE = "2026-02-14";
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;

function serverFileName(
  title: string,
  scope: "book" | "chapter" | "sheet",
  format: ExportRequest["format"],
): string {
  return serverExportFileName(
    title,
    FIXED_NOW,
    scope,
    format === "docx" ? "docx" : "md",
  );
}

interface ExportRecordedCall {
  readonly method: string;
  readonly url: string;
  readonly headers: Headers;
  readonly body: ExportRequest | null;
}

interface ExportServerOptions {
  readonly books?: TestBook[];
  readonly chapters?: Map<string, TestChapter[]>;
  readonly base?: DraftsFakeServer;
}

/**
 * Фейковый сервер экспорта поверх `DraftsFakeServer`: книги/структура/листы
 * отвечают существующим фейком, а `POST /api/export` повторяет семантику
 * `ExportService` — `Idempotency-Key`, replay без второго файла, `404`,
 * `empty-book`, ошибки и задержки. Имя файла считается серверным правилом на
 * ту же дату UTC, что и предпросмотр.
 */
class ExportServer {
  readonly base: DraftsFakeServer;
  readonly calls: ExportRecordedCall[] = [];
  readonly exportBodies: ExportRequest[] = [];
  readonly exportKeys: string[] = [];
  readonly sentFiles: string[] = [];
  exportGate: Deferred<void> | null = null;
  failExportWith: Response | Error | null = null;
  private readonly replays = new Map<string, ExportResponse>();

  constructor(options: ExportServerOptions = {}) {
    this.base =
      options.base ??
      new DraftsFakeServer({
        books: options.books ?? [
          testBook(BOOK_ID, BOOK_TITLE, true),
          testBook(OTHER_BOOK_ID, "Роман", false),
        ],
        chaptersByBook:
          options.chapters ??
          new Map([
            [
              BOOK_ID,
              [
                testChapter(CHAPTER_1_ID, CHAPTER_1_TITLE, 0, "Первый абзац."),
                testChapter(CHAPTER_2_ID, CHAPTER_2_TITLE, 1, "Второй абзац."),
              ],
            ],
            [
              OTHER_BOOK_ID,
              [
                testChapter(
                  OTHER_CHAPTER_ID,
                  "Пролог",
                  0,
                  "Пролог романа.",
                ),
              ],
            ],
          ]),
      });
  }

  addSheet(
    overrides: {
      id?: string;
      title?: string | null;
      rawText?: string;
      formattedText?: string | null;
      formatStatus?: "idle" | "queued" | "running" | "ready" | "failed";
    } = {},
  ): DictationTextDetail {
    return this.base.addText({
      id: overrides.id ?? SHEET_ID,
      title: overrides.title === undefined ? SHEET_TITLE : overrides.title,
      rawText: overrides.rawText ?? "Текст листа про поезд.",
      formattedText:
        overrides.formattedText === undefined
          ? "Готовый текст листа."
          : overrides.formattedText,
      formatStatus: overrides.formatStatus ?? "ready",
    });
  }

  removeChapter(chapterId: string): void {
    for (const chapters of this.base.chaptersByBook.values()) {
      const index = chapters.findIndex((chapter) => chapter.id === chapterId);
      if (index >= 0) {
        chapters.splice(index, 1);
        chapters.forEach((chapter, position) => {
          chapter.position = position;
        });
      }
    }
  }

  fetch = async (
    input: RequestInfo | URL,
    init?: RequestInit,
  ): Promise<Response> => {
    const url = String(input);
    const path = new URL(url, "http://export.test").pathname;
    const method = init?.method ?? "GET";
    if (path === "/api/export" && method === "POST") {
      const headers = new Headers(init?.headers);
      const raw = typeof init?.body === "string" ? init.body : "{}";
      const body = JSON.parse(raw) as ExportRequest;
      this.calls.push({ method, url, headers, body });
      return this.handleExport(headers, body);
    }
    const chapterMatch = /^\/api\/chapters\/([^/]+)$/u.exec(path);
    if (chapterMatch && method === "GET") {
      const chapterId = decodeURIComponent(chapterMatch[1] ?? "");
      for (const [bookId, chapters] of this.base.chaptersByBook) {
        const chapter = chapters.find((entry) => entry.id === chapterId);
        if (chapter) {
          const book = this.base.books.find((entry) => entry.id === bookId);
          return jsonResponse({
            book: book ? { ...book } : null,
            chapter: {
              id: chapter.id,
              title: chapter.title,
              position: chapter.position,
              text: chapter.text,
              wordCount: chapter.wordCount,
              updatedAt: chapter.updatedAt,
            },
            activeChapterId: chapters[0]?.id ?? null,
          });
        }
      }
      return apiError(404, "not_found", "Не найдено.");
    }
    return this.base.fetch(input, init);
  };

  private async handleExport(
    headers: Headers,
    request: ExportRequest,
  ): Promise<Response> {
    const key = headers.get(IDEMPOTENCY_HEADER);
    if (key === null || !UUID_PATTERN.test(key)) {
      return apiError(
        400,
        "validation_error",
        "Некорректный ключ идемпотентности.",
      );
    }
    this.exportBodies.push(request);
    this.exportKeys.push(key);
    if (this.exportGate !== null) {
      await this.exportGate.promise;
    }
    const replay = this.replays.get(key);
    if (replay !== undefined) {
      return jsonResponse(replay);
    }
    if (this.failExportWith !== null) {
      const failure = this.failExportWith;
      this.failExportWith = null;
      if (failure instanceof Error) {
        throw failure;
      }
      return failure;
    }
    const outcome = this.outcome(request);
    if (outcome === null) {
      return apiError(404, "not_found", "Не найдено.");
    }
    if (outcome.kind === "sent") {
      this.sentFiles.push(outcome.filename);
    }
    this.replays.set(key, outcome);
    return jsonResponse(outcome);
  }

  private outcome(request: ExportRequest): ExportResponse | null {
    if (request.scope === "book") {
      const book = this.base.books.find((entry) => entry.id === request.targetId);
      if (!book) {
        return null;
      }
      if ((this.base.chaptersByBook.get(book.id) ?? []).length === 0) {
        return {
          kind: "empty-book",
          message: `В книге «${book.title}» пока нет глав — экспортировать нечего. Добавьте главу и повторите экспорт.`,
        };
      }
      return {
        kind: "sent",
        filename: serverFileName(book.title, "book", request.format),
        format: request.format,
      };
    }
    if (request.scope === "chapter") {
      for (const chapters of this.base.chaptersByBook.values()) {
        const chapter = chapters.find((entry) => entry.id === request.targetId);
        if (chapter) {
          return {
            kind: "sent",
            filename: serverFileName(chapter.title, "chapter", request.format),
            format: request.format,
          };
        }
      }
      return null;
    }
    if (request.scope === "sheet") {
      const active = this.base.items.some((item) => item.id === request.targetId);
      const detail = this.base.details.get(request.targetId);
      if (!detail || !active) {
        return null;
      }
      return {
        kind: "sent",
        filename: serverFileName(detail.title ?? "", "sheet", request.format),
        format: request.format,
      };
    }
    return null;
  }
}

interface TriggerProps {
  readonly overlayId: string;
}

function ExportTrigger({ overlayId }: TriggerProps): ReactNode {
  const overlays = useDeskOverlays();
  return (
    <main>
      <button
        type="button"
        onClick={(event) => {
          overlays.open(overlayId, {
            title: EXPORT_OVERLAY_TITLE,
            closeKind: "close",
            returnFocus: event.currentTarget,
          });
        }}
      >
        Открыть экспорт
      </button>
      <output data-testid="stack-state">
        {overlays.stack.map((entry) => entry.id).join(",")}
      </output>
    </main>
  );
}

interface HarnessProps {
  readonly server: ExportServer;
  readonly overlayId: string;
  readonly onToast?: ((text: string) => void) | undefined;
}

function Harness({ server, overlayId, onToast }: HarnessProps): ReactNode {
  const [queryClient] = useState(() => createAppQueryClient());
  const [client] = useState(
    () =>
      new ApiClient({
        getInitData: () => TEST_INIT_DATA,
        fetchImpl: server.fetch as typeof fetch,
      }),
  );
  const [telegram] = useState(() =>
    fakeTelegramWithBack(TEST_INIT_DATA),
  );
  return (
    <TelegramProvider context={telegram}>
      <ApiClientProvider client={client}>
        <QueryClientProvider client={queryClient}>
          <MemoryRouter initialEntries={[DESK_PATH]}>
            <DeskOverlayStack
              renderOverlay={(entry) => {
                if (
                  entry.id === EXPORT_QUERY_OVERLAY_ID ||
                  entry.id.startsWith("export:")
                ) {
                  return <ExportSheet overlayId={entry.id} onToast={onToast} />;
                }
                return null;
              }}
            >
              <ExportTrigger overlayId={overlayId} />
            </DeskOverlayStack>
          </MemoryRouter>
        </QueryClientProvider>
      </ApiClientProvider>
    </TelegramProvider>
  );
}

interface RenderOptions {
  readonly server?: ExportServer;
  readonly overlayId?: string;
  readonly onToast?: (text: string) => void;
}

function renderExportSheet(options: RenderOptions = {}) {
  const server = options.server ?? new ExportServer();
  const overlayId = options.overlayId ?? exportBookOverlayId(BOOK_ID);
  const onToast = options.onToast ?? vi.fn();
  const result = render(
    <Harness server={server} overlayId={overlayId} onToast={onToast} />,
  );
  return { ...result, server, onToast };
}

async function openExportSheet(
  options: RenderOptions = {},
): Promise<{
  readonly server: ExportServer;
  readonly onToast: (text: string) => void;
  readonly dialog: HTMLElement;
  readonly trigger: HTMLElement;
  readonly unmount: () => void;
}> {
  const rendered = renderExportSheet(options);
  const trigger = screen.getByRole("button", { name: "Открыть экспорт" });
  fireEvent.click(trigger);
  const dialog = await screen.findByRole("dialog", {
    name: EXPORT_OVERLAY_TITLE,
  });
  return {
    server: rendered.server,
    onToast: rendered.onToast,
    dialog,
    trigger,
    unmount: rendered.unmount,
  };
}

async function waitForForm(dialog: HTMLElement): Promise<void> {
  await waitFor(() => {
    expect(
      within(dialog).getByRole("button", { name: EXPORT_SHEET_SUBMIT_LABEL }),
    ).toBeEnabled();
    expect(previewText()).toMatch(/^Будет отправлен: /u);
  });
}

function previewText(): string {
  return (
    document.querySelector(".export-sheet__preview")?.textContent ?? ""
  );
}

function scopeTabs(): HTMLElement {
  return screen.getByRole("tablist", { name: EXPORT_SHEET_SCOPE_LABEL });
}

function formatTabs(): HTMLElement {
  return screen.getByRole("tablist", { name: EXPORT_SHEET_FORMAT_LABEL });
}

function tab(root: HTMLElement, name: string): HTMLElement {
  return within(root).getByRole("tab", { name });
}

function isSelected(element: HTMLElement): boolean {
  return element.getAttribute("aria-selected") === "true";
}

/** Прямой рендер оверлея в стеке для проверки смены цели/предпросмотра. */
function renderDirectSheet(
  server: ExportServer,
  element: ReactNode,
): ReturnType<typeof render> {
  const queryClient = createAppQueryClient();
  const client = new ApiClient({
    getInitData: () => TEST_INIT_DATA,
    fetchImpl: server.fetch as typeof fetch,
  });
  const telegram = fakeTelegramWithBack(TEST_INIT_DATA);
  return render(
    <TelegramProvider context={telegram}>
      <ApiClientProvider client={client}>
        <QueryClientProvider client={queryClient}>
          <MemoryRouter initialEntries={[DESK_PATH]}>
            <DeskOverlayStack>{element}</DeskOverlayStack>
          </MemoryRouter>
        </QueryClientProvider>
      </ApiClientProvider>
    </TelegramProvider>,
  );
}

function renderDeskWithServer(server: ExportServer, path: string) {
  const queryClient = createAppQueryClient();
  const client = new ApiClient({
    getInitData: () => TEST_INIT_DATA,
    fetchImpl: withTestSession(server.fetch as typeof fetch),
  });
  const telegram = fakeTelegramWithBack(TEST_INIT_DATA);
  return render(
    <TelegramProvider context={telegram}>
      <ApiClientProvider client={client}>
        <QueryClientProvider client={queryClient}>
          <MemoryRouter initialEntries={[path]}>
            <DeskScreen />
          </MemoryRouter>
        </QueryClientProvider>
      </ApiClientProvider>
    </TelegramProvider>,
  );
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(FIXED_NOW);
  vi.spyOn(window.history, "back").mockImplementation(() => undefined);
  window.history.replaceState(null, "", DESK_PATH);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  window.history.replaceState(null, "", DESK_PATH);
});

describe("ExportSheet: состав, тексты и переключатели", () => {
  it("показывает «Отправить в чат», «Что отправить», «Формат», имя файла и «Отправить файл» без лишних подписей", async () => {
    const { dialog } = await openExportSheet();
    await waitForForm(dialog);

    expect(dialog).toHaveAttribute("aria-modal", "true");
    const header = dialog.querySelector<HTMLElement>(".desk-overlay__header")!;
    expect(
      within(header).getByRole("heading", { name: EXPORT_OVERLAY_TITLE }),
    ).toBeInTheDocument();
    expect(
      within(header).getByRole("button", { name: "Закрыть" }),
    ).toBeInTheDocument();

    const scopeLabel = within(dialog).getByText(EXPORT_SHEET_SCOPE_LABEL);
    expect(scopeLabel).toHaveClass("desk-section-label", "export-sheet__label");
    const formatLabel = within(dialog).getByText(EXPORT_SHEET_FORMAT_LABEL);
    expect(formatLabel).toHaveClass("desk-section-label", "export-sheet__label");

    const scopeBook = tab(scopeTabs(), EXPORT_SHEET_SCOPE_BOOK);
    const scopeChapter = tab(scopeTabs(), EXPORT_SHEET_SCOPE_CHAPTER);
    expect(isSelected(scopeBook)).toBe(true);
    expect(isSelected(scopeChapter)).toBe(false);
    expect(scopeBook).toHaveClass("tabs__tab", "theme-active-badge");
    expect(scopeChapter).toHaveClass("tabs__tab");
    expect(scopeChapter).not.toHaveClass("theme-active-badge");

    const markdown = tab(formatTabs(), "Markdown");
    const docx = tab(formatTabs(), "DOCX");
    expect(isSelected(markdown)).toBe(true);
    expect(isSelected(docx)).toBe(false);
    expect(markdown).toHaveClass("tabs__tab", "theme-active-badge");
    expect(docx).toHaveClass("tabs__tab");
    expect(docx).not.toHaveClass("theme-active-badge");

    const preview = within(dialog).getByText(
      exportSheetPreviewText(serverFileName(BOOK_TITLE, "book", "markdown")),
    );
    expect(preview).toHaveClass("export-sheet__preview");
    expect(previewText()).toBe(
      `Будет отправлен: povest-${FIXED_DATE}.md`,
    );

    const send = within(dialog).getByRole("button", {
      name: EXPORT_SHEET_SUBMIT_LABEL,
    });
    expect(send).toHaveClass(
      "desk-button",
      "desk-button--sheet",
      "export-sheet__send",
    );
    expect(send).toBeEnabled();

    // Лишних видимых подписей и старых кнопок сверх макета нет.
    expect(within(dialog).queryByText("Предпросмотр файла")).toBeNull();
    expect(
      within(dialog).queryByRole("button", { name: "Отправить файл в чат" }),
    ).toBeNull();
    expect(within(dialog).queryByText(/файл будет создан/u)).toBeNull();
  });

  it("переключает «Вся книга»/«Эта глава» и Markdown/DOCX, обновляя имя файла", async () => {
    const { dialog } = await openExportSheet();
    await waitForForm(dialog);

    fireEvent.click(tab(scopeTabs(), EXPORT_SHEET_SCOPE_CHAPTER));
    expect(isSelected(tab(scopeTabs(), EXPORT_SHEET_SCOPE_CHAPTER))).toBe(true);
    expect(isSelected(tab(scopeTabs(), EXPORT_SHEET_SCOPE_BOOK))).toBe(false);
    expect(previewText()).toBe(
      `Будет отправлен: ${serverFileName(CHAPTER_1_TITLE, "chapter", "markdown")}`,
    );

    fireEvent.click(tab(formatTabs(), "DOCX"));
    expect(isSelected(tab(formatTabs(), "DOCX"))).toBe(true);
    expect(isSelected(tab(formatTabs(), "Markdown"))).toBe(false);
    expect(tab(formatTabs(), "DOCX")).toHaveClass(
      "tabs__tab",
      "theme-active-badge",
    );
    expect(previewText()).toBe(
      `Будет отправлен: ${serverFileName(CHAPTER_1_TITLE, "chapter", "docx")}`,
    );

    fireEvent.click(tab(scopeTabs(), EXPORT_SHEET_SCOPE_BOOK));
    expect(previewText()).toBe(
      `Будет отправлен: ${serverFileName(BOOK_TITLE, "book", "docx")}`,
    );
    expect(within(dialog).getByText(/^Будет отправлен: /u)).toHaveClass(
      "export-sheet__preview",
    );
  });

  it("для цели-главы по умолчанию выбирает «Эта главу» и умеет переключиться на всю книгу", async () => {
    const server = new ExportServer();
    const { dialog } = await openExportSheet({
      server,
      overlayId: exportChapterOverlayId(BOOK_ID, CHAPTER_2_ID),
    });
    await waitForForm(dialog);

    expect(isSelected(tab(scopeTabs(), EXPORT_SHEET_SCOPE_CHAPTER))).toBe(true);
    expect(previewText()).toBe(
      `Будет отправлен: ${serverFileName(CHAPTER_2_TITLE, "chapter", "markdown")}`,
    );

    fireEvent.click(tab(scopeTabs(), EXPORT_SHEET_SCOPE_BOOK));
    expect(previewText()).toBe(
      `Будет отправлен: ${serverFileName(BOOK_TITLE, "book", "markdown")}`,
    );
  });

  it("для цели-книги выбирает «Эта главу» по активной/первой главе и блокирует её при отсутствии глав", async () => {
    const server = new ExportServer();
    const first = await openExportSheet({
      server,
      overlayId: exportBookOverlayId(BOOK_ID),
    });
    await waitForForm(first.dialog);

    expect(tab(scopeTabs(), EXPORT_SHEET_SCOPE_CHAPTER)).toBeEnabled();
    fireEvent.click(tab(scopeTabs(), EXPORT_SHEET_SCOPE_CHAPTER));
    expect(isSelected(tab(scopeTabs(), EXPORT_SHEET_SCOPE_CHAPTER))).toBe(true);
    expect(previewText()).toBe(
      `Будет отправлен: ${serverFileName(CHAPTER_1_TITLE, "chapter", "markdown")}`,
    );
    first.unmount();

    const emptyServer = new ExportServer({
      books: [testBook(EMPTY_BOOK_ID, "Пустая повесть", true)],
      chapters: new Map([[EMPTY_BOOK_ID, []]]),
    });
    const second = await openExportSheet({
      server: emptyServer,
      overlayId: exportBookOverlayId(EMPTY_BOOK_ID),
    });
    await waitForForm(second.dialog);
    expect(tab(scopeTabs(), EXPORT_SHEET_SCOPE_CHAPTER)).toBeDisabled();
    expect(isSelected(tab(scopeTabs(), EXPORT_SHEET_SCOPE_BOOK))).toBe(true);
  });

  it("прячет сегмент «Что отправить» для листа и показывает только формат и имя листа", async () => {
    const server = new ExportServer();
    server.addSheet();
    const { dialog } = await openExportSheet({
      server,
      overlayId: exportSheetOverlayId(SHEET_ID),
    });
    await waitForForm(dialog);

    expect(
      within(dialog).queryByText(EXPORT_SHEET_SCOPE_LABEL),
    ).toBeNull();
    expect(
      within(dialog).queryByRole("tablist", { name: EXPORT_SHEET_SCOPE_LABEL }),
    ).toBeNull();
    expect(
      within(dialog).queryByRole("tab", { name: EXPORT_SHEET_SCOPE_BOOK }),
    ).toBeNull();
    expect(
      within(dialog).queryByRole("tab", { name: EXPORT_SHEET_SCOPE_CHAPTER }),
    ).toBeNull();
    expect(within(dialog).getByText(EXPORT_SHEET_FORMAT_LABEL)).toHaveClass(
      "desk-section-label",
      "export-sheet__label",
    );
    expect(
      within(dialog).getByRole("tab", { name: "Markdown" }),
    ).toBeInTheDocument();
    expect(previewText()).toBe(
      `Будет отправлен: ${serverFileName(SHEET_TITLE, "sheet", "markdown")}`,
    );

    fireEvent.click(tab(formatTabs(), "DOCX"));
    expect(previewText()).toBe(
      `Будет отправлен: ${serverFileName(SHEET_TITLE, "sheet", "docx")}`,
    );
    expect(
      within(dialog).getByRole("button", { name: EXPORT_SHEET_SUBMIT_LABEL }),
    ).toBeEnabled();
  });

  it("показывает фолбэк `sheet` в имени листа без названия", async () => {
    const server = new ExportServer();
    server.addSheet({ title: null });
    const { dialog } = await openExportSheet({
      server,
      overlayId: exportSheetOverlayId(SHEET_ID),
    });
    await waitForForm(dialog);

    expect(previewText()).toBe(
      `Будет отправлен: ${serverFileName("", "sheet", "markdown")}`,
    );
    expect(previewText()).toBe(`Будет отправлен: sheet-${FIXED_DATE}.md`);
  });

  it("показывает загрузку, ошибки и 404 существующими русскими состояниями", async () => {
    const loadingServer = new ExportServer();
    const booksGate = deferred<void>();
    loadingServer.base.booksGate = booksGate;
    const first = await openExportSheet({ server: loadingServer });
    expect(within(first.dialog).getByRole("status")).toHaveTextContent(
      EXPORT_SHEET_BOOKS_LOADING,
    );
    await act(async () => {
      booksGate.resolve();
    });
    await waitForForm(first.dialog);
    first.unmount();

    const chapterLoadingServer = new ExportServer();
    const structureGate = deferred<void>();
    chapterLoadingServer.base.structureGates.set(BOOK_ID, structureGate);
    const second = await openExportSheet({ server: chapterLoadingServer });
    expect(
      await within(second.dialog).findByText(EXPORT_SHEET_CHAPTERS_LOADING),
    ).toBeInTheDocument();
    await act(async () => {
      structureGate.resolve();
    });
    await waitForForm(second.dialog);
    second.unmount();
  });

  it("показывает «Не найдено.» для удалённого/чужого листа без повтора", async () => {
    const server = new ExportServer();
    await openExportSheet({
      server,
      overlayId: exportSheetOverlayId(MISSING_ID),
    });

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(SHEET_OVERLAY_NOT_FOUND);
    expect(alert).toHaveTextContent(SHEET_OVERLAY_NOT_FOUND_MESSAGE);
    expect(
      within(alert).queryByRole("button", { name: "Повторить" }),
    ).toBeNull();
  });

  it("показывает ошибку загрузки книг с повтором", async () => {
    const server = new ExportServer();
    server.base.booksError = apiError(
      503,
      "unavailable",
      "Сервис временно недоступен.",
    );
    const { dialog } = await openExportSheet({ server });

    const alert = await within(dialog).findByRole("alert");
    expect(alert).toHaveTextContent("Сервис временно недоступен.");
    server.base.booksError = null;
    fireEvent.click(within(alert).getByRole("button", { name: "Повторить" }));
    expect(
      await within(dialog).findByRole("button", { name: EXPORT_SHEET_SUBMIT_LABEL }),
    ).toBeEnabled();
  });
});

describe("ExportSheet: предпросмотр имени и query-предвыбор", () => {
  it("совпадает с фактическим именем квитанции для книги, главы и листа (транслит, дата UTC, фолбэки)", async () => {
    const server = new ExportServer({
      books: [
        testBook(BOOK_ID, "Моя книга: черновик", true),
        testBook(OTHER_BOOK_ID, "   ", false),
      ],
      chapters: new Map([
        [
          BOOK_ID,
          [
            // Пробельное название главы даёт серверный фолбэк `chapter`.
            testChapter(CHAPTER_1_ID, "   ", 0, "Текст."),
            testChapter(CHAPTER_2_ID, "Поединок", 1, "Текст."),
          ],
        ],
        [OTHER_BOOK_ID, [testChapter(OTHER_CHAPTER_ID, "", 0, "Текст.")]],
      ]),
    });
    const onToast = vi.fn();
    renderExportSheet({
      server,
      overlayId: exportBookOverlayId(BOOK_ID),
      onToast,
    });
    fireEvent.click(screen.getByRole("button", { name: "Открыть экспорт" }));
    const dialog = await screen.findByRole("dialog", {
      name: EXPORT_OVERLAY_TITLE,
    });
    await waitForForm(dialog);

    const bookName = serverFileName("Моя книга: черновик", "book", "markdown");
    expect(bookName).toBe(`moya-kniga-chernovik-${FIXED_DATE}.md`);
    expect(previewText()).toBe(`Будет отправлен: ${bookName}`);
    fireEvent.click(
      within(dialog).getByRole("button", { name: EXPORT_SHEET_SUBMIT_LABEL }),
    );
    await waitFor(() => {
      expect(onToast).toHaveBeenCalledWith(exportSentToastText(bookName));
    });
    expect(server.sentFiles).toEqual([bookName]);

    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: EXPORT_OVERLAY_TITLE }),
      ).toBeNull();
    });
    fireEvent.click(screen.getByRole("button", { name: "Открыть экспорт" }));
    const chapterDialog = await screen.findByRole("dialog", {
      name: EXPORT_OVERLAY_TITLE,
    });
    await waitForForm(chapterDialog);
    fireEvent.click(
      tab(scopeTabs(), EXPORT_SHEET_SCOPE_CHAPTER),
    );
    fireEvent.click(tab(formatTabs(), "DOCX"));
    // Пробельное название главы даёт серверный фолбэк `chapter`.
    expect(previewText()).toBe(
      `Будет отправлен: chapter-${FIXED_DATE}.docx`,
    );
    fireEvent.click(
      within(chapterDialog).getByRole("button", {
        name: EXPORT_SHEET_SUBMIT_LABEL,
      }),
    );
    await waitFor(() => {
      expect(onToast).toHaveBeenCalledWith(
        exportSentToastText(`chapter-${FIXED_DATE}.docx`),
      );
    });
    expect(server.sentFiles).toEqual([bookName, `chapter-${FIXED_DATE}.docx`]);
  });

  it("обновляет имя файла при смене книги, главы, листа и формата", async () => {
    const server = new ExportServer();
    server.addSheet();
    const rendered = renderDirectSheet(
      server,
      <ExportSheet bookId={BOOK_ID} onToast={() => undefined} />,
    );
    await waitFor(() => {
      expect(previewText()).toBe(
        `Будет отправлен: ${serverFileName(BOOK_TITLE, "book", "markdown")}`,
      );
    });

    rendered.rerender(
      <TelegramProvider context={fakeTelegramWithBack(TEST_INIT_DATA)}>
        <ApiClientProvider
          client={
            new ApiClient({
              getInitData: () => TEST_INIT_DATA,
              fetchImpl: server.fetch as typeof fetch,
            })
          }
        >
          <QueryClientProvider client={createAppQueryClient()}>
            <MemoryRouter initialEntries={[DESK_PATH]}>
              <DeskOverlayStack>
                <ExportSheet
                  bookId={OTHER_BOOK_ID}
                  chapterId={OTHER_CHAPTER_ID}
                  onToast={() => undefined}
                />
              </DeskOverlayStack>
            </MemoryRouter>
          </QueryClientProvider>
        </ApiClientProvider>
      </TelegramProvider>,
    );
    await waitFor(() => {
      expect(previewText()).toBe(
        `Будет отправлен: ${serverFileName("Пролог", "chapter", "markdown")}`,
      );
    });

    fireEvent.click(tab(formatTabs(), "DOCX"));
    expect(previewText()).toBe(
      `Будет отправлен: ${serverFileName("Пролог", "chapter", "docx")}`,
    );

    // Смена цели на лист в новой шторке: сегмент скрыт, имя листа с фолбэком.
    rendered.unmount();
    renderDirectSheet(
      server,
      <ExportSheet sheetId={SHEET_ID} onToast={() => undefined} />,
    );
    await waitFor(() => {
      expect(previewText()).toBe(
        `Будет отправлен: ${serverFileName(SHEET_TITLE, "sheet", "markdown")}`,
      );
    });
    expect(
      screen.queryByRole("tablist", { name: EXPORT_SHEET_SCOPE_LABEL }),
    ).toBeNull();
  });

  it("применяет предвыбор bookId/chapterId из query и не активирует книгу", async () => {
    const server = new ExportServer();
    renderDeskWithServer(
      server,
      `${DESK_PATH}?bookId=${OTHER_BOOK_ID}&chapterId=${OTHER_CHAPTER_ID}`,
    );

    const dialog = await screen.findByRole("dialog", {
      name: EXPORT_OVERLAY_TITLE,
    });
    await waitFor(() => {
      expect(previewText()).toBe(
        `Будет отправлен: ${serverFileName("Пролог", "chapter", "markdown")}`,
      );
    });
    expect(isSelected(tab(scopeTabs(), EXPORT_SHEET_SCOPE_CHAPTER))).toBe(true);
    // Структура запрошена для книги из ссылки, а не для активной «Повести».
    expect(
      server.base.calls.some(
        (call) => call.path === `/api/books/${OTHER_BOOK_ID}/chapters`,
      ),
    ).toBe(true);
    expect(
      server.base.calls.some((call) =>
        /\/activate$/u.test(call.path),
      ),
    ).toBe(false);
    fireEvent.click(
      within(dialog).getByRole("button", { name: EXPORT_SHEET_SUBMIT_LABEL }),
    );
    await waitFor(() => {
      expect(server.exportBodies[0]).toEqual({
        scope: "chapter",
        targetId: OTHER_CHAPTER_ID,
        format: "markdown",
      });
    });
  });

  it("применяет предвыбор sheetId из query и открывает шторку листа", async () => {
    const server = new ExportServer();
    server.addSheet();
    renderDeskWithServer(server, `${DESK_PATH}?sheetId=${SHEET_ID}`);

    const dialog = await screen.findByRole("dialog", {
      name: EXPORT_OVERLAY_TITLE,
    });
    await waitFor(() => {
      expect(previewText()).toBe(
        `Будет отправлен: ${serverFileName(SHEET_TITLE, "sheet", "markdown")}`,
      );
    });
    expect(
      within(dialog).queryByText(EXPORT_SHEET_SCOPE_LABEL),
    ).toBeNull();
    fireEvent.click(
      within(dialog).getByRole("button", { name: EXPORT_SHEET_SUBMIT_LABEL }),
    );
    await waitFor(() => {
      expect(server.exportBodies[0]).toEqual({
        scope: "sheet",
        targetId: SHEET_ID,
        format: "markdown",
      });
    });
  });

  it("недоступная книга/глава из query показывает русскую ошибку и сохраняет выбор", async () => {
    const server = new ExportServer();
    renderDeskWithServer(
      server,
      `${DESK_PATH}?bookId=${MISSING_ID}&chapterId=${CHAPTER_1_ID}`,
    );

    const dialog = await screen.findByRole("dialog", {
      name: EXPORT_OVERLAY_TITLE,
    });
    const alert = await within(dialog).findByRole("alert");
    expect(alert).toHaveTextContent(EXPORT_SHEET_PRESELECT_MESSAGE);
    await waitFor(() => {
      expect(previewText()).toBe(
        `Будет отправлен: ${serverFileName(BOOK_TITLE, "book", "markdown")}`,
      );
    });
    // Чужой id не уходит даже в запрос структуры.
    expect(
      server.base.calls.some((call) => call.url.includes(MISSING_ID)),
    ).toBe(false);

    fireEvent.click(tab(formatTabs(), "DOCX"));
    expect(previewText()).toBe(
      `Будет отправлен: ${serverFileName(BOOK_TITLE, "book", "docx")}`,
    );
    expect(within(dialog).getByRole("alert")).toHaveTextContent(
      EXPORT_SHEET_PRESELECT_MESSAGE,
    );
  });

  it("недоступная глава в доступной книге из query сохраняет книгу и выбор формата", async () => {
    const server = new ExportServer();
    renderDeskWithServer(
      server,
      `${DESK_PATH}?bookId=${BOOK_ID}&chapterId=${MISSING_ID}`,
    );

    const dialog = await screen.findByRole("dialog", {
      name: EXPORT_OVERLAY_TITLE,
    });
    const alert = await within(dialog).findByRole("alert");
    expect(alert).toHaveTextContent(EXPORT_SHEET_PRESELECT_MESSAGE);
    await waitFor(() => {
      expect(previewText()).toBe(
        `Будет отправлен: ${serverFileName(BOOK_TITLE, "book", "markdown")}`,
      );
    });
    expect(isSelected(tab(scopeTabs(), EXPORT_SHEET_SCOPE_BOOK))).toBe(true);
    fireEvent.click(tab(formatTabs(), "DOCX"));
    expect(previewText()).toBe(
      `Будет отправлен: ${serverFileName(BOOK_TITLE, "book", "docx")}`,
    );
  });

  it("разбирает id оверлеев и query-предвыбор без невалидных id", () => {
    expect(parseExportOverlayTarget(exportBookOverlayId(BOOK_ID))).toEqual({
      kind: "book",
      bookId: BOOK_ID,
    });
    expect(
      parseExportOverlayTarget(exportChapterOverlayId(BOOK_ID, CHAPTER_1_ID)),
    ).toEqual({ kind: "chapter", bookId: BOOK_ID, chapterId: CHAPTER_1_ID });
    expect(parseExportOverlayTarget(exportSheetOverlayId(SHEET_ID))).toEqual({
      kind: "sheet",
      sheetId: SHEET_ID,
    });
    expect(parseExportOverlayTarget(EXPORT_QUERY_OVERLAY_ID)).toEqual({
      kind: "query",
    });
    expect(parseExportOverlayTarget("export:book:")).toBeNull();
    expect(parseExportOverlayTarget("export:sheet:")).toBeNull();
    expect(parseExportOverlayTarget("export:book:x:chapter:")).toBeNull();
    expect(parseExportOverlayTarget("other")).toBeNull();

    expect(
      readExportPreselect(
        `?bookId=${BOOK_ID}&chapterId=${MISSING_ID}&sheetId=bad`,
      ),
    ).toEqual({ bookId: BOOK_ID, chapterId: MISSING_ID, sheetId: null });
    expect(readExportPreselect("?bookId=not-uuid")).toEqual({
      bookId: null,
      chapterId: null,
      sheetId: null,
    });
  });
});

describe("ExportSheet: отправка, тост, блокировка и идемпотентность", () => {
  it("отправляет книгу в Markdown с целью scope/targetId/format и Idempotency-Key, показывает тост и закрывает шторку", async () => {
    const server = new ExportServer();
    const onToast = vi.fn();
    const { dialog } = await openExportSheet({ server, onToast });
    await waitForForm(dialog);

    fireEvent.click(
      within(dialog).getByRole("button", { name: EXPORT_SHEET_SUBMIT_LABEL }),
    );

    const filename = serverFileName(BOOK_TITLE, "book", "markdown");
    await waitFor(() => {
      expect(onToast).toHaveBeenCalledWith(exportSentToastText(filename));
    });
    expect(onToast).toHaveBeenCalledWith(
      `Отправлено в чат: povest-${FIXED_DATE}.md`,
    );
    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: EXPORT_OVERLAY_TITLE }),
      ).toBeNull();
    });
    expect(screen.getByTestId("stack-state").textContent).toBe("");
    expect(server.exportBodies).toEqual([
      { scope: "book", targetId: BOOK_ID, format: "markdown" },
    ]);
    expect(server.exportKeys[0]).toMatch(UUID_PATTERN);
    const call = server.calls[0];
    expect(call?.headers.get(IDEMPOTENCY_HEADER)).toBe(server.exportKeys[0]);
    expect(call?.headers.get(INIT_DATA_HEADER)).toBe(TEST_INIT_DATA);
    expect(server.sentFiles).toEqual([filename]);
  });

  it("отправляет выбранную главу в DOCX и лист в выбранном формате", async () => {
    const server = new ExportServer();
    server.addSheet();
    const onToast = vi.fn();
    renderExportSheet({
      server,
      overlayId: exportChapterOverlayId(BOOK_ID, CHAPTER_2_ID),
      onToast,
    });
    fireEvent.click(screen.getByRole("button", { name: "Открыть экспорт" }));
    const chapterDialog = await screen.findByRole("dialog", {
      name: EXPORT_OVERLAY_TITLE,
    });
    await waitForForm(chapterDialog);
    fireEvent.click(tab(formatTabs(), "DOCX"));
    fireEvent.click(
      screen.getByRole("button", { name: EXPORT_SHEET_SUBMIT_LABEL }),
    );
    await waitFor(() => {
      expect(onToast).toHaveBeenCalledWith(
        exportSentToastText(serverFileName(CHAPTER_2_TITLE, "chapter", "docx")),
      );
    });
    expect(server.exportBodies[0]).toEqual({
      scope: "chapter",
      targetId: CHAPTER_2_ID,
      format: "docx",
    });
    expect(server.sentFiles).toEqual([
      serverFileName(CHAPTER_2_TITLE, "chapter", "docx"),
    ]);
  });

  it("отправляет лист со scope sheet и тостом с именем листа", async () => {
    const server = new ExportServer();
    server.addSheet();
    const onToast = vi.fn();
    renderExportSheet({
      server,
      overlayId: exportSheetOverlayId(SHEET_ID),
      onToast,
    });
    fireEvent.click(screen.getByRole("button", { name: "Открыть экспорт" }));
    const dialog = await screen.findByRole("dialog", {
      name: EXPORT_OVERLAY_TITLE,
    });
    await waitFor(() => {
      expect(previewText()).toBe(
        `Будет отправлен: ${serverFileName(SHEET_TITLE, "sheet", "markdown")}`,
      );
    });
    fireEvent.click(tab(formatTabs(), "DOCX"));
    fireEvent.click(
      within(dialog).getByRole("button", { name: EXPORT_SHEET_SUBMIT_LABEL }),
    );
    await waitFor(() => {
      expect(onToast).toHaveBeenCalledWith(
        exportSentToastText(serverFileName(SHEET_TITLE, "sheet", "docx")),
      );
    });
    expect(server.exportBodies).toEqual([
      { scope: "sheet", targetId: SHEET_ID, format: "docx" },
    ]);
    expect(server.sentFiles).toEqual([
      serverFileName(SHEET_TITLE, "sheet", "docx"),
    ]);
  });

  it("блокирует кнопку и переключатели на время запроса, двойной клик не создаёт второй запрос", async () => {
    const server = new ExportServer();
    const gate = deferred<void>();
    server.exportGate = gate;
    const onToast = vi.fn();
    const { dialog } = await openExportSheet({ server, onToast });
    await waitForForm(dialog);

    const send = within(dialog).getByRole("button", {
      name: EXPORT_SHEET_SUBMIT_LABEL,
    });
    fireEvent.click(send);
    fireEvent.click(send);

    await waitFor(() => {
      expect(send).toBeDisabled();
    });
    expect(send).toHaveAttribute("aria-busy", "true");
    expect(tab(formatTabs(), "DOCX")).toBeDisabled();
    expect(tab(scopeTabs(), EXPORT_SHEET_SCOPE_CHAPTER)).toBeDisabled();
    expect(server.exportBodies).toHaveLength(1);

    await act(async () => {
      gate.resolve();
    });
    await waitFor(() => {
      expect(onToast).toHaveBeenCalledWith(
        exportSentToastText(serverFileName(BOOK_TITLE, "book", "markdown")),
      );
    });
    expect(server.sentFiles).toEqual([
      serverFileName(BOOK_TITLE, "book", "markdown"),
    ]);
  });

  it("повтор после ошибки идёт с тем же ключом и не дублирует файл", async () => {
    const server = new ExportServer();
    server.failExportWith = apiError(
      502,
      "export_failed",
      "Не удалось отправить файл в чат. Попробуйте ещё раз.",
    );
    const onToast = vi.fn();
    const { dialog } = await openExportSheet({ server, onToast });
    await waitForForm(dialog);

    fireEvent.click(
      within(dialog).getByRole("button", { name: EXPORT_SHEET_SUBMIT_LABEL }),
    );
    const alert = await within(dialog).findByRole("alert");
    expect(alert).toHaveTextContent(EXPORT_SHEET_FAILED_TITLE);
    expect(alert).toHaveTextContent(
      "Не удалось отправить файл в чат. Попробуйте ещё раз.",
    );
    expect(onToast).not.toHaveBeenCalled();
    // Выбор сохраняется после ошибки.
    expect(previewText()).toBe(
      `Будет отправлен: ${serverFileName(BOOK_TITLE, "book", "markdown")}`,
    );

    fireEvent.click(within(alert).getByRole("button", { name: "Повторить" }));
    await waitFor(() => {
      expect(onToast).toHaveBeenCalledWith(
        exportSentToastText(serverFileName(BOOK_TITLE, "book", "markdown")),
      );
    });
    expect(server.exportBodies).toHaveLength(2);
    expect(server.exportKeys).toHaveLength(2);
    expect(server.exportKeys[1]).toBe(server.exportKeys[0]);
    expect(server.sentFiles).toEqual([
      serverFileName(BOOK_TITLE, "book", "markdown"),
    ]);
  });

  it("новая попытка после смены формата или цели получает новый ключ и не показывает старую ошибку", async () => {
    const server = new ExportServer();
    server.failExportWith = apiError(
      503,
      "unavailable",
      "Сервис временно недоступен.",
    );
    const onToast = vi.fn();
    const { dialog } = await openExportSheet({ server, onToast });
    await waitForForm(dialog);

    fireEvent.click(
      within(dialog).getByRole("button", { name: EXPORT_SHEET_SUBMIT_LABEL }),
    );
    await within(dialog).findByRole("alert");

    fireEvent.click(tab(formatTabs(), "DOCX"));
    expect(within(dialog).queryByRole("alert")).toBeNull();
    expect(previewText()).toBe(
      `Будет отправлен: ${serverFileName(BOOK_TITLE, "book", "docx")}`,
    );
    fireEvent.click(
      within(dialog).getByRole("button", { name: EXPORT_SHEET_SUBMIT_LABEL }),
    );
    await waitFor(() => {
      expect(onToast).toHaveBeenCalledWith(
        exportSentToastText(serverFileName(BOOK_TITLE, "book", "docx")),
      );
    });
    expect(server.exportBodies).toEqual([
      { scope: "book", targetId: BOOK_ID, format: "markdown" },
      { scope: "book", targetId: BOOK_ID, format: "docx" },
    ]);
    expect(server.exportKeys[1]).not.toBe(server.exportKeys[0]);
    expect(server.sentFiles).toEqual([
      serverFileName(BOOK_TITLE, "book", "docx"),
    ]);
  });

  it("ошибки 400, 409, 502, 503 и сети показывают русский текст с повтором и не теряют выбор", async () => {
    const scenarios: ReadonlyArray<{
      readonly failure: Response | Error;
      readonly expected: string;
    }> = [
      {
        failure: apiError(
          400,
          "validation_error",
          "Некорректный запрос экспорта.",
        ),
        expected: "Некорректный запрос экспорта.",
      },
      {
        failure: apiError(
          409,
          "busy",
          "Экспорт уже выполняется. Попробуйте ещё раз.",
        ),
        expected: "Экспорт уже выполняется. Попробуйте ещё раз.",
      },
      {
        failure: apiError(
          502,
          "export_failed",
          "Не удалось отправить файл в чат. Попробуйте ещё раз.",
        ),
        expected: "Не удалось отправить файл в чат. Попробуйте ещё раз.",
      },
      {
        failure: apiError(503, "unavailable", "Сервис временно недоступен."),
        expected: "Сервис временно недоступен.",
      },
      {
        failure: new TypeError("Failed to fetch"),
        expected: "Нет соединения с сервером. Проверьте сеть.",
      },
    ];

    for (const scenario of scenarios) {
      const server = new ExportServer();
      server.failExportWith = scenario.failure;
      const onToast = vi.fn();
      const rendered = renderExportSheet({ server, onToast });
      fireEvent.click(screen.getByRole("button", { name: "Открыть экспорт" }));
      const dialog = await screen.findByRole("dialog", {
        name: EXPORT_OVERLAY_TITLE,
      });
      await waitForForm(dialog);
      fireEvent.click(tab(formatTabs(), "DOCX"));
      fireEvent.click(
        within(dialog).getByRole("button", { name: EXPORT_SHEET_SUBMIT_LABEL }),
      );

      const alert = await within(dialog).findByRole("alert");
      expect(alert).toHaveTextContent(EXPORT_SHEET_FAILED_TITLE);
      expect(alert).toHaveTextContent(scenario.expected);
      expect(
        within(alert).getByRole("button", { name: "Повторить" }),
      ).toBeInTheDocument();
      expect(isSelected(tab(formatTabs(), "DOCX"))).toBe(true);
      expect(previewText()).toBe(
        `Будет отправлен: ${serverFileName(BOOK_TITLE, "book", "docx")}`,
      );
      expect(onToast).not.toHaveBeenCalled();
      expect(server.sentFiles).toEqual([]);
      rendered.unmount();
    }
  });

  it("404 показывает «Не найдено.» без повтора и не сбрасывает выбор", async () => {
    const server = new ExportServer();
    const onToast = vi.fn();
    renderExportSheet({
      server,
      overlayId: exportChapterOverlayId(BOOK_ID, CHAPTER_2_ID),
      onToast,
    });
    fireEvent.click(screen.getByRole("button", { name: "Открыть экспорт" }));
    const dialog = await screen.findByRole("dialog", {
      name: EXPORT_OVERLAY_TITLE,
    });
    await waitFor(() => {
      expect(previewText()).toBe(
        `Будет отправлен: ${serverFileName(CHAPTER_2_TITLE, "chapter", "markdown")}`,
      );
    });
    server.removeChapter(CHAPTER_2_ID);
    fireEvent.click(
      within(dialog).getByRole("button", { name: EXPORT_SHEET_SUBMIT_LABEL }),
    );
    const alert = await within(dialog).findByRole("alert");
    expect(alert).toHaveTextContent(EXPORT_SHEET_NOT_FOUND_TITLE);
    expect(alert).toHaveTextContent(EXPORT_SHEET_NOT_FOUND_MESSAGE);
    expect(
      within(alert).queryByRole("button", { name: "Повторить" }),
    ).toBeNull();
    expect(isSelected(tab(scopeTabs(), EXPORT_SHEET_SCOPE_CHAPTER))).toBe(true);
    expect(previewText()).toBe(
      `Будет отправлен: ${serverFileName(CHAPTER_2_TITLE, "chapter", "markdown")}`,
    );
    expect(onToast).not.toHaveBeenCalled();
    expect(server.sentFiles).toEqual([]);
  });

  it("404 листа показывает русское «Не найдено.» без повтора", async () => {
    const server = new ExportServer();
    server.addSheet();
    const onToast = vi.fn();
    renderExportSheet({
      server,
      overlayId: exportSheetOverlayId(SHEET_ID),
      onToast,
    });
    fireEvent.click(screen.getByRole("button", { name: "Открыть экспорт" }));
    const dialog = await screen.findByRole("dialog", {
      name: EXPORT_OVERLAY_TITLE,
    });
    await waitFor(() => {
      expect(previewText()).toBe(
        `Будет отправлен: ${serverFileName(SHEET_TITLE, "sheet", "markdown")}`,
      );
    });
    server.base.items = server.base.items.filter(
      (item) => item.id !== SHEET_ID,
    );
    fireEvent.click(
      within(dialog).getByRole("button", { name: EXPORT_SHEET_SUBMIT_LABEL }),
    );
    const alert = await within(dialog).findByRole("alert");
    expect(alert).toHaveTextContent(EXPORT_SHEET_NOT_FOUND_TITLE);
    expect(alert).toHaveTextContent(EXPORT_SHEET_SHEET_NOT_FOUND_MESSAGE);
    expect(
      within(alert).queryByRole("button", { name: "Повторить" }),
    ).toBeNull();
  });

  it("пустая книга показывает квитанцию empty-book без файла и тоста", async () => {
    const server = new ExportServer({
      books: [testBook(EMPTY_BOOK_ID, "Пустая повесть", true)],
      chapters: new Map([[EMPTY_BOOK_ID, []]]),
    });
    const onToast = vi.fn();
    const { dialog } = await openExportSheet({
      server,
      overlayId: exportBookOverlayId(EMPTY_BOOK_ID),
      onToast,
    });
    await waitForForm(dialog);
    fireEvent.click(
      within(dialog).getByRole("button", { name: EXPORT_SHEET_SUBMIT_LABEL }),
    );

    const receipt = await within(dialog).findByRole("status");
    expect(receipt).toHaveTextContent(EXPORT_SHEET_EMPTY_TITLE);
    expect(receipt).toHaveTextContent(
      "В книге «Пустая повесть» пока нет глав — экспортировать нечего. Добавьте главу и повторите экспорт.",
    );
    expect(onToast).not.toHaveBeenCalled();
    expect(server.sentFiles).toEqual([]);
    expect(
      screen.getByRole("dialog", { name: EXPORT_OVERLAY_TITLE }),
    ).toBeInTheDocument();
    expect(server.exportBodies).toEqual([
      { scope: "book", targetId: EMPTY_BOOK_ID, format: "markdown" },
    ]);
  });
});

describe("ExportSheet: доступ, фокус, Escape и вёрстка", () => {
  it("доступна из листа: «Отправить в чат» открывает шторку, успех показывает тост и закрывает только её", async () => {
    const server = new ExportServer();
    server.addSheet();
    renderDeskWithServer(server, DESK_PATH);

    fireEvent.click(screen.getByRole("button", { name: /^Листы/u }));
    const open = await screen.findByRole("button", {
      name: `Открыть лист «${SHEET_TITLE}»`,
    });
    fireEvent.click(open);
    const sheetDialog = await screen.findByRole("dialog", {
      name: SHEET_TITLE,
    });
    const share = await within(sheetDialog).findByRole("button", {
      name: SHEET_OVERLAY_SHARE_LABEL,
    });
    share.focus();
    fireEvent.click(share);

    const exportDialog = await screen.findByRole("dialog", {
      name: EXPORT_OVERLAY_TITLE,
    });
    expect(
      within(exportDialog).queryByText(EXPORT_SHEET_SCOPE_LABEL),
    ).toBeNull();
    await waitFor(() => {
      expect(previewText()).toBe(
        `Будет отправлен: ${serverFileName(SHEET_TITLE, "sheet", "markdown")}`,
      );
    });
    fireEvent.click(
      within(exportDialog).getByRole("button", {
        name: EXPORT_SHEET_SUBMIT_LABEL,
      }),
    );

    const toastText = exportSentToastText(
      serverFileName(SHEET_TITLE, "sheet", "markdown"),
    );
    expect(await screen.findByText(toastText)).toBeInTheDocument();
    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: EXPORT_OVERLAY_TITLE }),
      ).toBeNull();
    });
    const remainingSheet = screen.getByRole("dialog", { name: SHEET_TITLE });
    expect(remainingSheet).toBeInTheDocument();
    // Фокус возвращается внутрь оставшейся шторки листа (триггер «Отправить в
    // чат» пересоздан вместе с нижним слоем стека).
    expect(remainingSheet.contains(document.activeElement)).toBe(true);
    expect(server.exportBodies).toEqual([
      { scope: "sheet", targetId: SHEET_ID, format: "markdown" },
    ]);
  });

  it("работает из главы: оверлей главы открывает экспорт с текущей книгой и главой", async () => {
    const server = new ExportServer();
    server.addSheet();
    const { ChapterOverlay } = await import("./ChapterOverlay");
    const queryClient = createAppQueryClient();
    const client = new ApiClient({
      getInitData: () => TEST_INIT_DATA,
      fetchImpl: withTestSession(server.fetch as typeof fetch),
    });
    const telegram = fakeTelegramWithBack(TEST_INIT_DATA);
    render(
      <TelegramProvider context={telegram}>
        <ApiClientProvider client={client}>
          <QueryClientProvider client={queryClient}>
            <MemoryRouter initialEntries={[DESK_PATH]}>
              <DeskOverlayStack
                renderOverlay={(entry) => {
                  if (entry.id.startsWith("export:")) {
                    return <ExportSheet overlayId={entry.id} />;
                  }
                  if (entry.id.startsWith("chapter:")) {
                    return (
                      <ChapterOverlay
                        chapterId={CHAPTER_1_ID}
                        overlayId={entry.id}
                      />
                    );
                  }
                  return null;
                }}
              >
                <ChapterTrigger />
              </DeskOverlayStack>
            </MemoryRouter>
          </QueryClientProvider>
        </ApiClientProvider>
      </TelegramProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Открыть главу" }));
    const chapterDialog = await screen.findByRole("dialog", {
      name: CHAPTER_1_TITLE,
    });
    const share = await within(chapterDialog).findByRole("button", {
      name: "Отправить в чат",
    });
    await waitFor(() => {
      expect(share).toBeEnabled();
    });
    fireEvent.click(share);
    const exportDialog = await screen.findByRole("dialog", {
      name: EXPORT_OVERLAY_TITLE,
    });
    await waitFor(() => {
      expect(previewText()).toBe(
        `Будет отправлен: ${serverFileName(CHAPTER_1_TITLE, "chapter", "markdown")}`,
      );
    });
    expect(isSelected(tab(scopeTabs(), EXPORT_SHEET_SCOPE_CHAPTER))).toBe(true);
    expect(exportDialog).toBeInTheDocument();
  });

  it("удерживает фокус, закрывается Escape и фоном и возвращает фокус на триггер", async () => {
    const { dialog, trigger } = await openExportSheet();
    expect(dialog.contains(document.activeElement)).toBe(true);

    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: EXPORT_OVERLAY_TITLE }),
      ).toBeNull();
    });
    expect(document.activeElement).toBe(trigger);

    fireEvent.click(trigger);
    const second = await screen.findByRole("dialog", {
      name: EXPORT_OVERLAY_TITLE,
    });
    expect(second.contains(document.activeElement)).toBe(true);
    const backdrop = document.querySelector<HTMLElement>(
      '[data-overlay-backdrop="true"]',
    );
    if (backdrop === null) {
      throw new Error("Нет подложки оверлея");
    }
    fireEvent.click(backdrop);
    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: EXPORT_OVERLAY_TITLE }),
      ).toBeNull();
    });
    expect(document.activeElement).toBe(trigger);
  });

  it("использует токены «Рукописи», зоны ≥44 px и переносит длинные имена без горизонтальной прокрутки", async () => {
    const longTitle =
      "Очень длинное название книги для проверки переноса строк на узком экране 320–430 px без горизонтальной прокрутки";
    const server = new ExportServer({
      books: [testBook(BOOK_ID, longTitle, true)],
      chapters: new Map([
        [
          BOOK_ID,
          [testChapter(CHAPTER_1_ID, "Начало", 0, "Текст.")],
        ],
      ]),
    });
    const { dialog } = await openExportSheet({ server });
    await waitForForm(dialog);

    const preview = within(dialog).getByText(/^Будет отправлен: /u);
    expect(preview).toHaveClass("export-sheet__preview");
    const longFileName = serverFileName(longTitle, "book", "markdown");
    expect(preview.textContent).toBe(
      exportSheetPreviewText(longFileName),
    );
    // Слаг ограничен 60 символами, поэтому длинное имя не ломает ширину.
    expect(longFileName).toBe(
      "ochen-dlinnoe-nazvanie-knigi-dlya-proverki-perenosa-strok-na-2026-02-14.md",
    );

    const sheet = cssRule(".export-sheet");
    expect(sheet).toMatch(/min-width:\s*0/u);
    expect(sheet).toMatch(/display:\s*flex/u);
    expect(cssRule(".export-sheet__label")).toMatch(
      /overflow-wrap:\s*anywhere/u,
    );
    expect(cssRule(".export-sheet__preview")).toMatch(
      /overflow-wrap:\s*anywhere/u,
    );
    expect(cssRule(".export-sheet__preview")).toMatch(
      /color:\s*var\(--muted\)/u,
    );
    expect(cssRule(".export-sheet__send")).toMatch(/width:\s*100%/u);
    expect(cssRule(".export-sheet__send")).toMatch(/min-width:\s*0/u);
    expect(cssRule(".export-sheet__send")).toMatch(
      /min-height:\s*var\(--tap-button-max\)/u,
    );
    expect(cssRule(".desk-button--sheet")).toMatch(
      /min-height:\s*var\(--tap-button-max\)/u,
    );
    expect(cssRule(".tabs__tab")).toMatch(/min-height:\s*var\(--tap-min\)/u);
    expect(cssRule(".export-sheet__preselect")).toMatch(
      /overflow-wrap:\s*anywhere/u,
    );
    expect(cssRule(".export-sheet__receipt-text")).toMatch(
      /overflow-wrap:\s*anywhere/u,
    );
    // Цвета и типографика — только из токенов, без магических значений.
    expect(cssRule(".export-sheet__preselect")).toMatch(
      /color:\s*var\(--danger\)/u,
    );
    expect(cssRule(".export-sheet__receipt")).toMatch(
      /background-color:\s*var\(--surface-2\)/u,
    );
  });

  it("не использует innerHTML/dangerouslySetInnerHTML", () => {
    expect(SOURCE).not.toMatch(/innerHTML|dangerouslySetInnerHTML/u);
  });
});

function ChapterTrigger(): ReactNode {
  const overlays = useDeskOverlays();
  return (
    <main>
      <button
        type="button"
        onClick={(event) => {
          overlays.open(`chapter:${CHAPTER_1_ID}`, {
            title: CHAPTER_1_TITLE,
            closeKind: "back",
            returnFocus: event.currentTarget,
          });
        }}
      >
        Открыть главу
      </button>
    </main>
  );
}

/**
 * e2e TMA «Стол»: прикрепление/отмена, возврат главы листом, перенос главы в
 * книгу и экспорт главы/листа на настоящем HTTP API (specs/011-sofia-desk,
 * T-007, T-008, T-006, T-009, T-026, T-027, T-034).
 */
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  ChapterStructure,
  DictationTextDetailResponse,
  NoteResponse,
} from "@contracts";
import { DOCX_MIME_TYPE } from "../../../src/adapters/export/docx.js";
import { MARKDOWN_MIME_TYPE } from "../../../src/adapters/export/markdown.js";
import { PATHS } from "../paths";
import { EXPORT_SHEET_SUBMIT_LABEL } from "../desk/ExportSheet";
import {
  chapterText,
  createBookViaApi,
  createChapterViaApi,
  createObservedClient,
  expectCleanLogs,
  idempotencyHeaders,
  listDictationTexts,
} from "./e2e-helpers";
import {
  ALICE_FIRST_NAME,
  ALICE_TELEGRAM_ID,
  ALICE_USERNAME,
  openTma,
  useTmaFixture,
} from "./e2e-harness";

const fixture = useTmaFixture();
const EXPORTED_AT = new Date("2026-02-14T23:30:00.000Z");

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function mockRect(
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

function dragChapterTo(
  source: HTMLElement,
  target: HTMLElement,
  rect: { left: number; top: number; width: number; height: number },
): void {
  mockRect(source, { left: 10, top: 500, width: 300, height: 44 });
  fireEvent.pointerDown(source, {
    button: 0,
    isPrimary: true,
    pointerId: 1,
    clientX: 30,
    clientY: 520,
  });
  fireEvent.pointerMove(window, { pointerId: 1, clientX: 60, clientY: 520 });
  expect(document.querySelector("[data-desk-drag-layer]")).not.toBeNull();
  mockRect(target, rect);
  const x = rect.left + rect.width / 2;
  const y = rect.top + rect.height / 2;
  fireEvent.pointerMove(window, { pointerId: 1, clientX: x, clientY: y });
  fireEvent.pointerUp(window, { pointerId: 1, clientX: x, clientY: y });
  expect(document.querySelector("[data-desk-drag-layer]")).toBeNull();
}

function dragToSend(source: HTMLElement): void {
  mockRect(source, { left: 10, top: 500, width: 300, height: 44 });
  fireEvent.pointerDown(source, {
    button: 0,
    isPrimary: true,
    pointerId: 1,
    clientX: 30,
    clientY: 520,
  });
  fireEvent.pointerMove(window, { pointerId: 1, clientX: 60, clientY: 520 });
  const send = document.querySelector<HTMLElement>(
    '[data-desk-drag-layer] [data-drop="send"]',
  );
  if (send === null) {
    throw new Error("e2e: нет зоны «В чат»");
  }
  mockRect(send, { left: 300, top: 40, width: 78, height: 78 });
  fireEvent.pointerMove(window, { pointerId: 1, clientX: 330, clientY: 60 });
  fireEvent.pointerUp(window, { pointerId: 1, clientX: 330, clientY: 60 });
  expect(document.querySelector("[data-desk-drag-layer]")).toBeNull();
}

function dragHandleToLayerZone(
  source: HTMLElement,
  zone: "trash" | "send",
  rect: { left: number; top: number; width: number; height: number },
): void {
  mockRect(source, { left: 10, top: 500, width: 44, height: 44 });
  fireEvent.pointerDown(source, {
    button: 0,
    isPrimary: true,
    pointerId: 1,
    clientX: 30,
    clientY: 520,
  });
  fireEvent.pointerMove(window, { pointerId: 1, clientX: 60, clientY: 520 });
  expect(document.querySelector("[data-desk-drag-layer]")).not.toBeNull();
  const target = document.querySelector<HTMLElement>(
    `[data-drop="${zone}"]`,
  );
  if (target === null) {
    throw new Error(`e2e: нет зоны ${zone}`);
  }
  mockRect(target, rect);
  const x = rect.left + rect.width / 2;
  const y = rect.top + rect.height / 2;
  fireEvent.pointerMove(window, { pointerId: 1, clientX: x, clientY: y });
  expect(target).not.toHaveClass("over", "ins-before", "ins-after");
  fireEvent.pointerUp(window, { pointerId: 1, clientX: x, clientY: y });
  expect(document.querySelector("[data-desk-drag-layer]")).toBeNull();
}

/** Подменяет только `new Date()` без аргументов для предпросмотра имени файла. */
function stubPreviewDate(date: Date): void {
  const RealDate = globalThis.Date;
  const ProxyDate = new Proxy(RealDate, {
    construct(target, args, newTarget) {
      const nextArgs = args.length === 0 ? [date.getTime()] : args;
      return Reflect.construct(target, nextArgs, newTarget);
    },
  });
  vi.stubGlobal("Date", ProxyDate);
}

const BOOK_TITLE = "Книга действий";
const CHAPTER_TITLE = "Глава действий";
const CHAPTER_TEXT = "Начало главы.";
const SHEET_TEXT = "Первый абзац листа.\n\nВторой абзац листа.";
const MOVE_BOOK_TITLE = "Куда перенести";
const MOVE_CHAPTER_TITLE = "Глава переноса";
const MOVE_CHAPTER_TEXT = "Текст главы для переноса.";
const EXPORT_CHAPTER_TITLE = "Глава на экспорт";
const EXPORT_CHAPTER_TEXT = "Текст главы на экспорт.";
const EXPORT_SHEET_TEXT = "Текст листа на экспорт.";

async function createNote(
  f: ReturnType<typeof fixture>,
  text: string,
  title?: string,
): Promise<NoteResponse> {
  const note = await f.aliceClient.post<NoteResponse>(
    "/api/dictation/notes",
    { text },
    { headers: idempotencyHeaders() },
  );
  if (title !== undefined) {
    await f.aliceClient.patch<DictationTextDetailResponse>(
      `/api/dictation/texts/${note.text.id}`,
      { title },
    );
  }
  return note;
}

async function setChapterText(
  f: ReturnType<typeof fixture>,
  chapterId: string,
  text: string,
): Promise<void> {
  const current = await chapterText(f.aliceClient, chapterId);
  await f.aliceClient.patch<ChapterStructure>(
    `/api/chapters/${chapterId}/text`,
    {
      scope: "chapter",
      text,
      expectedText: current.chapter.text,
      expectedUpdatedAt: current.chapter.updatedAt,
    },
    { headers: idempotencyHeaders() },
  );
}

function bookCard(title: string): HTMLElement {
  const card = Array.from(document.querySelectorAll<HTMLElement>(".desk-book")).find(
    (node) => node.querySelector(".desk-book__title")?.textContent === title,
  );
  if (card === undefined) {
    throw new Error(`e2e: не найдена карточка книги «${title}»`);
  }
  return card;
}

function openBooksPanel(): void {
  const panel = document.getElementById("booklist");
  if (panel === null) {
    throw new Error("e2e: список книг не отрисован");
  }
  if (panel.hasAttribute("hidden")) {
    fireEvent.click(document.querySelector<HTMLElement>(".desk-cloud")!);
  }
}

async function ensureBookExpanded(user: ReturnType<typeof userEvent.setup>, title: string): Promise<void> {
  const card = bookCard(title);
  const head = card.querySelector<HTMLElement>(".desk-book__head");
  if (head === null) {
    throw new Error(`e2e: нет заголовка книги «${title}»`);
  }
  if (head.getAttribute("aria-expanded") === "false") {
    await user.click(head);
  }
}

async function chapterIds(
  f: ReturnType<typeof fixture>,
  bookId: string,
): Promise<string[]> {
  const structure = await f.aliceClient.get<ChapterStructure>(
    `/api/books/${bookId}/chapters`,
  );
  return structure.chapters.map((chapter) => chapter.id);
}

describe("e2e TMA: действия «Стола», отмена и экспорт", () => {
  it("прикрепляет лист через шторку выбора главы, отменяет операцию тостом и возвращает лист", async () => {
    const f = fixture();
    const user = userEvent.setup();
    const book = await createBookViaApi(f.aliceClient, BOOK_TITLE);
    const structure = await createChapterViaApi(
      f.aliceClient,
      book.id,
      CHAPTER_TITLE,
    );
    const chapterId = structure.chapters[0]!.id;
    await setChapterText(f, chapterId, CHAPTER_TEXT);
    const note = await createNote(f, SHEET_TEXT);

    const view = openTma({ fixture: f, initialEntries: [PATHS.drafts] });
    const openButton = await screen.findByRole("button", {
      name: "Открыть лист «Без названия»",
    });
    await user.click(openButton);
    const sheet = await screen.findByRole("dialog", { name: "Без названия" });
    expect(sheet.querySelector("[data-drag-handle]")).toBeNull();
    expect(sheet.querySelector('[data-icon="drag_indicator"]')).toBeNull();
    await user.click(
      await within(sheet).findByRole("button", {
        name: "Прикрепить к книге или главе…",
      }),
    );
    const picker = await screen.findByRole("dialog", {
      name: "Куда прикрепить лист?",
    });
    await user.click(
      await within(picker).findByRole("button", {
        name: new RegExp(CHAPTER_TITLE, "u"),
      }),
    );
    const attachedText = `${CHAPTER_TEXT}\n\nПервый абзац листа.\n\nВторой абзац листа.`;
    await waitFor(async () => {
      expect((await chapterText(f.aliceClient, chapterId)).chapter.text).toBe(
        attachedText,
      );
    });
    expect(await listDictationTexts(f.aliceClient)).toHaveProperty("items", []);
    expect(
      await screen.findByText(`Текст добавлен в «${CHAPTER_TITLE}»`),
    ).toBeInTheDocument();

    await user.click(await screen.findByRole("button", { name: "Отменить" }));
    await waitFor(async () => {
      expect((await chapterText(f.aliceClient, chapterId)).chapter.text).toBe(
        CHAPTER_TEXT,
      );
    });
    const restored = await listDictationTexts(f.aliceClient);
    expect(restored.items.map((item) => item.id)).toContain(note.text.id);
    expect(await screen.findByText("Лист возвращён в «Листы»")).toBeInTheDocument();
    expect(view.queryClient).toBeTruthy();
  });

  it("возвращает главу листом drag-броском с отменой и переносит главу в другую книгу", async () => {
    const f = fixture();
    const user = userEvent.setup();
    const book = await createBookViaApi(f.aliceClient, BOOK_TITLE);
    const structure = await createChapterViaApi(
      f.aliceClient,
      book.id,
      CHAPTER_TITLE,
    );
    const chapterId = structure.chapters[0]!.id;
    await setChapterText(f, chapterId, CHAPTER_TEXT);
    const moveBook = await createBookViaApi(f.aliceClient, MOVE_BOOK_TITLE);
    const moveStructure = await createChapterViaApi(
      f.aliceClient,
      moveBook.id,
      MOVE_CHAPTER_TITLE,
    );
    const moveChapterId = moveStructure.chapters[0]!.id;
    await setChapterText(f, moveChapterId, MOVE_CHAPTER_TEXT);

    const view = openTma({ fixture: f, initialEntries: [PATHS.toc] });
    await screen.findByRole("main", { name: "Стол" });
    await waitFor(() => {
      expect(document.querySelectorAll(".desk-book")).toHaveLength(2);
    });
    openBooksPanel();
    await ensureBookExpanded(user, BOOK_TITLE);

    // Возврат главы листом: drag строки главы на ленту «Листы», тост и «Отменить».
    const chapterRow = await screen.findByRole("button", {
      name: `1. ${CHAPTER_TITLE}`,
    });
    const draftsTarget = document.querySelector<HTMLElement>(
      '[data-drop="drafts"]',
    );
    if (draftsTarget === null) {
      throw new Error("e2e: лента «Листы» не отрисована");
    }
    dragChapterTo(chapterRow, draftsTarget, {
      left: 0,
      top: 400,
      width: 300,
      height: 80,
    });
    await waitFor(async () => {
      expect(await chapterIds(f, book.id)).not.toContain(chapterId);
    });
    const afterToSheet = await listDictationTexts(f.aliceClient);
    const createdSheet = afterToSheet.items.find(
      (item) => item.title === CHAPTER_TITLE,
    );
    expect(createdSheet).toBeDefined();
    const detail = await f.aliceClient.get<DictationTextDetailResponse>(
      `/api/dictation/texts/${createdSheet!.id}`,
    );
    expect(detail.text.rawText).toBe(CHAPTER_TEXT);
    expect(await screen.findByText("Глава вернулась в листы")).toBeInTheDocument();

    await user.click(await screen.findByRole("button", { name: "Отменить" }));
    await waitFor(async () => {
      expect(await chapterIds(f, book.id)).toContain(chapterId);
    });
    expect(
      (await listDictationTexts(f.aliceClient)).items.map((item) => item.id),
    ).not.toContain(createdSheet!.id);

    // Перенос главы в другую книгу: drag строки главы на карточку книги.
    await ensureBookExpanded(user, MOVE_BOOK_TITLE);
    const moveRow = await screen.findByRole("button", {
      name: `1. ${MOVE_CHAPTER_TITLE}`,
    });
    const targetHead = bookCard(BOOK_TITLE).querySelector<HTMLElement>(
      ".desk-book__head",
    );
    if (targetHead === null) {
      throw new Error("e2e: нет заголовка целевой книги");
    }
    dragChapterTo(moveRow, targetHead, {
      left: 0,
      top: 40,
      width: 300,
      height: 52,
    });
    await waitFor(async () => {
      expect(await chapterIds(f, book.id)).toContain(moveChapterId);
      expect(await chapterIds(f, moveBook.id)).not.toContain(moveChapterId);
    });
    expect(
      await screen.findByText(`Глава перенесена в «${BOOK_TITLE}»`),
    ).toBeInTheDocument();
    expect(view.queryClient).toBeTruthy();
    expect(SHEET_TEXT).toBeTruthy();
  });

  it("экспортирует главу и лист в Markdown/DOCX через «Отправить в чат»", async () => {
    const f = fixture();
    const user = userEvent.setup();
    const book = await createBookViaApi(f.aliceClient, BOOK_TITLE);
    const structure = await createChapterViaApi(
      f.aliceClient,
      book.id,
      EXPORT_CHAPTER_TITLE,
    );
    const chapterId = structure.chapters[0]!.id;
    await setChapterText(f, chapterId, EXPORT_CHAPTER_TEXT);
    const note = await createNote(f, EXPORT_SHEET_TEXT);

    stubPreviewDate(EXPORTED_AT);
    const view = openTma({
      fixture: f,
      initialEntries: [
        `${PATHS.export}?bookId=${book.id}&chapterId=${chapterId}`,
      ],
    });
    const chapterExport = await screen.findByRole("dialog", {
      name: "Отправить в чат",
    });
    await waitFor(() => {
      expect(
        chapterExport.querySelector(".export-sheet__preview")?.textContent,
      ).toMatch(/^Будет отправлен: .+-2026-02-14\.md$/u);
    });
    expect(
      within(chapterExport).getByRole("tab", { name: "Эта глава" }),
    ).toHaveAttribute("aria-selected", "true");
    await user.click(
      within(chapterExport).getByRole("button", { name: EXPORT_SHEET_SUBMIT_LABEL }),
    );
    const toast = await screen.findByText(/^Отправлено в чат: /u);
    expect(toast.textContent).toMatch(/-2026-02-14\.md$/u);
    await waitFor(() => {
      expect(f.messaging.documents).toHaveLength(1);
    });
    const markdownDoc = f.messaging.documents[0]!;
    expect(markdownDoc.chatId).toBe(ALICE_TELEGRAM_ID);
    expect(markdownDoc.document.mimeType).toBe(MARKDOWN_MIME_TYPE);
    expect(new TextDecoder().decode(markdownDoc.document.data)).toContain(
      EXPORT_CHAPTER_TEXT,
    );

    // Экспорт листа: сегмент «Что отправить» скрыт, имя листа из фолбэка sheet.
    await view.router.navigate(`${PATHS.export}?sheetId=${note.text.id}`);
    const sheetExport = await screen.findByRole("dialog", {
      name: "Отправить в чат",
    });
    expect(within(sheetExport).queryByText("Что отправить")).toBeNull();
    await waitFor(() => {
      expect(
        sheetExport.querySelector(".export-sheet__preview")?.textContent,
      ).toBe("Будет отправлен: sheet-2026-02-14.md");
    });
    await user.click(within(sheetExport).getByRole("tab", { name: "DOCX" }));
    await waitFor(() => {
      expect(
        sheetExport.querySelector(".export-sheet__preview")?.textContent,
      ).toBe("Будет отправлен: sheet-2026-02-14.docx");
    });
    await user.click(
      within(sheetExport).getByRole("button", { name: EXPORT_SHEET_SUBMIT_LABEL }),
    );
    await waitFor(() => {
      expect(f.messaging.documents).toHaveLength(2);
    });
    const docxDoc = f.messaging.documents[1]!;
    expect(docxDoc.chatId).toBe(ALICE_TELEGRAM_ID);
    expect(docxDoc.document.mimeType).toBe(DOCX_MIME_TYPE);
    expect(docxDoc.document.filename).toBe("sheet-2026-02-14.docx");
    expect(docxDoc.document.data.byteLength).toBeGreaterThan(0);
    expect(
      await screen.findByText("Отправлено в чат: sheet-2026-02-14.docx"),
    ).toBeInTheDocument();
    expectCleanLogs(
      f,
      [
        BOOK_TITLE,
        CHAPTER_TITLE,
        CHAPTER_TEXT,
        EXPORT_CHAPTER_TITLE,
        EXPORT_CHAPTER_TEXT,
        EXPORT_SHEET_TEXT,
        SHEET_TEXT,
        MOVE_CHAPTER_TITLE,
        MOVE_CHAPTER_TEXT,
        ALICE_FIRST_NAME,
        ALICE_USERNAME,
        String(ALICE_TELEGRAM_ID),
      ],
      [f.aliceInitData],
    );
  });

  it("игнорирует броски книги на книгу/главу/новую книгу/облачко/листы, а из облачка открывает «В чат»", async () => {
    const f = fixture();
    const user = userEvent.setup();
    await createBookViaApi(f.aliceClient, BOOK_TITLE);
    await createBookViaApi(f.aliceClient, MOVE_BOOK_TITLE);
    const second = await createBookViaApi(f.aliceClient, "Третья книга");
    await createChapterViaApi(f.aliceClient, second.id, CHAPTER_TITLE);
    await createChapterViaApi(f.aliceClient, second.id, MOVE_CHAPTER_TITLE);
    const { client, requests } = createObservedClient(
      f.server,
      f.aliceInitData,
    );
    openTma({ fixture: f, client, initialEntries: [PATHS.toc] });
    await screen.findByRole("main", { name: "Стол" });
    await waitFor(() => {
      expect(document.querySelectorAll(".desk-book")).toHaveLength(3);
    });
    openBooksPanel();
    await ensureBookExpanded(user, BOOK_TITLE);
    await ensureBookExpanded(user, MOVE_BOOK_TITLE);
    await ensureBookExpanded(user, "Третья книга");
    const sourceBook = bookCard(BOOK_TITLE);
    const sourceHead = sourceBook.querySelector<HTMLElement>(".desk-book__head");
    if (sourceHead === null) {
      throw new Error("e2e: нет заголовка книги-источника");
    }
    const foreignHead = bookCard(MOVE_BOOK_TITLE).querySelector<HTMLElement>(
      ".desk-book__head",
    );
    if (foreignHead === null) {
      throw new Error("e2e: нет заголовка чужой книги");
    }
    const ownChapter = await screen.findByRole("button", {
      name: `1. ${CHAPTER_TITLE}`,
    });
    const foreignChapter = await screen.findByRole("button", {
      name: `2. ${MOVE_CHAPTER_TITLE}`,
    });
    const cloud = document.querySelector<HTMLElement>(".desk-cloud");
    const addBook = screen.getByRole("button", { name: "＋ Новая книга" });
    const tray = document.getElementById("tray");
    if (cloud === null || tray === null) {
      throw new Error("e2e: нет облачка или ленты листов");
    }
    const orderBefore = Array.from(
      document.querySelectorAll(".desk-book__title"),
    ).map((node) => node.textContent);
    const booksBefore = await f.aliceClient.get<{ books: unknown[] }>(
      "/api/books",
    );
    const chaptersBefore = await f.aliceClient.get<ChapterStructure>(
      `/api/books/${second.id}/chapters`,
    );
    const callsBefore = requests.length;

    mockRect(sourceHead, { left: 10, top: 500, width: 300, height: 52 });
    fireEvent.pointerDown(sourceHead, {
      button: 0,
      isPrimary: true,
      pointerId: 1,
      clientX: 30,
      clientY: 520,
    });
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 60, clientY: 520 });
    expect(document.querySelector("[data-desk-drag-layer]")).not.toBeNull();
    const targets: ReadonlyArray<{
      readonly element: HTMLElement;
      readonly rect: { left: number; top: number; width: number; height: number };
    }> = [
      {
        element: foreignHead,
        rect: { left: 0, top: 30, width: 300, height: 52 },
      },
      {
        element: foreignChapter,
        rect: { left: 0, top: 110, width: 300, height: 44 },
      },
      {
        element: ownChapter,
        rect: { left: 0, top: 180, width: 300, height: 44 },
      },
      {
        element: cloud,
        rect: { left: 0, top: 240, width: 300, height: 96 },
      },
      {
        element: addBook,
        rect: { left: 0, top: 350, width: 300, height: 44 },
      },
      {
        element: tray,
        rect: { left: 0, top: 410, width: 300, height: 80 },
      },
    ];
    for (const target of targets) {
      mockRect(target.element, target.rect);
      const x = target.rect.left + target.rect.width / 2;
      const y = target.rect.top + target.rect.height / 2;
      fireEvent.pointerMove(window, { pointerId: 1, clientX: x, clientY: y });
      expect(target.element).not.toHaveClass("over");
      expect(target.element).not.toHaveClass("ins-before", "ins-after");
    }
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 150, clientY: 450 });
    expect(document.querySelector("[data-desk-drag-layer]")).toBeNull();
    expect(requests.length).toBe(callsBefore);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("group")).toBeNull();
    expect(
      Array.from(document.querySelectorAll(".desk-book__title")).map(
        (node) => node.textContent,
      ),
    ).toEqual(orderBefore);
    const booksAfter = await f.aliceClient.get<{ books: unknown[] }>(
      "/api/books",
    );
    expect(booksAfter.books).toEqual(booksBefore.books);
    const chaptersAfter = await f.aliceClient.get<ChapterStructure>(
      `/api/books/${second.id}/chapters`,
    );
    expect(chaptersAfter.chapters.map((chapter) => chapter.id)).toEqual(
      chaptersBefore.chapters.map((chapter) => chapter.id),
    );
    expect(f.messaging.documents).toHaveLength(0);

    // Облачко активной книги перетаскивается как книга: «В чат» открывает
    // существующий экспорт книги, файл не отправляется.
    dragToSend(cloud);
    const dialog = await screen.findByRole("dialog", {
      name: "Отправить в чат",
    });
    await waitFor(() => {
      expect(
        dialog.querySelector(".export-sheet__preview")?.textContent ?? "",
      ).toMatch(/^Будет отправлен: /u);
    });
    expect(f.messaging.documents).toHaveLength(0);
  });

  it("открывает экспорт книги drag-броском в «В чат» и не отправляет файл", async () => {
    const f = fixture();
    await createBookViaApi(f.aliceClient, BOOK_TITLE);
    openTma({ fixture: f, initialEntries: [PATHS.toc] });
    await screen.findByRole("main", { name: "Стол" });
    await waitFor(() => {
      expect(document.querySelectorAll(".desk-book")).toHaveLength(1);
    });
    const head = document
      .querySelector<HTMLElement>(".desk-book__head");
    if (head === null) {
      throw new Error("e2e: нет заголовка книги");
    }
    dragToSend(head);
    const dialog = await screen.findByRole("dialog", {
      name: "Отправить в чат",
    });
    await waitFor(() => {
      expect(
        dialog.querySelector(".export-sheet__preview")?.textContent ?? "",
      ).toMatch(/^Будет отправлен: /u);
    });
    expect(f.messaging.documents).toHaveLength(0);
  });

  it("ручка главы переставляет только внутри своей книги и не удаляет/не отправляет/не переносит", async () => {
    const f = fixture();
    const user = userEvent.setup();
    const book = await createBookViaApi(f.aliceClient, "Книга с ручкой");
    await createChapterViaApi(f.aliceClient, book.id, "Первая глава");
    await createChapterViaApi(f.aliceClient, book.id, "Вторая глава");
    await createChapterViaApi(f.aliceClient, book.id, "Третья глава");
    const ids = await chapterIds(f, book.id);
    const foreignBook = await createBookViaApi(f.aliceClient, "Чужая книга");
    const foreignStructure = await createChapterViaApi(
      f.aliceClient,
      foreignBook.id,
      "Чужая глава",
    );
    const foreignChapterId = foreignStructure.chapters[0]!.id;
    const { client, requests } = createObservedClient(
      f.server,
      f.aliceInitData,
    );
    openTma({ fixture: f, client, initialEntries: [PATHS.toc] });
    await screen.findByRole("main", { name: "Стол" });
    await waitFor(() => {
      expect(document.querySelectorAll(".desk-book")).toHaveLength(2);
    });
    openBooksPanel();
    await ensureBookExpanded(user, "Книга с ручкой");
    await ensureBookExpanded(user, "Чужая книга");
    await screen.findByRole("button", { name: "1. Первая глава" });

    // У книг ручек нет, ручки есть только у строк глав.
    for (const head of document.querySelectorAll(".desk-book__head")) {
      expect(head.querySelector("[data-drag-handle]")).toBeNull();
      expect(head.querySelector('[data-icon="drag_indicator"]')).toBeNull();
    }
    const handle = screen.getByRole("button", {
      name: "Переставить главу «Первая глава»",
    });
    expect(document.querySelectorAll("[data-drag-handle]")).toHaveLength(4);
    expect(handle).toHaveAttribute("type", "button");
    expect(handle.closest("button")).toBe(handle);

    const cardA = bookCard("Книга с ручкой");
    const cardB = bookCard("Чужая книга");
    const headA = cardA.querySelector<HTMLElement>(".desk-book__head")!;
    const headB = cardB.querySelector<HTMLElement>(".desk-book__head")!;
    const foreignChapter = await screen.findByRole("button", {
      name: "1. Чужая глава",
    });
    const cloud = document.querySelector<HTMLElement>(".desk-cloud")!;
    const drafts = document.querySelector<HTMLElement>('[data-drop="drafts"]')!;
    const addBook = screen.getByRole("button", { name: "＋ Новая книга" });
    const writeCount = (): number =>
      requests.filter((request) => request.method !== "GET").length;
    const beforeWrites = writeCount();
    const beforeChapterIds = await chapterIds(f, book.id);

    const forbiddenTargets: ReadonlyArray<{
      readonly element: HTMLElement;
      readonly rect: { left: number; top: number; width: number; height: number };
    }> = [
      { element: cloud, rect: { left: 0, top: 20, width: 300, height: 96 } },
      { element: headA, rect: { left: 0, top: 130, width: 300, height: 52 } },
      { element: headB, rect: { left: 0, top: 190, width: 300, height: 52 } },
      {
        element: foreignChapter,
        rect: { left: 0, top: 250, width: 300, height: 44 },
      },
      { element: drafts, rect: { left: 0, top: 310, width: 300, height: 80 } },
      { element: addBook, rect: { left: 0, top: 400, width: 300, height: 44 } },
    ];
    for (const target of forbiddenTargets) {
      dragChapterTo(handle, target.element, target.rect);
      expect(screen.queryByRole("group")).toBeNull();
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(screen.queryByRole("alert")).toBeNull();
    }
    dragHandleToLayerZone(handle, "trash", {
      left: 600,
      top: 600,
      width: 86,
      height: 96,
    });
    dragHandleToLayerZone(handle, "send", {
      left: 700,
      top: 700,
      width: 78,
      height: 78,
    });
    expect(writeCount()).toBe(beforeWrites);
    expect(await chapterIds(f, book.id)).toEqual(beforeChapterIds);
    expect(await chapterIds(f, foreignBook.id)).toEqual([foreignChapterId]);
    expect(f.messaging.documents).toHaveLength(0);
    expect(screen.queryByRole("group")).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();

    // Ручка переставляет свою главу после третьей через существующий move.
    const third = await screen.findByRole("button", {
      name: "3. Третья глава",
    });
    dragChapterTo(handle, third, {
      left: 0,
      top: 500,
      width: 300,
      height: 44,
    });
    await screen.findByText("Глава опущена ниже");
    await waitFor(async () => {
      expect(await chapterIds(f, book.id)).toEqual([
        ids[1],
        ids[2],
        ids[0],
      ]);
    });
    expect(
      Array.from(
        cardA.querySelectorAll<HTMLElement>(".desk-book__chapter-title"),
      ).map((node) => node.textContent),
    ).toEqual(["Вторая глава", "Третья глава", "Первая глава"]);
    const moveWrites = requests.filter(
      (request) =>
        request.method === "POST" &&
        request.path === `/api/chapters/${ids[0]}/move`,
    );
    expect(moveWrites).toHaveLength(2);
    expect(
      requests.filter(
        (request) =>
          request.method === "DELETE" ||
          request.path.endsWith("/to-sheet") ||
          request.path.endsWith("/move-to-book") ||
          request.path.endsWith("/api/export"),
      ),
    ).toHaveLength(0);
    expect(f.messaging.documents).toHaveLength(0);
    expect(await chapterIds(f, foreignBook.id)).toEqual([foreignChapterId]);
  });
});

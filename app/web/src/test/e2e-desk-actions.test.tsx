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
import { ACTION_SHEET_TO_SHEET_LABEL } from "../desk/MoveBookSheet";
import {
  chapterText,
  createBookViaApi,
  createChapterViaApi,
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
  vi.unstubAllGlobals();
});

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

async function openChapterActions(
  user: ReturnType<typeof userEvent.setup>,
  bookTitle: string,
  chapterTitle: string,
): Promise<HTMLElement> {
  openBooksPanel();
  await ensureBookExpanded(user, bookTitle);
  const chapterButton = await screen.findByRole("button", {
    name: new RegExp(chapterTitle, "u"),
  });
  fireEvent.contextMenu(chapterButton, { button: 2 });
  return screen.findByRole("dialog", { name: "Название и действия" });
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
      name: "Открыть лист «Новая запись»",
    });
    await user.click(openButton);
    const sheet = await screen.findByRole("dialog", { name: "Новая запись" });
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

  it("возвращает главу листом с отменой и переносит главу в другую книгу", async () => {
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

    // Возврат главы листом: кнопка живёт внизу шторки «Перенести главу в книгу»,
    // глава исчезает, лист появляется с тостом и «Отменить».
    const actions = await openChapterActions(user, BOOK_TITLE, CHAPTER_TITLE);
    expect(
      within(actions).queryByRole("button", {
        name: ACTION_SHEET_TO_SHEET_LABEL,
      }),
    ).toBeNull();
    await user.click(
      within(actions).getByRole("button", { name: "В книгу…" }),
    );
    const toSheetSheet = await screen.findByRole("dialog", {
      name: "Перенести главу в книгу",
    });
    await user.click(
      within(toSheetSheet).getByRole("button", {
        name: ACTION_SHEET_TO_SHEET_LABEL,
      }),
    );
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

    // Перенос главы в другую книгу через шторку «В книгу…».
    const moveActions = await openChapterActions(
      user,
      MOVE_BOOK_TITLE,
      MOVE_CHAPTER_TITLE,
    );
    await user.click(
      within(moveActions).getByRole("button", { name: "В книгу…" }),
    );
    const moveSheet = await screen.findByRole("dialog", {
      name: "Перенести главу в книгу",
    });
    await user.click(
      await within(moveSheet).findByRole("button", {
        name: new RegExp(BOOK_TITLE, "u"),
      }),
    );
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
});

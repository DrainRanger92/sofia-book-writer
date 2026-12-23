/**
 * e2e TMA «Стол»: перетаскивание листа на главу на настоящем HTTP API
 * (specs/011-sofia-desk, T-023, T-029, T-030, T-034; 013/T-001 — без шторки
 * действий и long-press-меню).
 */
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChapterTextResponse, NoteResponse } from "@contracts";
import { PATHS } from "../paths";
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

const BOOK_TITLE = "Книга перетаскивания";
const CHAPTER_TITLE = "Глава перетаскивания";
const INITIAL_TEXT = "Начало главы.";
const SHEET_TEXT = "Текст перетаскиваемого листа.";

afterEach(() => {
  vi.restoreAllMocks();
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

function dropSheetOnChapter(
  source: HTMLElement,
  target: HTMLElement,
  targetRect = { left: 0, top: 40, width: 300, height: 80 },
): void {
  mockRect(source, { left: 10, top: 400, width: 240, height: 72 });
  mockRect(target, targetRect);
  fireEvent.pointerDown(source, {
    button: 0,
    isPrimary: true,
    pointerId: 1,
    clientX: 30,
    clientY: 420,
  });
  fireEvent.pointerMove(window, { pointerId: 1, clientX: 70, clientY: 380 });
  const x = targetRect.left + targetRect.width / 2;
  const y = targetRect.top + targetRect.height / 2;
  fireEvent.pointerMove(window, { pointerId: 1, clientX: x, clientY: y });
  expect(document.querySelector("[data-desk-drag-layer]")).not.toBeNull();
  fireEvent.pointerUp(window, { pointerId: 1, clientX: x, clientY: y });
  expect(document.querySelector("[data-desk-drag-layer]")).toBeNull();
}

async function setChapterText(
  f: ReturnType<typeof fixture>,
  chapterId: string,
  text: string,
): Promise<void> {
  const current = await chapterText(f.aliceClient, chapterId);
  await f.aliceClient.patch(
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

describe("e2e TMA: drag листа и альтернативы без перетаскивания", () => {
  it("перетаскивает лист на строку главы, дописывает текст и не открывает шторку действий по меню", async () => {
    const f = fixture();
    const user = userEvent.setup();
    const book = await createBookViaApi(f.aliceClient, BOOK_TITLE);
    const structure = await createChapterViaApi(
      f.aliceClient,
      book.id,
      CHAPTER_TITLE,
    );
    const chapterId = structure.chapters[0]!.id;
    await setChapterText(f, chapterId, INITIAL_TEXT);
    const note = await f.aliceClient.post<NoteResponse>(
      "/api/dictation/notes",
      { text: SHEET_TEXT },
      { headers: idempotencyHeaders() },
    );
    const secondNote = await f.aliceClient.post<NoteResponse>(
      "/api/dictation/notes",
      { text: "Второй лист для альтернативы." },
      { headers: idempotencyHeaders() },
    );

    const view = openTma({ fixture: f, initialEntries: [PATHS.toc] });
    await screen.findByRole("main", { name: "Стол" });
    const chapterButton = await screen.findByRole("button", {
      name: `1. ${CHAPTER_TITLE}`,
    });

    // Открываем ленту «Листы» поверх списка книг и перетаскиваем карточку
    // листа на строку главы: drag показывает ghost и зоны, затем очищается.
    await user.click(screen.getByRole("button", { name: /^Листы/u }));
    const sheetPreview = await screen.findByText(SHEET_TEXT, {
      selector: ".desk-sheets__text",
    });
    const sheetButton = sheetPreview
      .closest(".desk-sheets__item")!
      .querySelector<HTMLElement>(".desk-sheets__open")!;
    dropSheetOnChapter(sheetButton, chapterButton);

    const attached = `${INITIAL_TEXT}\n\n${SHEET_TEXT}`;
    await waitFor(async () => {
      const response = await f.aliceClient.get<ChapterTextResponse>(
        `/api/chapters/${chapterId}`,
      );
      expect(response.chapter.text).toBe(attached);
    });
    expect(
      await screen.findByText(`Текст добавлен в «${CHAPTER_TITLE}»`),
    ).toBeInTheDocument();
    const remaining = await listDictationTexts(f.aliceClient);
    expect(remaining.items.map((item) => item.id)).not.toContain(note.text.id);
    expect(remaining.items.map((item) => item.id)).toContain(secondNote.text.id);

    // После drop шторка действий по контекстному меню не открывается; те же
    // действия остаются в оверлее листа.
    await view.router.navigate(PATHS.drafts);
    await waitFor(() => {
      expect(screen.getByText("Второй лист для альтернативы.", { selector: ".desk-sheets__text" })).toBeInTheDocument();
    });
    const secondCard = document
      .querySelector<HTMLElement>(".desk-sheets__open")!;
    fireEvent.contextMenu(secondCard, { button: 2 });
    expect(screen.queryByRole("dialog")).toBeNull();
    await user.click(secondCard);
    const sheet = await screen.findByRole("dialog");
    expect(
      await within(sheet).findByRole("button", {
        name: "Прикрепить к книге или главе…",
      }),
    ).toBeInTheDocument();
    expect(
      within(sheet).getByRole("button", { name: "Отправить в чат" }),
    ).toBeInTheDocument();

    expectCleanLogs(
      f,
      [
        BOOK_TITLE,
        CHAPTER_TITLE,
        INITIAL_TEXT,
        SHEET_TEXT,
        "Второй лист для альтернативы.",
        ALICE_FIRST_NAME,
        ALICE_USERNAME,
        String(ALICE_TELEGRAM_ID),
      ],
      [f.aliceInitData],
    );
  });
});

/**
 * e2e TMA «Стол»: гибридный поиск по листам/главам/книгам и деградация до
 * прямого поиска при ошибке эмбеддингов (specs/011-sofia-desk, T-010, T-011,
 * T-028, T-034).
 */
import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { EmbeddingError } from "../../../src/ports/embeddings.js";
import { PATHS } from "../paths";
import {
  createBookViaApi,
  createChapterViaApi,
  expectCleanLogs,
  idempotencyHeaders,
} from "./e2e-helpers";
import {
  ALICE_FIRST_NAME,
  ALICE_TELEGRAM_ID,
  ALICE_USERNAME,
  openTma,
  useTmaFixture,
} from "./e2e-harness";

const fixture = useTmaFixture();

const BOOK_TITLE = "Поезд и дорога";
const CHAPTER_TITLE = "Станция";
const CHAPTER_TEXT = "Сцена на вокзале, путник ждёт отправления.";
const SHEET_TEXT = "Вокзальная площадь и тихий перрон.";
const QUERY = "поезд";

function cardFor(dialog: HTMLElement, title: string): HTMLElement | undefined {
  return Array.from(
    dialog.querySelectorAll<HTMLElement>(".desk-search__card"),
  ).find(
    (card) =>
      card.querySelector(".desk-search__title")?.textContent === title,
  );
}

describe("e2e TMA: гибридный поиск и его деградация", () => {
  it("находит лист и главу по смыслу с тегом, а при ошибке эмбеддингов — только прямое совпадение", async () => {
    const f = fixture();
    const book = await createBookViaApi(f.aliceClient, BOOK_TITLE);
    const structure = await createChapterViaApi(
      f.aliceClient,
      book.id,
      CHAPTER_TITLE,
    );
    const chapterId = structure.chapters[0]!.id;
    const note = await f.aliceClient.post<{ text: { id: string } }>(
      "/api/dictation/notes",
      { text: SHEET_TEXT },
      { headers: idempotencyHeaders() },
    );
    await f.aliceClient.patch(`/api/chapters/${chapterId}`, {
      title: CHAPTER_TITLE,
    });
    // Текст главы задаём ручной правкой, чтобы он попал в семантический индекс.
    const detail = await f.aliceClient.get<{
      chapter: { text: string; updatedAt: string };
    }>(`/api/chapters/${chapterId}`);
    const edited = await f.aliceClient.patch<{
      chapter: { text: string };
    }>(
      `/api/chapters/${chapterId}/text`,
      {
        scope: "chapter",
        text: CHAPTER_TEXT,
        expectedText: detail.chapter.text,
        expectedUpdatedAt: detail.chapter.updatedAt,
      },
      { headers: idempotencyHeaders() },
    );
    expect(edited.chapter.text).toBe(CHAPTER_TEXT);
    await f.semanticQueue.flush();

    const view = openTma({
      fixture: f,
      initialEntries: [`${PATHS.search}?q=${encodeURIComponent(QUERY)}`],
    });
    const dialog = await screen.findByRole("dialog", { name: "Поиск" });
    await waitFor(() => {
      expect(within(dialog).getByRole("heading", { name: "Листы" })).toBeInTheDocument();
    });
    const sheetCard = cardFor(dialog, "Новая запись");
    expect(sheetCard).toBeDefined();
    expect(
      within(sheetCard!).getByText("по смыслу"),
    ).toBeInTheDocument();
    expect(within(sheetCard!).getByText(SHEET_TEXT)).toBeInTheDocument();
    const chapterCard = cardFor(dialog, CHAPTER_TITLE);
    expect(chapterCard).toBeDefined();
    expect(within(chapterCard!).getByText("по смыслу")).toBeInTheDocument();
    const bookCard = cardFor(dialog, BOOK_TITLE);
    expect(bookCard).toBeDefined();
    // Прямое совпадение в названии книги не получает тег «по смыслу».
    expect(within(bookCard!).queryByText("по смыслу")).toBeNull();
    expect(view.queryClient).toBeTruthy();
    view.unmount();

    // Ошибка провайдера эмбеддингов: поиск деградирует до прямого, без ошибки
    // пользователю и без тега «по смыслу»; семантический лист не находится.
    f.embeddingPort.failWith = new EmbeddingError("timeout");
    openTma({
      fixture: f,
      initialEntries: [`${PATHS.search}?q=${encodeURIComponent(QUERY)}`],
    });
    const degraded = await screen.findByRole("dialog", { name: "Поиск" });
    await waitFor(() => {
      expect(cardFor(degraded, BOOK_TITLE)).toBeDefined();
    });
    expect(cardFor(degraded, BOOK_TITLE)).toBeDefined();
    expect(within(degraded).queryByText("по смыслу")).toBeNull();
    expect(cardFor(degraded, "Новая запись")).toBeUndefined();
    expect(cardFor(degraded, CHAPTER_TITLE)).toBeUndefined();
    expect(within(degraded).queryByText(SHEET_TEXT)).toBeNull();

    expect(f.embeddingPort.calls.length).toBeGreaterThan(0);
    expect(note).toBeTruthy();
    expectCleanLogs(
      f,
      [
        BOOK_TITLE,
        CHAPTER_TITLE,
        CHAPTER_TEXT,
        SHEET_TEXT,
        QUERY,
        "вокзал",
        ALICE_FIRST_NAME,
        ALICE_USERNAME,
        String(ALICE_TELEGRAM_ID),
      ],
      [f.aliceInitData],
    );
  });
});

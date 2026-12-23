/**
 * e2e TMA «Стол»: ручная правка главы/абзаца/листа через настоящий HTTP API
 * и конфликт `409` с сохранением введённого текста (specs/011-sofia-desk,
 * T-004, T-005, T-024, T-034).
 */
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type {
  ChapterTextResponse,
  DictationTextDetailResponse,
  NoteResponse,
} from "@contracts";
import { PATHS } from "../paths";
import { MANUAL_CHAPTER_PLACEHOLDER } from "../desk/ManualChapterEdit";
import { MANUAL_SHEET_PLACEHOLDER } from "../desk/ManualSheetEdit";
import { SHEET_OVERLAY_EDIT_LABEL } from "../desk/SheetOverlay";
import {
  chapterText,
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

const BOOK_TITLE = "Книга ручной правки";
const CHAPTER_TITLE = "Глава ручной правки";
const INITIAL_PARAGRAPH = "Первый абзац главы.";
const SECOND_PARAGRAPH = "Второй абзац главы.";
const EDITED_PARAGRAPH = "Изменённый первый абзац.";
const INITIAL_SHEET_TEXT = "Исходный текст листа.";

async function setChapterText(
  f: ReturnType<typeof fixture>,
  chapterId: string,
  text: string,
): Promise<ChapterTextResponse> {
  const current = await chapterText(f.aliceClient, chapterId);
  return f.aliceClient.patch<ChapterTextResponse>(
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

async function createNoteViaApi(
  f: ReturnType<typeof fixture>,
  text: string,
): Promise<NoteResponse> {
  return f.aliceClient.post<NoteResponse>(
    "/api/dictation/notes",
    { text },
    { headers: idempotencyHeaders() },
  );
}

async function setSheetText(
  f: ReturnType<typeof fixture>,
  textId: string,
  text: string,
): Promise<DictationTextDetailResponse> {
  const current = await f.aliceClient.get<DictationTextDetailResponse>(
    `/api/dictation/texts/${textId}`,
  );
  return f.aliceClient.patch<DictationTextDetailResponse>(
    `/api/dictation/texts/${textId}/text`,
    {
      variant: "raw",
      text,
      expectedText: current.text.rawText,
      expectedUpdatedAt: current.text.updatedAt,
    },
    { headers: idempotencyHeaders() },
  );
}

describe("e2e TMA: ручная правка главы, абзаца и листа", () => {
  it("правит абзац и главу, сохраняет ввод при 409 и применяет правку после повтора", async () => {
    const f = fixture();
    const user = userEvent.setup();
    const book = await createBookViaApi(f.aliceClient, BOOK_TITLE);
    const structure = await createChapterViaApi(
      f.aliceClient,
      book.id,
      CHAPTER_TITLE,
    );
    const chapterId = structure.chapters[0]!.id;
    await setChapterText(
      f,
      chapterId,
      `${INITIAL_PARAGRAPH}\n\n${SECOND_PARAGRAPH}`,
    );

    openTma({
      fixture: f,
      initialEntries: [PATHS.chapter(chapterId)],
    });
    const chapter = await screen.findByRole("dialog", { name: CHAPTER_TITLE });
    await within(chapter).findByText(INITIAL_PARAGRAPH);

    // Ручная правка абзаца по тапу.
    await user.click(within(chapter).getByRole("button", { name: INITIAL_PARAGRAPH }));
    const paragraphDialog = await screen.findByRole("dialog", {
      name: "Правка абзаца",
    });
    const paragraphField = within(paragraphDialog).getByPlaceholderText(
      MANUAL_CHAPTER_PLACEHOLDER,
    );
    expect(paragraphField).toHaveValue(INITIAL_PARAGRAPH);
    await user.clear(paragraphField);
    await user.type(paragraphField, EDITED_PARAGRAPH);
    await user.click(within(paragraphDialog).getByRole("button", { name: "Сохранить" }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "Правка абзаца" })).toBeNull();
    });
    expect(await screen.findByText("Сохранено")).toBeInTheDocument();
    await waitFor(async () => {
      expect((await chapterText(f.aliceClient, chapterId)).chapter.text).toBe(
        `${EDITED_PARAGRAPH}\n\n${SECOND_PARAGRAPH}`,
      );
    });
    const updatedChapter = await screen.findByRole("dialog", { name: CHAPTER_TITLE });
    expect(await within(updatedChapter).findByText(EDITED_PARAGRAPH)).toBeInTheDocument();

    // Ручная правка всего текста: 409 chapter_changed не теряет ввод.
    await user.click(
      within(updatedChapter).getByRole("button", { name: "Править текст" }),
    );
    const manual = await screen.findByRole("dialog", { name: "Правка текста" });
    const field = within(manual).getByPlaceholderText(MANUAL_CHAPTER_PLACEHOLDER);
    expect(field).toHaveValue(`${EDITED_PARAGRAPH}\n\n${SECOND_PARAGRAPH}`);
    await setChapterText(f, chapterId, "Внешняя правка главы.");
    await user.clear(field);
    await user.type(field, "Локальная правка поверх.");
    await user.click(within(manual).getByRole("button", { name: "Сохранить" }));
    const alert = await within(manual).findByRole("alert");
    expect(alert).toHaveTextContent(/Глава изменилась/u);
    expect(field).toHaveValue("Локальная правка поверх.");
    await user.click(within(alert).getByRole("button", { name: "Повторить" }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "Правка текста" })).toBeNull();
    });
    await waitFor(async () => {
      expect((await chapterText(f.aliceClient, chapterId)).chapter.text).toBe(
        "Локальная правка поверх.",
      );
    });

    expectCleanLogs(
      f,
      [
        BOOK_TITLE,
        CHAPTER_TITLE,
        INITIAL_PARAGRAPH,
        SECOND_PARAGRAPH,
        EDITED_PARAGRAPH,
        "Внешняя правка главы.",
        "Локальная правка поверх.",
        ALICE_FIRST_NAME,
        ALICE_USERNAME,
        String(ALICE_TELEGRAM_ID),
      ],
      [f.aliceInitData],
    );
  });

  it("правит лист вручную, сохраняет текст при 409 и применяет после повтора", async () => {
    const f = fixture();
    const user = userEvent.setup();
    const note = await createNoteViaApi(f, INITIAL_SHEET_TEXT);

    openTma({
      fixture: f,
      initialEntries: [PATHS.sheet(note.text.id)],
    });
    const sheet = await screen.findByRole("dialog", { name: "Без названия" });
    expect(await within(sheet).findByText(INITIAL_SHEET_TEXT)).toBeInTheDocument();
    await user.click(
      within(sheet).getByRole("button", { name: SHEET_OVERLAY_EDIT_LABEL }),
    );
    const manual = await screen.findByRole("dialog", { name: "Правка листа" });
    const field = within(manual).getByPlaceholderText(MANUAL_SHEET_PLACEHOLDER);
    expect(field).toHaveValue(INITIAL_SHEET_TEXT);
    await setSheetText(f, note.text.id, "Внешняя правка листа.");
    await user.clear(field);
    await user.type(field, "Локальная правка листа.");
    await user.click(within(manual).getByRole("button", { name: "Сохранить" }));
    const alert = await within(manual).findByRole("alert");
    expect(alert).toHaveTextContent(/Лист изменился/u);
    expect(field).toHaveValue("Локальная правка листа.");
    await user.click(
      within(alert).getByRole("button", { name: "Скопировать текст" }),
    );
    expect(await within(manual).findByRole("status")).toHaveTextContent(
      /Не удалось скопировать|Текст скопирован/u,
    );
    await user.click(within(alert).getByRole("button", { name: "Повторить" }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "Правка листа" })).toBeNull();
    });
    await waitFor(async () => {
      const detail = await f.aliceClient.get<DictationTextDetailResponse>(
        `/api/dictation/texts/${note.text.id}`,
      );
      expect(detail.text.rawText).toBe("Локальная правка листа.");
    });
    expect(await screen.findByText("Сохранено")).toBeInTheDocument();

    expectCleanLogs(
      f,
      [
        INITIAL_SHEET_TEXT,
        "Внешняя правка листа.",
        "Локальная правка листа.",
        ALICE_FIRST_NAME,
        ALICE_USERNAME,
        String(ALICE_TELEGRAM_ID),
      ],
      [f.aliceInitData],
    );
  });
});

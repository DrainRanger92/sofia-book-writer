/**
 * e2e TMA (T-020, 007/T-005, 009/T-014, T-033): диктовка и текст на «Столе».
 *
 * Проверяется сквозной путь через настоящий HTTP API: текстовая диктовка без
 * активной главы уходит в `pending_dictations` с TTL и применяется один раз;
 * повтор с тем же `Idempotency-Key` не дублирует текст и прогоны; текстовая
 * заметка в шторке записи создаёт лист; голос в шторке записи сохраняет лист
 * без изменения главы; при квоте LLM текст сохраняется с предупреждением.
 */
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { PendingApplyResponse, PendingDictationState } from "@contracts";
import { DICTATION_QUOTA_NOTICE } from "../../../src/api/contracts.js";
import { PlanningError } from "../../../src/domain/errors.js";
import { PATHS } from "../paths";
import {
  chapterText,
  createBookViaApi,
  dictateTextViaApi,
  dictationTextDetail,
  expectCleanLogs,
  listDictationTexts,
  occurrences,
  seedBookWithChapter,
} from "./e2e-helpers";
import {
  ALICE_FIRST_NAME,
  ALICE_TELEGRAM_ID,
  ALICE_USERNAME,
  openTma,
  useTmaFixture,
} from "./e2e-harness";

const PENDING_RAW = "сырой отложенный текст";
const PENDING_TEXT = "Отложенный текст из TMA.";
const VOICE_RAW = "сырая расшифровка голоса";
const NOTE_RAW = "Заметка из шторки записи";
const RAW_TEXT = "сырой текст диктовки";
const QUOTA_RAW = "сырой текст при квоте";

const fixture = useTmaFixture();

async function countRuns(authorId: string): Promise<number> {
  const result = await fixture().app.database.pool.query<{ n: number }>(
    "select count(*)::int as n from dictation_runs where author_id = $1",
    [authorId],
  );
  return result.rows[0]?.n ?? 0;
}

/** Подменяет форматирование LLM у выбранных сырых текстов на `quota-exhausted`. */
function failFormattingWithQuota(
  f: ReturnType<typeof fixture>,
  rawTexts: readonly string[],
): void {
  const quota = new Set(rawTexts);
  const original = f.llm.formatTranscript.bind(f.llm);
  f.llm.formatTranscript = async (rawText) => {
    if (quota.has(rawText)) {
      throw new PlanningError("quota-exhausted");
    }
    return original(rawText);
  };
}

describe("e2e TMA: диктовка голосом и текстом", () => {
  it("текст TMA без активной главы сохраняется в pending и применяется один раз", async () => {
    const f = fixture();
    const { bookId, chapterId } = await seedBookWithChapter(
      f.aliceClient,
      "Книга первая",
      "Глава первая",
    );
    const emptyBook = await createBookViaApi(f.aliceClient, "Книга без глав");
    expect(emptyBook.isActive).toBe(true);

    f.script.formats.set(PENDING_RAW, PENDING_TEXT);
    const saved = await dictateTextViaApi(f.aliceClient, PENDING_RAW);
    expect(saved).toMatchObject({ status: "pending", chapter: null });
    expect(saved.pending?.words).toBe(
      PENDING_TEXT.trim().split(/\s+/u).length,
    );
    const state = await f.aliceClient.get<PendingDictationState>(
      "/api/dictation/pending",
    );
    expect(state.kind).toBe("active");

    await f.aliceClient.post(`/api/books/${bookId}/activate`);
    await f.aliceClient.post(`/api/chapters/${chapterId}/activate`);
    const applied = await f.aliceClient.post<PendingApplyResponse>(
      "/api/dictation/pending/apply",
      { chapterId },
    );
    expect(applied.kind).toBe("applied");
    expect((await chapterText(f.aliceClient, chapterId)).chapter.text).toBe(
      PENDING_TEXT,
    );
    const pendingAfter = await f.aliceClient.get<PendingDictationState>(
      "/api/dictation/pending",
    );
    expect(pendingAfter.kind).toBe("none");
    const again = await f.aliceClient.post<PendingApplyResponse>(
      "/api/dictation/pending/apply",
      { chapterId },
    );
    expect(again.kind).toBe("none");
    expect((await chapterText(f.aliceClient, chapterId)).chapter.text).toBe(
      PENDING_TEXT,
    );
    // Шторка записи «Стола» открывается на /dictation и не требует pending.
    const view = openTma({ fixture: f, initialEntries: [PATHS.dictation] });
    expect(
      await screen.findByRole("dialog", { name: "Новая запись" }),
    ).toBeInTheDocument();
    expect(view.router.state.location.pathname).toBe(PATHS.dictation);
    expect(f.asr.calls).toHaveLength(0);
    expect(f.uploader.requests).toHaveLength(0);
    expectCleanLogs(
      f,
      [
        "Книга первая",
        "Глава первая",
        "Книга без глав",
        PENDING_RAW,
        PENDING_TEXT,
        ALICE_FIRST_NAME,
        ALICE_USERNAME,
        String(ALICE_TELEGRAM_ID),
      ],
      [f.aliceInitData],
    );
  });

  it("текст из TMA и повтор с тем же Idempotency-Key не дублируют текст и прогоны; заметка создаёт лист", async () => {
    const f = fixture();
    const user = userEvent.setup();
    const { chapterId } = await seedBookWithChapter(
      f.aliceClient,
      "Книга вторая",
      "Глава вторая",
    );
    const author = await f.app.repositories.authors.findByTelegramId(
      ALICE_TELEGRAM_ID,
    );
    if (author === null) {
      throw new Error("e2e: автор не создан");
    }

    const raw = "Текст из TMA";
    const formatted = "Текст из TMA.";
    f.script.formats.set(raw, formatted);
    const first = await dictateTextViaApi(f.aliceClient, raw);
    expect(first.chapter?.text).toBe(formatted);
    const repeated = "Повтор по ключу";
    const key = "3f0f3e2c-6f0b-4f0a-9d3e-2b6a9f0d1111";
    const firstRepeat = await dictateTextViaApi(f.aliceClient, repeated, key);
    const runsAfterFirst = await countRuns(author.id);
    const secondRepeat = await dictateTextViaApi(f.aliceClient, repeated, key);
    expect(firstRepeat.status).toBe("ok");
    expect(secondRepeat).toEqual(firstRepeat);
    expect(await countRuns(author.id)).toBe(runsAfterFirst);
    const text = (await chapterText(f.aliceClient, chapterId)).chapter.text;
    expect(text).toBe(`${formatted}\n\n${repeated}`);
    expect(occurrences(text, repeated)).toBe(1);
    expect(occurrences(text, formatted)).toBe(1);

    // Текстовая заметка в шторке записи сохраняется листом без LLM/ASR.
    openTma({ fixture: f, initialEntries: [PATHS.dictation] });
    const dialog = await screen.findByRole("dialog", { name: "Новая запись" });
    await user.click(within(dialog).getByRole("tab", { name: "Текст" }));
    await user.type(within(dialog).getByLabelText("Текст записи"), NOTE_RAW);
    await user.click(within(dialog).getByRole("button", { name: "Готово" }));
    await waitFor(async () => {
      const list = await listDictationTexts(f.aliceClient);
      expect(list.items.some((item) => item.preview === NOTE_RAW)).toBe(true);
    });
    const noteItem = (await listDictationTexts(f.aliceClient)).items.find(
      (item) => item.preview === NOTE_RAW,
    );
    expect(noteItem?.state).toBe("draft");
    const noteDetail = await dictationTextDetail(
      f.aliceClient,
      noteItem?.id ?? "",
    );
    expect(noteDetail.text.rawText).toBe(NOTE_RAW);
    expect(noteDetail.text.target).toBeNull();
    expect(occurrences((await chapterText(f.aliceClient, chapterId)).chapter.text, formatted)).toBe(1);
    expect(f.uploader.requests).toHaveLength(0);
    expectCleanLogs(
      f,
      [
        "Книга вторая",
        "Глава вторая",
        raw,
        formatted,
        repeated,
        NOTE_RAW,
        ALICE_FIRST_NAME,
        ALICE_USERNAME,
        String(ALICE_TELEGRAM_ID),
      ],
      [f.aliceInitData],
    );
  });

  it("голос «Стола» сохраняет лист и не пишет в главу до прикрепления; квота LLM не дублирует текст", async () => {
    const f = fixture();
    const user = userEvent.setup();
    const { chapterId } = await seedBookWithChapter(
      f.aliceClient,
      "Книга квоты",
      "Глава квоты",
    );
    const author = await f.app.repositories.authors.findByTelegramId(
      ALICE_TELEGRAM_ID,
    );
    if (author === null) {
      throw new Error("e2e: автор не создан");
    }
    failFormattingWithQuota(f, [VOICE_RAW, RAW_TEXT, QUOTA_RAW]);
    f.script.transcripts.push(VOICE_RAW);
    openTma({ fixture: f, initialEntries: [PATHS.dictation] });
    const dialog = await screen.findByRole("dialog", { name: "Новая запись" });
    await user.click(
      await within(dialog).findByRole("button", { name: "Начать запись" }),
    );
    await user.click(await within(dialog).findByRole("button", { name: "Готово" }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "Новая запись" })).toBeNull();
    });
    await waitFor(async () => {
      expect((await listDictationTexts(f.aliceClient)).items).toHaveLength(1);
    });
    const voiceItem = (await listDictationTexts(f.aliceClient)).items[0];
    expect(voiceItem?.state).toBe("draft");
    expect(voiceItem?.target).toBeNull();
    expect((await chapterText(f.aliceClient, chapterId)).chapter.text).toBe("");
    await waitFor(async () => {
      const detail = await dictationTextDetail(
        f.aliceClient,
        voiceItem?.id ?? "",
      );
      expect(detail.text.formatStatus).toBe("failed");
    });
    expect(f.asr.calls).toHaveLength(1);
    expect(author.id).toBeTruthy();

    // Ошибка форматирования видна в оверлее листа: сырой текст не потерян.
    await user.click(
      document.querySelector<HTMLElement>(".desk-sheets__open")!,
    );
    const sheet = await screen.findByRole("dialog", { name: "Новая запись" });
    expect(
      await within(sheet).findByText(
        "Не удалось отформатировать — показываем как сказали.",
      ),
    ).toBeInTheDocument();
    expect(
      within(sheet).getByText(VOICE_RAW, { selector: ".sheet-overlay__text" }),
    ).toBeInTheDocument();

    // Текст при квоте — 200 с `formatted:false`; повтор с тем же ключом
    // возвращает сохранённый ответ и не добавляет текст второй раз.
    const key = "4b1f0d3c-5d7e-4f6a-8b9c-0d1e2f3a4b5c";
    const first = await dictateTextViaApi(f.aliceClient, RAW_TEXT, key);
    expect(first).toMatchObject({
      status: "ok",
      formatted: false,
      notice: DICTATION_QUOTA_NOTICE,
    });
    expect(first.chapter?.text).toBe(RAW_TEXT);
    const runsAfterFirst = await countRuns(author.id);
    const second = await dictateTextViaApi(f.aliceClient, RAW_TEXT, key);
    expect(second).toEqual(first);
    expect(await countRuns(author.id)).toBe(runsAfterFirst);
    const finalText = (await chapterText(f.aliceClient, chapterId)).chapter.text;
    expect(finalText).toBe(RAW_TEXT);
    expect(occurrences(finalText, RAW_TEXT)).toBe(1);
    expectCleanLogs(
      f,
      [
        "Книга квоты",
        "Глава квоты",
        VOICE_RAW,
        RAW_TEXT,
        QUOTA_RAW,
        ALICE_FIRST_NAME,
        ALICE_USERNAME,
        String(ALICE_TELEGRAM_ID),
      ],
      [f.aliceInitData],
    );
  });

  it("квота LLM без активной главы: pending с TTL применяется один раз", async () => {
    const f = fixture();
    const { bookId, chapterId } = await seedBookWithChapter(
      f.aliceClient,
      "Книга ожидания",
      "Глава ожидания",
    );
    await createBookViaApi(f.aliceClient, "Книга без глав");
    const rawText = "сырой отложенный текст";
    failFormattingWithQuota(f, [rawText]);
    const key = "5c2e1a4d-6e8f-4a7b-9c0d-1e2f3a4b5c6d";
    const first = await dictateTextViaApi(f.aliceClient, rawText, key);
    expect(first).toMatchObject({
      status: "pending",
      formatted: false,
      notice: DICTATION_QUOTA_NOTICE,
      chapter: null,
    });
    expect(first.pending?.words).toBe(3);
    expect(first.pending?.expiresAt).toBeTruthy();
    expect((await chapterText(f.aliceClient, chapterId)).chapter.text).toBe("");
    expect(await dictateTextViaApi(f.aliceClient, rawText, key)).toEqual(first);

    await f.aliceClient.post(`/api/books/${bookId}/activate`);
    await f.aliceClient.post(`/api/chapters/${chapterId}/activate`);
    const applied = await f.aliceClient.post<PendingApplyResponse>(
      "/api/dictation/pending/apply",
      { chapterId },
    );
    expect(applied.kind).toBe("applied");
    expect((await chapterText(f.aliceClient, chapterId)).chapter.text).toBe(
      rawText,
    );
    expectCleanLogs(
      f,
      [
        "Книга ожидания",
        "Глава ожидания",
        "Книга без глав",
        rawText,
        ALICE_FIRST_NAME,
        ALICE_USERNAME,
        String(ALICE_TELEGRAM_ID),
      ],
      [f.aliceInitData],
    );
  });
});

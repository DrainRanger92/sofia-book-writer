/**
 * e2e TMA «Стол»: чанковая запись и живая расшифровка на настоящем HTTP API
 * (specs/011-sofia-desk, T-020, T-034).
 *
 * Проверяется запись с реальным сервером `pg-mem` и фейковым микрофоном:
 * сессия записи, сегменты, живой текст после закрытия сегмента, пауза/
 * продолжение, «Готово» закрывает часть и сессию, лист появляется в ленте.
 * Сеть наружу, токены и `.env` не нужны.
 */
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { DictationTextsListResponse } from "@contracts";
import { buildEditPlan } from "../../../src/domain/edit-plan.js";
import { PATHS } from "../paths";
import {
  AI_EDIT_RECORD_START,
  AI_EDIT_RECORD_STOP,
} from "../desk/AiEditOverlay";
import { RECORD_PAUSE_LABEL, RECORD_RESUME_LABEL, RECORD_DONE_LABEL } from "../desk/RecordSheet";
import {
  dictateTextViaApi,
  dictationTextDetail,
  expectCleanLogs,
  listDictationTexts,
  seedBookWithChapter,
} from "./e2e-helpers";
import {
  ALICE_FIRST_NAME,
  ALICE_TELEGRAM_ID,
  ALICE_USERNAME,
  openTma,
  useTmaFixture,
} from "./e2e-harness";

const fixture = useTmaFixture();

const BOOK_TITLE = "Книга чанковой записи";
const CHAPTER_TITLE = "Глава записи";
const FIRST_FRAGMENT = "Первый фрагмент живой расшифровки.";
const SECOND_FRAGMENT = "Второй фрагмент после паузы.";

describe("e2e TMA: чанковая запись и живая расшифровка «Стола»", () => {
  it("режет запись на сегменты, показывает живой текст, сохраняет паузу/продолжение и создаёт лист", async () => {
    const f = fixture();
    const user = userEvent.setup();
    await seedBookWithChapter(f.aliceClient, BOOK_TITLE, CHAPTER_TITLE);
    const view = openTma({
      fixture: f,
      initialEntries: [PATHS.dictation],
    });

    const record = await screen.findByRole("dialog", { name: "Новая запись" });
    f.script.transcripts.push(FIRST_FRAGMENT);
    await user.click(
      await within(record).findByRole("button", { name: "Начать запись" }),
    );
    await within(record).findByRole("button", { name: RECORD_PAUSE_LABEL });
    await user.click(
      within(record).getByRole("button", { name: RECORD_PAUSE_LABEL }),
    );
    expect(
      await within(record).findByText(FIRST_FRAGMENT),
    ).toBeInTheDocument();
    expect(f.uploader.requests).toHaveLength(1);
    const firstUpload = f.uploader.requests[0]!;
    expect(firstUpload.path).toContain("/api/dictation/recordings/");
    expect(firstUpload.path).toMatch(/\/chunks$/u);
    expect(firstUpload.headers?.["X-Recording-Part"]).toBe("1");
    expect(firstUpload.headers?.["X-Chunk-Index"]).toBe("0");
    expect(Number(firstUpload.headers?.["X-Chunk-Duration-Sec"] ?? "0")).toBeGreaterThanOrEqual(1);

    // Пауза останавливает волну/таймер, но текст и сессия сохраняются.
    expect(record.querySelector(".desk-wave")).toHaveClass("waveform--paused");
    expect(record.querySelector(".desk-timer")?.textContent).toMatch(/^\d{2}:\d{2}$/u);

    // «Продолжить» начинает новый сегмент; следующая пауза добавляет второй
    // фрагмент в живой текст склейкой на сервере.
    f.script.transcripts.push(SECOND_FRAGMENT);
    await user.click(
      await within(record).findByRole("button", { name: RECORD_RESUME_LABEL }),
    );
    await within(record).findByRole("button", { name: RECORD_PAUSE_LABEL });
    await user.click(
      within(record).getByRole("button", { name: RECORD_PAUSE_LABEL }),
    );
    expect(
      await within(record).findByText(`${FIRST_FRAGMENT} ${SECOND_FRAGMENT}`),
    ).toBeInTheDocument();
    expect(f.uploader.requests).toHaveLength(2);
    expect(f.uploader.requests[1]?.headers?.["X-Chunk-Index"]).toBe("1");
    expect(f.uploader.requests[1]?.headers?.["X-Recording-Part"]).toBe("1");

    await user.click(
      within(record).getByRole("button", { name: RECORD_DONE_LABEL }),
    );
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "Новая запись" })).toBeNull();
    });

    const list = await listDictationTexts(f.aliceClient);
    expect(list.items).toHaveLength(1);
    const item = list.items[0]!;
    const detail = await dictationTextDetail(f.aliceClient, item.id);
    expect(detail.text.rawText).toBe(`${FIRST_FRAGMENT} ${SECOND_FRAGMENT}`);
    expect(detail.text.rawText).not.toContain("10 минут");
    const ribbonCard = await screen.findByText(detail.text.rawText, {
      selector: ".desk-sheets__text",
    });
    expect(ribbonCard.closest(".desk-sheets__item")).not.toBeNull();
    expect(document.getElementById("sheets")).not.toHaveAttribute("hidden");

    expectCleanLogs(
      f,
      [
        BOOK_TITLE,
        CHAPTER_TITLE,
        FIRST_FRAGMENT,
        SECOND_FRAGMENT,
        ALICE_FIRST_NAME,
        ALICE_USERNAME,
        String(ALICE_TELEGRAM_ID),
      ],
      [f.aliceInitData],
    );
    expect(view.router).toBeTruthy();
    expect((await f.aliceClient.get<DictationTextsListResponse>("/api/dictation/texts")).items).toHaveLength(1);
  });

  it("шторка записи и ИИ-правка в одном сеансе TMA используют один поток микрофона", async () => {
    const f = fixture();
    const user = userEvent.setup();
    const { chapterId } = await seedBookWithChapter(
      f.aliceClient,
      BOOK_TITLE,
      CHAPTER_TITLE,
    );
    await dictateTextViaApi(f.aliceClient, "Первый абзац.\n\nВторой абзац.");
    f.script.plan = async (input) =>
      buildEditPlan({
        summary: "Сокращает второй абзац.",
        operations: [
          {
            type: "shorten_paragraph",
            paragraphIndex: 1,
            text: "Второй кратко.",
          },
        ],
        chapterText: input.chapterText,
      });

    const view = openTma({
      fixture: f,
      initialEntries: [PATHS.dictation],
    });
    const record = await screen.findByRole("dialog", { name: "Новая запись" });
    const recordTranscript = "Голосовой лист для проверки микрофона.";
    f.script.transcripts.push(recordTranscript);
    await user.click(
      await within(record).findByRole("button", { name: "Начать запись" }),
    );
    await user.click(
      await within(record).findByRole("button", { name: RECORD_DONE_LABEL }),
    );
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "Новая запись" })).toBeNull();
    });
    expect(f.recorder.constraints).toHaveLength(1);
    const track = f.recorder.streams[0]?.tracks[0];
    expect(track?.stopped).toBe(false);

    // Переход в ИИ-правку в том же сеансе не запрашивает микрофон повторно.
    await view.router.navigate(PATHS.edit(chapterId));
    const dialog = await screen.findByRole("dialog", { name: "ИИ-правка" });
    const editTranscript = "Сократи второй абзац.";
    f.script.transcripts.push(editTranscript);
    await user.click(
      await within(dialog).findByRole("button", { name: AI_EDIT_RECORD_START }),
    );
    await user.click(
      await within(dialog).findByRole("button", { name: AI_EDIT_RECORD_STOP }),
    );
    await within(dialog).findByText("Второй кратко.");
    expect(f.recorder.constraints).toHaveLength(1);
    expect(f.recorder.streams).toHaveLength(1);
    expect(track?.stopped).toBe(false);
    expect(f.recorder.microphone).toBeDefined();

    expectCleanLogs(
      f,
      [
        BOOK_TITLE,
        CHAPTER_TITLE,
        recordTranscript,
        editTranscript,
        "Второй кратко.",
        "Первый абзац.",
        "Второй абзац.",
        ALICE_FIRST_NAME,
        ALICE_USERNAME,
        String(ALICE_TELEGRAM_ID),
      ],
      [f.aliceInitData],
    );
    f.recorder.microphone.release();
    expect(track?.stopped).toBe(true);
  });
});

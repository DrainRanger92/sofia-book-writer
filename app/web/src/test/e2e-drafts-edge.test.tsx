/**
 * E2E TMA (007/T-008, T-033): крайние случаи листов на «Столе».
 *
 * - удалённая целевая глава не ломает лист: он остаётся без цели и
 *   прикрепляется к выбранной главе через шторку «Куда прикрепить лист?»;
 * - голос без активной главы сохраняется с пустой целью и подтверждается
 *   черновиком, не меняя главы;
 * - `409 chapter_busy` при прикреплении сохраняет лист и текст, повтор
 *   дописывает ровно один раз; повтор подтверждения с тем же и новым
 *   `Idempotency-Key` не дублирует текст.
 */
import { randomUUID } from "node:crypto";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { DRAFT_SAVED_MESSAGE } from "../../../src/domain/dictation-texts.js";
import { ChapterBusyError } from "../../../src/domain/errors.js";
import { PATHS } from "../paths";
import {
  chapterText,
  confirmDictationTextViaApi,
  createBookViaApi,
  createChapterViaApi,
  dictationTextDetail,
  expectCleanLogs,
  listDictationTexts,
  occurrences,
  seedBookWithChapter,
  uploadAudioViaApi,
} from "./e2e-helpers";
import {
  ALICE_FIRST_NAME,
  ALICE_TELEGRAM_ID,
  ALICE_USERNAME,
  openTma,
  useTmaFixture,
} from "./e2e-harness";

const TARGET_RAW = "Текст удалённой целевой главы.";
const TARGET_TITLE = "Удаляемая глава";
const CHOSEN_TITLE = "Выбранная глава";
const MISSING_RAW = "Текст без активной главы.";
const BUSY_RAW = "Текст при занятой главе.";
const BUSY_TITLE = "Глава занята";
const REPEAT_RAW = "Текст для повтора ключа.";

const fixture = useTmaFixture();

async function authorIdOf(f: ReturnType<typeof fixture>): Promise<string> {
  const author = await f.app.repositories.authors.findByTelegramId(
    ALICE_TELEGRAM_ID,
  );
  if (author === null) {
    throw new Error("e2e: автор не создан");
  }
  return author.id;
}

async function openSheetCard(
  user: ReturnType<typeof userEvent.setup>,
  rawText: string,
): Promise<HTMLElement> {
  const preview = await screen.findByText(rawText, {
    selector: ".desk-sheets__text",
  });
  const card = preview.closest(".desk-sheets__item") as HTMLElement;
  await user.click(card.querySelector<HTMLElement>(".desk-sheets__open")!);
  return screen.findByRole("dialog", { name: "Новая запись" });
}

describe("e2e TMA: листы — удалённая глава, busy и идемпотентность", () => {
  it("удалённая целевая глава оставляет лист без цели, затем он прикрепляется к выбранной главе", async () => {
    const f = fixture();
    const user = userEvent.setup();

    const chosenBook = await createBookViaApi(f.aliceClient, "Книга выбора");
    const chosenStructure = await createChapterViaApi(
      f.aliceClient,
      chosenBook.id,
      CHOSEN_TITLE,
    );
    const chosenChapterId = chosenStructure.chapters[0]?.id ?? "";
    if (chosenChapterId === "") {
      throw new Error("e2e: выбранная глава не создана");
    }
    const { chapterId: deletedChapterId } = await seedBookWithChapter(
      f.aliceClient,
      "Книга с удаляемой главой",
      TARGET_TITLE,
    );
    f.script.transcripts.push(TARGET_RAW);
    const uploaded = await uploadAudioViaApi(f.uploader);
    expect(uploaded.status).toBe("recognized");
    expect(uploaded.text.target?.chapterId).toBe(deletedChapterId);

    const authorId = await authorIdOf(f);
    await f.app.chapters.deleteChapter(authorId, deletedChapterId);
    const detached = await dictationTextDetail(
      f.aliceClient,
      uploaded.text.id,
    );
    expect(detached.text.target).toBeNull();
    expect(
      (await chapterText(f.aliceClient, chosenChapterId)).chapter.text,
    ).toBe("");

    openTma({ fixture: f, initialEntries: [PATHS.drafts] });
    const sheet = await openSheetCard(user, TARGET_RAW);
    expect(
      await within(sheet).findByText(TARGET_RAW),
    ).toBeInTheDocument();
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
        name: new RegExp(CHOSEN_TITLE, "u"),
      }),
    );
    await waitFor(async () => {
      const written = await chapterText(f.aliceClient, chosenChapterId);
      expect(written.chapter.text).toBe(TARGET_RAW);
      expect(written.chapter.title).toBe(CHOSEN_TITLE);
    });
    expect(
      occurrences(
        (await chapterText(f.aliceClient, chosenChapterId)).chapter.text,
        TARGET_RAW,
      ),
    ).toBe(1);
    expect((await listDictationTexts(f.aliceClient)).items).toEqual([]);
    expectCleanLogs(
      f,
      [
        "Книга выбора",
        "Книга с удаляемой главой",
        TARGET_TITLE,
        CHOSEN_TITLE,
        TARGET_RAW,
        ALICE_FIRST_NAME,
        ALICE_USERNAME,
        String(ALICE_TELEGRAM_ID),
      ],
      [f.aliceInitData],
    );
  });

  it("голос без активной главы сохраняется с пустой целью и подтверждается черновиком, не меняя главы", async () => {
    const f = fixture();
    const { chapterId } = await seedBookWithChapter(
      f.aliceClient,
      "Книга с главой",
      "Глава с текстом",
    );
    const authorId = await authorIdOf(f);
    await f.app.chapters.appendToChapter(authorId, chapterId, "Текст главы.");
    await createBookViaApi(f.aliceClient, "Книга без глав");

    f.script.transcripts.push(MISSING_RAW);
    const uploaded = await uploadAudioViaApi(f.uploader);
    expect(uploaded.status).toBe("recognized");
    expect(uploaded.text.rawText).toBe(MISSING_RAW);
    expect(uploaded.text.target).toBeNull();
    const beforeChapter = await chapterText(f.aliceClient, chapterId);

    const confirmed = await confirmDictationTextViaApi(
      f.aliceClient,
      uploaded.text.id,
      { variant: "raw" },
    );
    expect(confirmed.kind).toBe("draft_saved");
    if (confirmed.kind !== "draft_saved") {
      throw new Error("ожидался draft_saved");
    }
    expect(confirmed.message).toBe(DRAFT_SAVED_MESSAGE);
    expect(confirmed.text.state).toBe("draft");
    expect(confirmed.text.rawText).toBe(MISSING_RAW);
    expect(confirmed.text.target).toBeNull();
    expect((await chapterText(f.aliceClient, chapterId)).chapter.text).toBe(
      beforeChapter.chapter.text,
    );
    const detail = await dictationTextDetail(f.aliceClient, uploaded.text.id);
    expect(detail.text.state).toBe("draft");
    expect(detail.text.target).toBeNull();
    const list = await listDictationTexts(f.aliceClient);
    expect(list.items.map((item) => item.id)).toEqual([uploaded.text.id]);
    expect(list.items[0]?.state).toBe("draft");
    expectCleanLogs(
      f,
      [
        "Книга с главой",
        "Книга без глав",
        "Глава с текстом",
        "Текст главы.",
        MISSING_RAW,
        ALICE_FIRST_NAME,
        ALICE_USERNAME,
        String(ALICE_TELEGRAM_ID),
      ],
      [f.aliceInitData],
    );
  });

  it("409 chapter_busy сохраняет лист и текст, повтор прикрепляет один раз; повтор подтверждения идемпотентен", async () => {
    const f = fixture();
    const user = userEvent.setup();
    const { chapterId } = await seedBookWithChapter(
      f.aliceClient,
      "Книга занятости",
      BUSY_TITLE,
    );
    f.script.transcripts.push(BUSY_RAW);
    const uploaded = await uploadAudioViaApi(f.uploader);
    expect(uploaded.text.rawText).toBe(BUSY_RAW);

    openTma({ fixture: f, initialEntries: [PATHS.drafts] });
    const sheet = await openSheetCard(user, BUSY_RAW);
    await user.click(
      await within(sheet).findByRole("button", {
        name: "Прикрепить к книге или главе…",
      }),
    );
    const picker = await screen.findByRole("dialog", {
      name: "Куда прикрепить лист?",
    });
    const row = await within(picker).findByRole("button", {
      name: new RegExp(BUSY_TITLE, "u"),
    });

    const originalAppend = f.app.chapters.appendToChapter.bind(f.app.chapters);
    let busyOnce = true;
    f.app.chapters.appendToChapter = async (ownerId, targetId, addition) => {
      if (busyOnce) {
        busyOnce = false;
        throw new ChapterBusyError();
      }
      return originalAppend(ownerId, targetId, addition);
    };

    await user.click(row);
    expect(
      await screen.findByText("Глава меняется слишком часто. Попробуйте ещё раз."),
    ).toBeInTheDocument();
    expect((await chapterText(f.aliceClient, chapterId)).chapter.text).toBe("");
    const afterBusyList = await listDictationTexts(f.aliceClient);
    expect(afterBusyList.items).toHaveLength(1);
    expect(afterBusyList.items[0]?.state).toBe("unconfirmed");
    expect(afterBusyList.items[0]?.preview).toBe(BUSY_RAW);

    // Повтор прикрепления дописывает текст ровно один раз.
    await user.click(row);
    await waitFor(async () => {
      const afterRetry = await chapterText(f.aliceClient, chapterId);
      expect(afterRetry.chapter.text).toBe(BUSY_RAW);
      expect(occurrences(afterRetry.chapter.text, BUSY_RAW)).toBe(1);
    });
    await waitFor(async () => {
      expect((await listDictationTexts(f.aliceClient)).items).toEqual([]);
    });

    // Отдельная запись: повтор подтверждения с тем же/новым ключом не дублирует.
    f.script.transcripts.push(REPEAT_RAW);
    const repeatUpload = await uploadAudioViaApi(f.uploader);
    const key = randomUUID();
    const first = await confirmDictationTextViaApi(
      f.aliceClient,
      repeatUpload.text.id,
      { variant: "raw" },
      key,
    );
    expect(first.kind).toBe("appended");
    const afterFirst = `${BUSY_RAW}\n\n${REPEAT_RAW}`;
    expect((await chapterText(f.aliceClient, chapterId)).chapter.text).toBe(
      afterFirst,
    );
    const replay = await confirmDictationTextViaApi(
      f.aliceClient,
      repeatUpload.text.id,
      { variant: "raw" },
      key,
    );
    expect(replay).toEqual(first);
    expect((await chapterText(f.aliceClient, chapterId)).chapter.text).toBe(
      afterFirst,
    );
    const anotherKey = await confirmDictationTextViaApi(
      f.aliceClient,
      repeatUpload.text.id,
      { variant: "raw" },
      randomUUID(),
    );
    expect(anotherKey.kind).toBe("appended");
    const finalText = (await chapterText(f.aliceClient, chapterId)).chapter.text;
    expect(finalText).toBe(afterFirst);
    expect(occurrences(finalText, REPEAT_RAW)).toBe(1);
    expect(occurrences(finalText, BUSY_RAW)).toBe(1);
    expectCleanLogs(
      f,
      [
        "Книга занятости",
        BUSY_TITLE,
        BUSY_RAW,
        REPEAT_RAW,
        ALICE_FIRST_NAME,
        ALICE_USERNAME,
        String(ALICE_TELEGRAM_ID),
      ],
      [f.aliceInitData],
    );
  });
});

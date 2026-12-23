/**
 * E2E TMA (007/T-008, T-033): голосовая запись в «Новую запись» и лента
 * «Листы» на настоящем HTTP API: сегменты уходят чанками, расшифровка идёт
 * через ASR, фоновая очередь форматирует лист, глава до прикрепления не
 * меняется, а прикрепление «Отформатировал»/«Как сказал» дописывает вариант
 * один раз и обновляет кэши.
 */
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { ChapterStructure, ChapterTextResponse } from "@contracts";
import { PATHS } from "../paths";
import { queryKeys } from "../api/query";
import { deferred } from "./fakes";
import {
  chapterText,
  chapterTextBlock,
  dictationTextDetail,
  expectCleanLogs,
  formatDictationTextViaApi,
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

const CHAPTER_TITLE = "Глава голоса";
const INITIAL_TEXT = "Начальный текст.";
const VOICE_RAW = "сырая голосовая диктовка";
const VOICE_RAW_SECOND = "вторая голосовая диктовка";
const FORMATTED_ONE = "Отформатированная первая диктовка.";
const FORMATTED_RAW = "сырой текст для форматирования";
const FORMATTED_TEXT = "Отформатированный текст для главы.";
const RAW_ONLY = "Второй исходный текст.";

const fixture = useTmaFixture();

function wordsOf(text: string): number {
  const trimmed = text.trim();
  return trimmed === "" ? 0 : trimmed.split(/\s+/u).length;
}

async function authorIdOf(f: ReturnType<typeof fixture>): Promise<string> {
  const author = await f.app.repositories.authors.findByTelegramId(
    ALICE_TELEGRAM_ID,
  );
  if (author === null) {
    throw new Error("e2e: автор не создан");
  }
  return author.id;
}

async function waitFormatReady(
  f: ReturnType<typeof fixture>,
  textId: string,
): Promise<void> {
  await waitFor(async () => {
    const detail = await dictationTextDetail(f.aliceClient, textId);
    expect(detail.text.formatStatus).toBe("ready");
  });
}

async function recordVoice(
  user: ReturnType<typeof userEvent.setup>,
  raw: string,
  fixtureRef: ReturnType<typeof fixture>,
): Promise<void> {
  const dialog = await screen.findByRole("dialog", { name: "Новая запись" });
  fixtureRef.script.transcripts.push(raw);
  await user.click(
    await within(dialog).findByRole("button", { name: "Начать запись" }),
  );
  await user.click(
    await within(dialog).findByRole("button", { name: "Готово" }),
  );
  await waitFor(() => {
    expect(screen.queryByRole("dialog", { name: "Новая запись" })).toBeNull();
  });
}

describe("e2e TMA: листы голосовой записи", () => {
  it("голос «Стола»: «Готово» создаёт лист и не меняет главу; форматирование с задержкой LLM не блокирует следующую запись", async () => {
    const f = fixture();
    const user = userEvent.setup();
    const { bookId, chapterId } = await seedBookWithChapter(
      f.aliceClient,
      "Книга голоса",
      CHAPTER_TITLE,
    );
    const authorId = await authorIdOf(f);
    await f.app.chapters.appendToChapter(authorId, chapterId, INITIAL_TEXT);
    const chapterBefore = await chapterText(f.aliceClient, chapterId);
    expect(chapterBefore.chapter.text).toBe(INITIAL_TEXT);
    expect(chapterBefore.chapter.wordCount).toBe(wordsOf(INITIAL_TEXT));

    const formatStarted = deferred<void>();
    const formatGate = deferred<void>();
    const originalFormat = f.llm.formatTranscript.bind(f.llm);
    f.llm.formatTranscript = async (rawText) => {
      if (rawText === VOICE_RAW) {
        formatStarted.resolve(undefined);
        await formatGate.promise;
      }
      return originalFormat(rawText);
    };
    f.script.formats.set(VOICE_RAW, FORMATTED_ONE);

    try {
      const view = openTma({ fixture: f, initialEntries: [PATHS.dictation] });
      await recordVoice(user, VOICE_RAW, f);
      await waitFor(() => {
        expect(document.querySelector(".desk-sheets__open")).not.toBeNull();
      });
      expect(
        await screen.findByText(VOICE_RAW, { selector: ".desk-sheets__text" }),
      ).toBeInTheDocument();

      const afterFirstVoice = await chapterText(f.aliceClient, chapterId);
      expect(afterFirstVoice.chapter.text).toBe(INITIAL_TEXT);
      expect(afterFirstVoice.chapter.wordCount).toBe(
        chapterBefore.chapter.wordCount,
      );
      const structureAfterFirst = await f.aliceClient.get<ChapterStructure>(
        `/api/books/${bookId}/chapters`,
      );
      expect(
        structureAfterFirst.chapters.find((entry) => entry.id === chapterId)
          ?.wordCount,
      ).toBe(chapterBefore.chapter.wordCount);
      expect(structureAfterFirst.totalWords).toBe(
        chapterBefore.chapter.wordCount,
      );

      const listAfterFirst = await listDictationTexts(f.aliceClient);
      expect(listAfterFirst.items).toHaveLength(1);
      const firstItem = listAfterFirst.items[0];
      expect(firstItem?.preview).toBe(VOICE_RAW);
      expect(firstItem?.state).toBe("draft");
      // Лист записи не привязан к главе до явного прикрепления.
      expect(firstItem?.target).toBeNull();
      const firstDetail = await dictationTextDetail(
        f.aliceClient,
        firstItem?.id ?? "",
      );
      expect(firstDetail.text.rawText).toBe(VOICE_RAW);

      // LLM ещё не ответил: фоновая очередь ждёт, следующая запись доступна.
      await formatStarted.promise;
      expect(f.llm.formatted).not.toContain(VOICE_RAW);
      await view.router.navigate(PATHS.dictation);
      await recordVoice(user, VOICE_RAW_SECOND, f);
      await waitFor(async () => {
        expect((await listDictationTexts(f.aliceClient)).items).toHaveLength(2);
      });
      const afterSecondVoice = await chapterText(f.aliceClient, chapterId);
      expect(afterSecondVoice.chapter.text).toBe(INITIAL_TEXT);
      expect(afterSecondVoice.chapter.wordCount).toBe(
        chapterBefore.chapter.wordCount,
      );
      const listAfterSecond = await listDictationTexts(f.aliceClient);
      expect(
        listAfterSecond.items.map((item) => item.preview).sort(),
      ).toEqual([VOICE_RAW, VOICE_RAW_SECOND].sort());
      expect(f.asr.calls).toHaveLength(2);

      formatGate.resolve(undefined);
      await waitFormatReady(f, firstItem?.id ?? "");
      const ready = await dictationTextDetail(
        f.aliceClient,
        firstItem?.id ?? "",
      );
      expect(ready.text.formatStatus).toBe("ready");
      expect(ready.text.formattedText).toBe(FORMATTED_ONE);
      expect(ready.text.rawText).toBe(VOICE_RAW);
      expect((await chapterText(f.aliceClient, chapterId)).chapter.text).toBe(
        INITIAL_TEXT,
      );
      expect(
        f.logs.entries.some((entry) => entry.fields.status === "ready"),
      ).toBe(true);

      expectCleanLogs(
        f,
        [
          VOICE_RAW,
          VOICE_RAW_SECOND,
          FORMATTED_ONE,
          INITIAL_TEXT,
          CHAPTER_TITLE,
          "Книга голоса",
          ALICE_FIRST_NAME,
          ALICE_USERNAME,
          String(ALICE_TELEGRAM_ID),
        ],
        [f.aliceInitData],
      );
    } finally {
      formatGate.resolve(undefined);
    }
  });

  it("после ready лист прикрепляется к главе вариантами «Отформатировал» и «Как сказал» один раз и обновляет кэши", async () => {
    const f = fixture();
    const user = userEvent.setup();
    const { bookId, chapterId } = await seedBookWithChapter(
      f.aliceClient,
      "Книга листов",
      CHAPTER_TITLE,
    );
    const authorId = await authorIdOf(f);
    await f.app.chapters.appendToChapter(authorId, chapterId, INITIAL_TEXT);

    f.script.transcripts.push(FORMATTED_RAW);
    f.script.formats.set(FORMATTED_RAW, FORMATTED_TEXT);
    const firstVoice = await uploadAudioViaApi(f.uploader);
    expect(firstVoice.status).toBe("recognized");
    expect(firstVoice.text.rawText).toBe(FORMATTED_RAW);
    f.script.transcripts.push(RAW_ONLY);
    const secondVoice = await uploadAudioViaApi(f.uploader);
    expect(secondVoice.text.rawText).toBe(RAW_ONLY);
    await formatDictationTextViaApi(f.aliceClient, firstVoice.text.id);
    await waitFormatReady(f, firstVoice.text.id);

    const view = openTma({
      fixture: f,
      initialEntries: [PATHS.chapter(chapterId)],
    });
    expect(await screen.findByRole("dialog", { name: CHAPTER_TITLE })).toBeInTheDocument();
    await waitFor(() => {
      expect(chapterTextBlock().textContent).toBe(INITIAL_TEXT);
    });
    await view.router.navigate(PATHS.drafts);
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    await waitFor(() => {
      expect(document.querySelectorAll(".desk-sheets__item")).toHaveLength(2);
    });

    // Лист с готовым форматированием: выбираем «Отформатировал» и прикрепляем.
    const firstPreview = await screen.findByText(FORMATTED_RAW, {
      selector: ".desk-sheets__text",
    });
    const firstCard = firstPreview.closest(".desk-sheets__item") as HTMLElement;
    await user.click(firstCard.querySelector<HTMLElement>(".desk-sheets__open")!);
    const sheet = await screen.findByRole("dialog", { name: "Без названия" });
    await user.click(
      await within(sheet).findByRole("tab", { name: "Отформатировал" }),
    );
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
    const expectedAfterFormatted = `${INITIAL_TEXT}\n\n${FORMATTED_TEXT}`;
    await waitFor(async () => {
      expect(
        (await chapterText(f.aliceClient, chapterId)).chapter.text,
      ).toBe(expectedAfterFormatted);
    });
    expect(
      occurrences(
        (await chapterText(f.aliceClient, chapterId)).chapter.text,
        FORMATTED_TEXT,
      ),
    ).toBe(1);
    expect((await listDictationTexts(f.aliceClient)).items.map((item) => item.id)).toEqual([
      secondVoice.text.id,
    ]);

    // Кэш главы и структуры обновлён прикреплением.
    await waitFor(() => {
      const chapterCache = view.queryClient.getQueryData<ChapterTextResponse>(
        queryKeys.chapter(chapterId),
      );
      expect(chapterCache?.chapter.text).toBe(expectedAfterFormatted);
      const structureCache = view.queryClient.getQueryData<ChapterStructure>(
        queryKeys.structure(bookId),
      );
      expect(
        structureCache?.chapters.find((entry) => entry.id === chapterId)
          ?.wordCount,
      ).toBe(wordsOf(expectedAfterFormatted));
      expect(structureCache?.totalWords).toBe(wordsOf(expectedAfterFormatted));
    });

    // Второй лист: вариант «Как сказал» по умолчанию.
    await waitFor(() => {
      expect(document.querySelectorAll(".desk-sheets__item")).toHaveLength(1);
    });
    const secondPreview = await screen.findByText(RAW_ONLY, {
      selector: ".desk-sheets__text",
    });
    const secondCard = secondPreview.closest(".desk-sheets__item") as HTMLElement;
    await user.click(secondCard.querySelector<HTMLElement>(".desk-sheets__open")!);
    const secondSheet = await screen.findByRole("dialog", { name: "Без названия" });
    await user.click(
      await within(secondSheet).findByRole("button", {
        name: "Прикрепить к книге или главе…",
      }),
    );
    const secondPicker = await screen.findByRole("dialog", {
      name: "Куда прикрепить лист?",
    });
    await user.click(
      await within(secondPicker).findByRole("button", {
        name: new RegExp(CHAPTER_TITLE, "u"),
      }),
    );
    const finalText = `${expectedAfterFormatted}\n\n${RAW_ONLY}`;
    await waitFor(async () => {
      expect(
        (await chapterText(f.aliceClient, chapterId)).chapter.text,
      ).toBe(finalText);
    });
    expect(occurrences(finalText, RAW_ONLY)).toBe(1);
    expect(occurrences(finalText, FORMATTED_TEXT)).toBe(1);
    await waitFor(async () => {
      expect((await listDictationTexts(f.aliceClient)).items).toEqual([]);
    });

    // Экран главы показывает обновлённый текст без расхождения с кэшем.
    await view.router.navigate(PATHS.chapter(chapterId));
    await waitFor(() => {
      expect(chapterTextBlock().textContent).toBe(finalText);
    });
    expect(
      view.queryClient.getQueryData<ChapterTextResponse>(
        queryKeys.chapter(chapterId),
      )?.chapter.text,
    ).toBe(finalText);

    expectCleanLogs(
      f,
      [
        INITIAL_TEXT,
        FORMATTED_RAW,
        FORMATTED_TEXT,
        RAW_ONLY,
        CHAPTER_TITLE,
        "Книга листов",
        ALICE_FIRST_NAME,
        ALICE_USERNAME,
        String(ALICE_TELEGRAM_ID),
      ],
      [f.aliceInitData],
    );
    expect(f.messaging.documents).toHaveLength(0);
    expect(secondVoice.text.id).toBeTruthy();
  });
});

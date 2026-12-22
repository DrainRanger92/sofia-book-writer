/**
 * Сквозной e2e TMA (T-020, T-033): US-1…US-7 через «Стол» на реальном HTTP
 * API (`pg-mem`) и фейковых внешних портах (ASR/LLM/Telegram/микрофон).
 *
 * Путь автора: открытие приложения → создание книги и трёх глав → голосовая
 * запись листом → прикрепление к главе → текстовая заметка листом →
 * ИИ-правка и отмена → экспорт книги Markdown/DOCX в чат → пустая книга →
 * переключение активной книги. Сети, токенов и `.env` нет.
 */
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import {
  render,
  screen,
  waitFor,
  within,
  type RenderResult,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BooksResponse, ChapterStructure } from "@contracts";
import { DOCX_MIME_TYPE } from "../../../src/adapters/export/docx.js";
import { MARKDOWN_MIME_TYPE } from "../../../src/adapters/export/markdown.js";
import { buildEditPlan } from "../../../src/domain/edit-plan.js";
import { buildSignedInitData } from "../../../test/helpers/init-data.js";
import {
  AI_EDIT_APPLY_LABEL,
  AI_EDIT_APPLIED_TOAST,
  AI_EDIT_FIELD_LABEL,
  AI_EDIT_TAB_TEXT,
  AI_EDIT_UNDO_DONE_TOAST,
  AI_EDIT_UNDO_LABEL,
} from "../desk/AiEditOverlay";
import { wordsLabel } from "../lib/words";
import { PATHS } from "../paths";
import { App } from "../App";
import {
  ALICE_FIRST_NAME,
  ALICE_TELEGRAM_ID,
  ALICE_USERNAME,
  createAuthorClient,
  openTma,
  useTmaFixture,
  type TmaE2EFixture,
} from "./e2e-harness";
import {
  chapterText,
  chapterTextBlock,
  expectCleanLogs,
  seedBookWithChapter,
} from "./e2e-helpers";
import { fakeTelegram } from "./fakes";

const BOOK_TITLE = "Роман о Софии";
const EMPTY_BOOK_TITLE = "Пустая книга";
const CHAPTER_TITLES = ["Начало", "Середина", "Финал"] as const;

const VOICE_RAW = "сырая голосовая диктовка";
const NOTE_RAW = "Заметка автора в мини-приложении";
const EDITED_PARAGRAPH = "Короткий второй абзац.";
const EDIT_SUMMARY = "Сокращает второй абзац.";
const EDIT_INSTRUCTION = "Сократи второй абзац";
/** Та же дата, что у сервера экспорта в e2e-harness: имя файла детерминировано. */
const EXPORTED_AT = new Date("2026-02-14T23:30:00.000Z");
/** Telegram id подделанной подписи: сервер не должен создать такого автора. */
const FORGED_TELEGRAM_ID = 919_999;

const fixture = useTmaFixture();

afterEach(() => {
  vi.unstubAllGlobals();
});

/** Подменяет только `new Date()` без аргументов (часы предпросмотра TMA). */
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

function requireFixture(): TmaE2EFixture {
  return fixture();
}

describe("e2e TMA: открытие мини-приложения и initData", () => {
  it("App открывается с валидным initData и не пускает с поддельным", async () => {
    const { server, aliceClient, aliceInitData } = requireFixture();

    const valid = renderAppHook(aliceClient, fakeTelegram(aliceInitData));
    expect(
      await screen.findByRole("main", { name: "Стол" }),
    ).toBeInTheDocument();
    expect(
      await screen.findByRole("button", { name: "Создать книгу" }),
    ).toHaveClass("desk-cloud", "desk-cloud--empty");
    valid.unmount();

    const forgedInitData = buildSignedInitData({
      userId: FORGED_TELEGRAM_ID,
      firstName: "Подделка",
      username: "forged",
      hash: "00".repeat(32),
    });
    const forged = renderAppHook(
      createAuthorClient({ server }, forgedInitData),
      fakeTelegram(forgedInitData),
    );
    expect(
      await screen.findByRole("heading", { level: 1, name: "Откройте из бота" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("main", { name: "Стол" })).toBeNull();
    forged.unmount();

    expect(
      await requireFixture().app.repositories.authors.findByTelegramId(
        FORGED_TELEGRAM_ID,
      ),
    ).toBeNull();
  });
});

/** Рендер настоящего `<App>`: валидный/поддельный initData без подмены экранов. */
function renderAppHook(
  client: TmaE2EFixture["aliceClient"],
  telegram: ReturnType<typeof fakeTelegram>,
): RenderResult {
  window.history.replaceState({}, "", "/toc");
  return render(<App telegram={telegram} client={client} />);
}

function wordsOf(text: string): number {
  const trimmed = text.trim();
  return trimmed === "" ? 0 : trimmed.split(/\s+/u).length;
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

async function recordVoiceAndGetSheet(
  user: ReturnType<typeof userEvent.setup>,
  f: TmaE2EFixture,
  raw: string,
): Promise<HTMLElement> {
  f.script.transcripts.push(raw);
  await user.click(await screen.findByRole("button", { name: "Начать запись" }));
  await user.click(await screen.findByRole("button", { name: "Готово" }));
  await waitFor(() => {
    expect(screen.queryByRole("dialog", { name: "Новая запись" })).toBeNull();
  });
  const preview = await screen.findByText(raw, {
    selector: ".desk-sheets__text",
  });
  return preview.closest(".desk-sheets__item") as HTMLElement;
}

async function attachCardToChapter(
  user: ReturnType<typeof userEvent.setup>,
  card: HTMLElement,
  chapterTitle: string,
): Promise<void> {
  await user.click(card.querySelector<HTMLElement>(".desk-sheets__open")!);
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
      name: new RegExp(chapterTitle, "u"),
    }),
  );
}

describe("e2e TMA: основной путь автора через «Стол»", () => {
  it("создаёт книгу и главы, записывает голос и заметку листами, правит и отменяет, экспортирует книгу", async () => {
    const f = requireFixture();
    const user = userEvent.setup();
    const view = openTma({ fixture: f });

    // --- «Стол» открывается с валидным initData и пустым облачком.
    expect(
      await screen.findByRole("main", { name: "Стол" }),
    ).toBeInTheDocument();
    const emptyCloud = await screen.findByRole("button", { name: "Создать книгу" });
    await user.click(emptyCloud);
    const newBookDialog = await screen.findByRole("dialog", { name: "Новая книга" });
    await user.type(
      within(newBookDialog).getByLabelText("Название книги"),
      BOOK_TITLE,
    );
    await user.click(
      within(newBookDialog).getByRole("button", { name: "Создать" }),
    );
    await waitFor(() => {
      expect(bookCard(BOOK_TITLE)).toBeInTheDocument();
    });

    // --- Три главы книги; активной становится последняя созданная.
    for (const title of CHAPTER_TITLES) {
      await user.click(
        within(bookCard(BOOK_TITLE)).getByRole("button", {
          name: "＋ Новая глава",
        }),
      );
      const chapterDialog = await screen.findByRole("dialog", {
        name: "Добавить главу",
      });
      await user.type(
        within(chapterDialog).getByLabelText("Название главы"),
        title,
      );
      await user.click(
        within(chapterDialog).getByRole("button", { name: "Добавить главу" }),
      );
      await waitFor(() => {
        expect(screen.queryByRole("dialog")).toBeNull();
      });
      expect(
        await screen.findByRole("button", {
          name: new RegExp(`\\. ${title}$`, "u"),
        }),
      ).toBeInTheDocument();
    }
    expect(
      bookCard(BOOK_TITLE).querySelector(".desk-book__meta"),
    ).toHaveTextContent("3 главы · 0 слов");

    // Открытие «Начало» активирует главу и показывает оверлей главы.
    await user.click(screen.getByRole("button", { name: "1. Начало" }));
    const chapterOverlay = await screen.findByRole("dialog", { name: "Начало" });
    expect(
      await within(chapterOverlay).findByText(
        "Глава пока пустая. Нажмите «Править текст», чтобы написать.",
      ),
    ).toBeInTheDocument();
    const books = await f.aliceClient.get<BooksResponse>("/api/books");
    const bookId = books.books.find((book) => book.title === BOOK_TITLE)?.id ?? "";
    const structure = await f.aliceClient.get<ChapterStructure>(
      `/api/books/${bookId}/chapters`,
    );
    const startChapterId =
      structure.chapters.find((chapter) => chapter.title === "Начало")?.id ?? "";
    expect(structure.activeChapterId).toBe(startChapterId);

    // --- Голосовая запись: «Готово» создаёт лист и не меняет главу.
    await view.router.navigate(PATHS.dictation);
    const voiceSheet = await recordVoiceAndGetSheet(user, f, VOICE_RAW);
    expect(f.uploader.requests).toHaveLength(1);
    expect(f.uploader.requests[0]?.contentType).toContain("audio/webm");
    expect(
      f.uploader.requests[0]?.headers?.["X-Recording-Part"],
    ).toBe("1");
    expect(f.asr.calls).toHaveLength(1);
    expect(f.asr.calls[0]?.mimeType).toContain("audio/webm");
    expect((f.asr.calls[0]?.data.length ?? 0)).toBeGreaterThan(0);
    expect(f.messaging.documents).toHaveLength(0);
    expect((await chapterText(f.aliceClient, startChapterId)).chapter.text).toBe("");

    await attachCardToChapter(user, voiceSheet, "Начало");
    await waitFor(async () => {
      expect(
        (await chapterText(f.aliceClient, startChapterId)).chapter.text,
      ).toBe(VOICE_RAW);
    });

    // --- Текстовая заметка: второй лист прикрепляется к той же главе.
    await view.router.navigate(PATHS.dictation);
    const record = await screen.findByRole("dialog", { name: "Новая запись" });
    await user.click(await within(record).findByRole("tab", { name: "Текст" }));
    await user.type(within(record).getByLabelText("Текст записи"), NOTE_RAW);
    await user.click(within(record).getByRole("button", { name: "Готово" }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "Новая запись" })).toBeNull();
    });
    const notePreview = await screen.findByText(NOTE_RAW, {
      selector: ".desk-sheets__text",
    });
    await attachCardToChapter(
      user,
      notePreview.closest(".desk-sheets__item") as HTMLElement,
      "Начало",
    );
    const fullText = `${VOICE_RAW}\n\n${NOTE_RAW}`;
    await waitFor(async () => {
      expect(
        (await chapterText(f.aliceClient, startChapterId)).chapter.text,
      ).toBe(fullText);
    });

    // Оверлей главы показывает оба абзаца и объём.
    await view.router.navigate(PATHS.chapter(startChapterId));
    const chapterAgain = await screen.findByRole("dialog", { name: "Начало" });
    await waitFor(() => {
      expect(chapterTextBlock().textContent).toBe(fullText);
    });
    expect(
      within(chapterAgain).getByText(`${wordsLabel(wordsOf(fullText))} · ${BOOK_TITLE}`),
    ).toBeInTheDocument();

    // --- ИИ-правка второго абзаца: предпросмотр «До»/«После» и применение.
    f.script.plan = async (input) =>
      buildEditPlan({
        summary: EDIT_SUMMARY,
        operations: [
          { type: "shorten_paragraph", paragraphIndex: 1, text: EDITED_PARAGRAPH },
        ],
        chapterText: input.chapterText,
      });
    await view.router.navigate(PATHS.edit(startChapterId));
    const aiDialog = await screen.findByRole("dialog", { name: "ИИ-правка" });
    await user.click(await within(aiDialog).findByRole("tab", { name: AI_EDIT_TAB_TEXT }));
    await user.type(
      within(aiDialog).getByRole("textbox", { name: AI_EDIT_FIELD_LABEL }),
      EDIT_INSTRUCTION,
    );
    await user.click(
      within(aiDialog).getByRole("button", { name: AI_EDIT_APPLY_LABEL }),
    );
    expect(await within(aiDialog).findByText(EDITED_PARAGRAPH)).toBeInTheDocument();
    expect(within(aiDialog).getByText(NOTE_RAW)).toBeInTheDocument();
    await user.click(
      within(aiDialog).getByRole("button", { name: AI_EDIT_APPLY_LABEL }),
    );
    const afterEdit = `${VOICE_RAW}\n\n${EDITED_PARAGRAPH}`;
    await waitFor(() => {
      expect(view.router.state.location.pathname).toBe(
        PATHS.chapter(startChapterId),
      );
    });
    await waitFor(() => {
      expect(chapterTextBlock().textContent).toBe(afterEdit);
    });

    // «Отменить» в тосте возвращает прежний текст главы.
    expect(await screen.findByText(AI_EDIT_APPLIED_TOAST)).toBeInTheDocument();
    await user.click(
      await screen.findByRole("button", { name: AI_EDIT_UNDO_LABEL }),
    );
    await waitFor(() => {
      expect(chapterTextBlock().textContent).toBe(fullText);
    });
    expect(await screen.findByText(AI_EDIT_UNDO_DONE_TOAST)).toBeInTheDocument();
    expect(
      (await chapterText(f.aliceClient, startChapterId)).chapter.text,
    ).toBe(fullText);

    // --- Экспорт книги: Markdown и DOCX уходят в чат с именами из предпросмотра.
    stubPreviewDate(EXPORTED_AT);
    await view.router.navigate(
      `${PATHS.export}?bookId=${bookId}&chapterId=${startChapterId}`,
    );
    let exportDialog = await screen.findByRole("dialog", {
      name: "Отправить в чат",
    });
    await user.click(
      await within(exportDialog).findByRole("tab", { name: "Вся книга" }),
    );
    const markdownPreview = (): string =>
      exportDialog.querySelector(".export-sheet__preview")?.textContent ?? "";
    await waitFor(() => {
      expect(markdownPreview()).toMatch(
        /^Будет отправлен: roman-o-sofii-\d{4}-\d{2}-\d{2}\.md$/u,
      );
    });
    const markdownFilename = markdownPreview().replace("Будет отправлен: ", "");
    await user.click(
      within(exportDialog).getByRole("button", { name: "Отправить файл" }),
    );
    expect(
      await screen.findByText(`Отправлено в чат: ${markdownFilename}`),
    ).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "Отправить в чат" })).toBeNull();
      expect(view.router.state.location.pathname).toBe(PATHS.home);
    });
    expect(f.messaging.documents).toHaveLength(1);
    const markdown = f.messaging.documents[0];
    expect(markdown?.chatId).toBe(ALICE_TELEGRAM_ID);
    expect(markdown?.document.mimeType).toBe(MARKDOWN_MIME_TYPE);
    expect(markdown?.document.filename).toBe(markdownFilename);
    expect(new TextDecoder().decode(markdown?.document.data)).toBe(
      `# ${BOOK_TITLE}\n\n## Начало\n\n${fullText}\n\n## Середина\n\n## Финал\n`,
    );

    await view.router.navigate(
      `${PATHS.export}?bookId=${bookId}&chapterId=${startChapterId}`,
    );
    exportDialog = await screen.findByRole("dialog", { name: "Отправить в чат" });
    await user.click(
      await within(exportDialog).findByRole("tab", { name: "Вся книга" }),
    );
    await user.click(
      await within(exportDialog).getByRole("tab", { name: "DOCX" }),
    );
    await waitFor(() => {
      expect(markdownPreview()).toMatch(
        /^Будет отправлен: roman-o-sofii-\d{4}-\d{2}-\d{2}\.docx$/u,
      );
    });
    const docxFilename = markdownPreview().replace("Будет отправлен: ", "");
    await user.click(
      within(exportDialog).getByRole("button", { name: "Отправить файл" }),
    );
    await waitFor(() => {
      expect(f.messaging.documents).toHaveLength(2);
    });
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "Отправить в чат" })).toBeNull();
      expect(view.router.state.location.pathname).toBe(PATHS.home);
    });
    const docx = f.messaging.documents[1];
    expect(docx?.chatId).toBe(ALICE_TELEGRAM_ID);
    expect(docx?.document.mimeType).toBe(DOCX_MIME_TYPE);
    expect(docx?.document.filename).toBe(docxFilename);
    expect(docx?.document.data.byteLength).toBeGreaterThan(0);

    // --- Пустая книга: файл не создаётся, показывается сообщение.
    await view.router.navigate(PATHS.toc);
    await screen.findByRole("main", { name: "Стол" });
    await user.click(
      await screen.findByRole("button", { name: "＋ Новая книга" }),
    );
    const emptyBookDialog = await screen.findByRole("dialog", {
      name: "Новая книга",
    });
    await user.type(
      within(emptyBookDialog).getByLabelText("Название книги"),
      EMPTY_BOOK_TITLE,
    );
    await user.click(
      within(emptyBookDialog).getByRole("button", { name: "Создать" }),
    );
    await waitFor(() => {
      expect(bookCard(EMPTY_BOOK_TITLE)).toBeInTheDocument();
    });
    await view.router.navigate(PATHS.export);
    exportDialog = await screen.findByRole("dialog", { name: "Отправить в чат" });
    await waitFor(() => {
      expect(
        within(exportDialog).getByRole("button", { name: "Отправить файл" }),
      ).toBeEnabled();
    });
    await user.click(
      within(exportDialog).getByRole("button", { name: "Отправить файл" }),
    );
    expect(
      await within(exportDialog).findByText("Экспортировать нечего"),
    ).toBeInTheDocument();
    expect(f.messaging.documents).toHaveLength(2);

    // --- Открытие главы первой книги снова делает её книгу активной.
    await view.router.navigate(PATHS.toc);
    await screen.findByRole("main", { name: "Стол" });
    const firstCard = bookCard(BOOK_TITLE);
    const firstHead = firstCard.querySelector<HTMLElement>(".desk-book__head")!;
    if (firstHead.getAttribute("aria-expanded") === "false") {
      await user.click(firstHead);
    }
    await user.click(
      await screen.findByRole("button", { name: "1. Начало" }),
    );
    await waitFor(async () => {
      const switched = await f.aliceClient.get<BooksResponse>("/api/books");
      expect(
        switched.books.find((book) => book.id === bookId)?.isActive,
      ).toBe(true);
      expect(
        switched.books.find((book) => book.title === EMPTY_BOOK_TITLE)?.isActive,
      ).toBe(false);
    });

    // Временные каталоги: `.part`-файлов и файлов экспорта не осталось.
    expect(await readdir(join(f.audioDir, "incoming"))).toEqual([]);
    expect(await readdir(f.exportDir)).toEqual([]);

    expect(f.logs.entries.length).toBeGreaterThan(0);
    expect(f.server.logs.length).toBeGreaterThan(0);
    const logText = JSON.stringify([...f.logs.entries, ...f.server.logs]);
    for (const marker of [
      BOOK_TITLE,
      EMPTY_BOOK_TITLE,
      VOICE_RAW,
      NOTE_RAW,
      EDITED_PARAGRAPH,
      EDIT_SUMMARY,
      EDIT_INSTRUCTION,
      ALICE_USERNAME,
      ALICE_FIRST_NAME,
      String(ALICE_TELEGRAM_ID),
      f.aliceInitData,
      "ownerId",
      "initData",
      "telegram_id",
      "telegramId",
    ]) {
      expect(logText).not.toContain(marker);
    }
    expectCleanLogs(
      f,
      [
        BOOK_TITLE,
        EMPTY_BOOK_TITLE,
        CHAPTER_TITLES[0],
        CHAPTER_TITLES[1],
        CHAPTER_TITLES[2],
        VOICE_RAW,
        NOTE_RAW,
        EDITED_PARAGRAPH,
        EDIT_SUMMARY,
        EDIT_INSTRUCTION,
        ALICE_USERNAME,
        ALICE_FIRST_NAME,
        String(ALICE_TELEGRAM_ID),
      ],
      [f.aliceInitData],
    );
    expect(seedBookWithChapter).toBeTruthy();
  });
});

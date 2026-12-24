/**
 * Контракт нового бота (T-017, 007/T-007): только вход в TMA.
 *
 * Проверяются: `/start` с `web_app`-кнопкой и без `TMA_PUBLIC_URL`, `/help` без
 * меню действий, подсказка на неизвестную команду, подсказка на любой старый
 * callback и старый текст без изменения данных, а также то, что голосовое
 * в боте игнорируется: нет автора, скачивания, сервисов, записей и ответа.
 *
 * Сети и токена не нужно: `pg-mem`, фейковый `MessagingPort`.
 */
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  CALLBACK_HINT,
  MY_BOOKS_BUTTON,
  NEW_BOOK_BUTTON,
  OPEN_TMA_BUTTON,
  TMA_NOT_CONFIGURED,
  callbackText,
  helpText,
  myBooksText,
  newBookText,
  startText,
  textNotDictatedText,
  unknownCommandText,
} from "../src/adapters/telegram/texts.js";
import {
  buildStartAppUrl,
  isStartApp,
  type StartApp,
} from "../src/adapters/telegram/startapp.js";
import type {
  Author,
  AuthorProfile,
  IncomingEvent,
} from "../src/domain/types.js";
import type { Logger } from "../src/logging.js";
import { createRouter, parseCommand, type Router } from "../src/services/router.js";
import {
  createCapturingLogger,
  createFakeMessagingPort,
  createSilentLogger,
  type FakeMessagingPort,
} from "./helpers/messaging.js";
import { createAuthor, createTestApp, type TestApp } from "./helpers/services.js";

const CHAT_ID = 900_001;
const TMA_URL = "https://tma.example.com";

function profileOf(author: Author): AuthorProfile {
  return {
    telegramId: author.telegramId,
    username: author.username,
    firstName: author.firstName,
  };
}

function textEvent(author: AuthorProfile, text: string): IncomingEvent {
  return { author, chatId: CHAT_ID, text, voice: null, callback: null };
}

function voiceEvent(author: AuthorProfile): IncomingEvent {
  return {
    author,
    chatId: CHAT_ID,
    text: null,
    voice: {
      fileId: "voice-1",
      durationSec: 12,
      mimeType: "audio/ogg",
      fileSizeBytes: 4,
    },
    callback: null,
  };
}

function callbackEvent(
  author: AuthorProfile,
  data: string,
  callbackId = "callback-1",
): IncomingEvent {
  return {
    author,
    chatId: CHAT_ID,
    text: null,
    voice: null,
    callback: { id: callbackId, data, messageId: 42 },
  };
}

interface Options {
  tmaPublicUrl?: string | undefined;
  logger?: Logger;
}

function buildRouter(
  app: TestApp,
  messaging: FakeMessagingPort,
  options: Options = {},
): Router {
  return createRouter({
    authors: app.authors,
    messaging,
    logger: options.logger ?? createSilentLogger(),
    tmaPublicUrl:
      "tmaPublicUrl" in options ? options.tmaPublicUrl : TMA_URL,
  });
}

function keyboardOf(messaging: FakeMessagingPort): {
  text: string;
  data?: string;
  webAppUrl?: string;
}[] {
  return (messaging.lastMessage()?.keyboard ?? []).flat();
}

describe("бот: /start и /help", () => {
  let app: TestApp;
  let messaging: FakeMessagingPort;
  let router: Router;

  beforeEach(async () => {
    app = await createTestApp();
    messaging = createFakeMessagingPort();
    router = buildRouter(app, messaging);
  });

  afterEach(async () => {
    await app.close();
  });

  it("/start заводит автора и показывает текст и web_app-кнопку «Открыть TMA»", async () => {
    const profile: AuthorProfile = {
      telegramId: 900_101,
      username: "ivan",
      firstName: "Иван",
    };
    expect(await app.authors.findByTelegramId(profile.telegramId)).toBeNull();

    await router.handle(textEvent(profile, "/start"));

    const author = await app.authors.findByTelegramId(profile.telegramId);
    expect(author?.username).toBe("ivan");

    const message = messaging.lastMessage();
    expect(message?.chatId).toBe(CHAT_ID);
    expect(message?.text).toContain("Здравствуйте, Иван");
    expect(message?.text).toContain("мини-приложении");
    // Команд и меню действий в старте больше нет.
    expect(message?.text).not.toContain("/book_new");
    expect(message?.text).not.toContain("/export");
    expect(message?.text).not.toContain("/undo");

    const buttons = keyboardOf(messaging);
    expect(buttons).toEqual([
      { text: OPEN_TMA_BUTTON, webAppUrl: TMA_URL },
    ]);
    // `web_app` — не callback: старые данные в кнопку не попадают.
    expect(buttons[0]?.data).toBeUndefined();
  });

  it("без TMA_PUBLIC_URL кнопка не показывается, а текст объясняет причину", async () => {
    router = buildRouter(app, messaging, { tmaPublicUrl: undefined });
    const profile: AuthorProfile = {
      telegramId: 900_102,
      username: null,
      firstName: null,
    };

    await router.handle(textEvent(profile, "/start"));

    const message = messaging.lastMessage();
    expect(message?.keyboard).toBeUndefined();
    expect(message?.text).toContain(TMA_NOT_CONFIGURED);
    expect(message?.text).toBe(startText(null, false));
  });

  it("повторный /start не создаёт второго автора", async () => {
    const profile: AuthorProfile = {
      telegramId: 900_103,
      username: null,
      firstName: null,
    };

    await router.handle(textEvent(profile, "/start"));
    await router.handle(textEvent(profile, "/start"));

    const rows = await app.database.pool.query<{ id: string }>(
      "select id from authors where telegram_id = $1",
      [profile.telegramId],
    );
    expect(rows.rows).toHaveLength(1);
    expect(messaging.sent[0]?.text).toBe(startText(null, true));
  });

  it("/help не показывает меню действий, а объясняет TMA", async () => {
    const author = await createAuthor(app, 900_104);

    await router.handle(textEvent(profileOf(author), "/help"));

    const text = messaging.lastMessage()?.text ?? "";
    expect(text).toBe(helpText(true));
    for (const absent of ["/book_new", "/books", "/export", "/edit", "/undo", "Новая книга"]) {
      expect(text, absent).not.toContain(absent);
    }
    expect(keyboardOf(messaging)).toEqual([
      { text: OPEN_TMA_BUTTON, webAppUrl: TMA_URL },
    ]);
  });

  it("неизвестная команда даёт подсказку открыть TMA и не зовёт сервисы", async () => {
    const author = await createAuthor(app, 900_105);

    await router.handle(textEvent(profileOf(author), "/book_new Новая книга"));

    expect(messaging.lastMessage()?.text).toBe(unknownCommandText(true));
    expect(keyboardOf(messaging)).toEqual([
      { text: OPEN_TMA_BUTTON, webAppUrl: TMA_URL },
    ]);
    const books = await app.books.listBooks(author.id);
    expect(books.books).toEqual([]);
  });
});

describe("бот: /newbook и /mybooks ведут в TMA кнопками web_app", () => {
  let app: TestApp;
  let messaging: FakeMessagingPort;
  let router: Router;

  beforeEach(async () => {
    app = await createTestApp();
    messaging = createFakeMessagingPort();
    router = buildRouter(app, messaging);
  });

  afterEach(async () => {
    await app.close();
  });

  it("/newbook с @bot, регистром и пробелами даёт текст и одну кнопку «Создать книгу»", async () => {
    const profile: AuthorProfile = {
      telegramId: 950_001,
      username: "newbook-legacy",
      firstName: "Иван",
    };
    const commands = [
      "/newbook",
      "/newbook@sofia_bot",
      "  /NEWBOOK   ",
      "/NewBook@Sofia_Bot   ",
    ];

    for (const command of commands) {
      await router.handle(textEvent(profile, command));

      const message = messaging.lastMessage();
      expect(message?.text, command).toBe(newBookText(true));
      expect(message?.text, command).not.toContain("Такой команды нет");
      expect(message?.text, command).not.toContain("/book_new");
      expect(keyboardOf(messaging), command).toEqual([
        {
          text: NEW_BOOK_BUTTON,
          webAppUrl: "https://tma.example.com/?startapp=newbook",
        },
      ]);
    }

    // Легаси-команда не заводит автора и ничего не создаёт.
    expect(await app.authors.findByTelegramId(profile.telegramId)).toBeNull();
    for (const table of [
      "authors",
      "books",
      "chapters",
      "edits",
      "dictation_texts",
    ]) {
      const rows = await app.database.pool.query(`select id from ${table}`);
      expect(rows.rows, table).toEqual([]);
    }
  });

  it("/mybooks с @bot, регистром и пробелами даёт текст и одну кнопку «Мои книги»", async () => {
    const profile: AuthorProfile = {
      telegramId: 950_002,
      username: "mybooks-legacy",
      firstName: "Анна",
    };
    const commands = [
      "/mybooks",
      "/mybooks@sofia_bot",
      "  /MYBOOKS   ",
      "/MyBooks@Sofia_Bot   ",
    ];

    for (const command of commands) {
      await router.handle(textEvent(profile, command));

      const message = messaging.lastMessage();
      expect(message?.text, command).toBe(myBooksText(true));
      expect(message?.text, command).not.toContain("Такой команды нет");
      expect(message?.text, command).not.toContain("/book_new");
      expect(keyboardOf(messaging), command).toEqual([
        {
          text: MY_BOOKS_BUTTON,
          webAppUrl: "https://tma.example.com/?startapp=mybooks",
        },
      ]);
    }

    expect(await app.authors.findByTelegramId(profile.telegramId)).toBeNull();
    for (const table of [
      "authors",
      "books",
      "chapters",
      "edits",
      "dictation_texts",
    ]) {
      const rows = await app.database.pool.query(`select id from ${table}`);
      expect(rows.rows, table).toEqual([]);
    }
  });

  it("сохраняет путь, query и хеш настроенного TMA_PUBLIC_URL в кнопках", async () => {
    router = buildRouter(app, messaging, {
      tmaPublicUrl: "https://tma.example.com/app/base/?book=1&mode=draft#top",
    });
    const profile: AuthorProfile = {
      telegramId: 950_005,
      username: "custom-url",
      firstName: null,
    };

    await router.handle(textEvent(profile, "/newbook"));
    expect(keyboardOf(messaging)).toEqual([
      {
        text: NEW_BOOK_BUTTON,
        webAppUrl:
          "https://tma.example.com/app/base/?book=1&mode=draft&startapp=newbook#top",
      },
    ]);

    await router.handle(textEvent(profile, "/mybooks"));
    expect(keyboardOf(messaging)).toEqual([
      {
        text: MY_BOOKS_BUTTON,
        webAppUrl:
          "https://tma.example.com/app/base/?book=1&mode=draft&startapp=mybooks#top",
      },
    ]);
  });

  it("не меняет существующие данные автора: книги, главы, правки и листы", async () => {
    const author = await createAuthor(app, 950_003);
    const book = await app.books.createBook(author.id, "Черновик");
    const chapter = await app.chapters.addChapter(author.id, { title: "Глава 1" });
    if (chapter.kind !== "created") {
      throw new Error("глава не создана");
    }
    await app.repositories.chapters.appendText(
      author.id,
      chapter.chapter.id,
      "Исходный текст.",
    );
    const sheet = await app.repositories.dictationTexts.create(author.id, {
      rawText: "Существующий лист.",
      targetBookId: book.id,
      targetChapterId: chapter.chapter.id,
      title: "Лист",
      createdAt: new Date(1_700_000_000_000),
    });
    const edit = await app.repositories.edits.create(author.id, {
      chapterId: chapter.chapter.id,
      instruction: "Сократи",
      plan: {
        summary: "Сводка правки",
        operations: [{ type: "delete_last" }],
        previewText: "Исходный текст.",
        baseHash: "0".repeat(64),
      },
      beforeText: "Исходный текст.",
      baseHash: "0".repeat(64),
    });
    if (edit === null) {
      throw new Error("правка не создана");
    }
    const authorBefore = await app.authors.findByTelegramId(author.telegramId);
    const sheetBefore = await app.repositories.dictationTexts.findById(
      author.id,
      sheet.id,
    );
    const editBefore = await app.repositories.edits.findById(author.id, edit.id);
    const profile: AuthorProfile = {
      telegramId: author.telegramId,
      username: "новый-ник",
      firstName: "Новое имя",
    };

    for (const command of ["/newbook", "/mybooks@sofia_bot"]) {
      await router.handle(textEvent(profile, command));
    }

    // ensureAuthor не вызывался: профиль и автор не изменились.
    expect(await app.authors.findByTelegramId(author.telegramId)).toEqual(
      authorBefore,
    );
    const authorCount = await app.database.pool.query<{ n: number }>(
      "select count(*)::int as n from authors",
    );
    expect(authorCount.rows[0]?.n).toBe(1);

    const books = await app.books.listBooks(author.id);
    expect(books.books.map((item) => item.title)).toEqual(["Черновик"]);
    expect(books.activeBookId).toBe(book.id);
    const structure = await app.chapters.getStructure(author.id);
    expect(structure?.chapters.map((item) => item.title)).toEqual(["Глава 1"]);
    expect(structure?.chapters[0]?.wordCount).toBe(2);
    expect(
      await app.books.getActiveBook(author.id).then((item) => item?.id),
    ).toBe(book.id);
    const stored = await app.repositories.chapters.findById(
      author.id,
      chapter.chapter.id,
    );
    expect(stored?.text).toBe("Исходный текст.");
    expect(
      await app.repositories.dictationTexts.findById(author.id, sheet.id),
    ).toEqual(sheetBefore);
    expect(
      await app.repositories.edits.findById(author.id, edit.id),
    ).toEqual(editBefore);
    for (const table of ["edits", "dictation_texts"]) {
      const rows = await app.database.pool.query(`select id from ${table}`);
      expect(rows.rows, table).toHaveLength(1);
    }
  });

  it("без TMA_PUBLIC_URL кнопки нет, а текст сообщает TMA_NOT_CONFIGURED", async () => {
    router = buildRouter(app, messaging, { tmaPublicUrl: undefined });
    const profile: AuthorProfile = {
      telegramId: 950_004,
      username: "no-tma",
      firstName: null,
    };

    for (const [command, expected] of [
      ["/newbook", newBookText(false)],
      ["/mybooks@sofia_bot", myBooksText(false)],
    ] as const) {
      await router.handle(textEvent(profile, command));

      const message = messaging.lastMessage();
      expect(message?.text, command).toBe(expected);
      expect(message?.text, command).toContain(TMA_NOT_CONFIGURED);
      expect(message?.text, command).not.toContain("ниже");
      expect(message?.text, command).not.toMatch(/кнопк/iu);
      expect(message?.text, command).not.toContain("Такой команды нет");
      expect(message?.keyboard, command).toBeUndefined();
    }

    expect(await app.authors.findByTelegramId(profile.telegramId)).toBeNull();
    const authors = await app.database.pool.query("select id from authors");
    expect(authors.rows).toEqual([]);
  });

  it("пустой или невалидный TMA_PUBLIC_URL считается ненастроенным: без кнопки и без автора", async () => {
    const profile: AuthorProfile = {
      telegramId: 950_006,
      username: "blank-tma",
      firstName: "Иван",
    };

    for (const tmaPublicUrl of ["", "   ", "not a url", "javascript:alert(1)"]) {
      messaging = createFakeMessagingPort();
      router = buildRouter(app, messaging, { tmaPublicUrl });

      await router.handle(textEvent(profile, "/newbook"));
      expect(messaging.lastMessage()?.text, tmaPublicUrl).toBe(newBookText(false));
      expect(messaging.lastMessage()?.text, tmaPublicUrl).toContain(TMA_NOT_CONFIGURED);
      expect(messaging.lastMessage()?.keyboard, tmaPublicUrl).toBeUndefined();

      await router.handle(textEvent(profile, "/mybooks@sofia_bot"));
      expect(messaging.lastMessage()?.text, tmaPublicUrl).toBe(myBooksText(false));
      expect(messaging.lastMessage()?.keyboard, tmaPublicUrl).toBeUndefined();

      await router.handle(
        textEvent({ ...profile, telegramId: profile.telegramId + 1 }, "/start"),
      );
      expect(messaging.lastMessage()?.text, tmaPublicUrl).toBe(
        startText("Иван", false),
      );
      expect(messaging.lastMessage()?.keyboard, tmaPublicUrl).toBeUndefined();
    }

    // `/newbook` и `/mybooks` автора не заводят.
    expect(await app.authors.findByTelegramId(profile.telegramId)).toBeNull();
  });
});

describe("разбор команд parseCommand", () => {
  it.each([
    ["/start", "start"],
    [" /START ", "start"],
    ["/help@Sofia_Bot", "help"],
    ["/newbook", "newbook"],
    ["  /NewBook@Sofia_Bot   ", "newbook"],
    ["/mybooks@bot   аргумент", "mybooks"],
    ["/book_new Новая книга", "book_new"],
  ])("%s → %s", (text, expected) => {
    expect(parseCommand(text)).toBe(expected);
  });

  it.each([
    "обычный текст",
    "/newbook@",
    "/",
    "///",
    "https://example.com/start",
  ])("не команда: %s → null", (text) => {
    expect(parseCommand(text)).toBeNull();
  });
});

describe("сборка URL кнопки startapp", () => {
  it("добавляет startapp, сохраняя путь, существующие query и хеш", () => {
    expect(buildStartAppUrl("https://tma.example.com", "newbook")).toBe(
      "https://tma.example.com/?startapp=newbook",
    );

    const url = buildStartAppUrl(
      "https://tma.example.com/app/base/?book=1&mode=draft#top",
      "mybooks",
    );
    expect(url).toBe(
      "https://tma.example.com/app/base/?book=1&mode=draft&startapp=mybooks#top",
    );
    const parsed = new URL(url);
    expect(parsed.origin).toBe("https://tma.example.com");
    expect(parsed.pathname).toBe("/app/base/");
    expect(parsed.searchParams.get("book")).toBe("1");
    expect(parsed.searchParams.get("mode")).toBe("draft");
    expect(parsed.searchParams.get("startapp")).toBe("mybooks");
    expect(parsed.hash).toBe("#top");
    expect(url.match(/\?/g)).toHaveLength(1);
    expect(url).not.toContain("&&");
    expect(url).not.toContain("?&");
    expect(url).not.toContain("?startapp=mybooks&startapp");
  });

  it("заменяет прежний startapp и не плодит разделители", () => {
    expect(
      buildStartAppUrl(
        "https://tma.example.com/?startapp=old&a=1#h",
        "newbook",
      ),
    ).toBe("https://tma.example.com/?startapp=newbook&a=1#h");
    expect(buildStartAppUrl("https://tma.example.com/?a=1", "newbook")).toBe(
      "https://tma.example.com/?a=1&startapp=newbook",
    );
    expect(
      buildStartAppUrl(
        "https://tma.example.com/app?startapp=old&startapp=again&a=1",
        "mybooks",
      ),
    ).toBe("https://tma.example.com/app?startapp=mybooks&a=1");
    expect(buildStartAppUrl("https://tma.example.com/app?", "newbook")).toBe(
      "https://tma.example.com/app?startapp=newbook",
    );
    expect(
      buildStartAppUrl("https://tma.example.com/app?&&a=1&&", "newbook"),
    ).toBe("https://tma.example.com/app?a=1&startapp=newbook");
  });

  it("сохраняет исходное кодирование и порядок существующих query-параметров", () => {
    expect(
      buildStartAppUrl(
        "https://tma.example.com/app?q=%D1%82%D0%B5%D1%81%D1%82&next=%2Fbooks&flag",
        "newbook",
      ),
    ).toBe(
      "https://tma.example.com/app?q=%D1%82%D0%B5%D1%81%D1%82&next=%2Fbooks&flag&startapp=newbook",
    );
    expect(
      buildStartAppUrl(
        "https://tma.example.com/app?x=a+b#section-2",
        "mybooks",
      ),
    ).toBe(
      "https://tma.example.com/app?x=a+b&startapp=mybooks#section-2",
    );
  });

  it("допускает только newbook и mybooks и только http(s)-базу", () => {
    expect(isStartApp("newbook")).toBe(true);
    expect(isStartApp("mybooks")).toBe(true);
    for (const value of ["", "admin", "../newbook", "https://evil.example"]) {
      expect(isStartApp(value), value).toBe(false);
      expect(
        () => buildStartAppUrl("https://tma.example.com", value as StartApp),
        value,
      ).toThrow();
    }
    for (const base of ["javascript:alert(1)", "/relative", "not a url"]) {
      expect(
        () => buildStartAppUrl(base, "newbook"),
        base,
      ).toThrow();
    }
  });
});

describe("бот: старые команды не меняют данные", () => {
  let app: TestApp;
  let messaging: FakeMessagingPort;
  let router: Router;

  beforeEach(async () => {
    app = await createTestApp();
    messaging = createFakeMessagingPort();
    router = buildRouter(app, messaging);
  });

  afterEach(async () => {
    await app.close();
  });

  it("любая прежняя команда отвечает подсказкой и не создаёт книг, глав и правок", async () => {
    const author = await createAuthor(app, 910_001);
    const book = await app.books.createBook(author.id, "Черновик");
    const chapter = await app.chapters.addChapter(author.id, { title: "Глава 1" });
    if (chapter.kind !== "created") {
      throw new Error("глава не создана");
    }
    await app.repositories.chapters.appendText(
      author.id,
      chapter.chapter.id,
      "Исходный текст.",
    );

    const commands = [
      "/books",
      "/chapters",
      "/structure",
      "/export",
      "/edit",
      "/edit Сократи первый абзац",
      "/undo",
      "/book_new Новая книга",
      "/book_switch Черновик",
      "/chapter_new Новая глава",
      "/chapter_switch Глава 1",
      "/chapter_rename Новое имя",
      "/chapter_up",
      "/chapter_down",
      "/help@sofia_bot",
    ];

    for (const command of commands) {
      await router.handle(textEvent(profileOf(author), command));
      const text = messaging.lastMessage()?.text ?? "";
      expect(text, command).not.toContain("Новая книга");
      expect(text, command).toContain("мини-приложени");
    }

    // Данные ровно те же: ни книг, ни глав, ни правок, ни текста.
    const books = await app.books.listBooks(author.id);
    expect(books.books.map((item) => item.id)).toEqual([book.id]);
    expect(books.activeBookId).toBe(book.id);
    const structure = await app.chapters.getStructure(author.id);
    expect(structure?.chapters.map((item) => item.title)).toEqual(["Глава 1"]);
    expect(structure?.chapters[0]?.wordCount).toBe(2);
    expect(await app.repositories.chapters.findById(author.id, chapter.chapter.id)).toMatchObject({
      text: "Исходный текст.",
    });
    const edits = await app.database.pool.query("select id from edits");
    expect(edits.rows).toEqual([]);
  });

  it("старый текст, включая название книги, не переключает книгу и не диктует", async () => {
    const author = await createAuthor(app, 910_002);
    const first = await app.books.createBook(author.id, "Черновик");
    const second = await app.books.createBook(author.id, "Роман");
    const chapter = await app.chapters.addChapter(author.id, { title: "Глава 1" });
    if (chapter.kind !== "created") {
      throw new Error("глава не создана");
    }
    expect((await app.books.getActiveBook(author.id))?.id).toBe(second.id);

    for (const text of ["  черновик ", "произвольный текст", "Роман"]) {
      await router.handle(textEvent(profileOf(author), text));
      expect(messaging.lastMessage()?.text).toBe(textNotDictatedText(true));
    }

    expect((await app.books.getActiveBook(author.id))?.id).toBe(second.id);
    expect((await app.books.getActiveBook(author.id))?.id).not.toBe(first.id);
    const structure = await app.chapters.getStructure(author.id);
    expect(structure?.chapters[0]?.wordCount).toBe(0);
    const fragments = await app.database.pool.query("select id from fragments");
    expect(fragments.rows).toEqual([]);
    const runs = await app.database.pool.query("select id from dictation_runs");
    expect(runs.rows).toEqual([]);
  });

  it("без TMA текст тоже не диктуется и получает подсказку о настройке", async () => {
    router = buildRouter(app, messaging, { tmaPublicUrl: undefined });
    const author = await createAuthor(app, 910_003);

    await router.handle(textEvent(profileOf(author), "Черновик"));

    expect(messaging.lastMessage()?.text).toBe(textNotDictatedText(false));
    expect(messaging.lastMessage()?.text).toContain(TMA_NOT_CONFIGURED);
    expect(messaging.lastMessage()?.keyboard).toBeUndefined();
  });
});

describe("бот: старые callback не вызывают сервисы", () => {
  let app: TestApp;
  let messaging: FakeMessagingPort;
  let router: Router;

  beforeEach(async () => {
    app = await createTestApp();
    messaging = createFakeMessagingPort();
    router = buildRouter(app, messaging);
  });

  afterEach(async () => {
    await app.close();
  });

  it("book:switch, ch:*, edit:*, exp:* и menu:* получают ответ-подсказку", async () => {
    const bookId = randomUUID();
    const chapterId = randomUUID();
    const editId = randomUUID();
    const cases = [
      `book:switch:${bookId}`,
      `ch:sel:${chapterId}`,
      `ch:up:${chapterId}`,
      `ch:dn:${chapterId}`,
      `edit:confirm:${editId}`,
      `edit:cancel:${editId}`,
      `exp:b:${bookId}`,
      `exp:wb:${bookId}`,
      `exp:cl:${bookId}`,
      `exp:c:${chapterId}`,
      `exp:f:b:${bookId}:md`,
      `exp:f:c:${chapterId}:docx`,
      "exp:x",
      "menu:books",
      "menu:help",
      "menu:new",
      "menu:chapters",
      "menu:structure",
      "menu:chapter_new",
      "menu:edit",
      "menu:export",
      "../../etc/passwd",
    ];
    const profile: AuthorProfile = {
      telegramId: 920_001,
      username: "old-buttons",
      firstName: "Иван",
    };

    for (const [index, data] of cases.entries()) {
      await router.handle(callbackEvent(profile, data, `cb-${index}`));
      expect(messaging.answered.at(-1), data).toEqual({
        callbackId: `cb-${index}`,
        text: CALLBACK_HINT,
      });
      expect(messaging.lastMessage()?.text, data).toBe(callbackText(true));
      expect(keyboardOf(messaging), data).toEqual([
        { text: OPEN_TMA_BUTTON, webAppUrl: TMA_URL },
      ]);
    }

    // Старая кнопка не заводит автора и не создаёт данные.
    expect(await app.authors.findByTelegramId(profile.telegramId)).toBeNull();
    for (const table of ["books", "chapters", "edits", "fragments", "dictation_runs"]) {
      const rows = await app.database.pool.query(`select id from ${table}`);
      expect(rows.rows, table).toEqual([]);
    }
  });

  it("без TMA старый callback получает подсказку без кнопки", async () => {
    router = buildRouter(app, messaging, { tmaPublicUrl: undefined });
    const profile: AuthorProfile = {
      telegramId: 920_002,
      username: null,
      firstName: null,
    };

    await router.handle(callbackEvent(profile, "menu:books", "cb-old"));

    expect(messaging.answered.at(-1)?.text).toBe(CALLBACK_HINT);
    expect(messaging.lastMessage()?.text).toBe(callbackText(false));
    expect(messaging.lastMessage()?.text).toContain(TMA_NOT_CONFIGURED);
    expect(messaging.lastMessage()?.keyboard).toBeUndefined();
  });
});

describe("бот: голосовое игнорируется", () => {
  let app: TestApp;
  let messaging: FakeMessagingPort;

  beforeEach(async () => {
    app = await createTestApp();
    messaging = createFakeMessagingPort();
  });

  afterEach(async () => {
    await app.close();
  });

  it("голосовое не создаёт автора, файлов и записей, не вызывает порт и не отвечает", async () => {
    const logger = createCapturingLogger();
    const router = buildRouter(app, messaging, { logger });
    const profile: AuthorProfile = {
      telegramId: 930_001,
      username: "voice-only",
      firstName: "Иван",
    };

    await router.handle(voiceEvent(profile));

    expect(await app.authors.findByTelegramId(profile.telegramId)).toBeNull();
    expect(messaging.sent).toEqual([]);
    expect(messaging.answered).toEqual([]);
    expect(messaging.documents).toEqual([]);
    for (const table of [
      "authors",
      "books",
      "chapters",
      "audio_files",
      "fragments",
      "pending_dictations",
      "dictation_runs",
    ]) {
      const rows = await app.database.pool.query(`select id from ${table}`);
      expect(rows.rows, table).toEqual([]);
    }
    const logged = JSON.stringify(logger.entries);
    expect(logged).not.toContain("voice-1");
    expect(logged).not.toContain(profile.username);
  });

  it("голосовое не меняет активную главу и не отвечает даже при сбое отправки", async () => {
    const logger = createCapturingLogger();
    const messaging = createFakeMessagingPort();
    const fail = (): never => {
      throw new Error("MessagingPort не должен вызываться");
    };
    messaging.sendMessage = fail;
    messaging.answerCallback = fail;
    messaging.sendDocument = fail;
    const router = buildRouter(app, messaging, { logger });
    const author = await createAuthor(app, 930_002);
    await app.books.createBook(author.id, "Роман");
    const chapter = await app.chapters.addChapter(author.id, { title: "Глава 1" });
    if (chapter.kind !== "created") {
      throw new Error("глава не создана");
    }
    await app.repositories.chapters.appendText(
      author.id,
      chapter.chapter.id,
      "Первый абзац.",
    );

    await expect(router.handle(voiceEvent(profileOf(author)))).resolves.toBeUndefined();

    const stored = await app.repositories.chapters.findById(
      author.id,
      chapter.chapter.id,
    );
    expect(stored?.text).toBe("Первый абзац.");
    expect(messaging.sent).toEqual([]);
    expect(messaging.answered).toEqual([]);
    expect(logger.entries).toEqual([]);
    const rows = await app.database.pool.query<{ n: number }>(
      "select count(*)::int as n from dictation_runs",
    );
    expect(rows.rows[0]?.n).toBe(0);
  });
});

describe("тексты бота не обещают голосовую диктовку в чате", () => {
  it.each([
    ["start", startText("Иван", true)],
    ["start без TMA", startText("Иван", false)],
    ["help", helpText(true)],
    ["help без TMA", helpText(false)],
    ["newbook", newBookText(true)],
    ["newbook без TMA", newBookText(false)],
    ["mybooks", myBooksText(true)],
    ["mybooks без TMA", myBooksText(false)],
    ["unknown", unknownCommandText(true)],
    ["text", textNotDictatedText(true)],
    ["callback", callbackText(true)],
  ])("%s: только TMA, без голоса и резервной диктовки", (_name, text) => {
    expect(text).toMatch(/мини-приложени/iu);
    expect(text).not.toMatch(/голосов/iu);
    expect(text).not.toMatch(/резервн/iu);
    expect(text).not.toContain("pending");
  });
});

describe("бот: ошибка обработки события", () => {
  let app: TestApp;

  beforeEach(async () => {
    app = await createTestApp();
  });

  afterEach(async () => {
    await app.close();
  });

  it("лог ошибки и сбой ответа несут тип события, а не всегда text", async () => {
    const logger = createCapturingLogger();
    const messaging = createFakeMessagingPort();
    // Сообщение об ошибке доставить нельзя: срабатывает ветка `safeSend`.
    messaging.sendMessage = async () => {
      throw new Error("Telegram недоступен");
    };
    const router = buildRouter(app, messaging, { logger });
    const profile: AuthorProfile = {
      telegramId: 940_001,
      username: null,
      firstName: null,
    };

    await router.handle(callbackEvent(profile, "menu:export", "cb-error"));

    const failure = logger.entries.find(
      (entry) => entry.message === "ошибка обработки события",
    );
    expect(failure?.level).toBe("error");
    expect(failure?.fields.kind).toBe("callback");
    const undelivered = logger.entries.find(
      (entry) => entry.message === "не удалось отправить сообщение об ошибке",
    );
    expect(undelivered?.level).toBe("warn");
    expect(undelivered?.fields.kind).toBe("callback");
  });
});

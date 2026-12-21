/**
 * UI-гейты мини-приложения (T-018, 009/T-017).
 *
 * - семь пользовательских экранов и шторок («Глава», «Оглавление»,
 *   «Черновики», «Просмотр черновика», «Диктовка», «Правка главы» с
 *   предпросмотром, «Экспорт») объявлены и покрыты компонентными тестами;
 * - названия `it` в тестах экранов закрепляют состояния loading/empty/error/
 *   pending и русские тексты: поведение проверяется в самих компонентных
 *   тестах, а гейт не даёт потерять сценарий при переписывании файла и не
 *   принимает пустое `it("…", () => {})` или пропущенный `it.skip` за проверку;
 * - `initData` не попадает в DOM и консоль ни на одном маршруте, а также при
 *   открытом меню-переплёте и открытых шторках («Новая книга», «Просмотр
 *   черновика», «Правка главы»).
 *
 * Запрет `innerHTML`/Telegram SDK, границы адаптера и сканирование сборки —
 * один источник истины `test/web-build.test.ts` (проект `node`). Тема,
 * safe-area, 44×44 px и mobile-first — `telegram/context.test.tsx` и
 * `styles/tokens.test.ts`, чтобы CSS-токены не дублировались в двух гейтах.
 *
 * Тесты не ходят в сеть: `fetch` подменён ответами фейкового API, сеть и
 * Telegram не используются.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "../App";
import { ApiClient } from "../api/client";
import { PATHS } from "../paths";
import { apiError, jsonResponse, fakeTelegram } from "./fakes";
import { withTestSession } from "./session";

// `import.meta.dirname` не зависит от cwd и обёртки CI (в отличие от
// `process.cwd()`); в jsdom он доступен, потому что тест исполняет Node.
const WEB_ROOT = join(import.meta.dirname, "../..");
const WEB_SRC = join(WEB_ROOT, "src");

const readSource = (path: string): string => readFileSync(join(WEB_SRC, path), "utf8");

interface ScreenComponent {
  readonly module: string;
  readonly component: string;
}

interface ScreenGate {
  readonly name: string;
  /** Модули экрана/шторки, которые проверяет гейт. */
  readonly components: readonly ScreenComponent[];
  readonly tests: readonly string[];
  /**
   * Подстроки названий `it`, которые обязаны быть в тестах экрана: загрузка,
   * пустое состояние, ошибка или pending и русские тексты. Так гейт привязан к
   * проверяемому поведению, а не к регэкспам по исходнику теста.
   */
  readonly states: readonly string[];
}

/** Семь экранов и шторок мини-приложения и их компонентные тесты. */
const SCREENS: readonly ScreenGate[] = [
  {
    name: "Глава",
    components: [{ module: "screens/ChapterScreen.tsx", component: "ChapterScreen" }],
    tests: ["screens/ChapterScreen.test.tsx"],
    states: [
      "загружает главу",
      "пустой текст",
      "ошибка сети показывает русский текст",
      "оформляет главу: заголовок",
      "нет активной главы",
      "абзацы",
      "отменяет последнюю правку",
      "Не найдено.",
      "кнопка в заголовке и back-кнопка Telegram",
      "шторку действий",
      "долгим нажатием",
      "переименовывает главу",
      "переставляет главу выше",
      "удаляет главу",
      "показывает отмену только при доступной метке",
    ],
  },
  {
    name: "Оглавление",
    components: [{ module: "screens/TocScreen.tsx", component: "TocScreen" }],
    tests: ["screens/TocScreen.test.tsx"],
    states: [
      "загружает GET /api/books",
      "пустой список",
      "ошибка сети показывает повтор",
      "блокирует кнопку на время запроса",
      "название книги, главы по порядку",
      "выделяет активную книгу",
      "активную главу",
      "пустая книга",
      "блокирует кнопки",
      "ошибка загрузки глав",
      "создаёт книгу",
      "переименовывает книгу",
      "удаляет книгу",
      "добавляет главу",
      "переименовывает главу",
      "«выше»/«ниже»",
      "выбор активной главы",
      "открытие главы",
      "запрещённых кнопок",
      "пилюлей «Выбрать»",
      "шторку действий",
      "долгим нажатием",
      "счётчик книг",
    ],
  },
  {
    name: "Диктовка",
    components: [
      { module: "screens/DictationScreen.tsx", component: "DictationScreen" },
    ],
    tests: [
      "screens/DictationScreen.test.tsx",
      "screens/DictationScreen.text.test.tsx",
    ],
    states: [
      "Загрузка главы",
      "ответ pending",
      "ошибка ASR",
      "ошибка сети",
      "оформляет вкладки и панели диктовки",
      "audio → draft → format",
      "переходит на /drafts",
      "без активной главы",
      "не показывает промежуточную расшифровку",
      "повтор с тем же Idempotency-Key",
      "запрещённый микрофон",
      "панели диктовки по макету",
      "без MediaRecorder",
    ],
  },
  {
    name: "Правка главы (с предпросмотром)",
    components: [
      { module: "components/EditSheet.tsx", component: "EditSheet" },
    ],
    tests: ["screens/EditSheet.test.tsx"],
    states: [
      "Загрузка главы",
      "пустая инструкция",
      "ошибка ASR",
      "Загружаю предпросмотр",
      "оформляет вкладки правки",
      "оформляет блоки «до/после»",
      "правка абзаца",
      "400 invalid_paragraph",
      "409 edit_stale",
      "409 edit_already_decided",
      "«Применить» вызывает apply",
      "«Назад» вызывает reject",
      "восстанавливает предпросмотр после перезагрузки",
      "переключает вкладки правки стрелками",
      "не использует innerHTML",
    ],
  },
  {
    name: "Экспорт",
    components: [{ module: "screens/ExportScreen.tsx", component: "ExportScreen" }],
    tests: ["screens/ExportScreen.test.tsx"],
    states: [
      "по умолчанию выбирает активную книгу",
      "пустая книга",
      "ошибка: русский текст",
      "блокирует кнопку на время запроса",
      "оформляет форму экспорта",
      "активные сегменты",
      "предпросмотр «Будет отправлен: …»",
      "паритет имени в предпросмотре и квитанции",
      "Markdown",
      "DOCX",
      "Telegram BackButton",
      "активные сегменты",
      "паритет имени в предпросмотре и квитанции",
    ],
  },
  {
    name: "Черновики",
    components: [{ module: "screens/DraftsScreen.tsx", component: "DraftsScreen" }],
    tests: ["screens/DraftsScreen.test.tsx"],
    states: [
      "Загрузка черновиков",
      "список и статусы",
      "пустое состояние",
      "ошибка сети показывает русский текст и повтор",
      "опрос",
      "оформляет карточки черновиков",
      "серверный поиск",
      "Ничего не найдено",
      "ошибка поиска",
      "«Записать» пишет в целевую главу",
      "удалённой целью",
      "draft_saved",
      "блокирует кнопки элемента",
      "404 списка",
      "счётчик в меню",
      "ключ списка",
      "оформляет строку поиска",
      "длинные название и превью",
    ],
  },
  {
    name: "Просмотр черновика",
    components: [{ module: "screens/DraftSheet.tsx", component: "DraftSheet" }],
    tests: ["screens/DraftSheet.test.tsx"],
    states: [
      "открывается с бейджами",
      "раскрывает полный длинный текст",
      "переименовывает черновик",
      "400 при длинном названии",
      "404 переименования",
      "503 и сеть при переименовании",
      "переключает «Исходный»/«Отформатированный»",
      "недоступный «Отформатированный»",
      "передаёт вариант formatted",
      "выбирает книгу и главу",
      "удалённой/отсутствующей цели",
      "draft_saved",
      "409 format_not_ready",
      "удаляет с инлайн-подтверждением",
      "ошибки удаления 503 и сеть",
      "404 удаления",
      "инлайн-подтверждением",
      "переключает «Исходный»/«Отформатированный»",
    ],
  },
];

const TEST_TITLE = /^\s*(?:it|test)\(\s*"((?:[^"\\]|\\.)*)"/gmu;

interface ScreenTest {
  readonly title: string;
  /** Текст теста до начала следующего `it`/`test`: тело, а не одно название. */
  readonly body: string;
}

/** `it`/`test` файла компонентного теста вместе с телом. */
function testCases(source: string): ScreenTest[] {
  const matches = [...source.matchAll(TEST_TITLE)];
  return matches.map((match, index) => ({
    title: match[1] ?? "",
    body: source.slice(
      (match.index ?? 0) + match[0].length,
      matches[index + 1]?.index ?? source.length,
    ),
  }));
}

/** Названия `it`/`test` из файла компонентного теста. */
function testTitles(path: string): string[] {
  return testCases(readSource(path)).map((test) => test.title);
}

describe("семь экранов и шторок: компонентные тесты и состояния", () => {
  it("каждый экран объявлен и покрыт компонентным тестом", () => {
    expect(SCREENS).toHaveLength(7);
    expect(SCREENS.map((screen) => screen.name)).toEqual([
      "Глава",
      "Оглавление",
      "Диктовка",
      "Правка главы (с предпросмотром)",
      "Экспорт",
      "Черновики",
      "Просмотр черновика",
    ]);

    for (const screen of SCREENS) {
      for (const component of screen.components) {
        expect(readSource(component.module), component.module).toContain(
          `export function ${component.component}`,
        );
      }
      const titles = screen.tests.flatMap(testTitles);
      expect(titles.length, screen.name).toBeGreaterThanOrEqual(3);
    }
  });

  it("названия it закрепляют loading/empty/error/pending и русские тексты", () => {
    for (const screen of SCREENS) {
      const titles = screen.tests.flatMap(testTitles);
      for (const state of screen.states) {
        expect(
          titles.some((title) => title.includes(state)),
          `${screen.name}: нет it-теста «${state}»`,
        ).toBe(true);
      }
      // Интерфейс и названия сценариев — на русском, а не английские заглушки.
      expect(titles.join("\n"), screen.name).toMatch(/[А-Яа-яЁё]{4,}/u);
    }
  });

  it("«Экспорт» считает имя файла общим правилом и сверяет предпросмотр с квитанцией", () => {
    const screenSource = readSource("screens/ExportScreen.tsx");
    expect(screenSource).toMatch(/from "\.\.\/lib\/export-filename"/u);
    expect(screenSource).toMatch(/\bexportFileName\s*\(/u);
    expect(screenSource).not.toMatch(
      /\$\{previewTargetTitle\}\.\$\{FORMAT_EXTENSION/u,
    );
    const testSource = readSource("screens/ExportScreen.test.tsx");
    expect(testSource).toContain("serverExportFileName");
    expect(testSource).toContain(".export__preview-name");
    expect(testSource).toContain(".export__result-file");
  });

  it("названные it не пустые и не пропущены: в теле есть expect", () => {
    for (const screen of SCREENS) {
      for (const path of screen.tests) {
        const source = readSource(path);
        // Пропущенный `it.skip`/`it.todo`/`describe.skip` не закрывает состояние:
        // его заголовок не попал бы в проверку выше, а весь файл — в прогон.
        expect(source, path).not.toMatch(
          /\b(?:it|test|describe)\.(?:skip|todo|only)\s*\(/u,
        );
        for (const test of testCases(source)) {
          expect(test.title, `${path}: пустое название it`).not.toBe("");
          expect(test.body, `${path}: it «${test.title}» без expect`).toMatch(
            /expect\(/u,
          );
        }
      }
    }
  });
});

const INIT_DATA_MARKER = "init-data-marker-7f3a-do-not-leak";
const BOOK_ID = "11111111-1111-4111-8111-111111111111";
const SECOND_BOOK_ID = "55555555-5555-4555-8555-555555555555";
const CHAPTER_ID = "22222222-2222-4222-8222-222222222222";
const EDIT_ID = "33333333-3333-4333-8333-333333333333";
const DRAFT_ID = "44444444-4444-4444-8444-444444444444";

const BOOK = {
  id: BOOK_ID,
  title: "Тихая книга",
  isActive: true,
  createdAt: "2026-02-14T10:00:00.000Z",
} as const;

const SECOND_BOOK = {
  id: SECOND_BOOK_ID,
  title: "Вторая книга",
  isActive: false,
  createdAt: "2026-02-14T11:00:00.000Z",
} as const;

const STRUCTURE = {
  book: BOOK,
  activeChapterId: CHAPTER_ID,
  chapters: [
    {
      id: CHAPTER_ID,
      title: "Первая глава",
      position: 0,
      wordCount: 2,
    },
  ],
  totalWords: 2,
} as const;

const SECOND_STRUCTURE = {
  book: SECOND_BOOK,
  activeChapterId: null,
  chapters: [],
  totalWords: 0,
} as const;

const CHAPTER_RESPONSE = {
  book: BOOK,
  chapter: {
    id: CHAPTER_ID,
    title: "Первая глава",
    position: 0,
    text: "Текст главы.",
    wordCount: 2,
    updatedAt: "2026-02-14T10:00:00.000Z",
  },
  activeChapterId: CHAPTER_ID,
} as const;

const DRAFT_TARGET = {
  bookId: BOOK_ID,
  bookTitle: "Тихая книга",
  chapterId: CHAPTER_ID,
  chapterTitle: "Первая глава",
} as const;

const DRAFT_ITEM = {
  id: DRAFT_ID,
  title: null,
  state: "draft",
  formatStatus: "ready",
  preview: "Превью черновика",
  hasFormatted: true,
  target: DRAFT_TARGET,
  createdAt: "2026-02-14T10:00:00.000Z",
  updatedAt: "2026-02-14T10:00:00.000Z",
} as const;

const DRAFT_DETAIL = {
  id: DRAFT_ID,
  title: null,
  state: "draft",
  formatStatus: "ready",
  rawText: "Полный текст черновика",
  formattedText: "Отформатированный черновик",
  target: DRAFT_TARGET,
  createdAt: "2026-02-14T10:00:00.000Z",
  updatedAt: "2026-02-14T10:00:00.000Z",
} as const;

const EDIT_PREVIEW = {
  editId: EDIT_ID,
  chapterTitle: "Первая глава",
  summary: "Сократить первый абзац.",
  fragment: {
    paragraphIndex: 0,
    before: "Текст главы.",
    after: "Текст.",
  },
} as const;

/**
 * Фейковый API UI-гейтов: полный состав данных для всех экранов и шторок,
 * поэтому проверки initData и состава покоя идут по реальной разметке, а не по
 * пустым состояниям.
 */
function gateFetch(): typeof fetch {
  const impl = (async (
    input: RequestInfo | URL,
    init?: RequestInit,
  ): Promise<Response> => {
    const raw =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url;
    const path = (raw.split("?")[0] ?? raw).replace(/^https?:\/\/[^/]+/u, "");
    const method = (init?.method ?? "GET").toUpperCase();
    if (method === "GET" && path === "/api/books") {
      return jsonResponse({ books: [BOOK, SECOND_BOOK], activeBookId: BOOK_ID });
    }
    if (method === "GET" && path === `/api/books/${BOOK_ID}/chapters`) {
      return jsonResponse(STRUCTURE);
    }
    if (method === "GET" && path === `/api/books/${SECOND_BOOK_ID}/chapters`) {
      return jsonResponse(SECOND_STRUCTURE);
    }
    if (method === "GET" && path === `/api/chapters/${CHAPTER_ID}`) {
      return jsonResponse(CHAPTER_RESPONSE);
    }
    if (method === "POST" && path === `/api/books/${BOOK_ID}/activate`) {
      return jsonResponse({ book: BOOK, activeBookId: BOOK_ID });
    }
    if (method === "POST" && path === `/api/chapters/${CHAPTER_ID}/activate`) {
      return jsonResponse({
        structure: STRUCTURE,
        activeChapterId: CHAPTER_ID,
      });
    }
    if (method === "GET" && path === "/api/dictation/texts") {
      return jsonResponse({ items: [DRAFT_ITEM] });
    }
    if (method === "GET" && path === `/api/dictation/texts/${DRAFT_ID}`) {
      return jsonResponse({ text: DRAFT_DETAIL });
    }
    if (method === "GET" && path === `/api/edits/${EDIT_ID}`) {
      return jsonResponse(EDIT_PREVIEW);
    }
    return apiError(404, "not_found", "Не найдено.");
  }) as typeof fetch;
  return withTestSession(impl);
}

function renderGate(path: string): ReturnType<typeof render> {
  const telegram = fakeTelegram(INIT_DATA_MARKER);
  const client = new ApiClient({
    getInitData: () => INIT_DATA_MARKER,
    fetchImpl: gateFetch(),
  });
  window.history.pushState({}, "", path);
  return render(<App telegram={telegram} client={client} />);
}

describe("initData не утекает в DOM и консоль", () => {

  interface GateRoute {
    readonly name: string;
    readonly path: string;
    /** Что открыть после меню: шторка или существующая шторка маршрута. */
    readonly openSheet: (route: GateRoute) => Promise<void>;
  }

  const ROUTES: readonly GateRoute[] = [
    {
      name: "Глава (основной экран)",
      path: PATHS.home,
      openSheet: async () => {
        const heading = await screen.findByRole("heading", {
          level: 2,
          name: "Первая глава",
        });
        fireEvent.contextMenu(heading, { button: 2 });
        await screen.findByRole("dialog", { name: "Первая глава" });
      },
    },
    {
      name: "Оглавление",
      path: PATHS.toc,
      openSheet: async () => {
        fireEvent.click(await screen.findByRole("button", { name: "Новая книга" }));
        await screen.findByRole("dialog", { name: "Новая книга" });
      },
    },
    {
      name: "Старые книги (редирект)",
      path: "/books",
      openSheet: async () => {
        fireEvent.click(await screen.findByRole("button", { name: "Новая книга" }));
        await screen.findByRole("dialog", { name: "Новая книга" });
      },
    },
    {
      name: "Старые главы (редирект)",
      path: `/books/${BOOK_ID}/chapters`,
      openSheet: async () => {
        fireEvent.click(await screen.findByRole("button", { name: "Новая книга" }));
        await screen.findByRole("dialog", { name: "Новая книга" });
      },
    },
    {
      name: "Старая книга по id (редирект)",
      path: `/books/${BOOK_ID}`,
      openSheet: async () => {
        fireEvent.click(await screen.findByRole("button", { name: "Новая книга" }));
        await screen.findByRole("dialog", { name: "Новая книга" });
      },
    },
    {
      name: "Старые главы (редирект /chapters)",
      path: "/chapters",
      openSheet: async () => {
        fireEvent.click(await screen.findByRole("button", { name: "Новая книга" }));
        await screen.findByRole("dialog", { name: "Новая книга" });
      },
    },
    {
      name: "Старый предпросмотр (редирект /edits)",
      path: "/edits",
      openSheet: async () => {
        fireEvent.click(await screen.findByRole("button", { name: "Новая книга" }));
        await screen.findByRole("dialog", { name: "Новая книга" });
      },
    },
    {
      name: "Неизвестный маршрут (fallback)",
      path: "/unknown/screen",
      openSheet: async () => {
        fireEvent.click(await screen.findByRole("button", { name: "Новая книга" }));
        await screen.findByRole("dialog", { name: "Новая книга" });
      },
    },
    {
      name: "Глава",
      path: PATHS.chapter(CHAPTER_ID),
      openSheet: async () => {
        const heading = await screen.findByRole("heading", {
          level: 2,
          name: "Первая глава",
        });
        fireEvent.contextMenu(heading, { button: 2 });
        await screen.findByRole("dialog", { name: "Первая глава" });
      },
    },
    { name: "Диктовка", path: PATHS.dictation, openSheet: async () => undefined },
    {
      name: "Старый путь диктовки (редирект)",
      path: PATHS.dictate(CHAPTER_ID),
      openSheet: async () => undefined,
    },
    {
      name: "Правка",
      path: PATHS.edit(CHAPTER_ID),
      openSheet: async () => {
        await screen.findByRole("dialog", { name: "Правка главы" });
      },
    },
    {
      name: "Правка абзаца",
      path: PATHS.editParagraph(CHAPTER_ID, 0),
      openSheet: async () => {
        await screen.findByRole("dialog", { name: "Правка абзаца 1" });
      },
    },
    {
      name: "Предпросмотр",
      path: PATHS.editPreview(EDIT_ID),
      openSheet: async () => {
        await screen.findByRole("dialog", { name: "Правка главы" });
      },
    },
    { name: "Экспорт", path: PATHS.export, openSheet: async () => undefined },
    {
      name: "Черновики",
      path: PATHS.drafts,
      openSheet: async () => {
        fireEvent.click(await screen.findByRole("button", { name: "Открыть" }));
        await screen.findByRole("dialog", { name: "Просмотр черновика" });
      },
    },
  ];

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("ни один экран, маршрут, открытое меню и шторка не выводят initData в разметку и консоль", async () => {
    const consoleSpies = (["log", "info", "warn", "debug"] as const).map((method) =>
      vi.spyOn(console, method).mockImplementation(() => undefined),
    );

    const expectNoMarkerInDom = (label: string): void => {
      const dom = document.documentElement.outerHTML;
      expect(dom, label).not.toContain(INIT_DATA_MARKER);
      expect(dom, label).not.toMatch(/query_id=|auth_date=|hash=[0-9a-f]/u);
    };

    for (const route of ROUTES) {
      const telegram = fakeTelegram(INIT_DATA_MARKER);
      const client = new ApiClient({
        getInitData: () => INIT_DATA_MARKER,
        fetchImpl: gateFetch(),
      });

      window.history.pushState({}, "", route.path);
      const view = render(<App telegram={telegram} client={client} />);

      // Экран отрисовался (заголовок есть), значит initData прошёл через
      // приложение: проверяем именно фактический DOM, а не исходники.
      await waitFor(() => {
        expect(document.querySelector("h1")).not.toBeNull();
      });
      expectNoMarkerInDom(route.name);

      // Меню-переплёт: открывается на каждом маршруте и тоже не раскрывает initData.
      const menuButton = screen.getByRole("button", {
        name: "Открыть меню блокнота",
      });
      fireEvent.click(menuButton);
      await screen.findByRole("dialog", { name: "Навигация по блокноту" });
      expectNoMarkerInDom(`${route.name}: меню`);
      fireEvent.click(screen.getByRole("button", { name: "Закрыть меню" }));
      await waitFor(() => {
        expect(
          screen.queryByRole("dialog", { name: "Навигация по блокноту" }),
        ).toBeNull();
      });

      await route.openSheet(route);
      expectNoMarkerInDom(`${route.name}: шторка`);

      view.unmount();
    }

    for (const spy of consoleSpies) {
      for (const call of spy.mock.calls) {
        expect(call.map(String).join(" ")).not.toContain(INIT_DATA_MARKER);
      }
    }
    expect(screen.queryByText(INIT_DATA_MARKER)).toBeNull();
  });
});

describe("состав покоя экранов, шторок и оболочки по макету", () => {
  const BOOK_BUTTONS_FORBIDDEN = [
    "Черновики",
    "Главы",
    "Открыть",
    "Выше",
    "Ниже",
    "Переименовать",
    "Удалить",
    "Сделать активной",
    "⋯",
  ];

  it("«Глава» и оболочка: мета, карточка с абзацами, три действия футера и шапка без лишних кнопок", async () => {
    renderGate(PATHS.home);

    const hiddenHeading = await screen.findByRole("heading", {
      level: 1,
      name: "Глава",
    });
    expect(hiddenHeading).toHaveClass("visually-hidden");
    expect(
      await screen.findByRole("heading", { level: 2, name: "Первая глава" }),
    ).toHaveClass("chapter-view__title", "theme-paper-ink", "long-press-target");
    expect(screen.getByText("Позиция 1 · 2 слова")).toHaveClass(
      "chapter-view__meta",
      "theme-desk-ink-2",
    );
    expect(screen.getByRole("link", { name: "Все главы →" })).toHaveClass(
      "chapter-view__all",
      "theme-desk-ink-2",
    );
    const article = document.querySelector(".chapter-view");
    expect(article).toHaveClass("chapter-view", "lamp-active");
    expect(document.querySelector(".chapter-view__text")).not.toBeNull();
    expect(document.querySelector(".chapter-view__paragraph")).toHaveClass(
      "chapter-view__paragraph",
      "theme-paper-ink",
    );
    expect(
      screen.getByText("Нажмите на абзац, чтобы поправить текст"),
    ).toHaveClass("chapter-view__hint", "theme-paper-ink-2");

    const footer = document.querySelector(".chapter-view__actions");
    expect(footer).toHaveClass("chapter-view__actions", "theme-footer");
    expect(within(footer as HTMLElement).getAllByRole("link")).toHaveLength(3);
    const dictate = screen.getByRole("link", { name: "Диктовать" });
    expect(dictate).toHaveClass(
      "button",
      "button--primary",
      "record-lit",
      "chapter-view__dictate",
    );
    expect(dictate.querySelector('[data-icon="mic"]')).not.toBeNull();
    expect(
      screen.getByRole("link", { name: "Правка" }),
    ).toHaveClass("theme-desk-btn", "chapter-view__edit");
    expect(
      screen.getByRole("link", { name: "Экспорт" }),
    ).toHaveClass("theme-desk-btn", "chapter-view__export");

    for (const label of [
      ...BOOK_BUTTONS_FORBIDDEN,
      "Правка главы",
      "Отменить последнюю правку",
    ]) {
      expect(screen.queryByRole("button", { name: label }), label).toBeNull();
    }
    expect(screen.queryByText("⋯")).toBeNull();
    expect(document.querySelector(".header")).toBeNull();

    expect(document.querySelector(".app-layout")).toHaveClass(
      "app-layout",
      "desk-vignette",
    );
    expect(document.querySelector("header")).toHaveClass(
      "tma-header",
      "theme-header",
    );
    expect(document.querySelector(".tma-header__book")).toHaveTextContent(
      "Тихая книга",
    );
    expect(screen.getByRole("button", { name: "Раскрыть переплёт" })).toHaveClass(
      "app-layout__spine",
    );
    const lamp = screen.getByRole("button", {
      name: "Переключить свет лампы",
    });
    expect(lamp).toHaveClass("lamp-toggle", "theme-desk-btn");
    expect(lamp).not.toHaveClass("lamp-toggle-on");
    expect(lamp).toHaveAttribute("aria-pressed", "false");
    expect(lamp).toHaveTextContent("Лампа");
  });

  it("«Оглавление» и меню-переплёт: активная книга сверху, плоские главы, пилюли и без запрещённых кнопок", async () => {
    const user = userEvent.setup();
    renderGate(PATHS.toc);

    expect(
      await screen.findByRole("heading", { level: 1, name: "Оглавление" }),
    ).toHaveClass("toc__title", "theme-desk-ink");
    expect(await screen.findByText("2 книги")).toHaveClass(
      "toc__count",
      "theme-desk-ink-2",
    );
    const cards = Array.from(document.querySelectorAll<HTMLElement>("li.book"));
    expect(cards).toHaveLength(2);
    expect(cards[0]).toHaveClass("book", "book-rising", "lamp-active");
    expect(cards[1]).toHaveClass("book", "lamp-shadow-card");
    const bookBadge = cards[0]?.querySelector(
      ".book__head .theme-active-badge",
    );
    expect(bookBadge).toHaveTextContent("Активная");
    expect(bookBadge).toHaveClass("theme-active-badge", "self-start");
    expect(
      within(cards[0] as HTMLElement).getByText("Тихая книга"),
    ).toHaveClass("book__title", "theme-paper-ink");
    expect(
      await within(cards[0] as HTMLElement).findByText("1 глава · 2 слова"),
    ).toHaveClass("book__meta", "theme-paper-ink-2");
    const chapterButton = within(cards[0] as HTMLElement).getByRole("button", {
      name: "Глава 1: Первая глава",
    });
    expect(chapterButton).toHaveClass(
      "chapter__button",
      "theme-paper-btn",
      "chapter__button--active",
    );
    expect(chapterButton.querySelector('[data-icon="drag_indicator"]')).not.toBeNull();
    expect(chapterButton.querySelector('[data-icon="chevron_right"]')).not.toBeNull();
    expect(
      within(cards[0] as HTMLElement).getByRole("button", {
        name: "Добавить главу",
      }),
    ).toHaveClass("toc__pill", "theme-paper-btn");
    expect(
      within(cards[1] as HTMLElement).getByText("Вторая книга"),
    ).toHaveClass("book__title", "theme-desk-ink");
    expect(
      await within(cards[1] as HTMLElement).findByText("Пока без глав"),
    ).toHaveClass("book__meta", "theme-desk-ink-2");
    expect(
      within(cards[1] as HTMLElement).getByRole("button", { name: "Выбрать" }),
    ).toHaveClass("book__select", "theme-desk-btn");
    expect(
      screen.getByRole("button", { name: "Новая книга" }),
    ).toHaveClass("toc__pill", "theme-desk-btn");

    for (const label of BOOK_BUTTONS_FORBIDDEN) {
      expect(screen.queryByRole("button", { name: label }), label).toBeNull();
    }
    expect(screen.queryByRole("link", { name: "Черновики" })).toBeNull();
    expect(screen.queryByText("⋯")).toBeNull();
    expect(screen.queryByText(/Позиция \d+ ·/u)).toBeNull();

    await user.click(
      screen.getByRole("button", { name: "Открыть меню блокнота" }),
    );
    const drawer = await screen.findByRole("dialog", {
      name: "Навигация по блокноту",
    });
    expect(drawer).toHaveClass(
      "binding-drawer__panel",
      "notebook-spine",
      "theme-menu",
    );
    expect(within(drawer).getByText("Блокнот · Sofia")).toHaveClass(
      "binding-drawer__eyebrow",
      "theme-desk-ink-2",
    );
    expect(
      within(drawer).getByText("Тихая книга", {
        selector: ".binding-drawer__title",
      }),
    ).toHaveClass("binding-drawer__title", "theme-desk-ink");
    const chapterLink = within(drawer).getByRole("link", {
      name: "Первая глава",
    });
    expect(chapterLink).toHaveAttribute("href", `/chapters/${CHAPTER_ID}`);
    expect(within(chapterLink).getByText("Лист")).toBeInTheDocument();
    const draftsLink = within(drawer).getByRole("link", { name: "Черновики" });
    await waitFor(() => {
      expect(within(draftsLink).getByText("1")).toHaveClass(
        "binding-drawer__count",
        "theme-active-badge",
      );
    });
    expect(
      within(drawer).getByRole("link", { name: "Оглавление" }),
    ).toHaveClass("binding-drawer__link", "nav-bookmark-active");
    expect(within(drawer).getByText("Книги и главы")).toBeInTheDocument();
    expect(
      within(drawer).getByRole("link", { name: "Экспорт" }),
    ).toHaveAttribute("href", PATHS.export);
    expect(
      within(drawer).getByText(
        "Переключайтесь между листами — активный всегда подсвечен лампой.",
      ),
    ).toBeInTheDocument();
    expect(
      within(drawer).queryByRole("button", { name: "Сделать активной" }),
    ).toBeNull();
    expect(within(drawer).queryByText("⋯")).toBeNull();
  });

  it("«Диктовка»: заголовок с главой, вкладки-пилюли и освещённые карточки без лишних кнопок", async () => {
    const user = userEvent.setup();
    // В jsdom нет MediaRecorder и микрофона: для состава покоя подставляем
    // минимальный фейк и возвращаем окружение как было до конца теста.
    const globals = globalThis as { MediaRecorder?: unknown };
    const originalRecorder = globals.MediaRecorder;
    const originalMediaDevices = Object.getOwnPropertyDescriptor(
      navigator,
      "mediaDevices",
    );
    class StubMediaRecorder {
      static isTypeSupported = (): boolean => true;
    }
    globals.MediaRecorder = StubMediaRecorder;
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: {
        getUserMedia: async () => ({ getTracks: () => [] }),
      },
    });

    try {
      renderGate(PATHS.dictation);

      expect(
        await screen.findByRole("heading", { level: 1, name: "Диктовка" }),
      ).toHaveClass("dictation__title", "theme-desk-ink");
      expect(
        await screen.findByText("Первая глава", {
          selector: ".dictation__chapter",
        }),
      ).toHaveClass("dictation__chapter", "theme-desk-ink-2");
      const voiceTab = await screen.findByRole("tab", { name: "Голос" });
      const textTab = screen.getByRole("tab", { name: "Текст" });
      expect(voiceTab.closest(".tabs__list")).toHaveClass("lamp-shadow-card");
      expect(voiceTab).toHaveClass("theme-active-badge");
      const voicePanel = document.getElementById(
        voiceTab.getAttribute("aria-controls") ?? "",
      );
      const textPanel = document.getElementById(
        textTab.getAttribute("aria-controls") ?? "",
      );
      expect(voicePanel).toHaveClass(
        "tabs__panel",
        "dictation__panel",
        "dictation__panel--voice",
        "lamp-active",
      );
      expect(textPanel).toHaveAttribute("hidden");
      expect(screen.getByRole("timer")).toHaveClass(
        "dictation__timer",
        "theme-paper-ink",
      );
      expect(screen.getByRole("timer")).toHaveTextContent("00:00");
      expect(
        screen.getByText("До 10 минут · сначала попадёт в черновик"),
      ).toHaveClass("dictation__hint", "theme-paper-ink-2");
      const startButton = screen.getByRole("button", { name: "Начать запись" });
      expect(startButton).toHaveClass(
        "button",
        "button--primary",
        "dictation__record",
        "record-lit",
      );
      expect(startButton.querySelector('[data-icon="mic"]')).not.toBeNull();
      expect(startButton.querySelector(".rec-dot-pulse")).toBeNull();

      await user.click(textTab);
      expect(textPanel).not.toHaveAttribute("hidden");
      const textbox = screen.getByRole("textbox", { name: "Текст диктовки" });
      expect(textbox).toHaveClass("field__control", "theme-paper-input");
      expect(textbox).toHaveAttribute(
        "placeholder",
        "Наговорите или введите текст — он попадёт в черновики",
      );
      expect(
        screen.getByRole("button", { name: "Сохранить в черновики" }),
      ).toHaveClass("button--primary", "dictation__submit", "record-lit");

      expect(screen.queryByRole("link", { name: "Черновики" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Черновики" })).toBeNull();
      expect(screen.queryByRole("link", { name: "Назад к главе" })).toBeNull();
      expect(screen.queryByText("Готово к записи")).toBeNull();
      expect(document.querySelector(".header")).toBeNull();
    } finally {
      if (originalRecorder === undefined) {
        delete globals.MediaRecorder;
      } else {
        globals.MediaRecorder = originalRecorder;
      }
      if (originalMediaDevices === undefined) {
        delete (navigator as unknown as { mediaDevices?: unknown }).mediaDevices;
      } else {
        Object.defineProperty(navigator, "mediaDevices", originalMediaDevices);
      }
    }
  });

  it("«Черновики» и шторка просмотра: статусы, поиск, цель, сегменты и действия макета", async () => {
    const user = userEvent.setup();
    renderGate(PATHS.drafts);

    expect(
      await screen.findByRole("heading", { level: 1, name: "Черновики" }),
    ).toHaveClass("drafts__title", "theme-desk-ink");
    expect(await screen.findByText("1 черновик")).toHaveClass(
      "drafts__count",
      "theme-desk-ink-2",
    );
    const search = screen.getByLabelText("Поиск по черновикам");
    expect(search).toHaveClass("search-field__input", "lamp-shadow-card");
    expect(search).toHaveAttribute(
      "placeholder",
      "Поиск по названию или тексту…",
    );
    const card = document.querySelector(".drafts__card");
    expect(card).toHaveClass("drafts__card", "lamp-shadow-card");
    expect(within(card as HTMLElement).getByText("Готово: выберите вариант"))
      .toHaveClass("theme-diff-after", "theme-status-success");
    const cardTitle = within(card as HTMLElement).getByRole("heading", {
      name: "Без названия",
    });
    expect(cardTitle).toHaveClass(
      "drafts__card-title",
      "drafts__card-title--untitled",
      "theme-desk-ink-2",
    );
    const meta = card?.querySelector(".drafts__meta");
    expect(meta).toHaveClass("drafts__meta", "theme-desk-ink-2");
    expect(meta?.textContent).toMatch(/^Первая глава · /u);
    expect(meta?.querySelector("time")).not.toBeNull();
    expect(within(card as HTMLElement).getByText("Превью черновика")).toHaveClass(
      "drafts__preview",
      "theme-desk-ink-2",
    );
    const writeButton = within(card as HTMLElement).getByRole("button", {
      name: "Записать",
    });
    expect(writeButton).toHaveClass("button--primary");
    expect(writeButton.querySelector('[data-icon="check"]')).not.toBeNull();
    const openButton = within(card as HTMLElement).getByRole("button", {
      name: "Открыть",
    });
    expect(openButton).toHaveClass("theme-desk-btn");
    expect(screen.queryByText("Ваши записи")).toBeNull();

    await user.click(openButton);
    const dialog = await screen.findByRole("dialog", {
      name: "Просмотр черновика",
    });
    expect(dialog).toHaveClass("sheet__panel", "theme-menu");
    expect(dialog.closest(".sheet")).toHaveClass("draft-sheet");
    expect(within(dialog).getByText("Черновик")).toHaveClass("theme-paper-btn");
    expect(within(dialog).getByText("Готово: выберите вариант")).toHaveClass(
      "theme-diff-after",
      "theme-status-success",
    );
    const target = await within(dialog).findByLabelText("Целевая глава");
    expect(target).toHaveClass("drafts__target-select", "theme-paper-input");
    const title = within(dialog).getByRole("heading", { name: "Без названия" });
    expect(title).toHaveClass(
      "drafts__sheet-title",
      "drafts__sheet-title--untitled",
      "theme-paper-ink-2",
    );
    expect(
      within(dialog).getByRole("button", { name: "Изменить название черновика" }),
    ).toHaveClass("drafts__title-display");
    expect(
      within(dialog).getByRole("tab", { name: "Исходный" }),
    ).toHaveClass("theme-active-badge");
    expect(
      within(dialog).getByRole("tab", { name: "Отформатированный" }),
    ).toBeEnabled();
    expect(document.querySelector(".drafts__text-card")).toHaveClass(
      "theme-paper-btn",
    );
    expect(document.querySelector(".drafts__full-text")).toHaveTextContent(
      "Полный текст черновика",
    );
    const deleteButton = within(dialog).getByRole("button", { name: "Удалить" });
    expect(deleteButton).toHaveClass("drafts__delete-button", "theme-paper-btn");
    expect(deleteButton.querySelector('[data-icon="delete"]')).toHaveClass(
      "theme-status-danger",
    );
    expect(
      within(dialog).getByRole("button", { name: "Записать в главу" }),
    ).toHaveClass("drafts__commit-button", "record-lit");
    expect(within(dialog).queryByText("Изменить название")).toBeNull();
    expect(within(dialog).queryByText(/Целевая глава:/u)).toBeNull();
    expect(within(dialog).queryByText(/Книга:/u)).toBeNull();
    expect(within(dialog).queryByText("⋯")).toBeNull();
  });

  it("шторка «Правка главы» и предпросмотр: вкладки, дословное описание, «ДО»/«ПОСЛЕ» и кнопки", async () => {
    const user = userEvent.setup();
    const view = renderGate(PATHS.edit(CHAPTER_ID));

    const dialog = await screen.findByRole("dialog", { name: "Правка главы" });
    expect(dialog).toHaveClass("sheet__panel", "theme-menu");
    expect(
      await within(dialog).findByRole("heading", {
        level: 2,
        name: "Правка главы",
      }),
    ).toBeInTheDocument();
    const voiceTab = await within(dialog).findByRole("tab", { name: "Голосом" });
    const textTab = within(dialog).getByRole("tab", { name: "Текстом" });
    expect(voiceTab.closest(".tabs__list")).toHaveClass("lamp-shadow-card");
    expect(voiceTab).toHaveClass("theme-active-badge");
    expect(
      within(dialog).getByText(
        "Скажите, что изменить: «сократи первый абзац» или «переставь финал в начало».",
      ),
    ).toHaveClass("edit__desc", "theme-paper-ink-2");
    expect(screen.queryByText("Инструкция голосом")).toBeNull();
    expect(screen.queryByText("Инструкция текстом")).toBeNull();

    await user.click(textTab);
    const textbox = within(dialog).getByRole("textbox", {
      name: "Что изменить в главе",
    });
    expect(textbox).toHaveClass(
      "field__control",
      "theme-paper-input",
      "edit__textarea",
    );
    expect(textbox).toHaveAttribute("placeholder", "Опишите правку текстом…");
    const planButton = within(dialog).getByRole("button", {
      name: "Составить план",
    });
    expect(planButton).toHaveClass("button--primary", "record-lit");
    expect(planButton.querySelector('[data-icon="auto_fix_high"]')).not.toBeNull();
    view.unmount();

    renderGate(PATHS.editPreview(EDIT_ID));
    const preview = await screen.findByRole("dialog", { name: "Правка главы" });
    expect(
      await within(preview).findByText(
        "Абзац 1 · Сократить первый абзац.",
      ),
    ).toHaveClass("edit-preview__summary", "theme-paper-ink-2");
    expect(within(preview).getByText("ДО")).toHaveClass(
      "edit-preview__fragment-title",
      "theme-paper-ink-2",
    );
    expect(within(preview).getByText("ПОСЛЕ")).toHaveClass(
      "edit-preview__fragment-title",
      "theme-status-success",
    );
    expect(
      document.querySelector(".edit-preview__fragment-part--before"),
    ).toHaveClass("theme-paper-btn");
    expect(
      document.querySelector(".edit-preview__fragment-part--after"),
    ).toHaveClass("theme-diff-after");
    const back = within(preview).getByRole("button", { name: "Назад" });
    const apply = within(preview).getByRole("button", { name: "Применить" });
    expect(back).toHaveClass("button--secondary", "theme-paper-btn");
    expect(apply).toHaveClass("button--primary", "record-lit");
    expect(within(preview).queryByText("Что изменится")).toBeNull();
  });

  it("«Экспорт»: освещённая карточка, пилюли, предпросмотр имени и кнопка отправки", async () => {
    renderGate(PATHS.export);

    expect(
      await screen.findByRole("heading", { level: 1, name: "Экспорт" }),
    ).toHaveClass("export__title", "theme-desk-ink");
    const card = await waitFor(() => {
      const element = document.querySelector(".export__card");
      if (!(element instanceof HTMLElement)) {
        throw new Error("Карточка экспорта не отрисована");
      }
      return element;
    });
    expect(card).toHaveClass("export__card", "lamp-active");
    expect(screen.getByText("Что экспортировать")).toHaveClass(
      "export__legend",
      "theme-paper-ink-2",
    );
    expect(screen.getByText("Формат")).toHaveClass(
      "export__legend",
      "theme-paper-ink-2",
    );
    for (const radio of ["Вся книга", "Глава", "Markdown", "DOCX"]) {
      expect(screen.getByRole("radio", { name: radio })).toHaveClass(
        "theme-paper-radio",
      );
    }
    expect(
      screen.getByRole("radio", { name: "Вся книга" }).closest("label"),
    ).toHaveClass("export__pill", "theme-active-badge");
    expect(
      screen.getByRole("radio", { name: "Глава" }).closest("label"),
    ).toHaveClass("export__pill", "theme-paper-btn");
    const preview = screen.getByText(/^Будет отправлен: /u);
    expect(preview).toHaveClass("export__preview-name", "theme-paper-ink-2");
    const send = screen.getByRole("button", {
      name: "Отправить файл в чат",
    });
    expect(send).toHaveClass("export__send", "record-lit");
    expect(send.querySelector('[data-icon="send"]')).not.toBeNull();
    expect(screen.queryByText("Предпросмотр файла")).toBeNull();
    expect(screen.queryByText(/^Будет отправлен файл/u)).toBeNull();
    expect(screen.queryByText("⋯")).toBeNull();
    expect(screen.queryByRole("link", { name: /Назад/u })).toBeNull();
  });
});

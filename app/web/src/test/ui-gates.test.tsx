/**
 * UI-гейты мини-приложения после cutover (T-018, T-033, T-034).
 *
 * - зоны и оверлеи «Стола» объявлены и покрыты компонентными тестами;
 * - названия `it` закрепляют состояния loading/empty/error/pending и русские
 *   тексты, тело каждого `it` содержит `expect`, а `it.skip`/`it.todo`/
 *   `describe.skip` не закрывают состояние;
 * - `initData` и `ownerId` не попадают в DOM и консоль ни на одном маршруте
 *   «Стола», включая открытые оверлеи и редиректы;
 * - состав покоя «Стола» и оверлеев совпадает с `design-system.md` §6,
 *   запрещённых терминов и демо-ссылок нет, состояния вне макета используют
 *   существующие русские компоненты;
 * - фокус удерживается в диалоге и возвращается на триггер;
 * - исходники не используют `innerHTML`/`dangerouslySetInnerHTML`, а
 *   `window.Telegram.WebApp` читает только `telegram/adapter.ts`.
 *
 * Запрет `innerHTML`/Telegram SDK в собранном бандле и границы адаптера
 * проверяет также `test/web-build.test.ts` (проект `node`).
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "../App";
import { ApiClient } from "../api/client";
import { fakeTelegram, apiError, jsonResponse } from "./fakes";
import { withTestSession } from "./session";
import { OFFLINE_BANNER_TEXT } from "../components/OfflineBanner";
import { DESK_HINTS_EMPTY, DESK_HINTS_WITH_RECORDS } from "../desk/DeskScreen";
import { DESK_LOCAL_SAVED_TOAST, DESK_OFFLINE_TOAST } from "../desk/offline";

const WEB_ROOT = join(import.meta.dirname, "../..");
const WEB_SRC = join(WEB_ROOT, "src");

const readSource = (path: string): string => readFileSync(join(WEB_SRC, path), "utf8");

interface ScreenComponent {
  readonly module: string;
  readonly component: string;
}

interface ScreenGate {
  readonly name: string;
  readonly components: readonly ScreenComponent[];
  readonly tests: readonly string[];
  readonly states: readonly string[];
}

/** Зоны, оверлеи и шторки «Стола» и их компонентные тесты. */
const SCREENS: readonly ScreenGate[] = [
  {
    name: "Стол (зоны)",
    components: [{ module: "desk/DeskScreen.tsx", component: "DeskScreen" }],
    tests: ["desk/DeskScreen.test.tsx"],
    states: [
      "рендерит зоны стола, дословные подписи и слоты",
      "показывает Loading, затем дословные подсказки",
      "показывает ErrorState с русской ошибкой и повтором",
      "показывает EmptyState «Листов нет — нажмите микрофон.»",
      "переключает тему лампой",
      "не выводит initData/ownerId в DOM и консоль",
    ],
  },
  {
    name: "Книги и главы",
    components: [
      { module: "desk/DeskBooks.tsx", component: "DeskBooks" },
      { module: "desk/BookCloud.tsx", component: "BookCloud" },
      { module: "desk/BookList.tsx", component: "BookList" },
    ],
    tests: ["desk/DeskBookList.test.tsx"],
    states: [
      "показывает стопку из 3 бумажек",
      "без книг показывает пунктирное облачко",
      "показывает загрузку GET /api/books",
      "показывает ошибку GET /api/books с повтором",
      "создаёт книгу через форму",
      "удаляет книгу только после подтверждения",
    ],
  },
  {
    name: "Лента «Листы»",
    components: [{ module: "desk/SheetsRibbon.tsx", component: "SheetsRibbon" }],
    tests: ["desk/SheetsRibbon.test.tsx"],
    states: [
      "показывает кнопку «Листы» с шевроном",
      "показывает Loading, затем список с счётчиком",
      "показывает ошибку списка русским текстом с повтором",
      "группирует по датам",
      "показывает статусы «форматируется…»",
      "опрос обновляет статусы без перезагрузки",
    ],
  },
  {
    name: "Шторка записи",
    components: [{ module: "desk/RecordSheet.tsx", component: "RecordSheet" }],
    tests: ["desk/RecordSheet.test.tsx", "desk/RecordSheetRules.test.tsx"],
    states: [
      "в стеке оверлеев показывает круглую «✕»",
      "до старта показывает 00:00, волну из 14 полос",
      "начинает запись с кнопки",
      "режет запись на самостоятельные сегменты",
      "«Готово» досылает текущий сегмент",
      "автостопа на 600 с нет",
      "3599 → 3600 закрывает часть 1",
      "показывает ошибку восстановления и повторяет GET",
      "prefers-reduced-motion оставляет волну записи статичной",
    ],
  },
  {
    name: "Оверлей листа",
    components: [{ module: "desk/SheetOverlay.tsx", component: "SheetOverlay" }],
    tests: ["desk/SheetOverlay.test.tsx"],
    states: [
      "показывает шапку «‹»/название/удаление, подзаголовок",
      "при failed скрывает сегмент, показывает плашку",
      "открывает подтверждение, отменяет и удаляет",
      "показывает Loading во время загрузки деталей",
      "показывает ErrorState с повтором и «Не найдено.»",
      "закрывается Escape/фоном и возвращает фокус",
    ],
  },
  {
    name: "Ручная правка листа",
    components: [{ module: "desk/ManualSheetEdit.tsx", component: "ManualSheetEdit" }],
    tests: ["desk/ManualSheetEdit.test.tsx"],
    states: [
      "открывает «Правка листа» с подзаголовком",
      "не сохраняет пустой/пробельный текст",
      "сохраняет formatted с expectedText/expectedUpdatedAt",
      "409 sheet_changed сохраняет ввод",
      "показывает Loading, 404 и ошибку загрузки с повтором",
    ],
  },
  {
    name: "Оверлей главы",
    components: [{ module: "desk/ChapterOverlay.tsx", component: "ChapterOverlay" }],
    tests: ["desk/ChapterOverlay.test.tsx"],
    states: [
      "показывает «‹»/название/«поделиться»",
      "тап/Enter/Space по абзацу открывает «Правка абзаца»",
      "пустая глава показывает дословное пустое состояние",
      "показывает Loading, 404 и ошибку загрузки с повтором",
      "удерживает фокус в диалоге",
    ],
  },
  {
    name: "Ручная правка главы и абзаца",
    components: [
      { module: "desk/ManualChapterEdit.tsx", component: "ManualChapterEdit" },
    ],
    tests: ["desk/ManualChapterEdit.test.tsx"],
    states: [
      "открывает «Правка текста»",
      "правит абзац: заголовок «Правка абзаца»",
      "сохраняет весь текст",
      "409 chapter_changed сохраняет ввод",
      "показывает Loading, ошибку загрузки с повтором и 404",
    ],
  },
  {
    name: "ИИ-правка главы",
    components: [{ module: "desk/AiEditOverlay.tsx", component: "AiEditOverlay" }],
    tests: ["desk/AiEditOverlay.test.tsx"],
    states: [
      "показывает «‹»/«ИИ-правка»",
      "пустая глава показывает «В главе пока нечего править»",
      "текстовая правка: POST /api/edits/text",
      "голосовая инструкция: запись",
      "показывает «Загрузка главы…», затем ошибку с повтором",
      "не останавливается на 10-й минуте",
      "«Применить» меняет текст",
      "фокус удерживается в диалоге",
    ],
  },
  {
    name: "Экспорт",
    components: [{ module: "desk/ExportSheet.tsx", component: "ExportSheet" }],
    tests: ["desk/ExportSheet.test.tsx"],
    states: [
      "показывает «Отправить в чат», «Что отправить», «Формат»",
      "показывает загрузку, ошибки и 404 существующими русскими состояниями",
      "отправляет книгу в Markdown",
      "отправляет выбранную главу в DOCX",
      "отправляет лист со scope sheet",
      "пустая книга показывает квитанцию empty-book",
      "удерживает фокус, закрывается Escape и фоном",
    ],
  },
  {
    name: "Шторка действий и перенос главы",
    components: [
      { module: "desk/ActionSheet.tsx", component: "ActionSheet" },
      { module: "desk/MoveBookSheet.tsx", component: "MoveBookSheet" },
    ],
    tests: ["desk/ActionSheet.test.tsx", "desk/MoveBookSheet.test.tsx"],
    states: [
      "для книги: поле названия, «Сохранить»/«Отправить в чат»",
      "для главы: ряд «Выше»/«Ниже»/«В книгу…»",
      "показывает «Перенести главу в книгу»",
      "без других книг показывает «Других книг нет — создайте книгу на столе.»",
      "показывает загрузку и ошибку списка с повтором",
      "Escape/фон/«✕» закрывают шторку",
    ],
  },
  {
    name: "Прикрепление листа",
    components: [{ module: "desk/AttachPicker.tsx", component: "AttachPicker" }],
    tests: ["desk/AttachPicker.test.tsx"],
    states: [
      "показывает «Куда прикрепить лист?»",
      "без книг показывает «Сначала создайте книгу.»",
      "показывает Loading, затем список после загрузки",
      "показывает ошибку загрузки с русским текстом и повтором",
      "прикрепляет formatted к выбранной главе",
      "409 chapter_changed не закрывает шторку",
    ],
  },
  {
    name: "Поиск",
    components: [{ module: "desk/SearchOverlay.tsx", component: "SearchOverlay" }],
    tests: ["desk/SearchOverlay.test.tsx"],
    states: [
      "показывает верх «‹»/«Поиск», поле, четыре чипа и подсказку",
      "показывает состояние загрузки",
      "выводит группы «Листы»/«Главы»/«Книги»",
      "пустой результат показывает «Ничего не нашлось",
      "деградация до прямого поиска",
      "показывает русскую ошибку API с повтором",
      "держит фокус в поле",
    ],
  },
  {
    name: "Офлайн и drag-альтернативы",
    components: [
      { module: "desk/offline.tsx", component: "DeskOfflineProvider" },
      { module: "desk/drag/DeskDragContext.tsx", component: "DeskDragProvider" },
    ],
    tests: [
      "desk/DeskOffline.test.tsx",
      "desk/DeskOfflineActions.test.tsx",
      "desk/SheetDropAttach.test.tsx",
      "desk/ChapterDropReorder.test.tsx",
      "desk/SheetDropTrashSend.test.tsx",
      "desk/ChapterDropSheetTrash.test.tsx",
    ],
    states: [
      "показывает плашку под статус-баром со сдвигом стола",
      "сохраняет заметку в OutboxStorage при обрыве",
      "конфликт 409 не перезаписывает главу молча",
      "drop на строку главы дописывает текст",
      "drop на другую книгу вызывает move-to-book",
      "drop на ленту «Листы» вызывает to-sheet",
      "действия главы доступны в шторке",
    ],
  },
  {
    name: "Конфликт офлайн-очереди",
    components: [
      { module: "desk/OutboxConflictBar.tsx", component: "DeskOutboxConflictBar" },
    ],
    tests: ["desk/OutboxConflictBar.test.tsx"],
    states: [
      "показывает первый конфликт с действиями",
      "«Скопировать текст» передаёт текст записи",
      "ошибка буфера показывает русский текст",
      "«Повторить» снова получает 409",
    ],
  },
];

/** Полный перечень зон/оверлеев/шторок «Стола» после cutover (T-033, T-034). */
const SCREEN_NAMES = [
  "Стол (зоны)",
  "Книги и главы",
  "Лента «Листы»",
  "Шторка записи",
  "Оверлей листа",
  "Ручная правка листа",
  "Оверлей главы",
  "Ручная правка главы и абзаца",
  "ИИ-правка главы",
  "Экспорт",
  "Шторка действий и перенос главы",
  "Прикрепление листа",
  "Поиск",
  "Офлайн и drag-альтернативы",
  "Конфликт офлайн-очереди",
] as const;

const TEST_TITLE = /^\s*(?:it|test)\(\s*"((?:[^"\\]|\\.)*)"/gmu;

interface ScreenTest {
  readonly title: string;
  readonly body: string;
}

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

function testTitles(path: string): string[] {
  return testCases(readSource(path)).map((test) => test.title);
}

describe("зоны и оверлеи «Стола»: компонентные тесты и состояния", () => {
  it("каждый оверлей/зона объявлен и покрыт компонентным тестом", () => {
    expect(SCREENS.map((screen) => screen.name)).toEqual([...SCREEN_NAMES]);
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
      expect(titles.join("\n"), screen.name).toMatch(/[А-Яа-яЁё]{4,}/u);
    }
  });

  it("«Экспорт» считает имя файла общим правилом и сверяет предпросмотр с квитанцией", () => {
    const source = readSource("desk/ExportSheet.tsx");
    expect(source).toMatch(/from "\.\.\/lib\/export-filename"/u);
    expect(source).toMatch(/\bexportFileName\s*\(/u);
    const testSource = readSource("desk/ExportSheet.test.tsx");
    expect(testSource).toContain("serverExportFileName");
    expect(testSource).toContain(".export-sheet__preview");
    expect(testSource).toContain("serverFileName");
  });

  it("названные it не пустые и не пропущены: в теле есть expect", () => {
    for (const screen of SCREENS) {
      for (const path of screen.tests) {
        const source = readSource(path);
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
const OWNER_MARKER = "owner-secret-7f3a";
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
  ownerId: OWNER_MARKER,
} as const;

const SECOND_BOOK = {
  id: SECOND_BOOK_ID,
  title: "Вторая книга",
  isActive: false,
  createdAt: "2026-02-14T11:00:00.000Z",
  ownerId: OWNER_MARKER,
} as const;

const STRUCTURE = {
  book: BOOK,
  activeChapterId: CHAPTER_ID,
  chapters: [
    { id: CHAPTER_ID, title: "Первая глава", position: 0, wordCount: 2 },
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
    text: "Первый абзац.\n\nВторой абзац.",
    wordCount: 4,
    updatedAt: "2026-02-14T10:00:00.000Z",
    ownerId: OWNER_MARKER,
  },
  activeChapterId: CHAPTER_ID,
  ownerId: OWNER_MARKER,
} as const;

const DRAFT_TARGET = {
  bookId: BOOK_ID,
  bookTitle: "Тихая книга",
  chapterId: CHAPTER_ID,
  chapterTitle: "Первая глава",
} as const;

const DRAFT_ITEM = {
  id: DRAFT_ID,
  title: "Поезд",
  state: "draft",
  formatStatus: "ready",
  preview: "Готовый текст листа.",
  hasFormatted: true,
  target: DRAFT_TARGET,
  createdAt: "2026-02-14T10:00:00.000Z",
  updatedAt: "2026-02-14T10:00:00.000Z",
  ownerId: OWNER_MARKER,
} as const;

const DRAFT_DETAIL = {
  ...DRAFT_ITEM,
  rawText: "Сырой текст листа.",
  formattedText: "Готовый текст листа.",
} as const;

const EDIT_PREVIEW = {
  editId: EDIT_ID,
  chapterTitle: "Первая глава",
  summary: "Сократить первый абзац.",
  fragment: { paragraphIndex: 0, before: "Первый абзац.", after: "Первый." },
} as const;

type GateScenario = "full" | "empty" | "loading" | "error" | "pending";

function gateFetch(scenario: GateScenario = "full"): typeof fetch {
  const impl = (async (
    input: RequestInfo | URL,
    init?: RequestInit,
  ): Promise<Response> => {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const path = (raw.split("?")[0] ?? raw).replace(/^https?:\/\/[^/]+/u, "");
    const method = (init?.method ?? "GET").toUpperCase();
    if (method === "GET" && path === "/api/books") {
      if (scenario === "empty") {
        return jsonResponse({ books: [], activeBookId: null });
      }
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
    if (method === "POST" && path === `/api/chapters/${CHAPTER_ID}/activate`) {
      return jsonResponse({ structure: STRUCTURE, activeChapterId: CHAPTER_ID });
    }
    if (method === "POST" && path === `/api/books/${BOOK_ID}/activate`) {
      return jsonResponse({ book: BOOK, activeBookId: BOOK_ID });
    }
    if (method === "GET" && path === "/api/dictation/texts") {
      if (scenario === "loading") {
        if (init?.signal?.aborted === true) {
          throw Object.assign(new Error("Aborted"), { name: "AbortError" });
        }
        return await new Promise<Response>((_, reject) => {
          init?.signal?.addEventListener(
            "abort",
            () => {
              reject(Object.assign(new Error("Aborted"), { name: "AbortError" }));
            },
            { once: true },
          );
        });
      }
      if (scenario === "error") {
        return apiError(503, "tma_unavailable", "Сервис временно недоступен.");
      }
      if (scenario === "empty") {
        return jsonResponse({ items: [] });
      }
      if (scenario === "pending") {
        return jsonResponse({
          items: [
            {
              ...DRAFT_ITEM,
              formatStatus: "queued",
              hasFormatted: false,
              preview: "Расшифровка ещё в работе.",
            },
          ],
        });
      }
      return jsonResponse({ items: [DRAFT_ITEM] });
    }
    if (method === "GET" && path === `/api/dictation/texts/${DRAFT_ID}`) {
      return jsonResponse({ text: DRAFT_DETAIL });
    }
    if (method === "GET" && path === `/api/edits/${EDIT_ID}`) {
      return jsonResponse(EDIT_PREVIEW);
    }
    if (method === "GET" && path === "/api/search") {
      return jsonResponse({
        query: "поезд",
        groups: {
          sheets: [
            {
              kind: "sheet",
              id: DRAFT_ID,
              title: "Поезд",
              snippet: "Готовый текст листа.",
              semantic: true,
              meta: {
                createdAt: DRAFT_ITEM.createdAt,
                updatedAt: DRAFT_ITEM.updatedAt,
                bookId: BOOK_ID,
                bookTitle: "Тихая книга",
                chapterId: CHAPTER_ID,
                chapterTitle: "Первая глава",
                ownerId: OWNER_MARKER,
              },
            },
          ],
          chapters: [],
          books: [],
        },
      });
    }
    return apiError(404, "not_found", "Не найдено.");
  }) as typeof fetch;
  const sessionOverrides =
    scenario === "empty"
      ? { activeBook: null, activeChapter: null }
      : scenario === "loading"
        ? {}
        : {};
  // Маркер владельца в ответе сессии: UI не должен вывести его в DOM/консоль.
  return withTestSession(impl, {
    ...sessionOverrides,
    ownerId: OWNER_MARKER,
  } as unknown as Parameters<typeof withTestSession>[1]);
}

function renderGate(
  path: string,
  scenario: GateScenario = "full",
): ReturnType<typeof render> {
  cleanup();
  const telegram = fakeTelegram(INIT_DATA_MARKER);
  const client = new ApiClient({
    getInitData: () => INIT_DATA_MARKER,
    fetchImpl: gateFetch(scenario),
  });
  window.history.pushState({}, "", path);
  return render(<App telegram={telegram} client={client} />);
}

afterEach(() => {
  cleanup();
  window.history.replaceState({}, "", "/");
  vi.restoreAllMocks();
});

describe("initData и ownerId не утекают в DOM и консоль на маршрутах «Стола»", () => {
  const PATHS_TO_CHECK = [
    "/",
    "/toc",
    "/drafts",
    "/dictation",
    `/chapters/${CHAPTER_ID}`,
    `/chapters/${CHAPTER_ID}/text?paragraph=0`,
    `/chapters/${CHAPTER_ID}/edit?paragraph=1`,
    `/edits/${EDIT_ID}`,
    `/sheets/${DRAFT_ID}`,
    `/sheets/${DRAFT_ID}/edit`,
    `/export?bookId=${BOOK_ID}&chapterId=${CHAPTER_ID}&sheetId=${DRAFT_ID}`,
    "/search?q=поезд",
    "/books",
    "/books/not-a-uuid/chapters",
    "/desk",
    "/unknown/screen",
  ];

  it("ни один маршрут, редирект и оверлей не выводят initData/ownerId в DOM и консоль", async () => {
    const consoleSpies = (["log", "info", "warn", "debug"] as const).map((method) =>
      vi.spyOn(console, method).mockImplementation(() => undefined),
    );
    for (const path of PATHS_TO_CHECK) {
      renderGate(path);
      await waitFor(() => {
        expect(document.querySelector("h1")).not.toBeNull();
      });
      const dom = document.documentElement.outerHTML;
      expect(dom, path).not.toContain(INIT_DATA_MARKER);
      expect(dom, path).not.toContain(OWNER_MARKER);
      expect(dom, path).not.toMatch(/query_id=|auth_date=|hash=[0-9a-f]/u);
      expect(window.location.pathname + window.location.search).not.toContain(
        INIT_DATA_MARKER,
      );
    }
    for (const spy of consoleSpies) {
      for (const call of spy.mock.calls) {
        expect(call.map(String).join(" ")).not.toContain(INIT_DATA_MARKER);
        expect(call.map(String).join(" ")).not.toContain(OWNER_MARKER);
      }
    }
  });

  it("открытые оверлеи и шторки не выводят initData/ownerId в DOM и консоль", async () => {
    const consoleSpies = (["log", "info", "warn", "debug"] as const).map((method) =>
      vi.spyOn(console, method).mockImplementation(() => undefined),
    );
    const assertClean = (label: string): void => {
      const dom = document.documentElement.outerHTML;
      expect(dom, label).not.toContain(INIT_DATA_MARKER);
      expect(dom, label).not.toContain(OWNER_MARKER);
    };

    renderGate("/");
    await screen.findByRole("main", { name: "Стол" });
    fireEvent.click(screen.getByRole("button", { name: "Поиск" }));
    await screen.findByRole("dialog", { name: "Поиск" });
    assertClean("поиск");
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Диктовать" }));
    await screen.findByRole("dialog", { name: "Новая запись" });
    assertClean("запись");

    renderGate("/drafts");
    const sheetOpen = await screen.findByRole("button", {
      name: "Открыть лист «Поезд»",
    });
    fireEvent.click(sheetOpen);
    const sheetDialog = await screen.findByRole("dialog", { name: "Поезд" });
    assertClean("лист");
    fireEvent.click(
      await within(sheetDialog).findByRole("button", { name: "Прикрепить к книге или главе…" }),
    );
    await screen.findByRole("dialog", { name: "Куда прикрепить лист?" });
    assertClean("выбор главы");

    renderGate(`/chapters/${CHAPTER_ID}`);
    const chapterDialog = await screen.findByRole("dialog", { name: "Первая глава" });
    assertClean("глава");
    fireEvent.click(within(chapterDialog).getByRole("button", { name: "ИИ-правка" }));
    await screen.findByRole("dialog", { name: "ИИ-правка" });
    assertClean("ИИ-правка");

    renderGate(
      `/export?bookId=${BOOK_ID}&chapterId=${CHAPTER_ID}`,
    );
    await screen.findByRole("dialog", { name: "Отправить в чат" });
    assertClean("экспорт");

    renderGate("/toc");
    fireEvent.contextMenu(
      await screen.findByRole("button", { name: "1. Первая глава" }),
      { button: 2 },
    );
    await screen.findByRole("dialog", { name: "Название и действия" });
    assertClean("действия");

    renderGate(`/sheets/${DRAFT_ID}/edit`);
    await screen.findByRole("dialog", { name: "Правка листа" });
    assertClean("ручная правка листа");
    for (const spy of consoleSpies) {
      for (const call of spy.mock.calls) {
        expect(call.map(String).join(" ")).not.toContain(INIT_DATA_MARKER);
        expect(call.map(String).join(" ")).not.toContain(OWNER_MARKER);
      }
    }
  });
});

describe("состав «Стола» и оверлеев по макету и design-system.md §6", () => {
  const FORBIDDEN = [
    /дневник/iu,
    /Черновики/u,
    /До 10 минут/u,
    /демо:\s*7-я минута/iu,
    /демо:\s*25 минут/iu,
    /Новый пользователь/u,
    /Есть записи/u,
    /Демо состояний/u,
    /Сброс/u,
  ] as const;

  function expectNoForbidden(root: ParentNode = document.body): void {
    const text = root instanceof HTMLElement ? root.textContent ?? "" : document.body.textContent ?? "";
    for (const pattern of FORBIDDEN) {
      expect(text, `запрещённый текст ${String(pattern)}`).not.toMatch(pattern);
    }
  }

  it("«Стол» в покое показывает зоны макета, подсказки и не содержит старой оболочки", async () => {
    renderGate("/");
    const main = await screen.findByRole("main", { name: "Стол" });
    expect(main).toHaveClass("desk", "desk-screen");
    expect(main.querySelector("h1")).toHaveClass("visually-hidden");
    await waitFor(() => {
      expect(main.querySelector(".desk-cloud__title")).toHaveTextContent(
        "Тихая книга",
      );
      expect(main.querySelector(".desk-cloud__meta")).toHaveTextContent(
        "1 глава · 2 слова",
      );
    });
    expect(main.querySelector(".desk-cloud__more")).toHaveTextContent("книги и главы ▾");
    expect(
      screen.getByRole("button", { name: "Переключить свет лампы" }),
    ).toHaveClass("desk-tool", "desk-tool--lamp");
    expect(screen.getByRole("button", { name: "Поиск" })).toHaveClass(
      "desk-tool",
      "desk-tool--search",
    );
    const trayButton = main.querySelector<HTMLElement>(".desk-tray__button");
    expect(trayButton).not.toBeNull();
    expect(trayButton).toHaveTextContent("Листы");
    expect(main.querySelector(".desk-tray__count")).toHaveTextContent("1");
    expect(main.querySelector(".desk-tray__chev")).toHaveTextContent("▴");
    expect(document.getElementById("sheets")).toHaveAttribute("hidden");
    expect(document.getElementById("booklist")).toHaveAttribute("hidden");
    expect(screen.getByRole("button", { name: "Диктовать" })).toHaveClass(
      "desk-mic",
    );
    for (const hint of DESK_HINTS_WITH_RECORDS) {
      expect(screen.getByText(hint)).toBeInTheDocument();
    }
    expect(document.querySelector(".app-layout")).toBeNull();
    expect(document.querySelector(".tma-header")).toBeNull();
    expect(document.querySelector(".binding-drawer__panel")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Открыть меню блокнота" }),
    ).toBeNull();
    expect(document.querySelector(".chapter-view__text")).toBeNull();
    expectNoForbidden(main);
  });

  it("пустой «Стол» показывает пунктирное облачко и приглашение, загрузка/ошибка — русские состояния", async () => {
    renderGate("/", "empty");
    expect(await screen.findByRole("main", { name: "Стол" })).toBeInTheDocument();
    expect(await screen.findByText("Здесь пока пусто.")).toBeInTheDocument();
    for (const hint of DESK_HINTS_EMPTY) {
      expect(screen.getByText(hint)).toBeInTheDocument();
    }
    const cloud = screen.getByRole("button", { name: "Создать книгу" });
    expect(cloud).toHaveClass("desk-cloud", "desk-cloud--empty");
    expect(within(cloud).getByText("Книга")).toBeInTheDocument();
    expect(
      within(cloud).getByText("необязательно — если захотите собрать книгу"),
    ).toBeInTheDocument();
    expect(within(cloud).getByText("＋ создать книгу")).toBeInTheDocument();
    expectNoForbidden(cloud);

    cleanup();
    renderGate("/", "loading");
    expect(await screen.findByRole("main", { name: "Стол" })).toHaveAttribute(
      "data-desk-state",
      "loading",
    );
    expect(await screen.findByText("Загрузка стола…")).toBeInTheDocument();
    expect(screen.queryByText("Здесь пока пусто.")).toBeNull();

    cleanup();
    renderGate("/", "error");
    const alert = await screen.findByRole("alert");
    expect(within(alert).getByText("Не удалось загрузить стол")).toBeInTheDocument();
    expect(within(alert).getByText("Сервис временно недоступен.")).toBeInTheDocument();
    expect(within(alert).getByRole("button", { name: "Повторить" })).toBeInTheDocument();
    expectNoForbidden();
  });

  it("«Оглавление» показывает книги, мету, главы и «＋ Новая…» без старых кнопок", async () => {
    renderGate("/toc");
    const booklist = await waitFor(() => {
      const element = document.getElementById("booklist");
      if (element === null || element.hasAttribute("hidden")) {
        throw new Error("список книг ещё скрыт");
      }
      return element;
    });
    expect(within(booklist).getByText("Книги и главы")).toBeInTheDocument();
    expect(
      within(booklist).getByRole("button", { name: "свернуть ▴" }),
    ).toBeInTheDocument();
    const list = within(booklist);
    expect(await list.findByText("Тихая книга")).toBeInTheDocument();
    expect(list.getByText("1 глава · 2 слова")).toBeInTheDocument();
    expect(await list.findByRole("button", { name: "1. Первая глава" })).toBeInTheDocument();
    expect(list.getByText("2 слова")).toBeInTheDocument();
    expect(list.getByRole("button", { name: "＋ Новая глава" })).toBeInTheDocument();
    expect(list.getByRole("button", { name: "＋ Новая книга" })).toBeInTheDocument();
    for (const old of ["Активная", "Выбрать", "Переименовать", "Добавить главу"]) {
      expect(list.queryByRole("button", { name: old })).toBeNull();
    }
    expect(booklist).toBeVisible();
    expectNoForbidden(booklist);
  });

  it("шторка записи: «Новая запись», «Голос»/«Текст», 00:00, 14 полос и «Начать запись» без демо", async () => {
    renderGate("/dictation");
    const dialog = await screen.findByRole("dialog", { name: "Новая запись" });
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(within(dialog).getByRole("button", { name: "Закрыть" })).toBeInTheDocument();
    expect(within(dialog).getByRole("tab", { name: "Голос" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(within(dialog).getByRole("tab", { name: "Текст" })).toBeInTheDocument();
    expect(within(dialog).getByRole("timer", { name: "Время записи" })).toHaveTextContent(
      "00:00",
    );
    expect(dialog.querySelectorAll(".desk-wave__bar")).toHaveLength(14);
    expect(
      within(dialog).getByText("Нажмите «Начать запись» — текст появится здесь по ходу речи."),
    ).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "Начать запись" })).toBeInTheDocument();
    expectNoForbidden(dialog);
    expect(dialog.textContent).not.toMatch(/10 минут|До лимита/u);
    fireEvent.click(within(dialog).getByRole("tab", { name: "Текст" }));
    expect(
      within(dialog).getByPlaceholderText("Напишите, что нужно запомнить…"),
    ).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "Готово" })).toBeInTheDocument();
  });

  it("лист и ручная правка: шапка, сегменты, подзаголовок «·», действия и поля", async () => {
    renderGate(`/sheets/${DRAFT_ID}`);
    const sheet = await screen.findByRole("dialog", { name: "Поезд" });
    expect(within(sheet).getByRole("button", { name: "Назад" })).toBeInTheDocument();
    expect(within(sheet).getByRole("button", { name: "Удалить" })).toBeInTheDocument();
    const subtitle = sheet.querySelector(".sheet-overlay__sub");
    expect(subtitle?.textContent).toMatch(/ · \d{2}:\d{2}$/u);
    expect(within(sheet).getByRole("tab", { name: "Отформатировал" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(within(sheet).getByRole("tab", { name: "Как сказал" })).toBeInTheDocument();
    expect(await within(sheet).findByText("Готовый текст листа.")).toBeInTheDocument();
    expect(
      within(sheet).getByRole("button", { name: "Прикрепить к книге или главе…" }),
    ).toBeInTheDocument();
    expect(within(sheet).getByRole("button", { name: "Править текст" })).toBeInTheDocument();
    expect(within(sheet).getByRole("button", { name: "Отправить в чат" })).toBeInTheDocument();
    expectNoForbidden(sheet);

    fireEvent.click(within(sheet).getByRole("button", { name: "Править текст" }));
    const manual = await screen.findByRole("dialog", { name: "Правка листа" });
    expect(manual.querySelector(".manual-sheet__sub")?.textContent).toContain(" · ");
    expect(
      within(manual).getByPlaceholderText("Текст листа. Абзацы разделяйте пустой строкой…"),
    ).toBeInTheDocument();
    expect(within(manual).getByRole("button", { name: "Отмена" })).toBeInTheDocument();
    expect(within(manual).getByRole("button", { name: "Сохранить" })).toBeInTheDocument();
    expect(manual.textContent).not.toMatch(/10 минут|ИИ/u);
  });

  it("глава, ручная правка, абзац и ИИ-правка: подписи, «До»/«После» и отсутствие лишнего", async () => {
    renderGate(`/chapters/${CHAPTER_ID}`);
    const chapter = await screen.findByRole("dialog", { name: "Первая глава" });
    expect(within(chapter).getByRole("button", { name: "Назад" })).toBeInTheDocument();
    expect(
      within(chapter).getByRole("button", { name: "Отправить в чат" }),
    ).toBeInTheDocument();
    expect(chapter.querySelector(".chapter-overlay__sub")).toHaveTextContent(
      "4 слова · Тихая книга",
    );
    expect(within(chapter).getByText("Первый абзац.")).toBeInTheDocument();
    expect(within(chapter).getByText("Второй абзац.")).toBeInTheDocument();
    expect(within(chapter).getByRole("button", { name: "Править текст" })).toBeInTheDocument();
    expect(within(chapter).getByRole("button", { name: "ИИ-правка" })).toBeInTheDocument();
    expectNoForbidden(chapter);

    fireEvent.click(within(chapter).getByRole("button", { name: "Править текст" }));
    const manual = await screen.findByRole("dialog", { name: "Правка текста" });
    expect(
      within(manual).getByPlaceholderText("Текст главы. Абзацы разделяйте пустой строкой…"),
    ).toBeInTheDocument();
    expect(manual.querySelector(".manual-chapter__sub")).toHaveTextContent(
      "Первая глава · 4 слова",
    );
    expect(within(manual).getByRole("button", { name: "Отмена" })).toBeInTheDocument();
    expect(within(manual).getByRole("button", { name: "Сохранить" })).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "Правка текста" })).toBeNull();
    });

    const paragraph = await screen.findByRole("button", { name: "Второй абзац." });
    fireEvent.click(paragraph);
    const paragraphEdit = await screen.findByRole("dialog", { name: "Правка абзаца" });
    expect(paragraphEdit.querySelector(".manual-chapter__sub")).toHaveTextContent(
      "Первая глава · абзац 2 из 2",
    );
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "Правка абзаца" })).toBeNull();
    });

    const chapterAgain = await screen.findByRole("dialog", { name: "Первая глава" });
    fireEvent.click(within(chapterAgain).getByRole("button", { name: "ИИ-правка" }));
    const ai = await screen.findByRole("dialog", { name: "ИИ-правка" });
    expect(within(ai).getByRole("tab", { name: "Голосом" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(within(ai).getByRole("tab", { name: "Текстом" })).toBeInTheDocument();
    fireEvent.click(within(ai).getByRole("tab", { name: "Текстом" }));
    expect(
      within(ai).getByPlaceholderText("Что изменить? Например: сократи первый абзац"),
    ).toBeInTheDocument();
    fireEvent.click(within(ai).getByRole("tab", { name: "Голосом" }));
    expect(within(ai).getByRole("button", { name: "Начать запись" })).toBeInTheDocument();
    expect(within(ai).getByRole("button", { name: "Отмена" })).toBeInTheDocument();
    expect(within(ai).getByRole("button", { name: "Применить" })).toBeInTheDocument();
    expect(ai.textContent).not.toMatch(/10 минут|До лимита|демо:/u);
  });

  it("pending-статус ленты «Листы» показывает «форматируется…» без демо и лишних элементов", async () => {
    renderGate("/drafts", "pending");
    await waitFor(() => {
      expect(document.getElementById("sheets")).not.toHaveAttribute("hidden");
    });
    const pendingMeta = await waitFor(() => {
      const node = document.querySelector(".desk-sheets__meta");
      if (node === null) {
        throw new Error("мета статуса ещё не появилась");
      }
      return node;
    });
    expect(pendingMeta).toHaveTextContent("форматируется…");
    expect(document.querySelector(".desk-sheets__card")).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Повторить" })).toBeNull();
    expectNoForbidden();
  });

  it("экспорт: «Что отправить»/«Формат», имя файла и «Отправить файл» без лишних элементов", async () => {
    renderGate(`/export?bookId=${BOOK_ID}&chapterId=${CHAPTER_ID}`);
    const dialog = await screen.findByRole("dialog", { name: "Отправить в чат" });
    expect(await within(dialog).findByText("Что отправить")).toBeInTheDocument();
    expect(within(dialog).getByRole("tab", { name: "Вся книга" })).toBeInTheDocument();
    expect(within(dialog).getByRole("tab", { name: "Эта глава" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(within(dialog).getByText("Формат")).toBeInTheDocument();
    expect(within(dialog).getByRole("tab", { name: "Markdown" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(within(dialog).getByRole("tab", { name: "DOCX" })).toBeInTheDocument();
    await waitFor(() => {
      expect(
        dialog.querySelector(".export-sheet__preview")?.textContent,
      ).toMatch(/^Будет отправлен: .+\.md$/u);
    });
    expect(within(dialog).getByRole("button", { name: "Отправить файл" })).toBeInTheDocument();
    expect(within(dialog).queryByText("Предпросмотр файла")).toBeNull();
    expectNoForbidden(dialog);
  });

  it("поиск: поле, чипы, подсказка, группы и тег «по смыслу»", async () => {
    renderGate("/search");
    const dialog = await screen.findByRole("dialog", { name: "Поиск" });
    expect(
      within(dialog).getByPlaceholderText("Искать по листам, главам и книгам…"),
    ).toBeInTheDocument();
    for (const chip of ["поезд", "устал", "веранда", "набережная"]) {
      expect(within(dialog).getByRole("button", { name: chip })).toBeInTheDocument();
    }
    expect(
      within(dialog).getByText("Ищет и по смыслу: «поезд» найдёт лист про сцену на вокзале."),
    ).toBeInTheDocument();
    fireEvent.change(within(dialog).getByRole("searchbox"), {
      target: { value: "поезд" },
    });
    expect(
      within(dialog).queryByText("Ищет и по смыслу: «поезд» найдёт лист про сцену на вокзале."),
    ).toBeNull();
    expect(await within(dialog).findByRole("heading", { name: "Листы" })).toBeInTheDocument();
    expect(within(dialog).getByText("по смыслу")).toBeInTheDocument();
    expect(within(dialog).getByText("Поезд")).toBeInTheDocument();
    expectNoForbidden(dialog);
  });

  it("шторка действий, перенос главы и выбор главы показывают свои поля и кнопки", async () => {
    renderGate("/toc");
    const chapterRow = await screen.findByRole("button", { name: "1. Первая глава" });
    fireEvent.contextMenu(chapterRow, { button: 2 });
    const actions = await screen.findByRole("dialog", { name: "Название и действия" });
    expect(within(actions).getByLabelText("Название")).toHaveValue("Первая глава");
    for (const label of ["Сохранить", "Отправить в чат", "Выше", "Ниже", "В книгу…", "Удалить"]) {
      expect(within(actions).getByRole("button", { name: label })).toBeInTheDocument();
    }
    expect(
      within(actions).queryByRole("button", { name: "Вернуть в листы" }),
    ).toBeNull();
    fireEvent.click(within(actions).getByRole("button", { name: "В книгу…" }));
    const move = await screen.findByRole("dialog", { name: "Перенести главу в книгу" });
    expect(await within(move).findByText("Вторая книга")).toBeInTheDocument();
    expect(within(move).getByText("пока без глав")).toBeInTheDocument();
    const toSheet = within(move).getByRole("button", { name: "Вернуть в листы" });
    expect(toSheet).toBeEnabled();
    expect(toSheet).toHaveClass("desk-button", "desk-button--ghost");
    expectNoForbidden(move);

    cleanup();
    renderGate("/drafts");
    const sheetOpen = await screen.findByRole("button", { name: "Открыть лист «Поезд»" });
    fireEvent.click(sheetOpen);
    const sheet = await screen.findByRole("dialog", { name: "Поезд" });
    fireEvent.click(
      await within(sheet).findByRole("button", { name: "Прикрепить к книге или главе…" }),
    );
    const picker = await screen.findByRole("dialog", { name: "Куда прикрепить лист?" });
    expect(await within(picker).findByText("Тихая книга")).toBeInTheDocument();
    expect(await within(picker).findByRole("button", { name: /Первая глава/u })).toBeInTheDocument();
    expect(within(picker).getByText("＋ Новая глава в «Тихая книга»")).toBeInTheDocument();
    expectNoForbidden(picker);
  });

  it("фокус удерживается в диалоге и возвращается на кнопку-триггер", async () => {
    renderGate("/");
    const trigger = await screen.findByRole("button", { name: "Поиск" });
    trigger.focus();
    fireEvent.click(trigger);
    const dialog = await screen.findByRole("dialog", { name: "Поиск" });
    await waitFor(() => {
      expect(dialog.contains(document.activeElement)).toBe(true);
    });
    const focusable = Array.from(
      dialog.querySelectorAll<HTMLElement>(
        'button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [href], [tabindex]:not([tabindex="-1"])',
      ),
    ).filter((element) => !element.closest("[hidden]"));
    const first = focusable[0]!;
    const last = focusable[focusable.length - 1]!;
    last.focus();
    fireEvent.keyDown(document, { key: "Tab" });
    expect(document.activeElement).toBe(first);
    first.focus();
    fireEvent.keyDown(document, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(last);

    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "Поиск" })).toBeNull();
    });
    expect(document.activeElement).toBe(trigger);
  });

  it("офлайн показывает плашку и тост существующими компонентами", async () => {
    renderGate("/");
    await screen.findByRole("main", { name: "Стол" });
    window.dispatchEvent(new Event("offline"));
    expect(await screen.findByText(OFFLINE_BANNER_TEXT)).toBeInTheDocument();
    expect(await screen.findByText(DESK_OFFLINE_TOAST)).toBeInTheDocument();
    expect(document.querySelector(".desk-screen")).toHaveClass(
      "desk-screen--offline",
    );
    expect(
      screen.getByText(OFFLINE_BANNER_TEXT).closest('[role="status"]'),
    ).not.toBeNull();
    expectNoForbidden();
  });

  it("исходники «Стола» без innerHTML и запрещённых терминов, старые экраны удалены, WebApp читает только адаптер", () => {
    const files: string[] = [];
    const walk = (relative: string): void => {
      const directory = join(WEB_SRC, relative);
      for (const entry of readdirSync(directory, { withFileTypes: true })) {
        const next = relative === "" ? entry.name : `${relative}/${entry.name}`;
        if (entry.isDirectory()) {
          walk(next);
          continue;
        }
        if (!/\.(?:ts|tsx)$/u.test(entry.name)) {
          continue;
        }
        if (/\.test\.(?:ts|tsx)$/u.test(entry.name)) {
          continue;
        }
        files.push(next);
      }
    };
    walk("");
    expect(files.length).toBeGreaterThan(0);

    const withoutComments = (source: string): string =>
      source
        .replace(/\/\*[\s\S]*?\*\//gu, "")
        .replace(/\/\/.*$/gmu, "");
    const forbiddenSource = [
      /innerHTML/u,
      /dangerouslySetInnerHTML/u,
      /outerHTML/u,
      /дневник/iu,
      /Черновики/u,
      /До 10 минут/u,
      /демо:\s*7-я минута/iu,
      /демо:\s*25 минут/iu,
    ];
    const webAppReaders: string[] = [];
    for (const path of files) {
      const source = withoutComments(readSource(path));
      for (const pattern of forbiddenSource) {
        expect(source, `${path}: ${String(pattern)}`).not.toMatch(pattern);
      }
      if (/\.Telegram\??\.WebApp\b/u.test(source)) {
        webAppReaders.push(path);
      }
      expect(source, `${path}: Telegram SDK`).not.toMatch(
        /@telegram-apps|telegram-web-app|from\s+["']@telegram/u,
      );
    }
    expect(webAppReaders).toEqual(["telegram/adapter.ts"]);

    for (const file of [
      "components/AppLayout.tsx",
      "components/TmaHeader.tsx",
      "components/BindingDrawer.tsx",
      "components/TmaLayoutContext.tsx",
      "components/EditSheet.tsx",
      "screens/ChapterScreen.tsx",
      "screens/TocScreen.tsx",
      "screens/DictationScreen.tsx",
      "screens/DraftsScreen.tsx",
      "screens/ExportScreen.tsx",
      "screens/DraftSheet.tsx",
    ]) {
      expect(existsSync(join(WEB_SRC, file)), file).toBe(false);
    }
    const routesSource = readSource("routes.tsx");
    expect(routesSource).not.toMatch(
      /ChapterScreen|TocScreen|DictationScreen|DraftsScreen|ExportScreen|DraftSheet|EditSheet|AppLayout|TmaHeader|BindingDrawer|TmaLayoutContext/u,
    );
    expect(readSource("screens/BooksScreen.tsx")).toContain("DeskScreen");
    expect(readSource("screens/ChaptersScreen.tsx")).toContain("DeskScreen");
    expect(DESK_LOCAL_SAVED_TOAST).toBeTruthy();
  });
});

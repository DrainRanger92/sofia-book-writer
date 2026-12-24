/**
 * e2e TMA (009/T-017, 010/T-007, T-033, 013/T-001): список книг и глав
 * «Стола» на настоящем HTTP API.
 *
 * Проверяются создание и переименование книги/главы карандашом (`PATCH
 * /api/books/:id`, `PATCH /api/chapters/:id`), добавление глав, отсутствие
 * перестановки телом главы (порядок меняет только ручка T-003), выбор активной
 * главы/книги, удаление глав и книг drag-броском в корзину с подтверждением и
 * пустое облачко. Внешние порты, сеть и токены не используются.
 */
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  BooksResponse,
  ChapterStructure,
} from "@contracts";
import { PATHS } from "../paths";
import {
  createBookViaApi,
  createChapterViaApi,
  createObservedClient,
  expectCleanLogs,
} from "./e2e-helpers";
import {
  ALICE_FIRST_NAME,
  ALICE_TELEGRAM_ID,
  ALICE_USERNAME,
  openTma,
  useTmaFixture,
} from "./e2e-harness";

const fixture = useTmaFixture();

const EMPTY_BOOK_META = "пока без глав";
const RENAMED_BOOK_TITLE = "Роман новый";
const RENAMED_CHAPTER_TITLE = "Пролог";

afterEach(() => {
  vi.restoreAllMocks();
});

function mockRect(
  element: Element,
  rect: { left: number; top: number; width: number; height: number },
): void {
  const full: DOMRect = {
    x: rect.left,
    y: rect.top,
    left: rect.left,
    top: rect.top,
    width: rect.width,
    height: rect.height,
    right: rect.left + rect.width,
    bottom: rect.top + rect.height,
    toJSON: () => ({}),
  };
  vi.spyOn(element, "getBoundingClientRect").mockReturnValue(full);
}

function bookCards(): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>(".desk-book"));
}

function bookCard(title: string): HTMLElement {
  const card = bookCards().find(
    (node) => node.querySelector(".desk-book__title")?.textContent === title,
  );
  if (card === undefined) {
    throw new Error(`e2e: не найдена карточка книги «${title}»`);
  }
  return card;
}

function bookHead(title: string): HTMLElement {
  const head = bookCard(title).querySelector<HTMLElement>(".desk-book__head");
  if (head === null) {
    throw new Error(`e2e: нет заголовка книги «${title}»`);
  }
  return head;
}

function bookTitlesInOrder(): string[] {
  return bookCards().map(
    (card) => card.querySelector(".desk-book__title")?.textContent ?? "",
  );
}

function chapterTitlesInOrder(): string[] {
  return Array.from(
    document.querySelectorAll(".desk-book__chapter-title"),
  ).map((node) => node.textContent ?? "");
}

function openBookList(): void {
  const cloud = document.querySelector<HTMLElement>(".desk-cloud");
  if (cloud === null) {
    throw new Error("e2e: облачко книги не отрисовано");
  }
  if (document.getElementById("booklist")?.hasAttribute("hidden") === true) {
    fireEvent.click(cloud);
  }
}

async function ensureBookExpanded(
  user: ReturnType<typeof userEvent.setup>,
  title: string,
): Promise<void> {
  const head = bookHead(title);
  if (head.getAttribute("aria-expanded") === "false") {
    await user.click(head);
  }
}

async function dragChapter(
  source: HTMLElement,
  target: HTMLElement,
  side: "before" | "after",
): Promise<void> {
  mockRect(source, { left: 10, top: 500, width: 300, height: 44 });
  fireEvent.pointerDown(source, {
    button: 0,
    isPrimary: true,
    pointerId: 1,
    clientX: 30,
    clientY: 520,
  });
  fireEvent.pointerMove(window, { pointerId: 1, clientX: 60, clientY: 520 });
  expect(document.querySelector("[data-desk-drag-layer]")).not.toBeNull();
  mockRect(target, { left: 0, top: 300, width: 300, height: 44 });
  const x = 150;
  const y = side === "before" ? 308 : 336;
  fireEvent.pointerMove(window, { pointerId: 1, clientX: x, clientY: y });
  // Тело главы на строку своей книги — no-op без подсветки и ins-*.
  expect(target).not.toHaveClass("over");
  expect(target).not.toHaveClass("ins-before");
  expect(target).not.toHaveClass("ins-after");
  fireEvent.pointerUp(window, { pointerId: 1, clientX: x, clientY: y });
  expect(document.querySelector("[data-desk-drag-layer]")).toBeNull();
}

async function dragElementToTrash(source: HTMLElement): Promise<void> {
  mockRect(source, { left: 10, top: 500, width: 300, height: 44 });
  fireEvent.pointerDown(source, {
    button: 0,
    isPrimary: true,
    pointerId: 1,
    clientX: 30,
    clientY: 520,
  });
  fireEvent.pointerMove(window, { pointerId: 1, clientX: 60, clientY: 520 });
  const trash = document.querySelector<HTMLElement>(
    '[data-desk-drag-layer] [data-drop="trash"]',
  );
  if (trash === null) {
    throw new Error("e2e: нет зоны корзины");
  }
  mockRect(trash, { left: 200, top: 300, width: 86, height: 96 });
  fireEvent.pointerMove(window, { pointerId: 1, clientX: 240, clientY: 350 });
  fireEvent.pointerUp(window, { pointerId: 1, clientX: 240, clientY: 350 });
  expect(document.querySelector("[data-desk-drag-layer]")).toBeNull();
}

describe("e2e TMA: список книг и глав «Стола»", () => {
  it("создаёт книгу, добавляет главы, не переставляет телом главы drag-броском и выбирает активную", async () => {
    const f = fixture();
    const user = userEvent.setup();
    const { client, requests } = createObservedClient(
      f.server,
      f.aliceInitData,
    );
    openTma({ fixture: f, client, initialEntries: [PATHS.toc] });

    expect(
      await screen.findByRole("main", { name: "Стол" }),
    ).toBeInTheDocument();
    await waitFor(() => {
      expect(document.getElementById("booklist")).not.toHaveAttribute("hidden");
    });
    const emptyCloud = await screen.findByRole("button", {
      name: "Создать книгу",
    });
    expect(emptyCloud).toHaveClass("desk-cloud", "desk-cloud--empty");

    // Пустое состояние: создание книги через форму «Новая книга».
    await user.click(emptyCloud);
    const newBookDialog = await screen.findByRole("dialog", {
      name: "Новая книга",
    });
    await user.type(
      within(newBookDialog).getByLabelText("Название книги"),
      "Роман",
    );
    await user.click(
      within(newBookDialog).getByRole("button", { name: "Создать" }),
    );
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    await waitFor(() => {
      expect(bookCard("Роман")).toBeInTheDocument();
    });
    expect(bookCard("Роман").querySelector(".desk-book__meta")).toHaveTextContent(
      EMPTY_BOOK_META,
    );
    expect(document.querySelector(".desk-cloud__title")).toHaveTextContent("Роман");

    // Переименование книги карандашом в облаке: PATCH /api/books/:id.
    fireEvent.click(
      screen.getByRole("button", { name: "Переименовать книгу «Роман»" }),
    );
    const bookRenameInput = await screen.findByRole("textbox", {
      name: "Название книги",
    });
    await user.clear(bookRenameInput);
    await user.type(bookRenameInput, RENAMED_BOOK_TITLE);
    fireEvent.keyDown(bookRenameInput, { key: "Enter" });
    await waitFor(() => {
      expect(bookCard(RENAMED_BOOK_TITLE)).toBeInTheDocument();
    });
    expect(document.querySelector(".desk-cloud__title")).toHaveTextContent(
      RENAMED_BOOK_TITLE,
    );
    expect(
      screen.queryByRole("textbox", { name: "Название книги" }),
    ).toBeNull();

    const booksAfterRename = await f.aliceClient.get<BooksResponse>(
      "/api/books",
    );
    const book = booksAfterRename.books[0];
    expect(book?.title).toBe(RENAMED_BOOK_TITLE);
    expect(book?.isActive).toBe(true);
    const patchBook = requests.find(
      (entry) =>
        entry.method === "PATCH" &&
        entry.path === `/api/books/${book?.id ?? ""}`,
    );
    expect(patchBook?.status).toBe(200);

    // Три главы через форму «Добавить главу»; новая глава сразу активна.
    for (const title of ["Начало", "Середина", "Финал"]) {
      const card = bookCard(RENAMED_BOOK_TITLE);
      await user.click(
        within(card).getByRole("button", { name: "＋ Новая глава" }),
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
          name: new RegExp(`^\\d+\\. ${title}$`, "u"),
        }),
      ).toBeInTheDocument();
    }
    expect(chapterTitlesInOrder()).toEqual(["Начало", "Середина", "Финал"]);
    let structure = await f.aliceClient.get<ChapterStructure>(
      `/api/books/${book?.id ?? ""}/chapters`,
    );
    expect(structure.activeChapterId).toBe(structure.chapters[2]?.id);

    // Переименование главы карандашом в строке: PATCH /api/chapters/:id.
    const startChapterId = structure.chapters.find(
      (entry) => entry.title === "Начало",
    )?.id;
    if (startChapterId === undefined) {
      throw new Error("e2e: глава «Начало» не найдена");
    }
    fireEvent.click(
      screen.getByRole("button", { name: "Переименовать главу «Начало»" }),
    );
    const chapterRenameInput = await screen.findByRole("textbox", {
      name: "Название главы",
    });
    await user.clear(chapterRenameInput);
    await user.type(chapterRenameInput, RENAMED_CHAPTER_TITLE);
    fireEvent.keyDown(chapterRenameInput, { key: "Enter" });
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: `1. ${RENAMED_CHAPTER_TITLE}` }),
      ).toBeInTheDocument();
    });
    expect(chapterTitlesInOrder()).toEqual([
      RENAMED_CHAPTER_TITLE,
      "Середина",
      "Финал",
    ]);
    expect(
      requests.find(
        (entry) =>
          entry.method === "PATCH" &&
          entry.path === `/api/chapters/${startChapterId}`,
      )?.status,
    ).toBe(200);
    structure = await f.aliceClient.get<ChapterStructure>(
      `/api/books/${book?.id ?? ""}/chapters`,
    );
    expect(
      structure.chapters.find((entry) => entry.id === startChapterId)?.title,
    ).toBe(RENAMED_CHAPTER_TITLE);

    // Тело главы переносит, но порядок не меняет: бросок на строку своей
    // книги не показывает ins-before/ins-after и не шлёт move.
    await ensureBookExpanded(user, RENAMED_BOOK_TITLE);
    const bookId = book?.id ?? "";
    await dragChapter(
      screen.getByRole("button", { name: `1. ${RENAMED_CHAPTER_TITLE}` }),
      screen.getByRole("button", { name: "2. Середина" }),
      "after",
    );
    await waitFor(() => {
      expect(chapterTitlesInOrder()).toEqual([
        RENAMED_CHAPTER_TITLE,
        "Середина",
        "Финал",
      ]);
    });
    structure = await f.aliceClient.get<ChapterStructure>(
      `/api/books/${bookId}/chapters`,
    );
    expect(structure.chapters.map((entry) => entry.position)).toEqual([0, 1, 2]);
    expect(
      requests.filter(
        (entry) => entry.method === "POST" && entry.path.endsWith("/move"),
      ),
    ).toHaveLength(0);

    // Короткий тап по строке «Середина» активирует главу и открывает оверлей.
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    await user.click(screen.getByRole("button", { name: "2. Середина" }));
    const overlay = await screen.findByRole("dialog", { name: "Середина" });
    expect(overlay).toBeInTheDocument();
    structure = await f.aliceClient.get<ChapterStructure>(
      `/api/books/${bookId}/chapters`,
    );
    expect(
      structure.chapters.find((entry) => entry.title === "Середина")?.id,
    ).toBe(structure.activeChapterId);
    expect(
      requests.some(
        (entry) =>
          entry.method === "POST" &&
          entry.path.endsWith("/activate") &&
          entry.status === 200,
      ),
    ).toBe(true);

    expectCleanLogs(
      f,
      [
        "Роман",
        RENAMED_BOOK_TITLE,
        "Начало",
        RENAMED_CHAPTER_TITLE,
        "Середина",
        "Финал",
        ALICE_FIRST_NAME,
        ALICE_USERNAME,
        String(ALICE_TELEGRAM_ID),
      ],
      [f.aliceInitData],
    );
  });

  it("переключает активную книгу открытием её главы, удаляет главы и книги с подтверждением и показывает пустое облачко", async () => {
    const f = fixture();
    const user = userEvent.setup();
    const first = await createBookViaApi(f.aliceClient, "Первая книга");
    await createChapterViaApi(f.aliceClient, first.id, "Глава один");
    await createBookViaApi(f.aliceClient, "Вторая книга");
    await createChapterViaApi(f.aliceClient, first.id, "Ещё глава");

    openTma({ fixture: f, initialEntries: [PATHS.toc] });
    expect(
      await screen.findByRole("main", { name: "Стол" }),
    ).toBeInTheDocument();
    await waitFor(() => {
      expect(bookCards()).toHaveLength(2);
      expect(bookTitlesInOrder()).toEqual(["Вторая книга", "Первая книга"]);
    });
    // Активная книга — последняя созданная (Вторая книга), она выше в списке.
    await waitFor(() => {
      expect(document.querySelector(".desk-cloud__title")).toHaveTextContent(
        "Вторая книга",
      );
    });
    let books = await f.aliceClient.get<BooksResponse>("/api/books");
    expect(books.books.find((entry) => entry.id === first.id)?.isActive).toBe(
      false,
    );

    // Открытие главы неактивной книги активирует книгу, затем главу.
    openBookList();
    await ensureBookExpanded(user, "Вторая книга");
    await ensureBookExpanded(user, "Первая книга");
    const openChapter = await screen.findByRole("button", {
      name: "1. Глава один",
    });
    await user.click(openChapter);
    const chapterOverlay = await screen.findByRole("dialog", {
      name: "Глава один",
    });
    expect(chapterOverlay).toBeInTheDocument();
    books = await f.aliceClient.get<BooksResponse>("/api/books");
    expect(books.books.find((entry) => entry.id === first.id)?.isActive).toBe(
      true,
    );
    await waitFor(() => {
      expect(bookTitlesInOrder()).toEqual(["Первая книга", "Вторая книга"]);
      expect(document.querySelector(".desk-cloud__title")).toHaveTextContent(
        "Первая книга",
      );
    });
    await user.click(
      within(chapterOverlay).getByRole("button", { name: "Назад" }),
    );
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });

    // Удаление глав drag-броском в корзину и подтверждением.
    for (const title of ["Глава один", "Ещё глава"]) {
      await ensureBookExpanded(user, "Первая книга");
      const chapterButton = await screen.findByRole("button", {
        name: `1. ${title}`,
      });
      await dragElementToTrash(chapterButton);
      const confirm = await screen.findByRole("group", {
        name: `Удалить «${title}»?`,
      });
      await user.click(within(confirm).getByRole("button", { name: "Удалить" }));
      await waitFor(() => {
        expect(
          screen.queryByRole("button", { name: new RegExp(title, "u") }),
        ).toBeNull();
      });
    }
    expect(
      bookCard("Первая книга").querySelector(".desk-book__meta"),
    ).toHaveTextContent(EMPTY_BOOK_META);
    const afterDeleteChapters = await f.aliceClient.get<ChapterStructure>(
      `/api/books/${first.id}/chapters`,
    );
    expect(afterDeleteChapters.chapters).toEqual([]);

    // Удаление книг drag-броском в корзину: вторая, затем последняя даёт пустое облачко.
    await dragElementToTrash(bookHead("Вторая книга"));
    let confirm = await screen.findByRole("group", {
      name: "Удалить «Вторая книга»?",
    });
    await user.click(within(confirm).getByRole("button", { name: "Удалить" }));
    await waitFor(() => {
      expect(bookCards()).toHaveLength(1);
    });

    await dragElementToTrash(bookHead("Первая книга"));
    confirm = await screen.findByRole("group", {
      name: "Удалить «Первая книга»?",
    });
    await user.click(within(confirm).getByRole("button", { name: "Удалить" }));
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "Создать книгу" }),
      ).toHaveClass("desk-cloud", "desk-cloud--empty");
    });
    expect(
      (await f.aliceClient.get<BooksResponse>("/api/books")).books,
    ).toEqual([]);

    expectCleanLogs(
      f,
      [
        "Первая книга",
        "Вторая книга",
        "Глава один",
        "Ещё глава",
        ALICE_FIRST_NAME,
        ALICE_USERNAME,
        String(ALICE_TELEGRAM_ID),
      ],
      [f.aliceInitData],
    );
  });

  it("startapp=mybooks раскрывает список книг и глав как /toc без редиректа и очищает URL", async () => {
    const f = fixture();
    const book = await createBookViaApi(f.aliceClient, "Книга по кнопке");
    await createChapterViaApi(f.aliceClient, book.id, "Глава по кнопке");
    const { client, requests } = createObservedClient(
      f.server,
      f.aliceInitData,
    );
    const replaceState = vi.spyOn(window.history, "replaceState");
    const view = openTma({
      fixture: f,
      client,
      initialEntries: ["/?startapp=mybooks&foo=bar#top"],
    });
    expect(
      await screen.findByRole("main", { name: "Стол" }),
    ).toBeInTheDocument();
    await waitFor(() => {
      expect(replaceState).toHaveBeenCalledWith(
        expect.anything(),
        "",
        "/?foo=bar#top",
      );
      expect(document.getElementById("booklist")).not.toHaveAttribute("hidden");
    });
    expect(view.router.state.location.pathname).toBe(PATHS.home);
    expect(window.location.pathname).toBe("/");
    expect(window.location.search).toBe("?foo=bar");
    expect(window.location.hash).toBe("#top");
    await waitFor(() => {
      expect(bookTitlesInOrder()).toEqual(["Книга по кнопке"]);
      expect(chapterTitlesInOrder()).toEqual(["Глава по кнопке"]);
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(
      requests.some(
        (entry) =>
          entry.method === "GET" &&
          entry.path === `/api/books/${book.id}/chapters` &&
          entry.status === 200,
      ),
    ).toBe(true);
    expect(requests.some((entry) => entry.method !== "GET")).toBe(false);
    view.unmount();

    // Прямой `/toc` по-прежнему открывает тот же список без стартового параметра.
    const direct = openTma({
      fixture: f,
      client,
      initialEntries: [PATHS.toc],
    });
    await waitFor(() => {
      expect(document.getElementById("booklist")).not.toHaveAttribute("hidden");
      expect(bookTitlesInOrder()).toEqual(["Книга по кнопке"]);
    });
    expect(direct.router.state.location.pathname).toBe(PATHS.toc);
    direct.unmount();

    expectCleanLogs(
      f,
      [
        "Книга по кнопке",
        "Глава по кнопке",
        ALICE_FIRST_NAME,
        ALICE_USERNAME,
        String(ALICE_TELEGRAM_ID),
      ],
      [f.aliceInitData],
    );
  });
});

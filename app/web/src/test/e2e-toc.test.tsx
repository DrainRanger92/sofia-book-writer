/**
 * e2e TMA (009/T-017, 010/T-007): единое «Оглавление» на настоящем HTTP API.
 *
 * Проверяются создание и переименование книги (`PATCH /api/books/:id`),
 * пустые состояния книг и глав, добавление/переименование/перемещение/выбор
 * и удаление глав и книг через шторку действий и инлайн-подтверждение, а также
 * обновление активной книги. Внешние порты, сеть и токены не используются.
 */
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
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

const EMPTY_CHAPTERS_MESSAGE =
  "В этой книге пока нет глав — добавьте первую, чтобы начать диктовку.";

function bookRow(title: string): HTMLElement {
  const rows = screen
    .getAllByText(title)
    .map((node) => node.closest("li"))
    .filter((row): row is HTMLLIElement => row !== null);
  if (rows.length === 0) {
    throw new Error(`e2e: не найдена карточка книги «${title}»`);
  }
  return rows[0]!;
}

function chapterRow(title: string): HTMLElement {
  const rows = screen
    .getAllByText(title)
    .map((node) => node.closest("li.chapter"))
    .filter((row): row is HTMLLIElement => row !== null);
  if (rows.length === 0) {
    throw new Error(`e2e: не найдена строка главы «${title}»`);
  }
  return rows[0]!;
}

function chapterTitlesInOrder(): string[] {
  return Array.from(document.querySelectorAll(".chapter__title")).map(
    (node) => node.textContent ?? "",
  );
}

function bookActiveBadge(title: string): HTMLElement | null {
  return bookRow(title).querySelector<HTMLElement>(
    ".book__head .theme-active-badge",
  );
}

function openBookActions(title: string): HTMLElement {
  const heading = within(bookRow(title)).getByRole("heading", {
    level: 2,
    name: title,
  });
  fireEvent.contextMenu(heading, { button: 2 });
  return screen.getByRole("dialog", { name: title });
}

function openChapterActions(title: string): HTMLElement {
  fireEvent.contextMenu(
    within(chapterRow(title)).getByRole("button"),
    { button: 2 },
  );
  return screen.getByRole("dialog", { name: title });
}

describe("e2e TMA: «Оглавление»", () => {
  it("создаёт книгу, переименовывает её через PATCH, добавляет и переименовывает главы, перемещает и выбирает активную", async () => {
    const f = fixture();
    const user = userEvent.setup();
    const { client, requests } = createObservedClient(
      f.server,
      f.aliceInitData,
    );
    openTma({ fixture: f, client, initialEntries: [PATHS.toc] });

    expect(
      await screen.findByRole("heading", { level: 1, name: "Оглавление" }),
    ).toBeInTheDocument();
    expect(await screen.findByText("У вас пока нет книг")).toBeInTheDocument();
    expect(screen.getByText("0 книг")).toBeInTheDocument();

    // Пустое состояние книги: создание через форму «Новая книга».
    await user.click(screen.getByRole("button", { name: "Новая книга" }));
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
      expect(bookRow("Роман")).toBeInTheDocument();
    });
    expect(await screen.findByText(EMPTY_CHAPTERS_MESSAGE)).toBeInTheDocument();
    expect(within(bookRow("Роман")).getByText("Пока без глав")).toBeInTheDocument();
    expect(screen.getByText("1 книга")).toBeInTheDocument();
    expect(bookActiveBadge("Роман")).toHaveTextContent("Активная");

    // Переименование книги: шторка действий → форма → PATCH /api/books/:id.
    const bookActions = openBookActions("Роман");
    expect(
      within(bookActions).getByRole("button", { name: "Переименовать" }),
    ).toBeInTheDocument();
    expect(
      within(bookActions).getByRole("button", { name: "Удалить" }),
    ).toBeInTheDocument();
    await user.click(
      within(bookActions).getByRole("button", { name: "Переименовать" }),
    );
    const renameBookDialog = await screen.findByRole("dialog", {
      name: "Переименовать книгу",
    });
    const bookTitleInput = within(renameBookDialog).getByLabelText(
      "Новое название книги",
    );
    expect(bookTitleInput).toHaveValue("Роман");
    await user.clear(bookTitleInput);
    await user.type(bookTitleInput, "Роман новый");
    await user.click(
      within(renameBookDialog).getByRole("button", { name: "Сохранить" }),
    );
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    await waitFor(() => {
      expect(bookRow("Роман новый")).toBeInTheDocument();
    });
    await waitFor(() => {
      expect(screen.queryByText("Роман")).toBeNull();
    });

    const booksAfterRename = await f.aliceClient.get<BooksResponse>(
      "/api/books",
    );
    const book = booksAfterRename.books[0];
    expect(book?.title).toBe("Роман новый");
    expect(book?.isActive).toBe(true);
    const patchBook = requests.find(
      (entry) =>
        entry.method === "PATCH" &&
        entry.path === `/api/books/${book?.id ?? ""}`,
    );
    expect(patchBook?.status).toBe(200);

    // Три главы через форму добавления; новая глава сразу становится активной.
    for (const title of ["Начало", "Середина", "Финал"]) {
      const row = bookRow("Роман новый");
      await user.click(
        within(row).getByRole("button", { name: "Добавить главу" }),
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
      expect(await screen.findByText(title)).toBeInTheDocument();
    }
    expect(chapterTitlesInOrder()).toEqual(["Начало", "Середина", "Финал"]);
    expect(
      within(chapterRow("Финал")).getByText("Активная"),
    ).toBeInTheDocument();
    expect(
      within(bookRow("Роман новый")).getByText("3 главы · 0 слов"),
    ).toBeInTheDocument();

    // Переименование главы через шторку действий.
    const chapterActions = openChapterActions("Начало");
    for (const label of ["Переименовать", "Удалить", "Выше", "Ниже"]) {
      expect(
        within(chapterActions).getByRole("button", { name: label }),
      ).toBeInTheDocument();
    }
    expect(
      within(chapterActions).queryByRole("button", {
        name: "Сделать активной",
      }),
    ).toBeNull();
    await user.click(
      within(chapterActions).getByRole("button", { name: "Переименовать" }),
    );
    const renameChapterDialog = await screen.findByRole("dialog", {
      name: "Переименовать главу",
    });
    const chapterTitleInput = within(renameChapterDialog).getByLabelText(
      "Новое название главы",
    );
    expect(chapterTitleInput).toHaveValue("Начало");
    await user.clear(chapterTitleInput);
    await user.type(chapterTitleInput, "Пролог");
    await user.click(
      within(renameChapterDialog).getByRole("button", { name: "Сохранить" }),
    );
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(await screen.findByText("Пролог")).toBeInTheDocument();
    expect(chapterTitlesInOrder()).toEqual(["Пролог", "Середина", "Финал"]);
    expect(
      requests.some(
        (entry) =>
          entry.method === "PATCH" &&
          entry.path.startsWith("/api/chapters/") &&
          entry.status === 200,
      ),
    ).toBe(true);

    // Перемещение «выше»/«ниже»: позиции 0…N-1 и границы списка.
    const bookId = book?.id ?? "";
    let moveActions = openChapterActions("Пролог");
    expect(
      within(moveActions).getByRole("button", { name: "Выше" }),
    ).toBeDisabled();
    expect(
      within(moveActions).getByRole("button", { name: "Ниже" }),
    ).toBeEnabled();
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });

    moveActions = openChapterActions("Финал");
    expect(
      within(moveActions).getByRole("button", { name: "Ниже" }),
    ).toBeDisabled();
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });

    moveActions = openChapterActions("Пролог");
    await user.click(
      within(moveActions).getByRole("button", { name: "Ниже" }),
    );
    await waitFor(() => {
      expect(chapterTitlesInOrder()).toEqual(["Середина", "Пролог", "Финал"]);
    });
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    let structure = await f.aliceClient.get<ChapterStructure>(
      `/api/books/${bookId}/chapters`,
    );
    expect(structure.chapters.map((entry) => entry.position)).toEqual([0, 1, 2]);

    moveActions = openChapterActions("Пролог");
    expect(
      within(moveActions).getByRole("button", { name: "Выше" }),
    ).toBeEnabled();
    await user.click(
      within(moveActions).getByRole("button", { name: "Выше" }),
    );
    await waitFor(() => {
      expect(chapterTitlesInOrder()).toEqual(["Пролог", "Середина", "Финал"]);
    });
    structure = await f.aliceClient.get<ChapterStructure>(
      `/api/books/${bookId}/chapters`,
    );
    expect(structure.chapters.map((entry) => entry.position)).toEqual([0, 1, 2]);

    // Короткий тап по строке «Середина» активирует главу и ведёт на «Главу».
    await user.click(within(chapterRow("Середина")).getByRole("button"));
    expect(
      await screen.findByRole("heading", { level: 1, name: "Глава" }),
    ).toBeInTheDocument();
    expect(
      await screen.findByRole("heading", { level: 2, name: "Середина" }),
    ).toBeInTheDocument();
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
        "Роман новый",
        "Начало",
        "Пролог",
        "Середина",
        "Финал",
        ALICE_FIRST_NAME,
        ALICE_USERNAME,
        String(ALICE_TELEGRAM_ID),
      ],
      [f.aliceInitData],
    );
  });

  it("выбирает активную книгу, удаляет главу и книги с подтверждением и показывает пустое состояние", async () => {
    const f = fixture();
    const user = userEvent.setup();
    const first = await createBookViaApi(f.aliceClient, "Первая книга");
    await createChapterViaApi(f.aliceClient, first.id, "Глава один");
    await createBookViaApi(f.aliceClient, "Вторая книга");
    await createChapterViaApi(f.aliceClient, first.id, "Ещё глава");

    openTma({ fixture: f, initialEntries: [PATHS.toc] });
    expect(
      await screen.findByRole("heading", { level: 1, name: "Оглавление" }),
    ).toBeInTheDocument();
    await waitFor(() => {
      expect(bookRow("Первая книга")).toBeInTheDocument();
      expect(bookRow("Вторая книга")).toBeInTheDocument();
    });
    // Активной стала последняя созданная книга (создание главы у первой её не меняло).
    await waitFor(() => {
      expect(bookActiveBadge("Вторая книга")).toHaveTextContent("Активная");
    });
    expect(screen.getByText("2 книги")).toBeInTheDocument();
    const cardOrder = (): string[] =>
      Array.from(document.querySelectorAll("li.book .book__title")).map(
        (node) => node.textContent ?? "",
      );
    // Активная книга поднимается первой карточкой и получает анимацию подъёма.
    expect(cardOrder()).toEqual(["Вторая книга", "Первая книга"]);
    expect(bookRow("Вторая книга")).toHaveClass("book", "book-rising", "lamp-active");

    // Выбор активной книги обновляет сервер, порядок карточек и шапку.
    await user.click(
      within(bookRow("Первая книга")).getByRole("button", { name: "Выбрать" }),
    );
    await waitFor(() => {
      expect(bookActiveBadge("Первая книга")).toHaveTextContent("Активная");
    });
    expect(bookActiveBadge("Вторая книга")).toBeNull();
    expect(cardOrder()).toEqual(["Первая книга", "Вторая книга"]);
    expect(bookRow("Первая книга")).toHaveClass(
      "book",
      "book-rising",
      "lamp-active",
    );
    expect(bookRow("Вторая книга")).not.toHaveClass("book-rising");
    expect(await screen.findByText("Глава один")).toBeInTheDocument();
    const booksAfterSelect = await f.aliceClient.get<BooksResponse>(
      "/api/books",
    );
    expect(
      booksAfterSelect.books.find((book) => book.id === first.id)?.isActive,
    ).toBe(true);
    await waitFor(() => {
      expect(document.querySelector(".tma-header__book")?.textContent).toBe(
        "Первая книга",
      );
    });

    // Удаление главы: шторка действий → подтверждение «Да» и опустевшая книга.
    const firstActions = openChapterActions("Глава один");
    await user.click(
      within(firstActions).getByRole("button", { name: "Удалить" }),
    );
    const firstDelete = await screen.findByRole("dialog", {
      name: "Удалить главу",
    });
    expect(
      within(firstDelete).getByRole("group", {
        name: "Удаление главы «Глава один»",
      }),
    ).toBeInTheDocument();
    await user.click(within(firstDelete).getByRole("button", { name: "Да" }));
    await waitFor(() => {
      expect(screen.queryByText("Глава один")).toBeNull();
    });
    expect(await screen.findByText("Ещё глава")).toBeInTheDocument();

    const secondActions = openChapterActions("Ещё глава");
    await user.click(
      within(secondActions).getByRole("button", { name: "Удалить" }),
    );
    const secondDelete = await screen.findByRole("dialog", {
      name: "Удалить главу",
    });
    await user.click(within(secondDelete).getByRole("button", { name: "Да" }));
    await waitFor(() => {
      expect(screen.queryByText("Ещё глава")).toBeNull();
    });
    expect(await screen.findByText(EMPTY_CHAPTERS_MESSAGE)).toBeInTheDocument();
    expect(
      within(bookRow("Первая книга")).getByText("Пока без глав"),
    ).toBeInTheDocument();

    // Удаление книг: вторая книга, затем последняя даёт пустое состояние.
    const secondBookActions = openBookActions("Вторая книга");
    await user.click(
      within(secondBookActions).getByRole("button", { name: "Удалить" }),
    );
    const secondBookDelete = await screen.findByRole("dialog", {
      name: "Удалить книгу",
    });
    await user.click(
      within(secondBookDelete).getByRole("button", { name: "Да" }),
    );
    await waitFor(() => {
      expect(screen.queryByText("Вторая книга")).toBeNull();
    });

    const firstBookActions = openBookActions("Первая книга");
    await user.click(
      within(firstBookActions).getByRole("button", { name: "Удалить" }),
    );
    const firstBookDelete = await screen.findByRole("dialog", {
      name: "Удалить книгу",
    });
    await user.click(
      within(firstBookDelete).getByRole("button", { name: "Да" }),
    );
    expect(await screen.findByText("У вас пока нет книг")).toBeInTheDocument();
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
});

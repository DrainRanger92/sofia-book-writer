/**
 * e2e TMA (009/T-017, 010/T-007, T-033): список книг и глав «Стола» на
 * настоящем HTTP API.
 *
 * Проверяются создание и переименование книги (`PATCH /api/books/:id`),
 * добавление/переименование/перемещение глав, активация книги открытием её
 * главы, удаление глав и книг с подтверждением и пустое облачко. Внешние
 * порты, сеть и токены не используются.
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

const EMPTY_BOOK_META = "пока без глав";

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

function chapterButtons(): HTMLButtonElement[] {
  return Array.from(
    document.querySelectorAll<HTMLButtonElement>(".desk-book__chapter"),
  );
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

function openBookActions(title: string): HTMLElement {
  const head = bookCard(title).querySelector<HTMLElement>(".desk-book__head");
  if (head === null) {
    throw new Error(`e2e: нет заголовка книги «${title}»`);
  }
  fireEvent.contextMenu(head, { button: 2 });
  return screen.getByRole("dialog", { name: "Название и действия" });
}

function openChapterActions(position: number, title: string): HTMLElement {
  const button = screen.getByRole("button", {
    name: `${position}. ${title}`,
  });
  fireEvent.contextMenu(button, { button: 2 });
  return screen.getByRole("dialog", { name: "Название и действия" });
}

describe("e2e TMA: список книг и глав «Стола»", () => {
  it("создаёт книгу, переименовывает её через PATCH, добавляет и переименовывает главы, перемещает и выбирает активную", async () => {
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

    // Переименование книги: шторка действий → поле названия → PATCH.
    let bookActions = openBookActions("Роман");
    const bookTitleInput = within(bookActions).getByLabelText("Название");
    expect(bookTitleInput).toHaveValue("Роман");
    await user.clear(bookTitleInput);
    await user.type(bookTitleInput, "Роман новый");
    await user.click(
      within(bookActions).getByRole("button", { name: "Сохранить" }),
    );
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    await waitFor(() => {
      expect(bookCard("Роман новый")).toBeInTheDocument();
    });
    expect(screen.queryByText("Роман")).toBeNull();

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

    // Три главы через форму «Добавить главу»; новая глава сразу активна.
    for (const title of ["Начало", "Середина", "Финал"]) {
      const card = bookCard("Роман новый");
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
          name: new RegExp(title, "u"),
        }),
      ).toBeInTheDocument();
    }
    expect(chapterTitlesInOrder()).toEqual(["Начало", "Середина", "Финал"]);
    let structure = await f.aliceClient.get<ChapterStructure>(
      `/api/books/${book?.id ?? ""}/chapters`,
    );
    expect(structure.activeChapterId).toBe(structure.chapters[2]?.id);

    // Переименование главы через шторку действий.
    bookActions = openChapterActions(1, "Начало");
    for (const label of ["Выше", "Ниже", "В книгу…", "Удалить"]) {
      expect(
        within(bookActions).getByRole("button", { name: label }),
      ).toBeInTheDocument();
    }
    expect(
      within(bookActions).queryByRole("button", { name: "Вернуть в листы" }),
    ).toBeNull();
    const chapterTitleInput = within(bookActions).getByLabelText("Название");
    expect(chapterTitleInput).toHaveValue("Начало");
    await user.clear(chapterTitleInput);
    await user.type(chapterTitleInput, "Пролог");
    await user.click(
      within(bookActions).getByRole("button", { name: "Сохранить" }),
    );
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(
      await screen.findByRole("button", { name: "1. Пролог" }),
    ).toBeInTheDocument();
    expect(chapterTitlesInOrder()).toEqual(["Пролог", "Середина", "Финал"]);
    expect(
      requests.some(
        (entry) =>
          entry.method === "PATCH" &&
          entry.path.startsWith("/api/chapters/") &&
          entry.status === 200,
      ),
    ).toBe(true);

    // Перемещение «ниже»/«выше»: позиции 0…N-1 и границы через тосты.
    const bookId = book?.id ?? "";
    let moveActions = openChapterActions(1, "Пролог");
    await user.click(
      within(moveActions).getByRole("button", { name: "Ниже" }),
    );
    await waitFor(() => {
      expect(chapterTitlesInOrder()).toEqual(["Середина", "Пролог", "Финал"]);
    });
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    structure = await f.aliceClient.get<ChapterStructure>(
      `/api/books/${bookId}/chapters`,
    );
    expect(structure.chapters.map((entry) => entry.position)).toEqual([0, 1, 2]);

    moveActions = openChapterActions(2, "Пролог");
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
    const secondBookCard = bookCard("Вторая книга");
    if (
      secondBookCard.querySelector(".desk-book__head")?.getAttribute("aria-expanded") ===
      "false"
    ) {
      await user.click(secondBookCard.querySelector<HTMLElement>(".desk-book__head")!);
    }
    const firstHead = bookCard("Первая книга").querySelector<HTMLElement>(
      ".desk-book__head",
    )!;
    if (firstHead.getAttribute("aria-expanded") === "false") {
      await user.click(firstHead);
    }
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

    // Удаление глав через шторку действий и подтверждение.
    for (const title of ["Глава один", "Ещё глава"]) {
      openBookList();
      const firstCard = bookCard("Первая книга");
      const head = firstCard.querySelector<HTMLElement>(".desk-book__head")!;
      if (head.getAttribute("aria-expanded") === "false") {
        await user.click(head);
      }
      const chapterButton = await screen.findByRole("button", {
        name: `1. ${title}`,
      });
      fireEvent.contextMenu(chapterButton, { button: 2 });
      const actions = await screen.findByRole("dialog", {
        name: "Название и действия",
      });
      await user.click(within(actions).getByRole("button", { name: "Удалить" }));
      const confirm = await screen.findByRole("group", {
        name: `Удалить «${title}»?`,
      });
      await user.click(within(confirm).getByRole("button", { name: "Удалить" }));
      await waitFor(() => {
        expect(screen.queryByRole("dialog")).toBeNull();
      });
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

    // Удаление книг: вторая, затем последняя даёт пустое облачко.
    let actions = openBookActions("Вторая книга");
    await user.click(within(actions).getByRole("button", { name: "Удалить" }));
    let confirm = await screen.findByRole("group", {
      name: "Удалить «Вторая книга»?",
    });
    await user.click(within(confirm).getByRole("button", { name: "Удалить" }));
    await waitFor(() => {
      expect(bookCards()).toHaveLength(1);
    });

    actions = openBookActions("Первая книга");
    await user.click(within(actions).getByRole("button", { name: "Удалить" }));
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
});

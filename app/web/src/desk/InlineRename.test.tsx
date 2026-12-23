import { useState, type ReactNode } from "react";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { ApiBook, ApiChapterSummary, ChapterStructure } from "@contracts";
import {
  DESK_CLOUD_ARIA_LABEL,
  BookCloud,
} from "./BookCloud";
import { BookList, chapterRenameLabel } from "./BookList";
import {
  BOOK_RENAME_FAILED_MESSAGE,
  BOOK_RENAME_INPUT_LABEL,
  CHAPTER_RENAME_FAILED_MESSAGE,
  CHAPTER_RENAME_INPUT_LABEL,
  bookRenameLabel,
} from "./InlineRename";

const BOOK_ID = "11111111-1111-4111-8111-111111111111";
const CHAPTER_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";
const CHAPTER_TITLE = "Начало";

const book: ApiBook = {
  id: BOOK_ID,
  title: "Тихая книга",
  isActive: true,
  createdAt: "2026-02-14T10:00:00.000Z",
};

function makeStructure(chapterTitle: string): {
  readonly structure: ChapterStructure;
  readonly chapter: ApiChapterSummary;
} {
  const chapter: ApiChapterSummary = {
    id: CHAPTER_ID,
    title: chapterTitle,
    position: 0,
    wordCount: 2,
  };
  return {
    chapter,
    structure: {
      book,
      activeChapterId: chapter.id,
      chapters: [chapter],
      totalWords: 2,
    },
  };
}

function CloudHarness({
  onSave,
  initialTitle = "Тихая книга",
}: {
  readonly onSave: (value: string) => Promise<void>;
  readonly initialTitle?: string;
}): ReactNode {
  const [title, setTitle] = useState(initialTitle);
  return (
    <BookCloud
      hasBooks
      activeBookTitle={title}
      activeMeta="1 глава · 2 слова"
      open={false}
      onToggle={vi.fn()}
      onCreateBook={vi.fn()}
      dragBookId={BOOK_ID}
      dragBookTitle={title}
      onRenameBook={async (value) => {
        await onSave(value);
        setTitle(value);
      }}
    />
  );
}

function renderBookList(
  onRenameChapter: (bookId: string, chapterId: string, title: string) => Promise<void>,
) {
  const { structure } = makeStructure(CHAPTER_TITLE);
  const onOpenChapter = vi.fn();
  const props = {
    books: [
      {
        book,
        open: true,
        structure,
        structureLoading: false,
        structureNotFound: false,
        onRetryStructure: vi.fn(),
      },
    ],
    booksLoading: false,
    onRetryBooks: vi.fn(),
    onCollapse: vi.fn(),
    disabled: false,
    onToggleBook: vi.fn(),
    onOpenChapter,
    onAddChapter: vi.fn(),
    onAddBook: vi.fn(),
    onRenameChapter,
  };
  const result = render(<BookList {...props} />);
  return { ...result, props };
}

describe("BookCloud: карандаш и инлайн-переименование", () => {
  it("показывает карандаш вне кнопки-облака, сохраняет по blur с trim и возвращает фокус", async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(<CloudHarness onSave={onSave} />);

    const cloud = screen.getByRole("button", { name: DESK_CLOUD_ARIA_LABEL });
    const pencil = screen.getByRole("button", {
      name: bookRenameLabel("Тихая книга"),
    });
    expect(pencil).toHaveAttribute("type", "button");
    expect(pencil.querySelector('svg[data-icon="edit"]')).not.toBeNull();
    expect(pencil.closest("button")).toBe(pencil);
    expect(cloud.contains(pencil)).toBe(false);
    expect(document.querySelector("button button")).toBeNull();

    fireEvent.click(pencil);
    const input = screen.getByRole("textbox", { name: BOOK_RENAME_INPUT_LABEL });
    expect(input).toHaveValue("Тихая книга");
    expect(input).toHaveFocus();
    expect(input).toHaveProperty("selectionStart", 0);
    expect(input).toHaveProperty("selectionEnd", "Тихая книга".length);
    expect(screen.queryByRole("button", { name: "Сохранить" })).toBeNull();

    fireEvent.change(input, { target: { value: "  Новая книга  " } });
    fireEvent.blur(input);

    await waitFor(() => {
      expect(onSave).toHaveBeenCalledTimes(1);
    });
    expect(onSave).toHaveBeenCalledWith("Новая книга");
    await waitFor(() => {
      expect(
        screen.queryByRole("textbox", { name: BOOK_RENAME_INPUT_LABEL }),
      ).toBeNull();
    });
    expect(
      screen.getByRole("button", { name: bookRenameLabel("Новая книга") }),
    ).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByRole("button", { name: DESK_CLOUD_ARIA_LABEL })).toHaveFocus();
    });
  });

  it("сохраняет по Enter и compositionend, Escape отменяет, пустое не отправляется", async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(<CloudHarness onSave={onSave} />);
    const pencil = () =>
      screen.getByRole("button", {
        name: bookRenameLabel("Тихая книга"),
      });

    // Пустое/пробельное имя: русская ошибка, ввод не теряется, запроса нет.
    fireEvent.click(pencil());
    let input = screen.getByRole("textbox", { name: BOOK_RENAME_INPUT_LABEL });
    fireEvent.change(input, { target: { value: "   " } });
    fireEvent.blur(input);
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Введите название книги.");
    expect(input).toHaveValue("   ");
    expect(onSave).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: "Escape" });
    expect(screen.queryByRole("textbox", { name: BOOK_RENAME_INPUT_LABEL })).toBeNull();
    expect(screen.getByText("Тихая книга", { selector: ".desk-cloud__title" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: DESK_CLOUD_ARIA_LABEL })).toHaveFocus();
    expect(onSave).not.toHaveBeenCalled();

    // Enter сохраняет изменённое значение.
    fireEvent.click(pencil());
    input = screen.getByRole("textbox", { name: BOOK_RENAME_INPUT_LABEL });
    fireEvent.change(input, { target: { value: "Другая книга" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => {
      expect(onSave).toHaveBeenCalledTimes(1);
    });
    expect(onSave).toHaveBeenLastCalledWith("Другая книга");

    // compositionend завершает ввод и запускает сохранение.
    fireEvent.click(
      screen.getByRole("button", { name: bookRenameLabel("Другая книга") }),
    );
    input = screen.getByRole("textbox", { name: BOOK_RENAME_INPUT_LABEL });
    fireEvent.compositionStart(input);
    fireEvent.change(input, { target: { value: "Книга IME" } });
    fireEvent.compositionEnd(input);
    await waitFor(() => {
      expect(onSave).toHaveBeenCalledTimes(2);
    });
    expect(onSave).toHaveBeenLastCalledWith("Книга IME");
  });

  it("ошибка сохранения сохраняет ввод, показывает role=alert и разрешает повтор", async () => {
    const onSave = vi
      .fn()
      .mockRejectedValueOnce(new Error("network"))
      .mockResolvedValueOnce(undefined);
    render(<CloudHarness onSave={onSave} />);
    fireEvent.click(
      screen.getByRole("button", { name: bookRenameLabel("Тихая книга") }),
    );
    const input = screen.getByRole("textbox", { name: BOOK_RENAME_INPUT_LABEL });
    fireEvent.change(input, { target: { value: "Книга после сбоя" } });
    fireEvent.blur(input);

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(BOOK_RENAME_FAILED_MESSAGE);
    expect(input).toHaveValue("Книга после сбоя");
    expect(onSave).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => {
      expect(onSave).toHaveBeenCalledTimes(2);
    });
    expect(onSave).toHaveBeenNthCalledWith(2, "Книга после сбоя");
    await waitFor(() => {
      expect(
        screen.queryByRole("textbox", { name: BOOK_RENAME_INPUT_LABEL }),
      ).toBeNull();
    });
  });
});

describe("BookList: карандаш и инлайн-переименование главы", () => {
  it("показывает карандаш главы вне кнопки строки и сохраняет по compositionend", async () => {
    const onRenameChapter = vi.fn().mockResolvedValue(undefined);
    const { props } = renderBookList(onRenameChapter);

    const chapterButton = screen.getByRole("button", { name: "1. Начало" });
    const pencil = screen.getByRole("button", {
      name: chapterRenameLabel(CHAPTER_TITLE),
    });
    expect(pencil).toHaveAttribute("type", "button");
    expect(pencil.querySelector('svg[data-icon="edit"]')).not.toBeNull();
    expect(pencil.closest("button")).toBe(pencil);
    expect(chapterButton.contains(pencil)).toBe(false);
    expect(document.querySelector("button button")).toBeNull();

    fireEvent.pointerDown(pencil);
    fireEvent.pointerMove(window, { clientX: 60, clientY: 20, pointerId: 1 });
    fireEvent.click(pencil);
    expect(props.onOpenChapter).not.toHaveBeenCalled();

    const input = screen.getByRole("textbox", {
      name: CHAPTER_RENAME_INPUT_LABEL,
    });
    expect(input).toHaveValue(CHAPTER_TITLE);
    expect(input).toHaveFocus();
    expect(input).toHaveProperty("selectionStart", 0);
    expect(input).toHaveProperty("selectionEnd", CHAPTER_TITLE.length);
    expect(screen.queryByRole("button", { name: "Сохранить" })).toBeNull();

    fireEvent.pointerDown(input);
    fireEvent.pointerMove(window, { clientX: 70, clientY: 30, pointerId: 1 });
    expect(screen.queryByRole("dialog")).toBeNull();

    fireEvent.change(input, { target: { value: "  Новая глава  " } });
    fireEvent.compositionStart(input);
    fireEvent.compositionEnd(input);
    await waitFor(() => {
      expect(onRenameChapter).toHaveBeenCalledTimes(1);
    });
    expect(onRenameChapter).toHaveBeenCalledWith(
      BOOK_ID,
      CHAPTER_ID,
      "Новая глава",
    );
    await waitFor(() => {
      expect(
        screen.queryByRole("textbox", { name: CHAPTER_RENAME_INPUT_LABEL }),
      ).toBeNull();
    });
    expect(
      screen.getByRole("button", { name: chapterRenameLabel(CHAPTER_TITLE) }),
    ).toBeInTheDocument();
    expect(props.onOpenChapter).not.toHaveBeenCalled();
  });

  it("Escape отменяет без запроса, пустое/пробельное не сохраняется, неизменённое не отправляется", async () => {
    const onRenameChapter = vi.fn().mockResolvedValue(undefined);
    renderBookList(onRenameChapter);
    const pencil = () =>
      screen.getByRole("button", { name: chapterRenameLabel(CHAPTER_TITLE) });

    fireEvent.click(pencil());
    let input = screen.getByRole("textbox", { name: CHAPTER_RENAME_INPUT_LABEL });
    fireEvent.change(input, { target: { value: "   " } });
    fireEvent.keyDown(input, { key: "Enter" });
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Введите название главы.");
    expect(input).toHaveValue("   ");
    expect(onRenameChapter).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: "Escape" });
    expect(
      screen.queryByRole("textbox", { name: CHAPTER_RENAME_INPUT_LABEL }),
    ).toBeNull();
    const chapterButton = await screen.findByRole("button", { name: "1. Начало" });
    expect(chapterButton).toHaveFocus();
    expect(within(chapterButton).getByText(CHAPTER_TITLE)).toBeInTheDocument();
    expect(onRenameChapter).not.toHaveBeenCalled();

    // Неизменённое имя закрывает поле без запроса.
    fireEvent.click(pencil());
    input = screen.getByRole("textbox", { name: CHAPTER_RENAME_INPUT_LABEL });
    fireEvent.blur(input);
    await waitFor(() => {
      expect(
        screen.queryByRole("textbox", { name: CHAPTER_RENAME_INPUT_LABEL }),
      ).toBeNull();
    });
    expect(onRenameChapter).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "1. Начало" })).toHaveFocus();
  });

  it("ошибка сохранения главы сохраняет ввод и показывает русскую ошибку", async () => {
    const onRenameChapter = vi
      .fn()
      .mockRejectedValueOnce(new Error("network"))
      .mockResolvedValueOnce(undefined);
    renderBookList(onRenameChapter);
    fireEvent.click(
      screen.getByRole("button", { name: chapterRenameLabel(CHAPTER_TITLE) }),
    );
    const input = screen.getByRole("textbox", {
      name: CHAPTER_RENAME_INPUT_LABEL,
    });
    fireEvent.change(input, { target: { value: "Глава после сбоя" } });
    fireEvent.blur(input);
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(CHAPTER_RENAME_FAILED_MESSAGE);
    expect(input).toHaveValue("Глава после сбоя");
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => {
      expect(onRenameChapter).toHaveBeenCalledTimes(2);
    });
    expect(onRenameChapter).toHaveBeenNthCalledWith(
      2,
      BOOK_ID,
      CHAPTER_ID,
      "Глава после сбоя",
    );
  });
});

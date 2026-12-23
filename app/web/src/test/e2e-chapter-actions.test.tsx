/**
 * e2e TMA (010/T-012, T-033, 013/T-001): оверлей главы и drag-действия
 * «Стола» без шторки действий на настоящем HTTP API.
 *
 * Проверяется: оверлей главы показывает абзацы и не содержит лишних кнопок;
 * переименование главы карандашом (`PATCH /api/chapters/:id`),
 * перетаскивание строки главы за тело не меняет порядок и не вызывает
 * `POST .../move`, а drop в корзину открывает подтверждение и удаляет
 * (`DELETE /api/chapters/:id`).
 * Сеть, токены и внешние сервисы не используются; логи не содержат рукопись и
 * данные автора.
 */
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { ChapterStructure } from "@contracts";
import { PATHS } from "../paths";
import {
  chapterText,
  createChapterViaApi,
  dictateTextViaApi,
  expectApiFailure,
  expectCleanLogs,
  seedBookWithChapter,
} from "./e2e-helpers";
import {
  ALICE_FIRST_NAME,
  ALICE_TELEGRAM_ID,
  ALICE_USERNAME,
  openTma,
  useTmaFixture,
} from "./e2e-harness";

const BOOK_TITLE = "Книга действий";
const FIRST_TITLE = "Глава первая";
const SECOND_TITLE = "Глава вторая";
const RENAMED_TITLE = "Глава переименованная";
const CHAPTER_TEXT = "Первый абзац.\n\nВторой абзац.";
const SECOND_TEXT = "Текст второй главы.";

const fixture = useTmaFixture();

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

function beginChapterDrag(source: HTMLElement): void {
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
}

function dragChapterOntoBody(source: HTMLElement, target: HTMLElement): void {
  beginChapterDrag(source);
  mockRect(target, { left: 0, top: 300, width: 300, height: 44 });
  fireEvent.pointerMove(window, { pointerId: 1, clientX: 150, clientY: 340 });
  // Строка своей книги — no-op: цель не подсвечивается и ins-* нет.
  expect(target).not.toHaveClass("over");
  expect(target).not.toHaveClass("ins-before");
  expect(target).not.toHaveClass("ins-after");
  fireEvent.pointerUp(window, { pointerId: 1, clientX: 150, clientY: 340 });
  expect(document.querySelector("[data-desk-drag-layer]")).toBeNull();
}

function dragChapterToTrash(source: HTMLElement): void {
  beginChapterDrag(source);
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

describe("e2e TMA: оверлей главы и drag-действия", () => {
  it("показывает абзацы, не меняет порядок телом главы и удаляет главу через корзину с подтверждением", async () => {
    const f = fixture();
    const user = userEvent.setup();
    const { bookId, chapterId } = await seedBookWithChapter(
      f.aliceClient,
      BOOK_TITLE,
      FIRST_TITLE,
    );
    await dictateTextViaApi(f.aliceClient, CHAPTER_TEXT);
    const structureAfterText = await f.aliceClient.get<ChapterStructure>(
      `/api/books/${bookId}/chapters`,
    );
    expect(structureAfterText.chapters[0]?.wordCount).toBe(4);

    const secondStructure = await createChapterViaApi(
      f.aliceClient,
      bookId,
      SECOND_TITLE,
    );
    const secondChapterId = secondStructure.chapters[1]?.id ?? "";
    if (secondChapterId === "") {
      throw new Error("e2e: вторая глава не создана");
    }
    await dictateTextViaApi(f.aliceClient, SECOND_TEXT);

    const view = openTma({
      fixture: f,
      initialEntries: [PATHS.toc],
    });
    const firstRow = await screen.findByRole("button", {
      name: `1. ${FIRST_TITLE}`,
    });
    await user.click(firstRow);

    const chapterDialog = await screen.findByRole("dialog", {
      name: FIRST_TITLE,
    });
    expect(
      await within(chapterDialog).findByText("4 слова · Книга действий"),
    ).toBeInTheDocument();
    expect(
      chapterDialog.querySelectorAll(".chapter-overlay__paragraph"),
    ).toHaveLength(2);
    for (const label of [
      "Переименовать",
      "Удалить",
      "Выше",
      "Ниже",
      "Отменить последнюю правку",
      "Сделать активной",
      "⋯",
    ]) {
      expect(
        within(chapterDialog).queryByRole("button", { name: label }),
        `видимая кнопка «${label}» в покое`,
      ).toBeNull();
    }
    await user.click(
      within(chapterDialog).getByRole("button", { name: "Назад" }),
    );
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: FIRST_TITLE })).toBeNull();
    });

    // Инлайн-переименование главы карандашом: PATCH /api/chapters/:id.
    fireEvent.click(
      screen.getByRole("button", {
        name: `Переименовать главу «${FIRST_TITLE}»`,
      }),
    );
    const renameInput = await screen.findByRole("textbox", {
      name: "Название главы",
    });
    await user.clear(renameInput);
    await user.type(renameInput, RENAMED_TITLE);
    fireEvent.keyDown(renameInput, { key: "Enter" });
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: `1. ${RENAMED_TITLE}` }),
      ).toBeInTheDocument();
    });
    expect(
      screen.queryByRole("textbox", { name: "Название главы" }),
    ).toBeNull();
    const afterRename = await f.aliceClient.get<ChapterStructure>(
      `/api/books/${bookId}/chapters`,
    );
    expect(
      afterRename.chapters.find((chapter) => chapter.id === chapterId)?.title,
    ).toBe(RENAMED_TITLE);

    // Тело главы переносит, но порядок не меняет: бросок на строку своей
    // книги не шлёт move и не показывает ins-before/ins-after.
    dragChapterOntoBody(
      screen.getByRole("button", { name: `1. ${RENAMED_TITLE}` }),
      screen.getByRole("button", { name: `2. ${SECOND_TITLE}` }),
    );
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: `1. ${RENAMED_TITLE}` }),
      ).toBeInTheDocument();
    });
    expect(
      screen.getByRole("button", { name: `2. ${SECOND_TITLE}` }),
    ).toBeInTheDocument();
    const afterMove = await f.aliceClient.get<ChapterStructure>(
      `/api/books/${bookId}/chapters`,
    );
    expect(
      afterMove.chapters.find((chapter) => chapter.id === chapterId)
        ?.position,
    ).toBe(0);
    expect(
      afterMove.chapters.find((chapter) => chapter.id === secondChapterId)
        ?.position,
    ).toBe(1);

    // Удаление: drag в корзину → подтверждение «Удалить «…»?» → «Удалить».
    dragChapterToTrash(
      screen.getByRole("button", { name: `1. ${RENAMED_TITLE}` }),
    );
    const confirm = await screen.findByRole("group", {
      name: `Удалить «${RENAMED_TITLE}»?`,
    });
    expect(
      within(confirm).getByText(`Удалить «${RENAMED_TITLE}»?`),
    ).toBeInTheDocument();
    await user.click(within(confirm).getByRole("button", { name: "Удалить" }));
    await waitFor(() => {
      expect(screen.queryByRole("group")).toBeNull();
    });
    expect(
      await screen.findByRole("button", { name: `1. ${SECOND_TITLE}` }),
    ).toBeInTheDocument();
    const afterDelete = await f.aliceClient.get<ChapterStructure>(
      `/api/books/${bookId}/chapters`,
    );
    expect(afterDelete.chapters.map((chapter) => chapter.id)).toEqual([
      secondChapterId,
    ]);
    expect(
      (await chapterText(f.aliceClient, secondChapterId)).chapter.text,
    ).toBe(SECOND_TEXT);
    await expectApiFailure(
      chapterText(f.aliceClient, chapterId),
      404,
      "not_found",
    );

    // После удаления открывается «Стол» и можно продолжить навигацию.
    await view.router.navigate(PATHS.home);
    expect(
      await screen.findByRole("main", { name: "Стол" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("dialog", { name: "Название и действия" }),
    ).toBeNull();

    expectCleanLogs(
      f,
      [
        BOOK_TITLE,
        FIRST_TITLE,
        RENAMED_TITLE,
        SECOND_TITLE,
        CHAPTER_TEXT,
        SECOND_TEXT,
        ALICE_FIRST_NAME,
        ALICE_USERNAME,
        String(ALICE_TELEGRAM_ID),
      ],
      [f.aliceInitData],
    );
  });
});

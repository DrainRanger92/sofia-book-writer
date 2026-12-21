/**
 * e2e TMA (010/T-012): «Глава» — абзацы и шторка действий главы.
 *
 * Проверяется основной экран «Глава» на настоящем HTTP API: в покое видны
 * только элементы макета, скрытые действия открываются контекстным меню на
 * заголовке, переименование идёт `PATCH /api/chapters/:id`, перемещение —
 * `POST /api/chapters/:id/move`, удаление — `DELETE /api/chapters/:id` с
 * инлайн-подтверждением и возвратом в «Оглавление». Отмена последней правки
 * из той же шторки покрыта в `e2e-edits.test.tsx`.
 *
 * Внешние порты, сеть и токены не используются: сервер на `pg-mem`, ASR/LLM и
 * Telegram фейковые, логи проверяются на отсутствие рукописи и данных автора.
 */
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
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

describe("e2e TMA: «Глава» и шторка действий главы", () => {
  it("показывает абзацы, переименовывает, перемещает и удаляет главу через шторку действий", async () => {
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

    openTma({
      fixture: f,
      initialEntries: [PATHS.chapter(chapterId)],
    });

    expect(
      await screen.findByRole("heading", { level: 1, name: "Глава" }),
    ).toBeInTheDocument();
    expect(
      await screen.findByRole("heading", { level: 2, name: FIRST_TITLE }),
    ).toBeInTheDocument();
    expect(document.querySelectorAll(".chapter-view__paragraph")).toHaveLength(2);
    expect(screen.getByText("Позиция 1 · 4 слова")).toBeInTheDocument();

    // В покое нет видимых кнопок действий и пункта «Сделать активной».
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
        screen.queryByRole("button", { name: label }),
        `видимая кнопка «${label}» в покое`,
      ).toBeNull();
    }

    const heading = screen.getByRole("heading", {
      level: 2,
      name: FIRST_TITLE,
    });
    expect(fireEvent.contextMenu(heading, { button: 2 })).toBe(false);
    const actions = await screen.findByRole("dialog", { name: FIRST_TITLE });
    expect(actions).toHaveAttribute("aria-modal", "true");
    expect(actions).toHaveClass("sheet__panel", "theme-menu");
    expect(
      within(actions).getByRole("button", { name: "Переименовать" }),
    ).toBeInTheDocument();
    expect(
      within(actions).getByRole("button", { name: "Удалить" }),
    ).toBeInTheDocument();
    expect(
      within(actions).getByRole("button", { name: "Выше" }),
    ).toBeDisabled();
    expect(
      within(actions).getByRole("button", { name: "Ниже" }),
    ).toBeEnabled();
    expect(
      within(actions).queryByRole("button", {
        name: "Отменить последнюю правку",
      }),
    ).toBeNull();
    expect(
      within(actions).queryByRole("button", { name: "Сделать активной" }),
    ).toBeNull();

    // Переименование: PATCH и обновление заголовка/структуры.
    await user.click(
      within(actions).getByRole("button", { name: "Переименовать" }),
    );
    const renameDialog = await screen.findByRole("dialog", {
      name: "Переименовать главу",
    });
    const renameInput = within(renameDialog).getByLabelText(
      "Новое название главы",
    );
    expect(renameInput).toHaveValue(FIRST_TITLE);
    await user.clear(renameInput);
    await user.type(renameInput, RENAMED_TITLE);
    await user.click(
      within(renameDialog).getByRole("button", { name: "Сохранить" }),
    );
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(
      await screen.findByRole("heading", { level: 2, name: RENAMED_TITLE }),
    ).toBeInTheDocument();
    const afterRename = await f.aliceClient.get<ChapterStructure>(
      `/api/books/${bookId}/chapters`,
    );
    expect(
      afterRename.chapters.find((chapter) => chapter.id === chapterId)?.title,
    ).toBe(RENAMED_TITLE);

    // Перемещение «ниже» и обратно «выше»: позиции 0…N-1 меняются на сервере.
    const renamedHeading = screen.getByRole("heading", {
      level: 2,
      name: RENAMED_TITLE,
    });
    fireEvent.contextMenu(renamedHeading, { button: 2 });
    const moveDownActions = await screen.findByRole("dialog", {
      name: RENAMED_TITLE,
    });
    await user.click(
      within(moveDownActions).getByRole("button", { name: "Ниже" }),
    );
    await waitFor(() => {
      expect(screen.getByText("Позиция 2 · 4 слова")).toBeInTheDocument();
    });
    const afterMoveDown = await f.aliceClient.get<ChapterStructure>(
      `/api/books/${bookId}/chapters`,
    );
    expect(
      afterMoveDown.chapters.find((chapter) => chapter.id === chapterId)
        ?.position,
    ).toBe(1);
    expect(
      afterMoveDown.chapters.find((chapter) => chapter.id === secondChapterId)
        ?.position,
    ).toBe(0);

    const movedHeading = screen.getByRole("heading", {
      level: 2,
      name: RENAMED_TITLE,
    });
    fireEvent.contextMenu(movedHeading, { button: 2 });
    const moveUpActions = await screen.findByRole("dialog", {
      name: RENAMED_TITLE,
    });
    expect(
      within(moveUpActions).getByRole("button", { name: "Выше" }),
    ).toBeEnabled();
    expect(
      within(moveUpActions).getByRole("button", { name: "Ниже" }),
    ).toBeDisabled();
    await user.click(
      within(moveUpActions).getByRole("button", { name: "Выше" }),
    );
    await waitFor(() => {
      expect(screen.getByText("Позиция 1 · 4 слова")).toBeInTheDocument();
    });

    // Удаление: «Удалить» → инлайн-подтверждение «Удалить?»/«Да» → /toc.
    const deleteHeading = screen.getByRole("heading", {
      level: 2,
      name: RENAMED_TITLE,
    });
    fireEvent.contextMenu(deleteHeading, { button: 2 });
    const deleteActions = await screen.findByRole("dialog", {
      name: RENAMED_TITLE,
    });
    await user.click(
      within(deleteActions).getByRole("button", { name: "Удалить" }),
    );
    const deleteDialog = await screen.findByRole("dialog", {
      name: "Удалить главу",
    });
    const confirmGroup = within(deleteDialog).getByRole("group", {
      name: `Удаление главы «${RENAMED_TITLE}»`,
    });
    expect(within(confirmGroup).getByText("Удалить?")).toBeInTheDocument();
    await user.click(within(confirmGroup).getByRole("button", { name: "Да" }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(
      await screen.findByRole("heading", { level: 1, name: "Оглавление" }),
    ).toBeInTheDocument();
    const afterDelete = await f.aliceClient.get<ChapterStructure>(
      `/api/books/${bookId}/chapters`,
    );
    expect(afterDelete.chapters.map((chapter) => chapter.id)).toEqual([
      secondChapterId,
    ]);
    expect((await chapterText(f.aliceClient, secondChapterId)).chapter.text).toBe(
      SECOND_TEXT,
    );
    await expectApiFailure(
      chapterText(f.aliceClient, chapterId),
      404,
      "not_found",
    );

    expectCleanLogs(
      f,
      [
        BOOK_TITLE,
        FIRST_TITLE,
        SECOND_TITLE,
        RENAMED_TITLE,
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

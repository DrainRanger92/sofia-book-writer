/**
 * e2e TMA (010/T-012, T-033): оверлей главы и шторка действий на «Столе».
 *
 * Проверяется настоящий HTTP API: оверлей главы показывает абзацы, а скрытые
 * действия строки главы открываются контекстным меню, переименовывают главу
 * (`PATCH /api/chapters/:id`), перемещают (`POST .../move`) и удаляют
 * (`DELETE /api/chapters/:id`) с подтверждением. Сеть, токены и внешние
 * сервисы не используются; логи не содержат рукопись и данные автора.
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

describe("e2e TMA: оверлей главы и шторка действий", () => {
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

    // Шторка действий главы: переименование.
    fireEvent.contextMenu(
      screen.getByRole("button", { name: `1. ${FIRST_TITLE}` }),
    );
    let actions = await screen.findByRole("dialog", {
      name: "Название и действия",
    });
    const renameInput = within(actions).getByLabelText("Название");
    expect(renameInput).toHaveValue(FIRST_TITLE);
    await user.clear(renameInput);
    await user.type(renameInput, RENAMED_TITLE);
    await user.click(within(actions).getByRole("button", { name: "Сохранить" }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "Название и действия" })).toBeNull();
    });
    expect(
      await screen.findByRole("button", { name: `1. ${RENAMED_TITLE}` }),
    ).toBeInTheDocument();
    const afterRename = await f.aliceClient.get<ChapterStructure>(
      `/api/books/${bookId}/chapters`,
    );
    expect(
      afterRename.chapters.find((chapter) => chapter.id === chapterId)?.title,
    ).toBe(RENAMED_TITLE);

    // Перемещение «ниже» и обратно «выше»: позиции 0…N-1 меняются на сервере.
    fireEvent.contextMenu(
      screen.getByRole("button", { name: `1. ${RENAMED_TITLE}` }),
    );
    actions = await screen.findByRole("dialog", { name: "Название и действия" });
    await user.click(within(actions).getByRole("button", { name: "Ниже" }));
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: `2. ${RENAMED_TITLE}` }),
      ).toBeInTheDocument();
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

    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "Название и действия" })).toBeNull();
    });
    fireEvent.contextMenu(
      screen.getByRole("button", { name: `2. ${RENAMED_TITLE}` }),
    );
    actions = await screen.findByRole("dialog", { name: "Название и действия" });
    await user.click(within(actions).getByRole("button", { name: "Выше" }));
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: `1. ${RENAMED_TITLE}` }),
      ).toBeInTheDocument();
    });
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "Название и действия" })).toBeNull();
    });

    // Удаление: «Удалить» → подтверждение «Удалить «…»?» → «Удалить».
    fireEvent.contextMenu(
      screen.getByRole("button", { name: `1. ${RENAMED_TITLE}` }),
    );
    actions = await screen.findByRole("dialog", { name: "Название и действия" });
    await user.click(within(actions).getByRole("button", { name: "Удалить" }));
    const confirm = await screen.findByRole("group", {
      name: `Удалить «${RENAMED_TITLE}»?`,
    });
    expect(within(confirm).getByText(`Удалить «${RENAMED_TITLE}»?`)).toBeInTheDocument();
    await user.click(within(confirm).getByRole("button", { name: "Удалить" }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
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
    expect((await chapterText(f.aliceClient, secondChapterId)).chapter.text).toBe(
      SECOND_TEXT,
    );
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

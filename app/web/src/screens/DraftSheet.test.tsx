/**
 * Компонентные тесты шторки «Просмотр черновика» (009/T-013).
 *
 * Шторка открывается через экран «Черновики» на фейковом сервере
 * `DraftsFakeServer` (сеть не используется). Покрываются полный текст без
 * обрезки, «Исходный»/«Отформатированный» и подсказка недоступного варианта,
 * выбор книги/главы с явным `chapterId` в `confirm`, удалённая цель и
 * `draft_saved`, переименование с ошибками `400`/`404`/`503`/сеть,
 * форматирование, удаление с инлайн-подтверждением, подтверждение с
 * `409`/`503`/сетью, повтор с тем же `Idempotency-Key` и защита от двойного
 * нажатия.
 */
import {
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { ChapterStructure, ChapterTextResponse } from "@contracts";
import { IDEMPOTENCY_HEADER } from "../api/client";
import { dictationTextQueryKey } from "../api/dictation-texts";
import { queryKeys } from "../api/query";
import { apiError, deferred } from "../test/fakes";
import {
  DRAFT_BOOK_ID_1,
  DRAFT_BOOK_ID_2,
  DRAFT_CHAPTER_ID_1,
  DRAFT_CHAPTER_ID_2,
  DRAFT_CHAPTER_ID_3,
  DRAFT_SAVED_MESSAGE,
  DRAFT_TEXT_ID_1,
  DRAFT_TEXT_ID_2,
  DRAFT_TITLE_TOO_LONG_MESSAGE,
  DraftsFakeServer,
  LONG_DRAFT_TEXT,
  countWords,
  testBook,
  testChapter,
} from "../test/drafts-fakes";
import { renderDraftsScreen } from "../test/drafts-render";
import { formatDraftMoment } from "./DraftSheet";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const NOT_FOUND_MESSAGE = "Не найдено.";

function dialogue(): HTMLElement {
  return screen.getByRole("dialog", { name: "Просмотр черновика" });
}

async function openSheet(targetText: string): Promise<HTMLElement> {
  const user = userEvent.setup();
  const node = await screen.findByText(targetText);
  const card = node.closest("article");
  if (!card) {
    throw new Error("Не найдена карточка черновика");
  }
  await user.click(within(card).getByRole("button", { name: "Открыть" }));
  return dialogue();
}

function lastCall(server: DraftsFakeServer, path: string, method: string) {
  const call = server.callsTo(path, method).at(-1);
  if (!call) {
    throw new Error(`Нет запроса ${method} ${path}`);
  }
  return call;
}

describe("шторка «Просмотр черновика»: состав и полный текст", () => {
  it("открывается с бейджами, целью, метаданными, названием и полным текстом", async () => {
    const server = new DraftsFakeServer();
    server.addText({
      id: DRAFT_TEXT_ID_1,
      title: null,
      formatStatus: "idle",
      rawText: "Полный исходный текст черновика.",
    });
    renderDraftsScreen({ server });
    const dialog = await openSheet("Полный исходный текст черновика.");

    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(dialog).toHaveClass("sheet__panel", "theme-menu");
    expect(dialog.closest(".sheet")).toHaveClass("draft-sheet");
    const sheetLabelId = dialog.getAttribute("aria-labelledby");
    expect(sheetLabelId).toBeTruthy();
    expect(document.getElementById(sheetLabelId ?? "")).toHaveClass(
      "visually-hidden",
    );
    expect(document.getElementById(sheetLabelId ?? "")).toHaveTextContent(
      "Просмотр черновика",
    );
    expect(
      within(dialog).getByRole("button", { name: "Закрыть" }),
    ).toBeInTheDocument();

    const draftBadge = within(dialog).getByText("Черновик");
    expect(draftBadge).toHaveClass(
      "badge",
      "drafts__status",
      "theme-paper-btn",
    );
    expect(draftBadge.querySelector(".status-badge__dot")).toBeNull();
    expect(within(dialog).getByText("Не подтверждено")).toBeInTheDocument();

    const targetSelect = await within(dialog).findByLabelText("Целевая глава");
    expect(targetSelect).toHaveClass(
      "drafts__target-select",
      "theme-paper-input",
    );
    expect(within(dialog).queryByLabelText("Книга")).toBeNull();
    expect(within(dialog).queryByLabelText("Глава")).toBeNull();
    expect(
      await within(targetSelect).findByRole("option", { name: "Начало" }),
    ).toHaveAttribute("value", DRAFT_CHAPTER_ID_1);
    expect(targetSelect).toHaveValue(DRAFT_CHAPTER_ID_1);
    expect(
      targetSelect.querySelector('optgroup[label="Повесть"]'),
    ).not.toBeNull();
    expect(within(dialog).queryByText(/Целевая глава:/u)).toBeNull();
    expect(within(dialog).queryByText(/Книга:/u)).toBeNull();
    expect(dialog.querySelector(".drafts__sheet-book")).toBeNull();

    const times = dialog.querySelectorAll("time");
    expect(times).toHaveLength(1);
    expect(times[0]).toHaveAttribute("datetime", "2026-02-14T10:00:00.000Z");
    expect(times[0]?.textContent).toBe(
      formatDraftMoment("2026-02-14T10:00:00.000Z"),
    );
    expect(dialog.querySelector(".drafts__sheet-meta")).toHaveClass(
      "theme-paper-ink-2",
    );

    const titleHeading = within(dialog).getByRole("heading", {
      name: "Без названия",
    });
    expect(titleHeading).toHaveClass(
      "drafts__sheet-title",
      "drafts__sheet-title--untitled",
      "theme-paper-ink-2",
    );
    expect(titleHeading).not.toHaveClass("theme-paper-ink");
    const editTitle = within(dialog).getByRole("button", {
      name: "Изменить название черновика",
    });
    expect(editTitle).toHaveClass("drafts__title-display");
    expect(editTitle.querySelector('[data-icon="edit"]')).not.toBeNull();
    expect(editTitle.querySelector("h2")).toBe(titleHeading);
    expect(
      within(dialog).queryByRole("button", { name: "Изменить название" }),
    ).toBeNull();
    expect(within(dialog).queryByText("Изменить название")).toBeNull();

    const rawTab = within(dialog).getByRole("tab", { name: "Исходный" });
    expect(rawTab).toHaveAttribute("aria-selected", "true");
    expect(rawTab).toHaveClass("theme-active-badge");
    expect(rawTab.closest(".tabs__list")).toHaveClass("lamp-shadow-card");
    expect(
      within(dialog).getByRole("tab", { name: "Отформатированный" }),
    ).toBeDisabled();

    const textCard = dialog.querySelector(".drafts__text-card");
    expect(textCard).toHaveClass("theme-paper-btn");
    const full = dialog.querySelector(".drafts__full-text");
    expect(full).toHaveClass("drafts__full-text", "theme-paper-ink");
    expect(full?.textContent).toBe("Полный исходный текст черновика.");

    expect(
      within(dialog).getByRole("button", { name: "Отформатировать" }),
    ).toBeInTheDocument();
    const deleteButton = within(dialog).getByRole("button", {
      name: "Удалить",
    });
    expect(deleteButton).toHaveClass(
      "drafts__delete-button",
      "theme-paper-btn",
    );
    expect(deleteButton.querySelector('[data-icon="delete"]')).toHaveClass(
      "theme-status-danger",
    );
    const commitButton = within(dialog).getByRole("button", {
      name: "Записать в главу",
    });
    expect(commitButton).toHaveClass(
      "button--primary",
      "drafts__commit-button",
      "record-lit",
    );
    expect(commitButton.querySelector('[data-icon="check"]')).not.toBeNull();
    expect(deleteButton.closest(".drafts__sheet-footer")).toBe(
      commitButton.closest(".drafts__sheet-footer"),
    );
    expect(
      server.callsTo(`/api/dictation/texts/${DRAFT_TEXT_ID_1}`, "GET"),
    ).toHaveLength(1);
  });

  it("шторка раскрывает полный длинный текст без обрезки", async () => {
    const server = new DraftsFakeServer();
    server.addText({
      id: DRAFT_TEXT_ID_1,
      rawText: LONG_DRAFT_TEXT,
    });
    renderDraftsScreen({ server });
    const dialog = await openSheet(LONG_DRAFT_TEXT.slice(0, 200));

    await waitFor(() => {
      expect(
        dialog.querySelector(".drafts__full-text")?.textContent,
      ).toBe(LONG_DRAFT_TEXT);
    });
    const full = dialog.querySelector(".drafts__full-text");
    expect(full).toHaveClass("drafts__full-text");
    expect(full?.textContent?.endsWith("Последний абзац.")).toBe(true);
  });

  it("при 404 деталей показывает «Не найдено.» и обновляет список", async () => {
    const server = new DraftsFakeServer();
    server.addText({
      id: DRAFT_TEXT_ID_1,
      rawText: "Текст исчезнувшей записи.",
    });
    server.detailErrors.set(
      DRAFT_TEXT_ID_1,
      apiError(404, "not_found", NOT_FOUND_MESSAGE),
    );
    renderDraftsScreen({ server });
    const before = server.listCalls().length;
    const dialog = await openSheet("Текст исчезнувшей записи.");
    expect(
      await within(dialog).findByText(NOT_FOUND_MESSAGE),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Повторить" })).toBeNull();
    await waitFor(() => {
      expect(server.listCalls().length).toBeGreaterThan(before);
    });
    expect(dialog.textContent ?? "").not.toContain(DRAFT_TEXT_ID_1);
  });
});

describe("шторка «Просмотр черновика»: название", () => {
  it("переименовывает черновик идемпотентно и очищает название пустой строкой", async () => {
    const user = userEvent.setup();
    const server = new DraftsFakeServer();
    server.addText({
      id: DRAFT_TEXT_ID_1,
      title: null,
      rawText: "Черновик для названия.",
    });
    renderDraftsScreen({ server });
    const dialog = await openSheet("Черновик для названия.");
    const path = `/api/dictation/texts/${DRAFT_TEXT_ID_1}`;

    await user.click(
      within(dialog).getByRole("button", { name: "Изменить название черновика" }),
    );
    const input = within(dialog).getByLabelText("Название черновика");
    expect(input).toHaveValue("");
    expect(input).toHaveAttribute("placeholder", "Название черновика…");
    expect(input).toHaveClass("drafts__title-input", "theme-paper-input");
    const saveTitleButton = within(dialog).getByRole("button", {
      name: "Сохранить название",
    });
    expect(saveTitleButton).toHaveClass(
      "drafts__title-save",
      "theme-active-badge",
    );
    expect(saveTitleButton.querySelector('[data-icon="check"]')).not.toBeNull();
    fireEvent.change(input, { target: { value: "  Новое имя  " } });
    await user.click(within(dialog).getByRole("button", { name: "Сохранить название" }));
    await waitFor(() => {
      expect(server.callsTo(path, "PATCH")).toHaveLength(1);
    });
    const first = lastCall(server, path, "PATCH");
    expect(JSON.parse(first.body ?? "{}")).toEqual({ title: "  Новое имя  " });
    expect(first.headers.get(IDEMPOTENCY_HEADER)).toBeNull();
    const renamedHeading = await within(dialog).findByRole("heading", {
      name: "Новое имя",
    });
    expect(renamedHeading).toHaveClass(
      "drafts__sheet-title",
      "theme-paper-ink",
    );
    expect(renamedHeading).not.toHaveClass(
      "drafts__sheet-title--untitled",
      "theme-paper-ink-2",
    );
    expect(
      within(dialog).queryByRole("textbox", { name: "Название черновика" }),
    ).toBeNull();

    // Повтор с тем же названием идемпотентен и не ломает запись.
    await user.click(
      within(dialog).getByRole("button", { name: "Изменить название черновика" }),
    );
    expect(within(dialog).getByLabelText("Название черновика")).toHaveValue(
      "Новое имя",
    );
    await user.click(within(dialog).getByRole("button", { name: "Сохранить название" }));
    await waitFor(() => {
      expect(server.callsTo(path, "PATCH")).toHaveLength(2);
    });
    expect(
      JSON.parse(lastCall(server, path, "PATCH").body ?? "{}"),
    ).toEqual({ title: "Новое имя" });
    expect(within(dialog).getByText("Новое имя")).toBeInTheDocument();

    // Пустая/пробельная строка очищает название: UI показывает «Без названия».
    await user.click(
      within(dialog).getByRole("button", { name: "Изменить название черновика" }),
    );
    const blankInput = within(dialog).getByLabelText("Название черновика");
    fireEvent.change(blankInput, { target: { value: "   " } });
    await user.click(within(dialog).getByRole("button", { name: "Сохранить название" }));
    await waitFor(() => {
      expect(server.callsTo(path, "PATCH")).toHaveLength(3);
    });
    expect(
      JSON.parse(lastCall(server, path, "PATCH").body ?? "{}"),
    ).toEqual({ title: null });
    expect(await within(dialog).findByText("Без названия")).toBeInTheDocument();
    expect(document.querySelector(".drafts__card")).toHaveTextContent(
      "Без названия",
    );
  });

  it("сохраняет название по Enter и отменяет инлайн-правку по Escape, не закрывая шторку", async () => {
    const user = userEvent.setup();
    const server = new DraftsFakeServer();
    server.addText({
      id: DRAFT_TEXT_ID_1,
      title: "Старое имя",
      rawText: "Черновик для клавиш названия.",
    });
    renderDraftsScreen({ server });
    const dialog = await openSheet("Черновик для клавиш названия.");
    const path = `/api/dictation/texts/${DRAFT_TEXT_ID_1}`;

    await user.click(
      within(dialog).getByRole("button", {
        name: "Изменить название черновика",
      }),
    );
    const input = within(dialog).getByLabelText("Название черновика");
    fireEvent.change(input, { target: { value: "Отменённое имя" } });
    fireEvent.keyDown(input, { key: "Escape" });
    expect(
      within(dialog).queryByRole("textbox", { name: "Название черновика" }),
    ).toBeNull();
    expect(
      within(dialog).getByRole("heading", { name: "Старое имя" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("dialog", { name: "Просмотр черновика" })).toBe(
      dialog,
    );
    expect(server.callsTo(path, "PATCH")).toHaveLength(0);

    await user.click(
      within(dialog).getByRole("button", {
        name: "Изменить название черновика",
      }),
    );
    const enterInput = within(dialog).getByLabelText("Название черновика");
    fireEvent.change(enterInput, { target: { value: "Имя по Enter" } });
    fireEvent.keyDown(enterInput, { key: "Enter" });
    await waitFor(() => {
      expect(server.callsTo(path, "PATCH")).toHaveLength(1);
    });
    expect(
      JSON.parse(lastCall(server, path, "PATCH").body ?? "{}"),
    ).toEqual({ title: "Имя по Enter" });
    expect(
      await within(dialog).findByText("Имя по Enter"),
    ).toBeInTheDocument();
    expect(
      within(dialog).queryByRole("textbox", { name: "Название черновика" }),
    ).toBeNull();
  });

  it("400 при длинном названии показывает русский текст и сохраняет введённое", async () => {
    const user = userEvent.setup();
    const server = new DraftsFakeServer();
    server.addText({
      id: DRAFT_TEXT_ID_1,
      rawText: "Черновик для лимита.",
    });
    renderDraftsScreen({ server });
    const dialog = await openSheet("Черновик для лимита.");
    await user.click(
      within(dialog).getByRole("button", { name: "Изменить название черновика" }),
    );
    const input = within(dialog).getByLabelText("Название черновика");
    const tooLong = "я".repeat(201);
    fireEvent.change(input, { target: { value: tooLong } });
    await user.click(within(dialog).getByRole("button", { name: "Сохранить название" }));

    expect(
      await within(dialog).findByText(DRAFT_TITLE_TOO_LONG_MESSAGE),
    ).toBeInTheDocument();
    expect(input).toHaveValue(tooLong);
    expect(
      within(dialog).getByRole("textbox", { name: "Название черновика" }),
    ).toBe(input);
    expect(document.body.textContent ?? "").not.toContain(
      DRAFT_TEXT_ID_1,
    );

    fireEvent.change(input, { target: { value: "Короткое" } });
    await user.click(within(dialog).getByRole("button", { name: "Сохранить название" }));
    expect(await within(dialog).findByText("Короткое")).toBeInTheDocument();
    expect(
      within(dialog).queryByText(DRAFT_TITLE_TOO_LONG_MESSAGE),
    ).toBeNull();
  });

  it("404 переименования показывает «Не найдено.» и обновляет список", async () => {
    const user = userEvent.setup();
    const server = new DraftsFakeServer();
    server.addText({
      id: DRAFT_TEXT_ID_1,
      rawText: "Чужой черновик.",
    });
    server.renameError = apiError(404, "not_found", NOT_FOUND_MESSAGE);
    renderDraftsScreen({ server });
    const before = server.listCalls().length;
    const dialog = await openSheet("Чужой черновик.");
    await user.click(
      within(dialog).getByRole("button", { name: "Изменить название черновика" }),
    );
    fireEvent.change(
      within(dialog).getByLabelText("Название черновика"),
      { target: { value: "Новое" } },
    );
    await user.click(within(dialog).getByRole("button", { name: "Сохранить название" }));

    expect(
      await within(dialog).findByText(NOT_FOUND_MESSAGE),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Повторить" })).toBeNull();
    await waitFor(() => {
      expect(server.listCalls().length).toBeGreaterThan(before);
    });
    expect(dialog.textContent ?? "").not.toContain(DRAFT_TEXT_ID_1);
  });

  it("503 и сеть при переименовании дают повтор без потери текста", async () => {
    const user = userEvent.setup();
    const server = new DraftsFakeServer();
    server.addText({
      id: DRAFT_TEXT_ID_1,
      rawText: "Черновик для повтора названия.",
    });
    renderDraftsScreen({ server });
    const dialog = await openSheet("Черновик для повтора названия.");
    const path = `/api/dictation/texts/${DRAFT_TEXT_ID_1}`;
    await user.click(
      within(dialog).getByRole("button", { name: "Изменить название черновика" }),
    );
    const input = within(dialog).getByLabelText("Название черновика");
    fireEvent.change(input, { target: { value: "Упорное название" } });

    server.renameError = apiError(
      503,
      "tma_unavailable",
      "Мини-приложение недоступно.",
    );
    await user.click(within(dialog).getByRole("button", { name: "Сохранить название" }));
    expect(
      await within(dialog).findByText("Мини-приложение недоступно."),
    ).toBeInTheDocument();
    expect(input).toHaveValue("Упорное название");

    server.renameError = null;
    server.renameFailOnce = true;
    await user.click(within(dialog).getByRole("button", { name: "Сохранить название" }));
    expect(
      await within(dialog).findByText("Нет соединения с сервером. Проверьте сеть."),
    ).toBeInTheDocument();
    expect(input).toHaveValue("Упорное название");

    await user.click(within(dialog).getByRole("button", { name: "Сохранить название" }));
    expect(
      await within(dialog).findByText("Упорное название"),
    ).toBeInTheDocument();
    const calls = server.callsTo(path, "PATCH");
    expect(calls).toHaveLength(3);
    for (const call of calls) {
      expect(JSON.parse(call.body ?? "{}")).toEqual({
        title: "Упорное название",
      });
      expect(call.headers.get(IDEMPOTENCY_HEADER)).toBeNull();
    }
  });
});

describe("шторка «Просмотр черновика»: варианты, цель и подтверждение", () => {
  it("переключает «Исходный»/«Отформатированный» через SegmentedTabs", async () => {
    const user = userEvent.setup();
    const server = new DraftsFakeServer();
    server.addText({
      id: DRAFT_TEXT_ID_1,
      formatStatus: "ready",
      rawText: "Исходный текст.",
      formattedText: "Отформатированный текст.",
    });
    renderDraftsScreen({ server });
    const dialog = await openSheet("Исходный текст.");

    const rawTab = within(dialog).getByRole("tab", { name: "Исходный" });
    const formattedTab = within(dialog).getByRole("tab", {
      name: "Отформатированный",
    });
    expect(rawTab.closest(".tabs--segmented")).not.toBeNull();
    expect(rawTab).toHaveAttribute("aria-selected", "true");
    expect(formattedTab).toBeEnabled();
    expect(dialog.querySelector(".drafts__full-text")?.textContent).toBe(
      "Исходный текст.",
    );

    await user.click(formattedTab);
    expect(formattedTab).toHaveAttribute("aria-selected", "true");
    expect(rawTab).toHaveAttribute("aria-selected", "false");
    expect(dialog.querySelector(".drafts__full-text")?.textContent).toBe(
      "Отформатированный текст.",
    );
    await user.click(rawTab);
    expect(dialog.querySelector(".drafts__full-text")?.textContent).toBe(
      "Исходный текст.",
    );
  });

  it("недоступный «Отформатированный» поясняется по статусу", async () => {
    const user = userEvent.setup();
    const server = new DraftsFakeServer();
    server.addText({
      id: DRAFT_TEXT_ID_1,
      formatStatus: "failed",
      rawText: "Текст с ошибкой формата.",
    });
    renderDraftsScreen({ server });
    const dialog = await openSheet("Текст с ошибкой формата.");
    const formattedTab = within(dialog).getByRole("tab", {
      name: "Отформатированный",
    });
    expect(formattedTab).toBeDisabled();
    expect(
      within(dialog).getByText(/Форматирование не удалось/u),
    ).toBeInTheDocument();
    await user.click(formattedTab);
    expect(
      within(dialog).getByRole("tab", { name: "Исходный" }),
    ).toHaveAttribute("aria-selected", "true");
  });

  it("передаёт вариант formatted в confirm и записывает отформатированный текст", async () => {
    const user = userEvent.setup();
    const server = new DraftsFakeServer();
    server.addText({
      id: DRAFT_TEXT_ID_1,
      formatStatus: "ready",
      rawText: "Исходный.",
      formattedText: "Отформатированный.",
    });
    renderDraftsScreen({ server });
    const dialog = await openSheet("Исходный.");
    await user.click(
      within(dialog).getByRole("tab", { name: "Отформатированный" }),
    );
    await user.click(
      within(dialog).getByRole("button", { name: "Записать в главу" }),
    );
    const path = `/api/dictation/texts/${DRAFT_TEXT_ID_1}/confirm`;
    await waitFor(() => {
      expect(server.callsTo(path, "POST")).toHaveLength(1);
    });
    const call = lastCall(server, path, "POST");
    expect(JSON.parse(call.body ?? "{}")).toEqual({ variant: "formatted" });
    expect(call.headers.get(IDEMPOTENCY_HEADER)).toMatch(UUID_PATTERN);
    expect(
      await screen.findByText("Текст записан в главу «Начало»."),
    ).toBeInTheDocument();
    expect(server.chaptersByBook.get(DRAFT_BOOK_ID_1)?.[0]?.text).toBe(
      "Первая строка.\n\nОтформатированный.",
    );
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("выбирает книгу и главу и передаёт явный chapterId в confirm, обновляя главу и кэши", async () => {
    const user = userEvent.setup();
    const server = new DraftsFakeServer({
      books: [
        testBook(DRAFT_BOOK_ID_1, "Повесть", true),
        testBook(DRAFT_BOOK_ID_2, "Роман"),
      ],
      chaptersByBook: new Map([
        [
          DRAFT_BOOK_ID_1,
          [
            testChapter(DRAFT_CHAPTER_ID_1, "Начало", 0, "Первая строка."),
            testChapter(DRAFT_CHAPTER_ID_2, "Продолжение", 1),
          ],
        ],
        [DRAFT_BOOK_ID_2, [testChapter(DRAFT_CHAPTER_ID_3, "Пролог", 0)]],
      ]),
    });
    server.addText({
      id: DRAFT_TEXT_ID_1,
      rawText: "Текст в другую главу.",
    });

    const view = renderDraftsScreen({
      server,
      setupQueryClient: (queryClient) => {
        queryClient.setQueryData<ChapterStructure>(
          queryKeys.structure(DRAFT_BOOK_ID_2),
          {
            book: {
              id: DRAFT_BOOK_ID_2,
              title: "Роман",
              isActive: false,
              createdAt: "2026-02-14T10:00:00.000Z",
            },
            activeChapterId: DRAFT_CHAPTER_ID_3,
            chapters: [
              {
                id: DRAFT_CHAPTER_ID_3,
                title: "Пролог",
                position: 0,
                wordCount: 0,
              },
            ],
            totalWords: 0,
          },
        );
        queryClient.setQueryData<ChapterTextResponse>(
          queryKeys.chapter(DRAFT_CHAPTER_ID_3),
          {
            book: {
              id: DRAFT_BOOK_ID_2,
              title: "Роман",
              isActive: false,
              createdAt: "2026-02-14T10:00:00.000Z",
            },
            chapter: {
              id: DRAFT_CHAPTER_ID_3,
              title: "Пролог",
              position: 0,
              text: "",
              wordCount: 0,
              updatedAt: "2026-02-14T10:00:00.000Z",
            },
            activeChapterId: DRAFT_CHAPTER_ID_3,
          },
        );
      },
    });
    const dialog = await openSheet("Текст в другую главу.");

    const targetSelect = await within(dialog).findByLabelText("Целевая глава");
    expect(
      await within(targetSelect).findByRole("option", { name: "Пролог" }),
    ).toBeInTheDocument();
    expect(
      targetSelect.querySelector('optgroup[label="Повесть"]'),
    ).not.toBeNull();
    expect(
      targetSelect.querySelector('optgroup[label="Роман"]'),
    ).not.toBeNull();
    await user.selectOptions(targetSelect, DRAFT_CHAPTER_ID_3);

    // Выбор цели ещё не пишется в запись и не отправляет confirm.
    expect(
      server.details.get(DRAFT_TEXT_ID_1)?.target?.bookId,
    ).toBe(DRAFT_BOOK_ID_1);
    expect(
      server.callsTo(`/api/dictation/texts/${DRAFT_TEXT_ID_1}`, "PATCH"),
    ).toHaveLength(0);
    expect(
      server.callsTo(`/api/dictation/texts/${DRAFT_TEXT_ID_1}/confirm`, "POST"),
    ).toHaveLength(0);

    await user.click(
      within(dialog).getByRole("button", { name: "Записать в главу" }),
    );
    const confirmPath = `/api/dictation/texts/${DRAFT_TEXT_ID_1}/confirm`;
    await waitFor(() => {
      expect(server.callsTo(confirmPath, "POST")).toHaveLength(1);
    });
    const call = lastCall(server, confirmPath, "POST");
    expect(JSON.parse(call.body ?? "{}")).toEqual({
      variant: "raw",
      chapterId: DRAFT_CHAPTER_ID_3,
    });
    expect(call.headers.get(IDEMPOTENCY_HEADER)).toMatch(UUID_PATTERN);
    expect(
      await screen.findByText("Текст записан в главу «Пролог»."),
    ).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByText("Текст в другую главу.")).toBeNull();
    expect(server.chaptersByBook.get(DRAFT_BOOK_ID_2)?.[0]?.text).toBe(
      "Текст в другую главу.",
    );
    const chapter = view.queryClient.getQueryData<ChapterTextResponse>(
      queryKeys.chapter(DRAFT_CHAPTER_ID_3),
    );
    expect(chapter?.chapter.text).toBe("Текст в другую главу.");
    expect(chapter?.chapter.wordCount).toBe(
      countWords("Текст в другую главу."),
    );
    const structure = view.queryClient.getQueryData<ChapterStructure>(
      queryKeys.structure(DRAFT_BOOK_ID_2),
    );
    expect(structure?.chapters[0]?.wordCount).toBe(chapter?.chapter.wordCount);
    expect(structure?.totalWords).toBe(chapter?.chapter.wordCount);
    expect(server.queryOf(server.listCalls()[0]!)).toBeNull();
  });

  it("при удалённой/отсутствующей цели confirm без главы даёт draft_saved, затем пишет в выбранную главу", async () => {
    const user = userEvent.setup();
    const server = new DraftsFakeServer({
      books: [
        testBook(DRAFT_BOOK_ID_1, "Повесть", true),
        testBook(DRAFT_BOOK_ID_2, "Роман"),
      ],
      chaptersByBook: new Map([
        [
          DRAFT_BOOK_ID_1,
          [testChapter(DRAFT_CHAPTER_ID_1, "Начало", 0, "Первая строка.")],
        ],
        [DRAFT_BOOK_ID_2, [testChapter(DRAFT_CHAPTER_ID_3, "Выбранная", 0)]],
      ]),
    });
    server.addText({
      id: DRAFT_TEXT_ID_1,
      rawText: "Текст без цели.",
      target: null,
    });
    renderDraftsScreen({ server });
    const dialog = await openSheet("Текст без цели.");
    expect(within(dialog).getByText("Цель не выбрана")).toBeInTheDocument();
    const targetSelect = await within(dialog).findByLabelText("Целевая глава");
    expect(targetSelect).toHaveValue("");

    await user.click(
      within(dialog).getByRole("button", { name: "Записать в главу" }),
    );
    const confirmPath = `/api/dictation/texts/${DRAFT_TEXT_ID_1}/confirm`;
    await waitFor(() => {
      expect(server.callsTo(confirmPath, "POST")).toHaveLength(1);
    });
    const firstCall = lastCall(server, confirmPath, "POST");
    expect(JSON.parse(firstCall.body ?? "{}")).toEqual({ variant: "raw" });
    expect(
      await within(dialog).findByText(DRAFT_SAVED_MESSAGE),
    ).toBeInTheDocument();
    expect(within(dialog).getByText("Черновик")).toBeInTheDocument();
    expect(screen.getAllByText("Текст без цели.").length).toBeGreaterThanOrEqual(
      1,
    );
    expect(server.chaptersByBook.get(DRAFT_BOOK_ID_1)?.[0]?.text).toBe(
      "Первая строка.",
    );
    expect(server.details.get(DRAFT_TEXT_ID_1)?.state).toBe("draft");

    const secondTargetSelect = await within(dialog).findByLabelText(
      "Целевая глава",
    );
    expect(
      await within(secondTargetSelect).findByRole("option", {
        name: "Выбранная",
      }),
    ).toBeInTheDocument();
    await user.selectOptions(secondTargetSelect, DRAFT_CHAPTER_ID_3);
    await user.click(
      within(dialog).getByRole("button", { name: "Записать в главу" }),
    );
    await waitFor(() => {
      expect(server.callsTo(confirmPath, "POST")).toHaveLength(2);
    });
    const secondCall = lastCall(server, confirmPath, "POST");
    expect(JSON.parse(secondCall.body ?? "{}")).toEqual({
      variant: "raw",
      chapterId: DRAFT_CHAPTER_ID_3,
    });
    expect(secondCall.headers.get(IDEMPOTENCY_HEADER)).not.toBe(
      firstCall.headers.get(IDEMPOTENCY_HEADER),
    );
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(screen.queryByText("Текст без цели.")).toBeNull();
    expect(server.chaptersByBook.get(DRAFT_BOOK_ID_2)?.[0]?.text).toBe(
      "Текст без цели.",
    );
  });

  it("для черновика с удалённой целью показывает пустой выбор и позволяет выбрать любую книгу и главу", async () => {
    const user = userEvent.setup();
    const server = new DraftsFakeServer({
      books: [
        testBook(DRAFT_BOOK_ID_1, "Повесть", true),
        testBook(DRAFT_BOOK_ID_2, "Роман"),
      ],
      chaptersByBook: new Map([
        [
          DRAFT_BOOK_ID_1,
          [testChapter(DRAFT_CHAPTER_ID_1, "Начало", 0, "Первая строка.")],
        ],
        [DRAFT_BOOK_ID_2, [testChapter(DRAFT_CHAPTER_ID_3, "Выбранная", 0)]],
      ]),
    });
    server.addText({
      id: DRAFT_TEXT_ID_1,
      state: "draft",
      rawText: "Черновик с удалённой целью.",
      target: {
        bookId: DRAFT_BOOK_ID_1,
        bookTitle: "Повесть",
        chapterId: "ffffffff-ffff-4fff-8fff-fffffffffffe",
        chapterTitle: "Удалённая глава",
      },
    });
    renderDraftsScreen({ server });
    const dialog = await openSheet("Черновик с удалённой целью.");
    expect(within(dialog).getByText("Черновик")).toBeInTheDocument();
    expect(
      within(dialog).queryByRole("button", { name: "Сохранить в черновик" }),
    ).toBeNull();
    const targetSelect = await within(dialog).findByLabelText("Целевая глава");
    expect(
      await within(targetSelect).findByRole("option", { name: "Начало" }),
    ).toBeInTheDocument();
    await waitFor(() => {
      expect(targetSelect).toHaveValue("");
    });
    expect(
      targetSelect.querySelector('optgroup[label="Роман"]'),
    ).not.toBeNull();
    expect(within(dialog).queryByText("Удалённая глава")).toBeNull();
    await user.selectOptions(targetSelect, DRAFT_CHAPTER_ID_3);
    await user.click(
      within(dialog).getByRole("button", { name: "Записать в главу" }),
    );
    const confirmPath = `/api/dictation/texts/${DRAFT_TEXT_ID_1}/confirm`;
    await waitFor(() => {
      expect(server.callsTo(confirmPath, "POST")).toHaveLength(1);
    });
    expect(JSON.parse(lastCall(server, confirmPath, "POST").body ?? "{}")).toEqual({
      variant: "raw",
      chapterId: DRAFT_CHAPTER_ID_3,
    });
    expect(server.chaptersByBook.get(DRAFT_BOOK_ID_2)?.[0]?.text).toBe(
      "Черновик с удалённой целью.",
    );
  });

  it("показывает загрузку и ошибку глав с повтором, сохраняя текст и выбор", async () => {
    const user = userEvent.setup();
    const server = new DraftsFakeServer();
    server.addText({
      id: DRAFT_TEXT_ID_1,
      rawText: "Текст при загрузке глав.",
    });
    const booksGate = deferred<void>();
    const structureGate = deferred<void>();
    server.booksGate = booksGate;
    server.structureGates.set(DRAFT_BOOK_ID_1, structureGate);
    renderDraftsScreen({ server });
    const dialog = await openSheet("Текст при загрузке глав.");

    expect(
      await within(dialog).findByText("Загрузка книг…"),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByRole("heading", { name: "Без названия" }),
    ).toBeInTheDocument();
    expect(
      await within(dialog).findByText("Текст при загрузке глав."),
    ).toBeInTheDocument();
    booksGate.resolve();
    expect(
      await within(dialog).findByText("Загрузка глав…"),
    ).toBeInTheDocument();

    server.structureErrors.set(
      DRAFT_BOOK_ID_1,
      apiError(503, "tma_unavailable", "Главы недоступны."),
    );
    structureGate.resolve();
    expect(
      await within(dialog).findByText("Главы недоступны."),
    ).toBeInTheDocument();
    const chaptersAlert = within(dialog)
      .getByText("Главы недоступны.")
      .closest(".state") as HTMLElement;
    expect(
      within(dialog).getByText("Текст при загрузке глав."),
    ).toBeInTheDocument();
    server.structureErrors.delete(DRAFT_BOOK_ID_1);
    await user.click(
      within(chaptersAlert).getByRole("button", { name: "Повторить" }),
    );
    const targetSelect = await within(dialog).findByLabelText("Целевая глава");
    expect(
      await within(targetSelect).findByRole("option", { name: "Начало" }),
    ).toBeInTheDocument();
    await user.selectOptions(targetSelect, DRAFT_CHAPTER_ID_2);
    expect(targetSelect).toHaveValue(DRAFT_CHAPTER_ID_2);
    expect(
      within(dialog).getByText("Текст при загрузке глав."),
    ).toBeInTheDocument();
  });

  it("показывает ошибки книг и деталей с повтором, сохраняя заголовок и выбор цели", async () => {
    const user = userEvent.setup();
    const server = new DraftsFakeServer();
    server.addText({
      id: DRAFT_TEXT_ID_1,
      rawText: "Текст при ошибке загрузки.",
    });
    server.booksError = apiError(
      503,
      "tma_unavailable",
      "Книги недоступны.",
    );
    server.detailErrors.set(
      DRAFT_TEXT_ID_1,
      apiError(503, "tma_unavailable", "Текст недоступен."),
    );
    renderDraftsScreen({ server });
    const dialog = await openSheet("Текст при ошибке загрузки.");

    expect(
      await within(dialog).findByText("Книги недоступны."),
    ).toBeInTheDocument();
    expect(
      await within(dialog).findByText("Текст недоступен."),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByRole("heading", { name: "Без названия" }),
    ).toBeInTheDocument();
    const booksAlert = within(dialog)
      .getByText("Книги недоступны.")
      .closest(".state") as HTMLElement;
    server.booksError = null;
    await user.click(
      within(booksAlert).getByRole("button", { name: "Повторить" }),
    );
    const targetSelect = await within(dialog).findByLabelText("Целевая глава");
    expect(
      await within(targetSelect).findByRole("option", { name: "Начало" }),
    ).toBeInTheDocument();
    await user.selectOptions(targetSelect, DRAFT_CHAPTER_ID_2);

    const detailAlert = within(dialog)
      .getByText("Текст недоступен.")
      .closest(".state") as HTMLElement;
    server.detailErrors.delete(DRAFT_TEXT_ID_1);
    await user.click(
      within(detailAlert).getByRole("button", { name: "Повторить" }),
    );
    expect(
      await within(dialog).findByText("Текст при ошибке загрузки."),
    ).toBeInTheDocument();
    expect(targetSelect).toHaveValue(DRAFT_CHAPTER_ID_2);
  });

  it("409 format_not_ready, 409 chapter_busy, 503 и сеть показывают русскую ошибку, повторяют с тем же ключом и не дублируют запрос", async () => {
    const user = userEvent.setup();
    const server = new DraftsFakeServer();
    server.addText({
      id: DRAFT_TEXT_ID_1,
      formatStatus: "ready",
      rawText: "Исходный.",
      formattedText: "Отформатированный.",
    });
    renderDraftsScreen({ server });
    const dialog = await openSheet("Исходный.");
    await user.click(
      within(dialog).getByRole("tab", { name: "Отформатированный" }),
    );
    const confirmPath = `/api/dictation/texts/${DRAFT_TEXT_ID_1}/confirm`;
    const button = within(dialog).getByRole("button", {
      name: "Записать в главу",
    });

    server.confirmError = apiError(
      409,
      "format_not_ready",
      "Отформатированный текст ещё не готов.",
    );
    await user.click(button);
    expect(
      await within(dialog).findByText("Отформатированный текст ещё не готов."),
    ).toBeInTheDocument();
    const firstKey = lastCall(server, confirmPath, "POST").headers.get(
      IDEMPOTENCY_HEADER,
    );
    expect(firstKey).toMatch(UUID_PATTERN);

    server.confirmError = apiError(
      409,
      "chapter_busy",
      "Дождитесь окончания обработки.",
    );
    await user.click(button);
    expect(
      await within(dialog).findByText("Дождитесь окончания обработки."),
    ).toBeInTheDocument();
    expect(
      lastCall(server, confirmPath, "POST").headers.get(IDEMPOTENCY_HEADER),
    ).toBe(firstKey);

    server.confirmError = apiError(
      503,
      "tma_unavailable",
      "Мини-приложение недоступно.",
    );
    await user.click(button);
    expect(
      await within(dialog).findByText("Мини-приложение недоступно."),
    ).toBeInTheDocument();
    expect(
      lastCall(server, confirmPath, "POST").headers.get(IDEMPOTENCY_HEADER),
    ).toBe(firstKey);

    server.confirmError = null;
    server.confirmFailOnce = true;
    await user.click(button);
    expect(
      await within(dialog).findByText("Нет соединения с сервером. Проверьте сеть."),
    ).toBeInTheDocument();
    expect(
      lastCall(server, confirmPath, "POST").headers.get(IDEMPOTENCY_HEADER),
    ).toBe(firstKey);
    expect(
      within(dialog).getByText("Отформатированный."),
    ).toBeInTheDocument();

    // Двойное нажатие во время запроса не создаёт второй confirm.
    const gate = deferred<void>();
    server.confirmGate = gate;
    const callsBefore = server.callsTo(confirmPath, "POST").length;
    fireEvent.click(button);
    fireEvent.click(button);
    await waitFor(() => {
      expect(server.callsTo(confirmPath, "POST").length).toBe(callsBefore + 1);
    });
    expect(button).toBeDisabled();
    expect(server.callsTo(confirmPath, "POST")).toHaveLength(callsBefore + 1);
    expect(
      lastCall(server, confirmPath, "POST").headers.get(IDEMPOTENCY_HEADER),
    ).toBe(firstKey);

    gate.resolve();
    expect(
      await screen.findByText("Текст записан в главу «Начало»."),
    ).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(server.chaptersByBook.get(DRAFT_BOOK_ID_1)?.[0]?.text).toBe(
      "Первая строка.\n\nОтформатированный.",
    );
  });
});

describe("шторка «Просмотр черновика»: форматирование, черновик и удаление", () => {
  it("при idle запускает «Отформатировать» и показывает очередь", async () => {
    const user = userEvent.setup();
    const server = new DraftsFakeServer();
    server.addText({
      id: DRAFT_TEXT_ID_1,
      formatStatus: "idle",
      rawText: "Текст для формата.",
    });
    renderDraftsScreen({ server });
    const dialog = await openSheet("Текст для формата.");
    await user.click(
      within(dialog).getByRole("button", { name: "Отформатировать" }),
    );
    const path = `/api/dictation/texts/${DRAFT_TEXT_ID_1}/format`;
    await waitFor(() => {
      expect(server.callsTo(path, "POST")).toHaveLength(1);
    });
    const call = lastCall(server, path, "POST");
    expect(JSON.parse(call.body ?? "{}")).toEqual({});
    expect(call.headers.get(IDEMPOTENCY_HEADER)).toMatch(UUID_PATTERN);
    const queuedStatus = await within(dialog).findByText(
      "В очереди · форматируется",
    );
    expect(queuedStatus).toHaveClass("theme-active-badge");
    expect(
      within(dialog).queryByRole("button", { name: "Отформатировать" }),
    ).toBeNull();
  });

  it("при failed повторяет форматирование с тем же ключом, ошибка не теряет текст, ключ сбрасывается после успеха", async () => {
    const user = userEvent.setup();
    const server = new DraftsFakeServer();
    server.addText({
      id: DRAFT_TEXT_ID_1,
      formatStatus: "failed",
      rawText: "Текст после ошибки формата.",
    });
    renderDraftsScreen({ server });
    const dialog = await openSheet("Текст после ошибки формата.");
    const path = `/api/dictation/texts/${DRAFT_TEXT_ID_1}/format`;
    const button = within(dialog).getByRole("button", {
      name: "Повторить форматирование",
    });

    server.formatError = apiError(
      500,
      "internal_error",
      "Не удалось отформатировать. Попробуйте ещё раз.",
    );
    await user.click(button);
    expect(
      await within(dialog).findByText(
        "Не удалось отформатировать. Попробуйте ещё раз.",
      ),
    ).toBeInTheDocument();
    expect(server.callsTo(path, "POST")).toHaveLength(1);
    const firstKey = lastCall(server, path, "POST").headers.get(
      IDEMPOTENCY_HEADER,
    );
    expect(firstKey).toMatch(UUID_PATTERN);
    expect(
      within(dialog).getByText("Текст после ошибки формата."),
    ).toBeInTheDocument();

    server.formatError = null;
    server.formatResponseStatus = "failed";
    await user.click(button);
    await waitFor(() => {
      expect(server.callsTo(path, "POST")).toHaveLength(2);
    });
    expect(
      lastCall(server, path, "POST").headers.get(IDEMPOTENCY_HEADER),
    ).toBe(firstKey);
    await waitFor(() => {
      expect(
        within(dialog).getByText("Ошибка форматирования"),
      ).toBeInTheDocument();
    });

    await user.click(button);
    await waitFor(() => {
      expect(server.callsTo(path, "POST")).toHaveLength(3);
    });
    const afterSuccessKey = lastCall(server, path, "POST").headers.get(
      IDEMPOTENCY_HEADER,
    );
    expect(afterSuccessKey).toMatch(UUID_PATTERN);
    expect(afterSuccessKey).not.toBe(firstKey);
    expect(
      within(dialog).getByText("Текст после ошибки формата."),
    ).toBeInTheDocument();
  });

  it("сохраняет в черновик и показывает признак черновика", async () => {
    const user = userEvent.setup();
    const server = new DraftsFakeServer();
    server.addText({
      id: DRAFT_TEXT_ID_1,
      rawText: "Текст станет черновиком.",
    });
    renderDraftsScreen({ server });
    const dialog = await openSheet("Текст станет черновиком.");
    await user.click(
      within(dialog).getByRole("button", { name: "Сохранить в черновик" }),
    );
    const path = `/api/dictation/texts/${DRAFT_TEXT_ID_1}/draft`;
    await waitFor(() => {
      expect(server.callsTo(path, "POST")).toHaveLength(1);
    });
    expect(
      lastCall(server, path, "POST").headers.get(IDEMPOTENCY_HEADER),
    ).toMatch(UUID_PATTERN);
    expect(
      await within(dialog).findByText("Текст сохранён в черновик."),
    ).toBeInTheDocument();
    expect(within(dialog).getByText("Черновик")).toBeInTheDocument();
    expect(
      within(dialog).queryByRole("button", { name: "Сохранить в черновик" }),
    ).toBeNull();
  });

  it("удаляет с инлайн-подтверждением «Удалить?»/«Да»/«Отмена», блокировкой и обновлением кэшей", async () => {
    const user = userEvent.setup();
    const server = new DraftsFakeServer();
    server.addText({ id: DRAFT_TEXT_ID_1, rawText: "Первый на удаление." });
    server.addText({ id: DRAFT_TEXT_ID_2, rawText: "Второй остаётся." });
    const view = renderDraftsScreen({ server });
    const dialog = await openSheet("Первый на удаление.");
    const deletePath = `/api/dictation/texts/${DRAFT_TEXT_ID_1}`;

    await user.click(within(dialog).getByRole("button", { name: "Удалить" }));
    expect(within(dialog).getByText("Удалить?")).toBeInTheDocument();
    expect(
      within(dialog).getByRole("button", { name: "Да" }),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByRole("button", { name: "Отмена" }),
    ).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Отмена" }));
    expect(within(dialog).queryByText("Удалить?")).toBeNull();
    expect(server.callsTo(deletePath, "DELETE")).toHaveLength(0);

    const gate = deferred<void>();
    server.deleteGate = gate;
    await user.click(within(dialog).getByRole("button", { name: "Удалить" }));
    const confirmButton = within(dialog).getByRole("button", { name: "Да" });
    fireEvent.click(confirmButton);
    fireEvent.click(confirmButton);
    await waitFor(() => {
      expect(server.callsTo(deletePath, "DELETE")).toHaveLength(1);
    });
    expect(confirmButton).toBeDisabled();
    expect(
      within(dialog).getByRole("button", { name: "Отмена" }),
    ).toBeDisabled();
    expect(
      within(dialog).getByRole("button", { name: "Записать в главу" }),
    ).toBeDisabled();

    gate.resolve();
    expect(await screen.findByText("Текст удалён.")).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => {
      expect(screen.queryByText("Первый на удаление.")).toBeNull();
    });
    expect(screen.getByText("Второй остаётся.")).toBeInTheDocument();
    const deleteCall = lastCall(server, deletePath, "DELETE");
    expect(deleteCall.headers.get(IDEMPOTENCY_HEADER)).toBeNull();
    expect(
      view.queryClient.getQueryData(dictationTextQueryKey(DRAFT_TEXT_ID_1)),
    ).toBeUndefined();
    expect(
      view.queryClient.getQueryData<{ items: Array<{ id: string }> }>(
        ["dictation-texts", ""],
      )?.items.map((item) => item.id),
    ).toEqual([DRAFT_TEXT_ID_2]);
  });

  it("ошибки удаления 503 и сеть показывают русский текст и дают повтор", async () => {
    const user = userEvent.setup();
    const server = new DraftsFakeServer();
    server.addText({ id: DRAFT_TEXT_ID_1, rawText: "Текст для удаления." });
    renderDraftsScreen({ server });
    const dialog = await openSheet("Текст для удаления.");
    const deletePath = `/api/dictation/texts/${DRAFT_TEXT_ID_1}`;
    server.deleteErrors.set(
      DRAFT_TEXT_ID_1,
      apiError(503, "tma_unavailable", "Мини-приложение недоступно."),
    );
    await user.click(within(dialog).getByRole("button", { name: "Удалить" }));
    await user.click(within(dialog).getByRole("button", { name: "Да" }));
    expect(
      await within(dialog).findByText("Мини-приложение недоступно."),
    ).toBeInTheDocument();
    // Подтверждение остаётся для повтора, элемент не потерян.
    expect(within(dialog).getByText("Удалить?")).toBeInTheDocument();
    expect(
      within(dialog).getByText("Текст для удаления."),
    ).toBeInTheDocument();

    server.deleteErrors.clear();
    server.deleteFailOnce = true;
    await user.click(within(dialog).getByRole("button", { name: "Да" }));
    expect(
      await within(dialog).findByText("Нет соединения с сервером. Проверьте сеть."),
    ).toBeInTheDocument();
    expect(within(dialog).getByText("Удалить?")).toBeInTheDocument();

    await user.click(within(dialog).getByRole("button", { name: "Да" }));
    expect(await screen.findByText("Текст удалён.")).toBeInTheDocument();
    expect(server.callsTo(deletePath, "DELETE")).toHaveLength(3);
    await waitFor(() => {
      expect(screen.queryByText("Текст для удаления.")).toBeNull();
    });
  });

  it("404 удаления показывает «Не найдено.» и обновляет список", async () => {
    const user = userEvent.setup();
    const server = new DraftsFakeServer();
    server.addText({ id: DRAFT_TEXT_ID_1, rawText: "Чужой для удаления." });
    server.deleteErrors.set(
      DRAFT_TEXT_ID_1,
      apiError(404, "not_found", NOT_FOUND_MESSAGE),
    );
    renderDraftsScreen({ server });
    const before = server.listCalls().length;
    const dialog = await openSheet("Чужой для удаления.");
    await user.click(within(dialog).getByRole("button", { name: "Удалить" }));
    await user.click(within(dialog).getByRole("button", { name: "Да" }));
    expect(
      await within(dialog).findByText(NOT_FOUND_MESSAGE),
    ).toBeInTheDocument();
    await waitFor(() => {
      expect(server.listCalls().length).toBeGreaterThan(before);
    });
    expect(dialog.textContent ?? "").not.toContain(DRAFT_TEXT_ID_1);
  });
});

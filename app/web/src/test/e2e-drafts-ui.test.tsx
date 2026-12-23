/**
 * e2e TMA (009/T-017, T-033, 013/T-005): «Листы» «Стола» на настоящем HTTP
 * API — серверный поиск `/api/search?q=`, переименование листа карандашом
 * (`PATCH /api/dictation/texts/:id`), оверлей листа с вариантами
 * «Отформатировал»/«Как сказал», ручная правка текста
 * (`PATCH /api/dictation/texts/:id/text`), прикрепление к главе и удаление с
 * подтверждением.
 */
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { PATHS } from "../paths";
import {
  createObservedClient,
  dictationTextDetail,
  expectCleanLogs,
  formatDictationTextViaApi,
  listDictationTexts,
  occurrences,
  seedBookWithChapter,
  uploadAudioViaApi,
} from "./e2e-helpers";
import {
  ALICE_FIRST_NAME,
  ALICE_TELEGRAM_ID,
  ALICE_USERNAME,
  openTma,
  useTmaFixture,
} from "./e2e-harness";

const BOOK_TITLE = "Книга листов";
const CHAPTER_TITLE = "Глава листов";
const INITIAL_TEXT = "Начальный текст главы.";
const RAW_FORMATTED = "Уникальное слово форматируемой записи.";
const FORMATTED_TEXT = "Отформатированная запись для главы.";
const RAW_UNFORMATTED = "Второе сырое слово другой записи.";
const EDITED_RAW = "Исправленный вручную текст листа.";
const DELETE_RAW = "Текст листа для удаления.";
const SEARCH_QUERY = "форматируемой";
const RENAMED_TITLE = "Мой черновик";

const fixture = useTmaFixture();

async function waitFormatReady(
  client: ReturnType<typeof fixture>["aliceClient"],
  textId: string,
): Promise<void> {
  await waitFor(async () => {
    const detail = await dictationTextDetail(client, textId);
    expect(detail.text.formatStatus).toBe("ready");
  });
}

function sheetCardByText(text: string): HTMLElement {
  const preview = screen.getByText(text, { selector: ".desk-sheets__text" });
  const card = preview.closest(".desk-sheets__item");
  if (card === null) {
    throw new Error(`e2e: не найдена карточка листа «${text}»`);
  }
  return card as HTMLElement;
}

async function openSheetCard(
  user: ReturnType<typeof userEvent.setup>,
  text: string,
): Promise<HTMLElement> {
  const card = sheetCardByText(text);
  await user.click(card.querySelector<HTMLElement>(".desk-sheets__open")!);
  return screen.findByRole("dialog");
}

describe("e2e TMA: «Листы» — поиск, название, правка, прикрепление и удаление", () => {
  it("ищет на сервере, правит текст, прикрепляет вариант и удаляет лист", async () => {
    const f = fixture();
    const user = userEvent.setup();
    const { chapterId } = await seedBookWithChapter(
      f.aliceClient,
      BOOK_TITLE,
      CHAPTER_TITLE,
    );
    const author = await f.app.repositories.authors.findByTelegramId(
      ALICE_TELEGRAM_ID,
    );
    if (author === null) {
      throw new Error("e2e: автор не создан");
    }
    await f.app.chapters.appendToChapter(author.id, chapterId, INITIAL_TEXT);

    f.script.transcripts.push(RAW_FORMATTED);
    const formatted = await uploadAudioViaApi(f.uploader);
    expect(await dictationTextDetail(f.aliceClient, formatted.text.id)).toMatchObject({
      text: { title: null, rawText: RAW_FORMATTED },
    });
    f.script.transcripts.push(RAW_UNFORMATTED);
    const unformatted = await uploadAudioViaApi(f.uploader);
    if (unformatted.text.id === undefined) {
      throw new Error("e2e: второй лист не создан");
    }
    f.script.transcripts.push(DELETE_RAW);
    const deletable = await uploadAudioViaApi(f.uploader);

    f.script.formats.set(RAW_FORMATTED, FORMATTED_TEXT);
    await formatDictationTextViaApi(f.aliceClient, formatted.text.id);
    await waitFormatReady(f.aliceClient, formatted.text.id);

    const { client, requests } = createObservedClient(f.server, f.aliceInitData);
    const view = openTma({
      fixture: f,
      client,
      initialEntries: [`${PATHS.search}?q=${encodeURIComponent(SEARCH_QUERY)}`],
    });
    const search = await screen.findByRole("dialog", { name: "Поиск" });
    expect(within(search).getByRole("searchbox")).toHaveValue(SEARCH_QUERY);
    await waitFor(() => {
      expect(
        requests.some(
          (entry) =>
            entry.method === "GET" &&
            entry.path ===
              `/api/search?q=${encodeURIComponent(SEARCH_QUERY)}` &&
            entry.status === 200,
        ),
      ).toBe(true);
    });
    expect(
      await within(search).findByRole("heading", { name: "Листы" }),
    ).toBeInTheDocument();
    expect(search.querySelectorAll(".desk-search__card").length).toBeGreaterThan(0);

    // Переходим к ленте «Листы»: три листа, названия по фолбэку.
    await view.router.navigate(PATHS.drafts);
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    await waitFor(() => {
      expect(document.querySelectorAll(".desk-sheets__item")).toHaveLength(3);
    });

    // Шторки действий больше нет: контекстное меню не переименовывает лист.
    const firstCard = sheetCardByText(RAW_FORMATTED);
    fireEvent.contextMenu(
      firstCard.querySelector<HTMLElement>(".desk-sheets__open")!,
      { button: 2 },
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(
      (await dictationTextDetail(f.aliceClient, formatted.text.id)).text.title,
    ).toBeNull();

    // Переименование листа карандашом в карточке: PATCH /api/dictation/texts/:id.
    await user.click(
      within(firstCard).getByRole("button", {
        name: "Переименовать лист «Без названия»",
      }),
    );
    const renameInput = await within(firstCard).findByRole("textbox", {
      name: "Название листа",
    });
    await user.type(renameInput, RENAMED_TITLE);
    fireEvent.keyDown(renameInput, { key: "Enter" });
    await waitFor(() => {
      expect(
        within(firstCard).getByText(RENAMED_TITLE, {
          selector: ".desk-sheets__title",
        }),
      ).toBeInTheDocument();
    });
    await waitFor(async () => {
      expect(
        (await dictationTextDetail(f.aliceClient, formatted.text.id)).text
          .title,
      ).toBe(RENAMED_TITLE);
    });
    expect(
      requests.some(
        (entry) =>
          entry.method === "PATCH" &&
          entry.path === `/api/dictation/texts/${formatted.text.id}` &&
          entry.status === 200,
      ),
    ).toBe(true);

    // Оверлей листа: название из карточки, сегмент вариантов и текст.
    await user.click(
      await within(firstCard).findByRole("button", {
        name: `Открыть лист «${RENAMED_TITLE}»`,
      }),
    );
    const firstSheet = await screen.findByRole("dialog", { name: RENAMED_TITLE });
    expect(
      await within(firstSheet).findByRole("tab", { name: "Отформатировал" }),
    ).toBeInTheDocument();
    await user.click(
      within(firstSheet).getByRole("tab", { name: "Отформатировал" }),
    );
    await waitFor(() => {
      expect(firstSheet.querySelector(".sheet-overlay__text")).toHaveTextContent(
        FORMATTED_TEXT,
      );
    });
    await user.click(
      within(firstSheet).getByRole("tab", { name: "Как сказал" }),
    );
    await waitFor(() => {
      expect(firstSheet.querySelector(".sheet-overlay__text")).toHaveTextContent(
        RAW_FORMATTED,
      );
    });
    await user.click(
      within(firstSheet).getByRole("tab", { name: "Отформатировал" }),
    );

    // Прикрепление отформатированного варианта к главе.
    await user.click(
      await within(firstSheet).findByRole("button", {
        name: "Прикрепить к книге или главе…",
      }),
    );
    const picker = await screen.findByRole("dialog", {
      name: "Куда прикрепить лист?",
    });
    await user.click(
      await within(picker).findByRole("button", {
        name: new RegExp(CHAPTER_TITLE, "u"),
      }),
    );
    const afterFormatted = `${INITIAL_TEXT}\n\n${FORMATTED_TEXT}`;
    await waitFor(async () => {
      expect(
        (await f.aliceClient.get<{ chapter: { text: string } }>(
          `/api/chapters/${chapterId}`,
        )).chapter.text,
      ).toBe(afterFormatted);
    });
    expect(
      requests.some(
        (entry) =>
          entry.method === "POST" &&
          entry.path === "/api/attachments" &&
          entry.status === 200,
      ),
    ).toBe(true);
    await waitFor(() => {
      expect(document.querySelectorAll(".desk-sheets__item")).toHaveLength(2);
    });

    // Ручная правка второго листа и прикрепление «Как сказал».
    const secondSheet = await openSheetCard(user, RAW_UNFORMATTED);
    await waitFor(() => {
      expect(secondSheet.querySelector(".sheet-overlay__text")).toHaveTextContent(
        RAW_UNFORMATTED,
      );
    });
    await user.click(
      await within(secondSheet).findByRole("button", { name: "Править текст" }),
    );
    const manual = await screen.findByRole("dialog", { name: "Правка листа" });
    const manualInput = within(manual).getByLabelText("Текст листа");
    expect(manualInput).toHaveValue(RAW_UNFORMATTED);
    await user.clear(manualInput);
    await user.type(manualInput, EDITED_RAW);
    await user.click(within(manual).getByRole("button", { name: "Сохранить" }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "Правка листа" })).toBeNull();
    });
    expect(
      await screen.findByText("Сохранено"),
    ).toBeInTheDocument();
    expect(
      requests.some(
        (entry) =>
          entry.method === "PATCH" &&
          entry.path === `/api/dictation/texts/${unformatted.text.id}/text` &&
          entry.status === 200,
      ),
    ).toBe(true);
    const returnedSheet = await screen.findByRole("dialog", { name: "Без названия" });
    await waitFor(() => {
      expect(returnedSheet.querySelector(".sheet-overlay__text")).toHaveTextContent(
        EDITED_RAW,
      );
    });
    await user.click(
      await within(returnedSheet).findByRole("button", {
        name: "Прикрепить к книге или главе…",
      }),
    );
    const secondPicker = await screen.findByRole("dialog", {
      name: "Куда прикрепить лист?",
    });
    await user.click(
      await within(secondPicker).findByRole("button", {
        name: new RegExp(CHAPTER_TITLE, "u"),
      }),
    );
    const afterRaw = `${afterFormatted}\n\n${EDITED_RAW}`;
    await waitFor(async () => {
      expect(
        (await f.aliceClient.get<{ chapter: { text: string } }>(
          `/api/chapters/${chapterId}`,
        )).chapter.text,
      ).toBe(afterRaw);
    });
    expect(
      occurrences(
        (await f.aliceClient.get<{ chapter: { text: string } }>(
          `/api/chapters/${chapterId}`,
        )).chapter.text,
        EDITED_RAW,
      ),
    ).toBe(1);
    expect(
      occurrences(
        (await f.aliceClient.get<{ chapter: { text: string } }>(
          `/api/chapters/${chapterId}`,
        )).chapter.text,
        FORMATTED_TEXT,
      ),
    ).toBe(1);

    // Удаление третьего листа с подтверждением «Удалить лист «…»?».
    const thirdSheet = await openSheetCard(user, DELETE_RAW);
    await waitFor(() => {
      expect(thirdSheet.querySelector(".sheet-overlay__text")).toHaveTextContent(
        DELETE_RAW,
      );
    });
    await user.click(
      await within(thirdSheet).findByRole("button", { name: "Удалить" }),
    );
    const confirm = await screen.findByRole("group", {
      name: "Удалить лист «Без названия»?",
    });
    await user.click(within(confirm).getByRole("button", { name: "Удалить" }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(
      requests.some(
        (entry) =>
          entry.method === "DELETE" &&
          entry.path === `/api/dictation/texts/${deletable.text.id}` &&
          entry.status === 204,
      ),
    ).toBe(true);
    expect((await listDictationTexts(f.aliceClient)).items).toEqual([]);
    expect(
      await screen.findByText("Листов нет — нажмите микрофон."),
    ).toBeInTheDocument();

    expectCleanLogs(
      f,
      [
        BOOK_TITLE,
        CHAPTER_TITLE,
        INITIAL_TEXT,
        RAW_FORMATTED,
        RAW_UNFORMATTED,
        EDITED_RAW,
        DELETE_RAW,
        FORMATTED_TEXT,
        RENAMED_TITLE,
        SEARCH_QUERY,
        ALICE_FIRST_NAME,
        ALICE_USERNAME,
        String(ALICE_TELEGRAM_ID),
      ],
      [f.aliceInitData],
    );
  });
});

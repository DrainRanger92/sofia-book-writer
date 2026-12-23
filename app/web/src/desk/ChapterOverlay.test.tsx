/**
 * Контракт оверлея главы «Стола» (T-024): верх «‹»/название/«поделиться»,
 * подзаголовок `<N слов> · <книга>`, абзацы как `<p>` с тапом/Enter/Space,
 * пустое состояние, действия «Править текст»/«ИИ-правка», состояния
 * загрузки/404/ошибки с повтором, открытие будущих оверлеев T-025/T-026 с
 * текущей книгой/главой, фокус/Escape/фон/BackButton, длинный текст и узкий
 * экран, отсутствие innerHTML и лишних элементов.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { useState, type ReactNode } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiClient } from "../api/client";
import { ApiClientProvider } from "../api/context";
import { createAppQueryClient } from "../api/query";
import { TelegramProvider } from "../telegram/context";
import {
  apiError,
  deferred,
  fakeTelegramWithBack,
  TEST_INIT_DATA,
  type ControllableTelegram,
} from "../test/fakes";
import {
  CHAPTER_BOOK_ID,
  CHAPTER_BOOK_TITLE,
  CHAPTER_ID,
  CHAPTER_TEXT,
  CHAPTER_TITLE,
  ChapterFakeServer,
} from "../test/chapter-fakes";
import { DeskOverlayStack, useDeskOverlays } from "./DeskOverlayStack";
import {
  AI_EDIT_OVERLAY_TITLE,
  CHAPTER_OVERLAY_AI_EDIT,
  CHAPTER_OVERLAY_EDIT_TEXT,
  CHAPTER_OVERLAY_EMPTY,
  CHAPTER_OVERLAY_LOADING,
  CHAPTER_OVERLAY_NOT_FOUND,
  CHAPTER_OVERLAY_NOT_FOUND_MESSAGE,
  CHAPTER_OVERLAY_SHARE_ARIA,
  ChapterOverlay,
  EXPORT_OVERLAY_TITLE,
  chapterOverlayId,
  parseAiEditOverlayId,
  parseChapterOverlayId,
  parseExportOverlayId,
} from "./ChapterOverlay";
import { parseManualChapterOverlayId } from "./ManualChapterEdit";

const SOURCE = readFileSync(
  join(import.meta.dirname, "ChapterOverlay.tsx"),
  "utf8",
);
const CSS = readFileSync(
  join(import.meta.dirname, "../styles/components.css"),
  "utf8",
);

function cssRule(selector: string): string {
  const stripped = CSS.replace(/\/\*[\s\S]*?\*\//gu, "");
  for (const match of stripped.matchAll(/([^{}]+)\{([^{}]*)\}/gu)) {
    const selectors = (match[1] ?? "").split(",").map((part) => part.trim());
    if (selectors.includes(selector)) {
      return match[2] ?? "";
    }
  }
  throw new Error(`Нет правила ${selector}`);
}

const PARAGRAPHS = CHAPTER_TEXT.split("\n\n");
const SUBTITLE = "10 слов · Тихая книга";

interface HarnessProps {
  readonly server: ChapterFakeServer;
  readonly openTitle?: string;
  readonly fetchImpl?: typeof fetch | undefined;
  readonly queryClient?: ReturnType<typeof createAppQueryClient>;
  readonly telegram?: ControllableTelegram;
}

function ChapterTriggers({
  chapterId,
  title,
}: {
  readonly chapterId: string;
  readonly title: string;
}): ReactNode {
  const overlays = useDeskOverlays();
  return (
    <main>
      <button
        type="button"
        onClick={(event) => {
          overlays.open(chapterOverlayId(chapterId), {
            title,
            closeKind: "back",
            returnFocus: event.currentTarget,
          });
        }}
      >
        Открыть главу
      </button>
      <output data-testid="stack-state">
        {overlays.stack.map((entry) => entry.id).join(",")}
      </output>
    </main>
  );
}

function Harness({
  server,
  openTitle = CHAPTER_TITLE,
  fetchImpl,
  queryClient,
  telegram: telegramProp,
}: HarnessProps): ReactNode {
  const [qc] = useState(() => queryClient ?? createAppQueryClient());
  const [client] = useState(
    () =>
      new ApiClient({
        getInitData: () => TEST_INIT_DATA,
        fetchImpl: fetchImpl ?? (server.fetch as typeof fetch),
      }),
  );
  const [telegram] = useState(
    () => telegramProp ?? fakeTelegramWithBack(TEST_INIT_DATA),
  );
  return (
    <TelegramProvider context={telegram}>
      <ApiClientProvider client={client}>
        <QueryClientProvider client={qc}>
          <DeskOverlayStack
            renderOverlay={(entry) => {
              const chapterId = parseChapterOverlayId(entry.id);
              if (chapterId !== null) {
                return (
                  <ChapterOverlay
                    chapterId={chapterId}
                    overlayId={entry.id}
                  />
                );
              }
              if (entry.id.startsWith("manual-chapter:")) {
                const parsed = parseManualChapterOverlayId(entry.id);
                return (
                  <div
                    data-testid="manual-marker"
                    data-chapter-id={parsed?.chapterId ?? ""}
                    data-paragraph={
                      parsed?.paragraphIndex === undefined
                        ? "all"
                        : String(parsed.paragraphIndex)
                    }
                  />
                );
              }
              if (entry.id.startsWith("ai-edit:")) {
                return (
                  <div
                    data-testid="ai-marker"
                    data-chapter-id={parseAiEditOverlayId(entry.id) ?? ""}
                  />
                );
              }
              if (entry.id.startsWith("export:")) {
                const target = parseExportOverlayId(entry.id);
                return (
                  <div
                    data-testid="export-marker"
                    data-book-id={target?.bookId ?? ""}
                    data-chapter-id={target?.chapterId ?? ""}
                  />
                );
              }
              return null;
            }}
          >
            <ChapterTriggers chapterId={CHAPTER_ID} title={openTitle} />
          </DeskOverlayStack>
        </QueryClientProvider>
      </ApiClientProvider>
    </TelegramProvider>
  );
}

function renderChapter(options: Partial<HarnessProps> = {}) {
  const server = options.server ?? new ChapterFakeServer();
  const telegram = options.telegram ?? fakeTelegramWithBack(TEST_INIT_DATA);
  const result = render(
    <Harness
      {...options}
      server={server}
      telegram={telegram}
      openTitle={options.openTitle ?? CHAPTER_TITLE}
    />,
  );
  return { ...result, server, telegram };
}

async function openChapter(title = CHAPTER_TITLE): Promise<HTMLElement> {
  fireEvent.click(screen.getByRole("button", { name: "Открыть главу" }));
  return screen.findByRole("dialog", { name: title });
}

async function openLoadedChapter(title = CHAPTER_TITLE): Promise<HTMLElement> {
  const dialog = await openChapter(title);
  await within(dialog).findByRole("button", {
    name: CHAPTER_OVERLAY_EDIT_TEXT,
  });
  return dialog;
}

beforeEach(() => {
  vi.spyOn(window.history, "back").mockImplementation(() => undefined);
  window.history.replaceState(null, "", "/desk");
});

afterEach(() => {
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/desk");
});

describe("ChapterOverlay: состав, тексты и абзацы", () => {
  it("показывает «‹»/название/«поделиться», подзаголовок, абзацы и действия без лишних элементов", async () => {
    const { server } = renderChapter();
    const dialog = await openLoadedChapter();

    const header = dialog.querySelector<HTMLElement>(".desk-overlay__header")!;
    expect(within(header).getByRole("button", { name: "Назад" })).toBeInTheDocument();
    expect(
      within(header).getByRole("heading", { name: CHAPTER_TITLE }),
    ).toBeInTheDocument();
    const share = within(header).getByRole("button", {
      name: CHAPTER_OVERLAY_SHARE_ARIA,
    });
    expect(share).toBeEnabled();
    expect(share).toHaveClass("chapter-overlay__share");
    expect(share.querySelector('[data-icon="share"]')).not.toBeNull();
    // В шапку открытой главы карандаш переименования не добавляется (T-004).
    expect(
      within(header).queryByRole("button", { name: /Переименовать/u }),
    ).toBeNull();
    expect(header.querySelector('[aria-label^="Переименовать"]')).toBeNull();
    expect(header.querySelector('[data-icon="edit"]')).toBeNull();

    expect(within(dialog).getByText(SUBTITLE)).toHaveClass(
      "chapter-overlay__sub",
    );
    const paragraphs = dialog.querySelectorAll<HTMLElement>(
      ".chapter-overlay__paragraph",
    );
    expect(paragraphs).toHaveLength(2);
    for (const [index, expected] of PARAGRAPHS.entries()) {
      const paragraph = within(dialog).getByRole("button", { name: expected });
      expect(paragraph.tagName).toBe("P");
      expect(paragraph).toHaveAttribute("role", "button");
      expect(paragraph).toHaveAttribute("tabindex", "0");
      expect(paragraph).toHaveAttribute("data-paragraph-index", String(index));
      expect(paragraph).toHaveClass("chapter-overlay__paragraph");
      expect(paragraph.textContent).toBe(expected);
    }

    const edit = within(dialog).getByRole("button", {
      name: CHAPTER_OVERLAY_EDIT_TEXT,
    });
    const ai = within(dialog).getByRole("button", {
      name: CHAPTER_OVERLAY_AI_EDIT,
    });
    expect(edit).toHaveClass("desk-button", "desk-button--sheet");
    expect(edit).not.toHaveClass("desk-button--ghost");
    expect(ai).toHaveClass("desk-button", "desk-button--ghost");
    expect(within(dialog).queryByRole("textbox")).toBeNull();
    expect(within(dialog).queryByText("Правка текста")).toBeNull();
    expect(within(dialog).queryByText("Удалить")).toBeNull();
    expect(within(dialog).queryByRole("tab")).toBeNull();
    expect(within(dialog).queryByText("Применить")).toBeNull();
    expect(within(dialog).queryByText("Отменить")).toBeNull();
    expect(dialog.querySelector("[style]")).toBeNull();
    expect(document.documentElement.outerHTML).not.toContain(TEST_INIT_DATA);
    expect(server.callsTo(`/api/chapters/${CHAPTER_ID}`, "GET")).toHaveLength(1);
    expect(SOURCE).not.toMatch(/innerHTML|dangerouslySetInnerHTML|outerHTML/u);
  });

  it("тап/Enter/Space по абзацу открывает «Правка абзаца», «Править текст» — «Правка текста»", async () => {
    renderChapter();
    const dialog = await openLoadedChapter();
    const second = within(dialog).getByRole("button", { name: PARAGRAPHS[1]! });

    fireEvent.click(second);
    expect(
      await screen.findByRole("dialog", { name: "Правка абзаца" }),
    ).toBeInTheDocument();
    expect(screen.getByTestId("manual-marker")).toHaveAttribute(
      "data-paragraph",
      "1",
    );
    expect(screen.getByTestId("manual-marker")).toHaveAttribute(
      "data-chapter-id",
      CHAPTER_ID,
    );
    expect(screen.getByTestId("stack-state")).toHaveTextContent(
      `chapter:${CHAPTER_ID},manual-chapter:${CHAPTER_ID}:1`,
    );
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByText("Правка абзаца")).toBeNull();
    const reloaded = await screen.findByRole("dialog", { name: CHAPTER_TITLE });
    const first = await within(reloaded).findByRole("button", {
      name: PARAGRAPHS[0]!,
    });
    first.focus();
    fireEvent.keyDown(first, { key: "Enter" });
    expect(
      await screen.findByRole("dialog", { name: "Правка абзаца" }),
    ).toBeInTheDocument();
    expect(screen.getByTestId("manual-marker")).toHaveAttribute(
      "data-paragraph",
      "0",
    );
    fireEvent.keyDown(document, { key: "Escape" });

    const reloadedAgain = await screen.findByRole("dialog", {
      name: CHAPTER_TITLE,
    });
    const firstAgain = await within(reloadedAgain).findByRole("button", {
      name: PARAGRAPHS[0]!,
    });
    firstAgain.focus();
    fireEvent.keyDown(firstAgain, { key: " " });
    expect(
      await screen.findByRole("dialog", { name: "Правка абзаца" }),
    ).toBeInTheDocument();
    expect(screen.getByTestId("manual-marker")).toHaveAttribute(
      "data-paragraph",
      "0",
    );
    fireEvent.keyDown(document, { key: "Escape" });

    const reloadedForAll = await screen.findByRole("dialog", {
      name: CHAPTER_TITLE,
    });
    fireEvent.click(
      within(reloadedForAll).getByRole("button", {
        name: CHAPTER_OVERLAY_EDIT_TEXT,
      }),
    );
    expect(
      await screen.findByRole("dialog", { name: "Правка текста" }),
    ).toBeInTheDocument();
    expect(screen.getByTestId("manual-marker")).toHaveAttribute(
      "data-paragraph",
      "all",
    );
    expect(screen.getByTestId("stack-state")).toHaveTextContent(
      `chapter:${CHAPTER_ID},manual-chapter:${CHAPTER_ID}`,
    );
  });

  it("пустая глава показывает дословное пустое состояние и действия", async () => {
    const server = new ChapterFakeServer({ chapterText: "" });
    renderChapter({ server });
    const dialog = await openLoadedChapter();
    expect(within(dialog).getByText("0 слов · Тихая книга")).toHaveClass(
      "chapter-overlay__sub",
    );
    expect(within(dialog).getByText(CHAPTER_OVERLAY_EMPTY)).toHaveClass(
      "chapter-overlay__empty",
    );
    expect(dialog.querySelectorAll(".chapter-overlay__paragraph")).toHaveLength(
      0,
    );
    expect(
      within(dialog).getByRole("button", { name: CHAPTER_OVERLAY_EDIT_TEXT }),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByRole("button", { name: CHAPTER_OVERLAY_AI_EDIT }),
    ).toBeInTheDocument();
  });

  it("абзацы без двойных переводов и с сохранёнными переносами внутри абзаца", async () => {
    const server = new ChapterFakeServer({
      chapterText: "Первая строка абзаца.\nВторая строка.\n\n\n  Второй абзац.  ",
    });
    renderChapter({ server });
    const dialog = await openLoadedChapter();
    const paragraphs = dialog.querySelectorAll<HTMLElement>(
      ".chapter-overlay__paragraph",
    );
    expect(paragraphs).toHaveLength(2);
    expect(paragraphs[0]?.textContent).toBe(
      "Первая строка абзаца.\nВторая строка.",
    );
    expect(paragraphs[1]?.textContent).toBe("Второй абзац.");
  });
});

describe("ChapterOverlay: будущие оверлеи, состояния и фокус", () => {
  it("«ИИ-правка» открывает будущий оверлей T-025, «поделиться» — шторку T-026 с книгой и главой", async () => {
    renderChapter();
    let dialog = await openLoadedChapter();
    fireEvent.click(
      within(dialog).getByRole("button", { name: CHAPTER_OVERLAY_AI_EDIT }),
    );
    expect(
      await screen.findByRole("dialog", { name: AI_EDIT_OVERLAY_TITLE }),
    ).toBeInTheDocument();
    expect(screen.getByTestId("ai-marker")).toHaveAttribute(
      "data-chapter-id",
      CHAPTER_ID,
    );
    expect(screen.getByTestId("stack-state")).toHaveTextContent(
      `chapter:${CHAPTER_ID},ai-edit:${CHAPTER_ID}`,
    );
    fireEvent.keyDown(document, { key: "Escape" });

    dialog = await screen.findByRole("dialog", { name: CHAPTER_TITLE });
    await within(dialog).findByText(SUBTITLE);
    const share = within(dialog).getByRole("button", {
      name: CHAPTER_OVERLAY_SHARE_ARIA,
    });
    fireEvent.click(share);
    expect(
      await screen.findByRole("dialog", { name: EXPORT_OVERLAY_TITLE }),
    ).toBeInTheDocument();
    const exportMarker = screen.getByTestId("export-marker");
    expect(exportMarker).toHaveAttribute("data-book-id", CHAPTER_BOOK_ID);
    expect(exportMarker).toHaveAttribute("data-chapter-id", CHAPTER_ID);
    expect(screen.getByTestId("stack-state")).toHaveTextContent(
      `chapter:${CHAPTER_ID},export:book:${CHAPTER_BOOK_ID}:chapter:${CHAPTER_ID}`,
    );
    expect(CHAPTER_BOOK_TITLE).toBe("Тихая книга");
  });

  it("показывает Loading, 404 и ошибку загрузки с повтором; «поделиться» недоступна без данных", async () => {
    const gate = deferred<void>();
    const server = new ChapterFakeServer();
    const first = renderChapter({
      server,
      fetchImpl: async (input, init) => {
        await gate.promise;
        return server.fetch(input, init);
      },
    });
    const loadingDialog = await openChapter();
    expect(within(loadingDialog).getByRole("status")).toHaveTextContent(
      CHAPTER_OVERLAY_LOADING,
    );
    const disabledShare = within(loadingDialog).getByRole("button", {
      name: CHAPTER_OVERLAY_SHARE_ARIA,
    });
    expect(disabledShare).toBeDisabled();
    fireEvent.click(disabledShare);
    expect(screen.getByTestId("stack-state")).toHaveTextContent(
      `chapter:${CHAPTER_ID}`,
    );
    await act(async () => {
      gate.resolve();
    });
    expect(await within(loadingDialog).findByText(SUBTITLE)).toBeInTheDocument();
    first.unmount();

    const queryClient = createAppQueryClient();
    server.getError = apiError(503, "tma_unavailable", "Сервис временно недоступен.");
    const second = renderChapter({ server, queryClient });
    const errorDialog = await openChapter();
    const alert = await within(errorDialog).findByRole("alert");
    expect(alert).toHaveTextContent("Сервис временно недоступен.");
    expect(
      within(errorDialog).getByRole("button", {
        name: CHAPTER_OVERLAY_SHARE_ARIA,
      }),
    ).toBeDisabled();
    server.getError = null;
    fireEvent.click(within(alert).getByRole("button", { name: "Повторить" }));
    expect(await within(errorDialog).findByText(SUBTITLE)).toBeInTheDocument();
    expect(
      within(errorDialog).getByRole("heading", { name: CHAPTER_TITLE }),
    ).toBeInTheDocument();
    expect(
      within(errorDialog).getByRole("button", {
        name: CHAPTER_OVERLAY_SHARE_ARIA,
      }),
    ).toBeEnabled();
    fireEvent.keyDown(document, { key: "Escape" });
    second.unmount();

    const queryClient404 = createAppQueryClient();
    server.getError = apiError(404, "not_found", "Не найдено.");
    renderChapter({ server, queryClient: queryClient404 });
    const notFoundDialog = await openChapter();
    expect(
      await within(notFoundDialog).findByText(CHAPTER_OVERLAY_NOT_FOUND),
    ).toBeInTheDocument();
    expect(
      within(notFoundDialog).getByText(CHAPTER_OVERLAY_NOT_FOUND_MESSAGE),
    ).toBeInTheDocument();
    expect(
      within(notFoundDialog).queryByRole("button", { name: "Повторить" }),
    ).toBeNull();
    expect(
      within(notFoundDialog).getByRole("button", {
        name: CHAPTER_OVERLAY_SHARE_ARIA,
      }),
    ).toBeDisabled();
  });

  it("закрывается «‹», Escape, фоном и BackButton, возвращая фокус на триггер", async () => {
    const { telegram } = renderChapter();
    const trigger = screen.getByRole("button", { name: "Открыть главу" });
    trigger.focus();

    let dialog = await openLoadedChapter();
    fireEvent.click(within(dialog).getByRole("button", { name: "Назад" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(trigger).toHaveFocus();

    trigger.focus();
    dialog = await openLoadedChapter();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(trigger).toHaveFocus();

    trigger.focus();
    dialog = await openLoadedChapter();
    fireEvent.click(
      dialog.parentElement!.querySelector(".desk-overlay__backdrop")!,
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(trigger).toHaveFocus();

    trigger.focus();
    await openLoadedChapter();
    expect(telegram.isBackVisible()).toBe(true);
    act(() => {
      telegram.pressBack();
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(trigger).toHaveFocus();
    expect(telegram.isBackVisible()).toBe(false);
  });

  it("удерживает фокус в диалоге и закрывает вложенный оверлей только по верхнему слою", async () => {
    renderChapter();
    const dialog = await openLoadedChapter();
    const share = within(dialog).getByRole("button", {
      name: CHAPTER_OVERLAY_SHARE_ARIA,
    });
    share.focus();
    fireEvent.click(share);
    expect(
      await screen.findByRole("dialog", { name: EXPORT_OVERLAY_TITLE }),
    ).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Tab" });
    expect(document.activeElement).not.toBe(document.body);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(
      await screen.findByRole("dialog", { name: CHAPTER_TITLE }),
    ).toBeInTheDocument();
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
  });

  it("показывает длинный текст целиком, не создаёт горизонтальных стилей и держит CSS-контракт", async () => {
    const longTitle = `Очень длинное название главы ${"слово ".repeat(30)}`.trim();
    const longText = `Длинный абзац ${"текст ".repeat(400)}`.trim();
    const server = new ChapterFakeServer({
      chapterTitle: longTitle,
      chapterText: longText,
      bookTitle: `Длинное название книги ${"книга ".repeat(30)}`.trim(),
    });
    const { container } = renderChapter({ server, openTitle: longTitle });
    const dialog = await openChapter(longTitle);
    expect(await within(dialog).findByText(longText)).toHaveClass(
      "chapter-overlay__paragraph",
    );
    expect(container.querySelector("[style]")).toBeNull();
    expect(dialog.querySelector("[style]")).toBeNull();

    const body = cssRule(".chapter-overlay__body");
    expect(body).toMatch(/overflow-y:\s*auto/u);
    expect(body).toMatch(/min-height:\s*0/u);
    expect(body).toMatch(/min-width:\s*0/u);
    const paragraph = cssRule(".chapter-overlay__paragraph");
    expect(paragraph).toMatch(/font-family:\s*var\(--font-prose\)/u);
    expect(paragraph).toMatch(/font-size:\s*var\(--font-size-prose\)/u);
    expect(paragraph).toMatch(/white-space:\s*pre-wrap/u);
    expect(paragraph).toMatch(/overflow-wrap:\s*anywhere/u);
    expect(paragraph).not.toMatch(/-webkit-line-clamp|overflow:\s*hidden/u);
    expect(cssRule(".chapter-overlay")).toMatch(/min-width:\s*0/u);
    expect(cssRule(".chapter-overlay__sub")).toMatch(
      /overflow-wrap:\s*anywhere/u,
    );
    expect(cssRule(".chapter-overlay__empty")).toMatch(
      /overflow-wrap:\s*anywhere/u,
    );
    expect(cssRule(".chapter-overlay__actions")).toMatch(
      /grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/u,
    );
    expect(cssRule(".chapter-overlay__actions > .desk-button")).toMatch(
      /min-width:\s*0/u,
    );
    expect(cssRule(".chapter-overlay__share:disabled")).toMatch(
      /opacity:\s*0\.6/u,
    );
  });
});

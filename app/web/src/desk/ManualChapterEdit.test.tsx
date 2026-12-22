/**
 * Контракт ручной правки главы/абзаца «Стола» (T-024): состав и дословные
 * тексты, правка всего текста и абзаца, удаление пустого абзаца, допустимый
 * пустой текст, несохранённый выход и панель подтверждения, успех/тост и
 * возврат в главу, PATCH с scope/expectedText/expectedUpdatedAt и
 * Idempotency-Key, инвалидация chapter/structure/session/search, 409
 * chapter_changed с повтором по актуальной версии и копированием, сеть/ошибка
 * и сохранение ввода, Ctrl/Cmd+Z, длинный текст и узкий экран, отсутствие
 * innerHTML и вызовов ИИ.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { useRef, useState, type ReactNode } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  ChapterStructure,
  ChapterTextResponse,
} from "@contracts";
import { ApiClient, IDEMPOTENCY_HEADER } from "../api/client";
import { ApiClientProvider } from "../api/context";
import { createAppQueryClient, queryKeys } from "../api/query";
import { ToastHost, type ToastMessage } from "../components/ToastHost";
import { wordsLabel } from "../lib/words";
import { TelegramProvider } from "../telegram/context";
import {
  apiError,
  deferred,
  fakeTelegramWithBack,
  TEST_INIT_DATA,
} from "../test/fakes";
import {
  CHAPTER_BOOK_ID,
  CHAPTER_BOOK_TITLE,
  CHAPTER_ID,
  CHAPTER_TEXT,
  CHAPTER_TITLE,
  CHAPTER_UPDATED_AT,
  ChapterFakeServer,
  countChapterWords,
  splitChapterParagraphs,
} from "../test/chapter-fakes";
import {
  CHAPTER_OVERLAY_EDIT_TEXT,
  chapterOverlayId,
  ChapterOverlay,
  parseChapterOverlayId,
} from "./ChapterOverlay";
import { DeskOverlayStack, useDeskOverlays } from "./DeskOverlayStack";
import {
  MANUAL_CHAPTER_CONFIRM_EXIT_DISCARD,
  MANUAL_CHAPTER_CONFIRM_EXIT_MESSAGE,
  MANUAL_CHAPTER_CONFIRM_EXIT_SAVE,
  MANUAL_CHAPTER_CONFLICT_HINT,
  MANUAL_CHAPTER_CONFLICT_MESSAGE,
  MANUAL_CHAPTER_COPY_DONE_MESSAGE,
  MANUAL_CHAPTER_COPY_FAILED_MESSAGE,
  MANUAL_CHAPTER_COPY_LABEL,
  MANUAL_CHAPTER_LOADING,
  MANUAL_CHAPTER_LOAD_ERROR,
  MANUAL_CHAPTER_NOT_FOUND,
  MANUAL_CHAPTER_NOT_FOUND_MESSAGE,
  MANUAL_CHAPTER_PARAGRAPH_TITLE,
  MANUAL_CHAPTER_PLACEHOLDER,
  MANUAL_CHAPTER_REFRESH_FAILED_MESSAGE,
  MANUAL_CHAPTER_RETRY_LABEL,
  MANUAL_CHAPTER_SAVED_TOAST,
  MANUAL_CHAPTER_TITLE,
  ManualChapterEdit,
  manualChapterOverlayId,
  parseManualChapterOverlayId,
  type ChapterClipboard,
} from "./ManualChapterEdit";

const SOURCE = readFileSync(
  join(import.meta.dirname, "ManualChapterEdit.tsx"),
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
const CHAPTER_SUBTITLE = "10 слов · Тихая книга";
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

interface HarnessProps {
  readonly server: ChapterFakeServer;
  readonly queryClient?: ReturnType<typeof createAppQueryClient>;
  readonly clipboard?: ChapterClipboard | null | undefined;
  readonly fetchImpl?: typeof fetch | undefined;
  readonly openTitle?: string;
}

function ManualTriggers({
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
      <button
        type="button"
        onClick={(event) => {
          overlays.open(manualChapterOverlayId(chapterId), {
            title: MANUAL_CHAPTER_TITLE,
            closeKind: "back",
            returnFocus: event.currentTarget,
          });
        }}
      >
        Открыть правку
      </button>
      <button
        type="button"
        onClick={(event) => {
          overlays.open(manualChapterOverlayId(chapterId, 0), {
            title: MANUAL_CHAPTER_PARAGRAPH_TITLE,
            closeKind: "back",
            returnFocus: event.currentTarget,
          });
        }}
      >
        Открыть правку абзаца
      </button>
      <output data-testid="stack-state">
        {overlays.stack.map((entry) => entry.id).join(",")}
      </output>
    </main>
  );
}

function ManualHarness({
  server,
  queryClient,
  clipboard,
  fetchImpl,
  openTitle = CHAPTER_TITLE,
}: HarnessProps): ReactNode {
  const [qc] = useState(() => queryClient ?? createAppQueryClient());
  const [client] = useState(
    () =>
      new ApiClient({
        getInitData: () => TEST_INIT_DATA,
        fetchImpl: fetchImpl ?? (server.fetch as typeof fetch),
      }),
  );
  const [telegram] = useState(() => fakeTelegramWithBack(TEST_INIT_DATA));
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const toastSeqRef = useRef(0);
  const showToast = (text: string): void => {
    toastSeqRef.current += 1;
    setToast({
      id: `manual-chapter-toast-${String(toastSeqRef.current)}`,
      text,
    });
  };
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
                    onToast={showToast}
                  />
                );
              }
              if (entry.id.startsWith("manual-chapter:")) {
                const parsed = parseManualChapterOverlayId(entry.id);
                if (parsed === null) {
                  return null;
                }
                return (
                  <ManualChapterEdit
                    chapterId={parsed.chapterId}
                    overlayId={entry.id}
                    paragraphIndex={parsed.paragraphIndex}
                    onToast={showToast}
                    clipboard={clipboard}
                  />
                );
              }
              return null;
            }}
          >
            <ManualTriggers chapterId={CHAPTER_ID} title={openTitle} />
          </DeskOverlayStack>
          <ToastHost
            toast={toast}
            onDismiss={(id) => {
              setToast((current) => (current?.id === id ? null : current));
            }}
          />
        </QueryClientProvider>
      </ApiClientProvider>
    </TelegramProvider>
  );
}

function renderManual(options: Partial<HarnessProps> = {}) {
  const server = options.server ?? new ChapterFakeServer();
  const result = render(
    <ManualHarness
      {...options}
      server={server}
      openTitle={options.openTitle ?? CHAPTER_TITLE}
    />,
  );
  return { ...result, server };
}

function textareaOf(dialog: HTMLElement): HTMLTextAreaElement {
  return within(dialog).getByPlaceholderText(
    MANUAL_CHAPTER_PLACEHOLDER,
  ) as HTMLTextAreaElement;
}

async function openManualFromChapter(): Promise<HTMLElement> {
  let chapter = screen.queryByRole("dialog", { name: CHAPTER_TITLE });
  if (chapter === null) {
    fireEvent.click(screen.getByRole("button", { name: "Открыть главу" }));
    chapter = await screen.findByRole("dialog", { name: CHAPTER_TITLE });
  }
  const edit = await within(chapter).findByRole("button", {
    name: CHAPTER_OVERLAY_EDIT_TEXT,
  });
  fireEvent.click(edit);
  const manual = await screen.findByRole("dialog", {
    name: MANUAL_CHAPTER_TITLE,
  });
  await within(manual).findByPlaceholderText(MANUAL_CHAPTER_PLACEHOLDER);
  return manual;
}

async function openParagraphFromChapter(
  paragraph: string,
): Promise<HTMLElement> {
  fireEvent.click(screen.getByRole("button", { name: "Открыть главу" }));
  const chapter = await screen.findByRole("dialog", { name: CHAPTER_TITLE });
  const target = await within(chapter).findByRole("button", {
    name: paragraph,
  });
  fireEvent.click(target);
  const manual = await screen.findByRole("dialog", {
    name: MANUAL_CHAPTER_PARAGRAPH_TITLE,
  });
  await within(manual).findByPlaceholderText(MANUAL_CHAPTER_PLACEHOLDER);
  return manual;
}

beforeEach(() => {
  vi.spyOn(window.history, "back").mockImplementation(() => undefined);
  window.history.replaceState(null, "", "/desk");
});

afterEach(() => {
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/desk");
});

describe("ManualChapterEdit: состав, тексты и правка абзаца", () => {
  it("открывает «Правка текста» с подзаголовком, placeholder, фокусом и кнопками «Отмена»/«Сохранить»", async () => {
    const { server } = renderManual();
    const manual = await openManualFromChapter();
    expect(screen.getByTestId("stack-state")).toHaveTextContent(
      `chapter:${CHAPTER_ID},manual-chapter:${CHAPTER_ID}`,
    );
    expect(
      within(manual).getByText(`${CHAPTER_TITLE} · 10 слов`),
    ).toHaveClass("manual-chapter__sub");
    const input = textareaOf(manual);
    expect(input).toHaveValue(CHAPTER_TEXT);
    expect(input).toHaveFocus();
    expect(input).toHaveClass("desk-field__control", "manual-chapter__input");
    expect(within(manual).getByRole("button", { name: "Отмена" })).toHaveClass(
      "desk-button--ghost",
    );
    expect(within(manual).getByRole("button", { name: "Сохранить" })).toHaveClass(
      "desk-button",
      "desk-button--sheet",
    );
    expect(within(manual).getByRole("button", { name: "Назад" })).toBeInTheDocument();
    expect(within(manual).queryByText("ИИ-правка")).toBeNull();
    expect(within(manual).queryByText("Применить")).toBeNull();
    expect(within(manual).queryByText("Удалить")).toBeNull();
    expect(input).not.toHaveAttribute("style");
    expect(SOURCE).not.toMatch(/innerHTML|dangerouslySetInnerHTML|outerHTML/u);
    expect(server.calls.some((call) => call.path.includes("/api/edits"))).toBe(
      false,
    );
    expect(
      server.calls.some((call) => call.path.includes("/api/dictation")),
    ).toBe(false);
    expect(
      server.calls.some((call) => call.path.includes("/api/export")),
    ).toBe(false);
  });

  it("правит абзац: заголовок «Правка абзаца», подзаголовок и пустое значение удаляет абзац", async () => {
    const { server } = renderManual();
    const manual = await openParagraphFromChapter(PARAGRAPHS[1]!);
    expect(
      within(manual).getByText(`${CHAPTER_TITLE} · абзац 2 из 2`),
    ).toHaveClass("manual-chapter__sub");
    const input = textareaOf(manual);
    expect(input).toHaveValue(PARAGRAPHS[1]!);
    fireEvent.change(input, { target: { value: "   " } });
    fireEvent.click(within(manual).getByRole("button", { name: "Сохранить" }));

    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: MANUAL_CHAPTER_PARAGRAPH_TITLE }),
      ).toBeNull();
    });
    expect(await screen.findByText(MANUAL_CHAPTER_SAVED_TOAST)).toBeInTheDocument();
    const chapter = await screen.findByRole("dialog", { name: CHAPTER_TITLE });
    expect(
      await within(chapter).findByRole("button", { name: PARAGRAPHS[0]! }),
    ).toBeInTheDocument();
    expect(
      within(chapter).queryByRole("button", { name: PARAGRAPHS[1]! }),
    ).toBeNull();
    expect(within(chapter).getByText("5 слов · Тихая книга")).toBeInTheDocument();
    expect(splitChapterParagraphs(server.chapter.text)).toEqual([PARAGRAPHS[0]]);
    const patchCalls = server.callsTo(
      `/api/chapters/${CHAPTER_ID}/text`,
      "PATCH",
    );
    expect(patchCalls).toHaveLength(1);
    expect(patchCalls[0]!.headers.get(IDEMPOTENCY_HEADER)).toMatch(UUID_PATTERN);
    expect(JSON.parse(patchCalls[0]!.body ?? "{}")).toEqual({
      scope: "paragraph",
      paragraphIndex: 1,
      paragraphText: "   ",
      expectedText: CHAPTER_TEXT,
      expectedUpdatedAt: CHAPTER_UPDATED_AT,
    });
  });

  it("пустой единственный абзац делает главу пустой", async () => {
    const server = new ChapterFakeServer({
      chapterText: "Единственный абзац.",
    });
    const { server: used } = renderManual({ server });
    const manual = await openParagraphFromChapter("Единственный абзац.");
    const input = textareaOf(manual);
    fireEvent.change(input, { target: { value: "" } });
    fireEvent.click(within(manual).getByRole("button", { name: "Сохранить" }));
    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: MANUAL_CHAPTER_PARAGRAPH_TITLE }),
      ).toBeNull();
    });
    const chapter = await screen.findByRole("dialog", { name: CHAPTER_TITLE });
    expect(
      await within(chapter).findByText(
        "Глава пока пустая. Нажмите «Править текст», чтобы написать.",
      ),
    ).toBeInTheDocument();
    expect(within(chapter).getByText("0 слов · Тихая книга")).toBeInTheDocument();
    expect(used.chapter.text).toBe("");
    expect(await screen.findByText(MANUAL_CHAPTER_SAVED_TOAST)).toBeInTheDocument();
  });
});

describe("ManualChapterEdit: сохранение текста, пустой текст, кэши и тост", () => {
  it("сохраняет весь текст, блокирует ввод на запросе, обновляет кэши/подзаголовок и показывает «Сохранено»", async () => {
    const server = new ChapterFakeServer();
    const queryClient = createAppQueryClient();
    queryClient.setQueryData(queryKeys.session, {
      activeBook: { id: CHAPTER_BOOK_ID, title: CHAPTER_BOOK_TITLE },
      activeChapter: {
        id: CHAPTER_ID,
        title: CHAPTER_TITLE,
        position: 0,
      },
      botUsername: null,
    });
    queryClient.setQueryData<ChapterStructure>(
      queryKeys.structure(CHAPTER_BOOK_ID),
      {
        book: { ...server.book },
        activeChapterId: CHAPTER_ID,
        chapters: [
          {
            id: CHAPTER_ID,
            title: CHAPTER_TITLE,
            position: 0,
            wordCount: 10,
          },
        ],
        totalWords: 10,
      },
    );
    queryClient.setQueryData(["search", "поезд"], { items: [] });
    renderManual({ server, queryClient });
    const manual = await openManualFromChapter();
    const input = textareaOf(manual);
    const nextText = "Первый изменённый абзац.\n\nВторой изменённый абзац.";
    fireEvent.change(input, { target: { value: nextText } });

    const gate = deferred<void>();
    server.editGate = gate;
    fireEvent.click(within(manual).getByRole("button", { name: "Сохранить" }));
    await waitFor(() => {
      expect(
        server.callsTo(`/api/chapters/${CHAPTER_ID}/text`, "PATCH"),
      ).toHaveLength(1);
    });
    const saveButton = within(manual).getByRole("button", { name: "Сохранить" });
    expect(saveButton).toBeDisabled();
    expect(saveButton).toHaveAttribute("aria-busy", "true");
    expect(within(manual).getByRole("button", { name: "Отмена" })).toBeDisabled();
    expect(input).toHaveAttribute("readonly");
    fireEvent.keyDown(document, { key: "Escape" });
    expect(
      screen.getByRole("dialog", { name: MANUAL_CHAPTER_TITLE }),
    ).toBeInTheDocument();
    await act(async () => {
      gate.resolve();
    });

    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: MANUAL_CHAPTER_TITLE }),
      ).toBeNull();
    });
    expect(await screen.findByText(MANUAL_CHAPTER_SAVED_TOAST)).toBeInTheDocument();
    const chapter = await screen.findByRole("dialog", { name: CHAPTER_TITLE });
    expect(
      await within(chapter).findByText("Первый изменённый абзац."),
    ).toBeInTheDocument();
    expect(
      within(chapter).getByText("Второй изменённый абзац."),
    ).toBeInTheDocument();
    expect(within(chapter).getByText("6 слов · Тихая книга")).toBeInTheDocument();

    const patchCalls = server.callsTo(
      `/api/chapters/${CHAPTER_ID}/text`,
      "PATCH",
    );
    expect(patchCalls).toHaveLength(1);
    const patch = patchCalls[0]!;
    expect(patch.headers.get(IDEMPOTENCY_HEADER)).toMatch(UUID_PATTERN);
    expect(JSON.parse(patch.body ?? "{}")).toEqual({
      scope: "chapter",
      text: nextText,
      expectedText: CHAPTER_TEXT,
      expectedUpdatedAt: CHAPTER_UPDATED_AT,
    });
    expect(server.chapter.text).toBe(nextText);
    expect(server.chapter.wordCount).toBe(6);
    expect(server.calls.some((call) => call.path.includes("/api/edits"))).toBe(
      false,
    );

    const patchIndex = server.calls.indexOf(patch);
    expect(
      server.calls.some(
        (call, index) =>
          index > patchIndex &&
          call.method === "GET" &&
          call.path === `/api/chapters/${CHAPTER_ID}`,
      ),
    ).toBe(true);
    expect(
      queryClient.getQueryData<ChapterTextResponse>(
        queryKeys.chapter(CHAPTER_ID),
      )?.chapter.text,
    ).toBe(nextText);
    const structure = queryClient.getQueryData<ChapterStructure>(
      queryKeys.structure(CHAPTER_BOOK_ID),
    );
    expect(structure?.totalWords).toBe(6);
    expect(structure?.chapters[0]?.wordCount).toBe(6);
    expect(
      queryClient.getQueryState(queryKeys.structure(CHAPTER_BOOK_ID))
        ?.isInvalidated,
    ).toBe(true);
    expect(queryClient.getQueryState(queryKeys.session)?.isInvalidated).toBe(
      true,
    );
    expect(
      queryClient.getQueryState(["search", "поезд"])?.isInvalidated,
    ).toBe(true);
  });

  it("пустой весь текст допустим и показывает пустую главу", async () => {
    const { server } = renderManual();
    const manual = await openManualFromChapter();
    const input = textareaOf(manual);
    fireEvent.change(input, { target: { value: "" } });
    fireEvent.click(within(manual).getByRole("button", { name: "Сохранить" }));
    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: MANUAL_CHAPTER_TITLE }),
      ).toBeNull();
    });
    const chapter = await screen.findByRole("dialog", { name: CHAPTER_TITLE });
    expect(
      await within(chapter).findByText(
        "Глава пока пустая. Нажмите «Править текст», чтобы написать.",
      ),
    ).toBeInTheDocument();
    expect(within(chapter).getByText("0 слов · Тихая книга")).toBeInTheDocument();
    expect(server.chapter.text).toBe("");
    const patch = server.callsTo(`/api/chapters/${CHAPTER_ID}/text`, "PATCH")[0]!;
    expect(JSON.parse(patch.body ?? "{}")).toEqual({
      scope: "chapter",
      text: "",
      expectedText: CHAPTER_TEXT,
      expectedUpdatedAt: CHAPTER_UPDATED_AT,
    });
    expect(await screen.findByText(MANUAL_CHAPTER_SAVED_TOAST)).toBeInTheDocument();
  });
});

describe("ManualChapterEdit: несохранённый выход", () => {
  it("выходит без изменений сразу, а при изменённом тексте «Отмена», «‹», Escape и фон дают «Сохранить изменения?»", async () => {
    const { server } = renderManual();
    let manual = await openManualFromChapter();
    fireEvent.click(within(manual).getByRole("button", { name: "Отмена" }));
    expect(
      screen.queryByRole("dialog", { name: MANUAL_CHAPTER_TITLE }),
    ).toBeNull();
    expect(
      server.callsTo(`/api/chapters/${CHAPTER_ID}/text`, "PATCH"),
    ).toHaveLength(0);

    manual = await openManualFromChapter();
    let input = textareaOf(manual);
    fireEvent.change(input, { target: { value: "Черновик без сохранения." } });
    fireEvent.click(within(manual).getByRole("button", { name: "Отмена" }));
    let confirm = within(manual).getByRole("group", {
      name: MANUAL_CHAPTER_CONFIRM_EXIT_MESSAGE,
    });
    expect(
      within(confirm).getByText(MANUAL_CHAPTER_CONFIRM_EXIT_MESSAGE),
    ).toBeInTheDocument();
    expect(within(confirm).getByRole("button", { name: MANUAL_CHAPTER_CONFIRM_EXIT_SAVE })).toBeInTheDocument();
    expect(within(confirm).getByRole("button", { name: MANUAL_CHAPTER_CONFIRM_EXIT_DISCARD })).toBeInTheDocument();
    expect(input).toHaveValue("Черновик без сохранения.");
    expect(
      server.callsTo(`/api/chapters/${CHAPTER_ID}/text`, "PATCH"),
    ).toHaveLength(0);
    fireEvent.click(
      within(confirm).getByRole("button", {
        name: MANUAL_CHAPTER_CONFIRM_EXIT_DISCARD,
      }),
    );
    expect(
      screen.queryByRole("dialog", { name: MANUAL_CHAPTER_TITLE }),
    ).toBeNull();
    expect(server.chapter.text).toBe(CHAPTER_TEXT);

    manual = await openManualFromChapter();
    input = textareaOf(manual);
    fireEvent.change(input, { target: { value: "Текст через «‹»." } });
    fireEvent.click(within(manual).getByRole("button", { name: "Назад" }));
    expect(
      screen.getByRole("dialog", { name: MANUAL_CHAPTER_TITLE }),
    ).toBeInTheDocument();
    confirm = within(manual).getByRole("group", {
      name: MANUAL_CHAPTER_CONFIRM_EXIT_MESSAGE,
    });
    fireEvent.change(input, { target: { value: CHAPTER_TEXT } });
    expect(
      within(manual).queryByRole("group", {
        name: MANUAL_CHAPTER_CONFIRM_EXIT_MESSAGE,
      }),
    ).toBeNull();
    fireEvent.change(input, { target: { value: "Текст через Escape." } });
    fireEvent.keyDown(document, { key: "Escape" });
    expect(
      screen.getByRole("dialog", { name: MANUAL_CHAPTER_TITLE }),
    ).toBeInTheDocument();
    confirm = within(manual).getByRole("group", {
      name: MANUAL_CHAPTER_CONFIRM_EXIT_MESSAGE,
    });
    fireEvent.click(
      within(confirm).getByRole("button", { name: MANUAL_CHAPTER_CONFIRM_EXIT_SAVE }),
    );
    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: MANUAL_CHAPTER_TITLE }),
      ).toBeNull();
    });
    expect(await screen.findByText(MANUAL_CHAPTER_SAVED_TOAST)).toBeInTheDocument();
    expect(server.chapter.text).toBe("Текст через Escape.");
    const patch = server.callsTo(`/api/chapters/${CHAPTER_ID}/text`, "PATCH")[0]!;
    expect(JSON.parse(patch.body ?? "{}")).toMatchObject({
      scope: "chapter",
      text: "Текст через Escape.",
    });

    manual = await openManualFromChapter();
    input = textareaOf(manual);
    fireEvent.change(input, { target: { value: "Текст через фон." } });
    fireEvent.click(
      manual.parentElement!.querySelector(".desk-overlay__backdrop")!,
    );
    expect(
      screen.getByRole("dialog", { name: MANUAL_CHAPTER_TITLE }),
    ).toBeInTheDocument();
    expect(
      within(manual).getByRole("group", {
        name: MANUAL_CHAPTER_CONFIRM_EXIT_MESSAGE,
      }),
    ).toBeInTheDocument();
  });
});

describe("ManualChapterEdit: 409, сеть и копирование", () => {
  it("409 chapter_changed сохраняет ввод, даёт скопировать и повторить по актуальной версии с новым ключом", async () => {
    const server = new ChapterFakeServer();
    const externalUpdatedAt = "2026-02-14T10:05:00.000Z";
    const writeText = vi.fn(async () => undefined);
    renderManual({ server, clipboard: { writeText } });
    const manual = await openManualFromChapter();
    const input = textareaOf(manual);
    fireEvent.change(input, { target: { value: "Мой новый текст главы." } });
    server.externalEdit({
      text: "Чужой новый текст главы.",
      updatedAt: externalUpdatedAt,
    });

    fireEvent.click(within(manual).getByRole("button", { name: "Сохранить" }));
    const alert = await within(manual).findByRole("alert");
    expect(alert).toHaveTextContent(MANUAL_CHAPTER_CONFLICT_MESSAGE);
    expect(alert).toHaveTextContent(MANUAL_CHAPTER_CONFLICT_HINT);
    expect(input).toHaveValue("Мой новый текст главы.");
    expect(server.chapter.text).toBe("Чужой новый текст главы.");
    const firstCalls = server.callsTo(`/api/chapters/${CHAPTER_ID}/text`, "PATCH");
    expect(firstCalls).toHaveLength(1);
    const firstKey = firstCalls[0]!.headers.get(IDEMPOTENCY_HEADER);
    expect(firstKey).toMatch(UUID_PATTERN);
    expect(JSON.parse(firstCalls[0]!.body ?? "{}")).toEqual({
      scope: "chapter",
      text: "Мой новый текст главы.",
      expectedText: CHAPTER_TEXT,
      expectedUpdatedAt: CHAPTER_UPDATED_AT,
    });
    expect(within(manual).getByRole("button", { name: MANUAL_CHAPTER_RETRY_LABEL })).toBeEnabled();
    expect(within(manual).getByRole("button", { name: MANUAL_CHAPTER_COPY_LABEL })).toBeEnabled();

    fireEvent.click(
      within(manual).getByRole("button", { name: MANUAL_CHAPTER_COPY_LABEL }),
    );
    expect(writeText).toHaveBeenCalledWith("Мой новый текст главы.");
    expect(
      await within(manual).findByText(MANUAL_CHAPTER_COPY_DONE_MESSAGE),
    ).toBeInTheDocument();
    expect(
      server.callsTo(`/api/chapters/${CHAPTER_ID}/text`, "PATCH"),
    ).toHaveLength(1);

    fireEvent.click(
      within(manual).getByRole("button", { name: MANUAL_CHAPTER_RETRY_LABEL }),
    );
    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: MANUAL_CHAPTER_TITLE }),
      ).toBeNull();
    });
    const chapter = await screen.findByRole("dialog", { name: CHAPTER_TITLE });
    expect(
      await within(chapter).findByText("Мой новый текст главы."),
    ).toBeInTheDocument();
    expect(server.chapter.text).toBe("Мой новый текст главы.");
    const patchCalls = server.callsTo(`/api/chapters/${CHAPTER_ID}/text`, "PATCH");
    expect(patchCalls).toHaveLength(2);
    expect(patchCalls[1]!.headers.get(IDEMPOTENCY_HEADER)).not.toBe(firstKey);
    expect(JSON.parse(patchCalls[1]!.body ?? "{}")).toEqual({
      scope: "chapter",
      text: "Мой новый текст главы.",
      expectedText: "Чужой новый текст главы.",
      expectedUpdatedAt: externalUpdatedAt,
    });
    expect(
      server.callsTo(`/api/chapters/${CHAPTER_ID}`, "GET").length,
    ).toBeGreaterThanOrEqual(2);
    expect(await screen.findByText(MANUAL_CHAPTER_SAVED_TOAST)).toBeInTheDocument();
  });

  it("сеть/503 сохраняют ввод, повтор идёт с тем же ключом, копирование сообщает о сбое", async () => {
    const server = new ChapterFakeServer();
    server.editError = apiError(
      503,
      "tma_unavailable",
      "Сервис временно недоступен.",
    );
    const writeText = vi
      .fn<ChapterClipboard["writeText"]>()
      .mockRejectedValueOnce(new Error("denied"))
      .mockResolvedValue(undefined);
    renderManual({ server, clipboard: { writeText } });
    const manual = await openManualFromChapter();
    const input = textareaOf(manual);
    fireEvent.change(input, { target: { value: "Текст после ошибок." } });

    fireEvent.click(within(manual).getByRole("button", { name: "Сохранить" }));
    let alert = await within(manual).findByRole("alert");
    expect(alert).toHaveTextContent("Сервис временно недоступен.");
    expect(input).toHaveValue("Текст после ошибок.");
    expect(within(manual).getByRole("button", { name: MANUAL_CHAPTER_RETRY_LABEL })).toBeEnabled();

    server.editError = null;
    server.editFailOnce = true;
    fireEvent.click(within(manual).getByRole("button", { name: MANUAL_CHAPTER_RETRY_LABEL }));
    await waitFor(() => {
      expect(within(manual).getByRole("alert")).toHaveTextContent(
        "Нет соединения с сервером. Проверьте сеть.",
      );
    });
    alert = within(manual).getByRole("alert");
    expect(input).toHaveValue("Текст после ошибок.");

    fireEvent.click(
      within(manual).getByRole("button", { name: MANUAL_CHAPTER_COPY_LABEL }),
    );
    expect(
      await within(manual).findByText(MANUAL_CHAPTER_COPY_FAILED_MESSAGE),
    ).toBeInTheDocument();
    expect(input).toHaveValue("Текст после ошибок.");
    fireEvent.click(
      within(manual).getByRole("button", { name: MANUAL_CHAPTER_COPY_LABEL }),
    );
    expect(
      await within(manual).findByText(MANUAL_CHAPTER_COPY_DONE_MESSAGE),
    ).toBeInTheDocument();
    expect(writeText).toHaveBeenNthCalledWith(1, "Текст после ошибок.");
    expect(writeText).toHaveBeenNthCalledWith(2, "Текст после ошибок.");

    fireEvent.click(within(manual).getByRole("button", { name: MANUAL_CHAPTER_RETRY_LABEL }));
    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: MANUAL_CHAPTER_TITLE }),
      ).toBeNull();
    });
    expect(server.chapter.text).toBe("Текст после ошибок.");
    const patchCalls = server.callsTo(`/api/chapters/${CHAPTER_ID}/text`, "PATCH");
    expect(patchCalls).toHaveLength(3);
    const keys = patchCalls.map((call) =>
      call.headers.get(IDEMPOTENCY_HEADER),
    );
    expect(keys[0]).toMatch(UUID_PATTERN);
    expect(keys[0]).toBe(keys[1]);
    expect(keys[1]).toBe(keys[2]);
    expect(await screen.findByText(MANUAL_CHAPTER_SAVED_TOAST)).toBeInTheDocument();
  });
});

describe("ManualChapterEdit: состояния, Ctrl/Cmd+Z и узкий экран", () => {
  it("показывает Loading, ошибку загрузки с повтором и 404", async () => {
    const gate = deferred<void>();
    const server = new ChapterFakeServer();
    const first = renderManual({
      server,
      fetchImpl: async (input, init) => {
        await gate.promise;
        return server.fetch(input, init);
      },
    });
    fireEvent.click(screen.getByRole("button", { name: "Открыть правку" }));
    const dialog = await screen.findByRole("dialog", {
      name: MANUAL_CHAPTER_TITLE,
    });
    expect(within(dialog).getByRole("status")).toHaveTextContent(
      MANUAL_CHAPTER_LOADING,
    );
    await act(async () => {
      gate.resolve();
    });
    expect(
      await within(dialog).findByPlaceholderText(MANUAL_CHAPTER_PLACEHOLDER),
    ).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "Отмена" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    first.unmount();

    const queryClient = createAppQueryClient();
    server.getError = apiError(
      503,
      "tma_unavailable",
      "Сервис временно недоступен.",
    );
    const second = renderManual({ server, queryClient });
    fireEvent.click(screen.getByRole("button", { name: "Открыть правку" }));
    const errorDialog = await screen.findByRole("dialog", {
      name: MANUAL_CHAPTER_TITLE,
    });
    const alert = await within(errorDialog).findByRole("alert");
    expect(alert).toHaveTextContent("Сервис временно недоступен.");
    server.getError = null;
    fireEvent.click(within(alert).getByRole("button", { name: "Повторить" }));
    expect(
      await within(errorDialog).findByPlaceholderText(
        MANUAL_CHAPTER_PLACEHOLDER,
      ),
    ).toBeInTheDocument();
    fireEvent.click(within(errorDialog).getByRole("button", { name: "Отмена" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    second.unmount();

    const queryClient404 = createAppQueryClient();
    server.getError = apiError(404, "not_found", "Не найдено.");
    renderManual({ server, queryClient: queryClient404 });
    fireEvent.click(screen.getByRole("button", { name: "Открыть правку" }));
    const notFoundDialog = await screen.findByRole("dialog", {
      name: MANUAL_CHAPTER_TITLE,
    });
    expect(
      await within(notFoundDialog).findByText(MANUAL_CHAPTER_NOT_FOUND),
    ).toBeInTheDocument();
    expect(
      within(notFoundDialog).getByText(MANUAL_CHAPTER_NOT_FOUND_MESSAGE),
    ).toBeInTheDocument();
    expect(
      within(notFoundDialog).queryByRole("button", { name: "Повторить" }),
    ).toBeNull();
    expect(MANUAL_CHAPTER_LOAD_ERROR).toBe(
      "Не удалось загрузить главу. Попробуйте ещё раз.",
    );
    expect(MANUAL_CHAPTER_REFRESH_FAILED_MESSAGE).toContain("актуальную версию");
  });

  it("не перехватывает Ctrl/Cmd+Z и сохраняет длинный текст без стилей и обрезки", async () => {
    const longText = `Длинный текст главы ${"абзац ".repeat(500)}`.trim();
    const longTitle = `Очень длинное название главы ${"глава ".repeat(30)}`.trim();
    const server = new ChapterFakeServer({
      chapterTitle: longTitle,
      chapterText: longText,
    });
    const { container } = renderManual({ server, openTitle: longTitle });
    fireEvent.click(screen.getByRole("button", { name: "Открыть главу" }));
    const chapter = await screen.findByRole("dialog", { name: longTitle });
    fireEvent.click(
      await within(chapter).findByRole("button", {
        name: CHAPTER_OVERLAY_EDIT_TEXT,
      }),
    );
    const manual = await screen.findByRole("dialog", {
      name: MANUAL_CHAPTER_TITLE,
    });
    const input = textareaOf(manual);
    expect(input.value).toBe(longText);
    expect(
      within(manual).getByText(
        `${longTitle} · ${wordsLabel(countChapterWords(longText))}`,
      ),
    ).toHaveClass("manual-chapter__sub");

    for (const init of [
      { key: "z", ctrlKey: true },
      { key: "z", metaKey: true },
    ]) {
      const event = new KeyboardEvent("keydown", {
        ...init,
        bubbles: true,
        cancelable: true,
      });
      let result: boolean | null = null;
      act(() => {
        result = input.dispatchEvent(event);
      });
      expect(result).toBe(true);
      expect(event.defaultPrevented).toBe(false);
      expect(document.activeElement).toBe(input);
    }
    fireEvent.change(input, { target: { value: "Изменённый длинный текст." } });
    expect(input).toHaveValue("Изменённый длинный текст.");
    expect(container.querySelector("[style]")).toBeNull();
    expect(input).not.toHaveAttribute("style");

    expect(cssRule(".manual-chapter")).toMatch(/min-width:\s*0/u);
    expect(cssRule(".manual-chapter__sub")).toMatch(
      /overflow-wrap:\s*anywhere/u,
    );
    const inputRule = cssRule(".manual-chapter__input");
    expect(inputRule).toMatch(/min-width:\s*0/u);
    expect(inputRule).toMatch(/min-height:\s*220px/u);
    expect(inputRule).toMatch(/overflow-wrap:\s*anywhere/u);
    expect(inputRule).toMatch(/resize:\s*vertical/u);
    expect(cssRule(".manual-chapter__actions")).toMatch(
      /grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/u,
    );
    expect(cssRule(".manual-chapter__error")).toMatch(/min-width:\s*0/u);
    expect(cssRule(".manual-chapter__error-actions")).toMatch(
      /flex-wrap:\s*wrap/u,
    );
    expect(SOURCE).not.toMatch(/innerHTML|dangerouslySetInnerHTML|outerHTML/u);
  });
});

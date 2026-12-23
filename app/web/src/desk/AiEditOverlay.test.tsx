/**
 * Контракт оверлея «ИИ-правка» «Стола» (T-025): состав и дословные тексты,
 * сегмент «Голосом»/«Текстом», текстовая и голосовая инструкция, предпросмотр
 * «До»/«После», область абзаца, `apply`/`reject`, тост «Глава поправлена» +
 * «Отменить» (6,5 с), `POST /api/edits/undo` и русские ошибки `409`/сети,
 * пустая глава, недоступный микрофон, активация книги → главы, кэши
 * главы/структуры, фокус/Escape/фон/возврат фокуса, reduced-motion/44 px и
 * отсутствие `innerHTML`.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { useCallback, useRef, useState, type ReactNode } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChapterStructure, EditPreviewResponse } from "@contracts";
import { ApiClient, ApiError, IDEMPOTENCY_HEADER } from "../api/client";
import { ApiClientProvider } from "../api/context";
import { EDITS_AUDIO_PATH, EDITS_TEXT_PATH } from "../api/edits";
import { createAppQueryClient, queryKeys } from "../api/query";
import type { AudioUploader } from "../api/upload";
import { ToastHost, TOAST_ACTION_DURATION_MS, type ToastMessage } from "../components/ToastHost";
import {
  MICROPHONE_DENIED_MESSAGE,
  type VoiceRecorder,
} from "../media/recorder";
import { TelegramProvider } from "../telegram/context";
import {
  createRecorderHarness,
  createSharedRecorderHarness,
  type RecorderHarnessOptions,
} from "../test/dictation-fakes";
import {
  EDIT_BOOK_ID,
  EDIT_CHAPTER_ID,
  EDIT_ID,
  FakeEditServer,
  FakeEditUploader,
  type FakeEditServerOptions,
} from "../test/edit-fakes";
import { apiError, deferred, fakeTelegramWithBack, TEST_INIT_DATA } from "../test/fakes";
import {
  AI_EDIT_ACTIVATING,
  AI_EDIT_AFTER_LABEL,
  AI_EDIT_APPLIED_TOAST,
  AI_EDIT_LOADING,
  AI_EDIT_NOT_FOUND,
  AI_EDIT_NOT_FOUND_MESSAGE,
  AI_EDIT_APPLY_LABEL,
  AI_EDIT_BEFORE_LABEL,
  AI_EDIT_BUSY_MESSAGE,
  AI_EDIT_CANCEL_LABEL,
  AI_EDIT_EMPTY,
  AI_EDIT_FIELD_LABEL,
  AI_EDIT_PLACEHOLDER,
  AI_EDIT_RECORD_CANCEL,
  AI_EDIT_RECORD_START,
  AI_EDIT_RECORD_STOP,
  AI_EDIT_REBUILD_LABEL,
  AI_EDIT_RETRY_LABEL,
  AI_EDIT_SENDING,
  AI_EDIT_START_FAILED_TITLE,
  AI_EDIT_TAB_TEXT,
  AI_EDIT_TAB_VOICE,
  AI_EDIT_UNAVAILABLE,
  AI_EDIT_UNDO_DONE_TOAST,
  AI_EDIT_UNDO_LABEL,
  AiEditOverlay,
  parseAiEditPreviewOverlayId,
  type PushAiEditToast,
} from "./AiEditOverlay";
import {
  AI_EDIT_OVERLAY_TITLE,
  CHAPTER_OVERLAY_AI_EDIT,
  aiEditOverlayId,
  chapterOverlayId,
  parseAiEditOverlayTarget,
  parseChapterOverlayId,
} from "./ChapterOverlay";
import { ChapterOverlay } from "./ChapterOverlay";
import { DeskOverlayStack, useDeskOverlays } from "./DeskOverlayStack";

const SOURCE = readFileSync(
  join(import.meta.dirname, "AiEditOverlay.tsx"),
  "utf8",
);
const CSS = readFileSync(
  join(import.meta.dirname, "../styles/components.css"),
  "utf8",
);

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const CHAPTER_TITLE = "Начало";
const BOOK_TITLE = "Повесть";
const CHAPTER_TEXT = "Первый абзац главы.\n\nВторой абзац главы.";
const PARAGRAPHS = CHAPTER_TEXT.split("\n\n");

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

function previewResponse(
  overrides: Partial<EditPreviewResponse> = {},
): EditPreviewResponse {
  return {
    editId: EDIT_ID,
    chapterTitle: CHAPTER_TITLE,
    summary: "Сократить первый абзац главы.",
    fragment: {
      paragraphIndex: 0,
      before: CHAPTER_TEXT,
      after: "Первый абзац главы.",
    },
    ...overrides,
  };
}

interface HarnessProps {
  readonly server: FakeEditServer;
  readonly recorder?: VoiceRecorder | undefined;
  readonly uploader?: AudioUploader | undefined;
  readonly queryClient?: ReturnType<typeof createAppQueryClient>;
  readonly chapterTitle?: string;
}

function Triggers({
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
          overlays.open(aiEditOverlayId(chapterId, 1), {
            title: AI_EDIT_OVERLAY_TITLE,
            closeKind: "back",
            returnFocus: event.currentTarget,
          });
        }}
      >
        Открыть ИИ-правку абзаца
      </button>
      <output data-testid="stack-state">
        {overlays.stack.map((entry) => entry.id).join(",")}
      </output>
    </main>
  );
}

function Harness({
  server,
  recorder,
  uploader,
  queryClient,
  chapterTitle = CHAPTER_TITLE,
}: HarnessProps): ReactNode {
  const [qc] = useState(() => queryClient ?? createAppQueryClient());
  const [client] = useState(
    () =>
      new ApiClient({
        getInitData: () => TEST_INIT_DATA,
        fetchImpl: (input, init) => server.fetch(input, init),
      }),
  );
  const [telegram] = useState(() => fakeTelegramWithBack(TEST_INIT_DATA));
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const toastSeqRef = useRef(0);
  const pushToast = useCallback<PushAiEditToast>((next) => {
    toastSeqRef.current += 1;
    setToast({ id: `ai-toast-${String(toastSeqRef.current)}`, ...next });
  }, []);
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
              const target = parseAiEditOverlayTarget(entry.id);
              if (target !== null) {
                return (
                  <AiEditOverlay
                    chapterId={target.chapterId}
                    overlayId={entry.id}
                    paragraphIndex={target.paragraphIndex}
                    recorder={recorder}
                    uploader={uploader}
                    pushToast={pushToast}
                  />
                );
              }
              return null;
            }}
          >
            <Triggers chapterId={EDIT_CHAPTER_ID} title={chapterTitle} />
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

function renderAi(options: Partial<HarnessProps> = {}) {
  const server = options.server ?? new FakeEditServer();
  const queryClient = options.queryClient ?? createAppQueryClient();
  const result = render(
    <Harness {...options} server={server} queryClient={queryClient} />,
  );
  return { ...result, server, queryClient };
}

async function openChapterOverlay(
  title = CHAPTER_TITLE,
): Promise<HTMLElement> {
  fireEvent.click(screen.getByRole("button", { name: "Открыть главу" }));
  return screen.findByRole("dialog", { name: title });
}

async function openAiFromChapter(
  title = CHAPTER_TITLE,
): Promise<HTMLElement> {
  const chapter = await openChapterOverlay(title);
  const ai = await within(chapter).findByRole("button", {
    name: CHAPTER_OVERLAY_AI_EDIT,
  });
  ai.focus();
  fireEvent.click(ai);
  const dialog = await screen.findByRole("dialog", {
    name: AI_EDIT_OVERLAY_TITLE,
  });
  await waitFor(() => {
    expect(dialog.querySelector(".ai-edit")).not.toBeNull();
  });
  return dialog;
}

async function openParagraphAi(): Promise<HTMLElement> {
  const trigger = screen.getByRole("button", {
    name: "Открыть ИИ-правку абзаца",
  });
  trigger.focus();
  fireEvent.click(trigger);
  const dialog = await screen.findByRole("dialog", {
    name: AI_EDIT_OVERLAY_TITLE,
  });
  await waitFor(() => {
    expect(dialog.querySelector(".ai-edit")).not.toBeNull();
  });
  return dialog;
}

async function switchToText(dialog: HTMLElement): Promise<HTMLTextAreaElement> {
  fireEvent.click(
    within(dialog).getByRole("tab", { name: AI_EDIT_TAB_TEXT }),
  );
  const field = within(dialog).getByRole("textbox", {
    name: AI_EDIT_FIELD_LABEL,
  }) as HTMLTextAreaElement;
  expect(within(dialog).getByRole("tab", { name: AI_EDIT_TAB_TEXT })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  return field;
}

async function proposeText(
  dialog: HTMLElement,
  instruction = "Сократи первый абзац.",
): Promise<void> {
  const field = await switchToText(dialog);
  fireEvent.change(field, { target: { value: instruction } });
  fireEvent.click(
    within(dialog).getByRole("button", { name: AI_EDIT_APPLY_LABEL }),
  );
  await within(dialog).findByText(AI_EDIT_BEFORE_LABEL);
}

async function openPreviewFromChapter(server: FakeEditServer): Promise<HTMLElement> {
  renderAi({ server });
  const dialog = await openAiFromChapter();
  await proposeText(dialog);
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

describe("AiEditOverlay: состав, тексты и пустая глава", () => {
  it("показывает «‹»/«ИИ-правка», сегмент, поле, «Отмена»/«Применить» и не рисует лишних элементов", async () => {
    const { server } = renderAi();
    const dialog = await openAiFromChapter();

    const header = dialog.querySelector<HTMLElement>(".desk-overlay__header")!;
    expect(within(header).getByRole("button", { name: "Назад" })).toBeInTheDocument();
    expect(
      within(header).getByRole("heading", { name: AI_EDIT_OVERLAY_TITLE }),
    ).toBeInTheDocument();
    expect(within(header).queryByRole("button", { name: "Закрыть" })).toBeNull();

    const voiceTab = within(dialog).getByRole("tab", { name: AI_EDIT_TAB_VOICE });
    const textTab = within(dialog).getByRole("tab", { name: AI_EDIT_TAB_TEXT });
    expect(voiceTab).toHaveAttribute("aria-selected", "true");
    expect(textTab).toHaveAttribute("aria-selected", "false");
    expect(voiceTab).toHaveClass("tabs__tab", "theme-active-badge");

    const field = await switchToText(dialog);
    expect(field).toHaveAttribute("placeholder", AI_EDIT_PLACEHOLDER);
    expect(field).toHaveClass("desk-field__control", "ai-edit__input");
    expect(within(dialog).getByRole("button", { name: AI_EDIT_CANCEL_LABEL })).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: AI_EDIT_APPLY_LABEL })).toBeInTheDocument();

    // Лишних заголовков, описаний, сводки и старых шагов 009 нет.
    expect(within(dialog).queryByText("Что изменить в главе")).toBeNull();
    expect(within(dialog).queryByText(/Скажите, что изменить/u)).toBeNull();
    expect(within(dialog).queryByText("Составить план")).toBeNull();
    expect(within(dialog).queryByText("Предпросмотр правки")).toBeNull();
    expect(within(dialog).queryByText(/^Абзац \d+ ·/u)).toBeNull();
    expect(within(dialog).queryByText(AI_EDIT_AFTER_LABEL)).toBeNull();
    expect(dialog.querySelector("[style]")).toBeNull();
    expect(server.calls.some((call) => call.url.startsWith("/api/edits"))).toBe(false);
    expect(SOURCE).not.toMatch(/innerHTML|dangerouslySetInnerHTML|outerHTML/u);
    expect(SOURCE).not.toMatch(/https?:\/\//u);
  });

  it("пустая глава показывает «В главе пока нечего править» и не отправляет правку", async () => {
    const server = new FakeEditServer({
      chapter: {
        id: EDIT_CHAPTER_ID,
        title: CHAPTER_TITLE,
        position: 0,
        text: "",
        wordCount: 0,
        updatedAt: "2026-02-14T10:00:00.000Z",
      },
    });
    renderAi({ server });
    const dialog = await openAiFromChapter();
    expect(within(dialog).getByText(AI_EDIT_EMPTY)).toHaveClass("ai-edit__empty");
    expect(
      within(dialog).getByRole("button", { name: AI_EDIT_APPLY_LABEL }),
    ).toBeDisabled();
    expect(
      within(dialog).getByRole("button", { name: AI_EDIT_CANCEL_LABEL }),
    ).toBeEnabled();
    expect(server.calls.some((call) => call.url.startsWith("/api/edits"))).toBe(false);
  });

  it("переключает вкладки, сохраняет введённый текст и не отправляет пустую инструкцию", async () => {
    const { server } = renderAi();
    const dialog = await openAiFromChapter();
    const field = await switchToText(dialog);
    fireEvent.change(field, { target: { value: "Сократи первый абзац." } });
    fireEvent.click(within(dialog).getByRole("tab", { name: AI_EDIT_TAB_VOICE }));
    fireEvent.click(within(dialog).getByRole("tab", { name: AI_EDIT_TAB_TEXT }));
    expect(field).toHaveValue("Сократи первый абзац.");

    fireEvent.change(field, { target: { value: "   " } });
    fireEvent.click(within(dialog).getByRole("button", { name: AI_EDIT_APPLY_LABEL }));
    expect(
      within(dialog).getByText("Опишите, что изменить в главе."),
    ).toHaveAttribute("role", "alert");
    expect(field).toHaveValue("   ");
    expect(server.callsTo(EDITS_TEXT_PATH)).toHaveLength(0);
  });
});

describe("AiEditOverlay: текстовая и голосовая инструкция", () => {
  it("текстовая правка: POST /api/edits/text, загрузка, предпросмотр «До»/«После» без сводки", async () => {
    const server = new FakeEditServer();
    const gate = deferred<void>();
    server.textGate = gate;
    renderAi({ server });
    const dialog = await openAiFromChapter();
    const field = await switchToText(dialog);
    fireEvent.change(field, { target: { value: "  Сократи первый абзац.  " } });
    fireEvent.click(within(dialog).getByRole("button", { name: AI_EDIT_APPLY_LABEL }));

    expect(within(dialog).getByText(AI_EDIT_SENDING)).toBeInTheDocument();
    const [request] = server.callsTo(EDITS_TEXT_PATH);
    expect(request?.method).toBe("POST");
    expect(JSON.parse(request?.body ?? "")).toEqual({
      instruction: "Сократи первый абзац.",
    });
    expect(JSON.parse(request?.body ?? "{}")).not.toHaveProperty("paragraphIndex");
    expect(request?.headers.get(IDEMPOTENCY_HEADER)).toMatch(UUID_PATTERN);

    await act(async () => {
      gate.resolve();
    });
    const before = await within(dialog).findByText(AI_EDIT_BEFORE_LABEL);
    const after = within(dialog).getByText(AI_EDIT_AFTER_LABEL);
    expect(before).toHaveClass("ai-edit__card-label");
    expect(after).toHaveClass("ai-edit__card-label");
    expect(before.closest(".ai-edit__card")).toBe(after.closest(".ai-edit__card"));
    const texts = [
      ...dialog.querySelectorAll<HTMLElement>(".ai-edit__card-text"),
    ];
    expect(texts.map((node) => node.textContent)).toEqual([
      CHAPTER_TEXT,
      "Первый абзац главы.",
    ]);
    expect(field).toHaveValue("  Сократи первый абзац.  ");
    expect(within(dialog).queryByText(/Сократить первый абзац главы/u)).toBeNull();
    expect(within(dialog).getByRole("button", { name: AI_EDIT_APPLY_LABEL })).toBeEnabled();
  });

  it("голосовая инструкция: запись, таймер, отправка на /api/edits/audio с ключом и предпросмотр", async () => {
    const server = new FakeEditServer();
    const harness = createRecorderHarness();
    const uploader = new FakeEditUploader();
    renderAi({ server, recorder: harness.recorder, uploader });
    const dialog = await openAiFromChapter();

    expect(
      within(dialog).getByRole("tab", { name: AI_EDIT_TAB_VOICE }),
    ).toHaveAttribute("aria-selected", "true");
    const start = within(dialog).getByRole("button", { name: AI_EDIT_RECORD_START });
    expect(start).toBeEnabled();
    fireEvent.click(start);

    expect(
      await within(dialog).findByRole("timer", { name: "Длительность записи" }),
    ).toHaveTextContent("00:00");
    // Переключение вкладок не теряет начатую запись.
    fireEvent.click(within(dialog).getByRole("tab", { name: AI_EDIT_TAB_TEXT }));
    fireEvent.click(within(dialog).getByRole("tab", { name: AI_EDIT_TAB_VOICE }));
    fireEvent.click(
      within(dialog).getByRole("button", { name: AI_EDIT_RECORD_STOP }),
    );
    await waitFor(() => {
      expect(uploader.calls).toHaveLength(1);
    });
    expect(within(dialog).getByText(AI_EDIT_SENDING)).toBeInTheDocument();
    const request = uploader.last().request;
    expect(request.path).toBe(EDITS_AUDIO_PATH);
    expect(request.contentType).toMatch(/^audio\//u);
    expect(request.durationSec).toBeGreaterThanOrEqual(1);
    expect(request.idempotencyKey ?? "").toMatch(UUID_PATTERN);
    expect(request.paragraphIndex).toBeUndefined();

    const preview = previewResponse();
    server.registerPreview(preview);
    await act(async () => {
      uploader.succeed(preview);
    });
    expect(
      await within(dialog).findByText(AI_EDIT_BEFORE_LABEL),
    ).toBeInTheDocument();
    expect(within(dialog).getByText(AI_EDIT_AFTER_LABEL)).toBeInTheDocument();
  });

  it("недоступный микрофон объясняется по-русски, запись отключена, вкладка «Текстом» работает", async () => {
    const server = new FakeEditServer();
    const harness = createRecorderHarness({
      withoutRecorder: true,
    } satisfies RecorderHarnessOptions);
    renderAi({ server, recorder: harness.recorder, uploader: new FakeEditUploader() });
    const dialog = await openAiFromChapter();

    expect(within(dialog).getByText(AI_EDIT_UNAVAILABLE)).toBeInTheDocument();
    expect(
      within(dialog).getByRole("button", { name: AI_EDIT_RECORD_START }),
    ).toBeDisabled();
    const field = await switchToText(dialog);
    expect(field).toBeEnabled();
    expect(field).toHaveAttribute("placeholder", AI_EDIT_PLACEHOLDER);
  });

  it("отказ микрофона: русская ошибка и «Повторить», повторный запрос только по действию пользователя", async () => {
    const server = new FakeEditServer();
    let deny = true;
    const harness = createSharedRecorderHarness({
      denyMicrophone: () => deny,
    });
    const uploader = new FakeEditUploader();
    const view = renderAi({
      server,
      recorder: harness.recorder,
      uploader,
    });
    const dialog = await openAiFromChapter();
    fireEvent.click(
      within(dialog).getByRole("button", { name: AI_EDIT_RECORD_START }),
    );

    const alert = await within(dialog).findByRole("alert");
    expect(alert).toHaveTextContent(AI_EDIT_START_FAILED_TITLE);
    expect(alert).toHaveTextContent(MICROPHONE_DENIED_MESSAGE);
    expect(
      within(dialog).getByRole("button", { name: AI_EDIT_RETRY_LABEL }),
    ).toBeInTheDocument();
    expect(
      within(dialog).queryByRole("button", { name: AI_EDIT_RECORD_START }),
    ).toBeNull();
    expect(harness.constraints).toHaveLength(1);

    // Без действия пользователя автоповторов нет.
    await act(async () => {
      await Promise.resolve();
    });
    expect(harness.constraints).toHaveLength(1);

    deny = false;
    fireEvent.click(
      within(dialog).getByRole("button", { name: AI_EDIT_RETRY_LABEL }),
    );
    expect(
      await within(dialog).findByRole("button", {
        name: AI_EDIT_RECORD_CANCEL,
      }),
    ).toBeInTheDocument();
    expect(harness.constraints).toHaveLength(2);
    expect(harness.streams).toHaveLength(1);

    fireEvent.click(
      within(dialog).getByRole("button", { name: AI_EDIT_RECORD_CANCEL }),
    );
    const track = harness.streams[0]?.tracks[0];
    expect(track?.stopped).toBe(false);
    view.unmount();
    expect(track?.stopped).toBe(false);
    harness.microphone.release();
    expect(track?.stopped).toBe(true);
    expect(uploader.calls).toHaveLength(0);
  });

  it("переиспользует поток сеанса после записи листа: один getUserMedia на несколько записей", async () => {
    const harness = createSharedRecorderHarness();
    await harness.segmentRecorder.start();
    await harness.segmentRecorder.stopSegment();
    harness.segmentRecorder.release();
    expect(harness.constraints).toHaveLength(1);
    const sharedTrack = harness.streams[0]?.tracks[0];
    expect(sharedTrack?.stopped).toBe(false);

    const server = new FakeEditServer();
    const uploader = new FakeEditUploader();
    const view = renderAi({
      server,
      recorder: harness.recorder,
      uploader,
    });
    const dialog = await openAiFromChapter();
    fireEvent.click(
      within(dialog).getByRole("button", { name: AI_EDIT_RECORD_START }),
    );
    expect(
      await within(dialog).findByRole("button", {
        name: AI_EDIT_RECORD_CANCEL,
      }),
    ).toBeInTheDocument();
    expect(harness.constraints).toHaveLength(1);
    expect(harness.streams).toHaveLength(1);
    const instance = harness.instances().at(-1);
    expect(instance?.stream).toBe(harness.streams[0]);

    fireEvent.click(
      within(dialog).getByRole("button", { name: AI_EDIT_RECORD_CANCEL }),
    );
    expect(sharedTrack?.stopped).toBe(false);
    view.unmount();
    harness.microphone.release();
    expect(sharedTrack?.stopped).toBe(true);
  });

  it("область абзаца уходит в тело текста и в запрос голосового загрузчика", async () => {
    const server = new FakeEditServer();
    server.registerPreview(previewResponse());
    renderAi({ server });
    const dialog = await openParagraphAi();
    const field = await switchToText(dialog);
    fireEvent.change(field, { target: { value: "Сократи второй абзац." } });
    fireEvent.click(within(dialog).getByRole("button", { name: AI_EDIT_APPLY_LABEL }));
    await within(dialog).findByText(AI_EDIT_BEFORE_LABEL);
    const [request] = server.callsTo(EDITS_TEXT_PATH);
    expect(JSON.parse(request?.body ?? "")).toEqual({
      instruction: "Сократи второй абзац.",
      paragraphIndex: 1,
    });
    cleanup();

    const harness = createRecorderHarness();
    const uploader = new FakeEditUploader();
    const server2 = new FakeEditServer();
    renderAi({ server: server2, recorder: harness.recorder, uploader });
    const voiceDialog = await openParagraphAi();
    fireEvent.click(
      within(voiceDialog).getByRole("button", { name: AI_EDIT_RECORD_START }),
    );
    fireEvent.click(
      await within(voiceDialog).findByRole("button", {
        name: AI_EDIT_RECORD_STOP,
      }),
    );
    await waitFor(() => {
      expect(uploader.calls).toHaveLength(1);
    });
    const audioRequest = uploader.last().request;
    expect(audioRequest.paragraphIndex).toBe(1);
    expect(audioRequest.path).toBe(EDITS_AUDIO_PATH);
    expect(audioRequest.idempotencyKey ?? "").toMatch(UUID_PATTERN);
  });

  it("ошибка построения сохраняет инструкцию и повторяет отправку с тем же ключом; 409 busy — по-русски", async () => {
    const server = new FakeEditServer();
    server.textResponse = () =>
      apiError(
        502,
        "planning_failed",
        "Не удалось построить правку. Попробуйте ещё раз.",
      );
    renderAi({ server });
    const dialog = await openAiFromChapter();
    const field = await switchToText(dialog);
    fireEvent.change(field, { target: { value: "Сократи первый абзац." } });
    fireEvent.click(within(dialog).getByRole("button", { name: AI_EDIT_APPLY_LABEL }));

    const alert = await within(dialog).findByRole("alert");
    expect(alert).toHaveTextContent(
      "Не удалось построить правку. Попробуйте ещё раз.",
    );
    expect(field).toHaveValue("Сократи первый абзац.");
    expect(
      within(dialog).getByRole("button", { name: AI_EDIT_APPLY_LABEL }),
    ).toBeEnabled();

    server.textResponse = null;
    fireEvent.click(
      within(dialog).getByRole("button", { name: AI_EDIT_RETRY_LABEL }),
    );
    expect(await within(dialog).findByText(AI_EDIT_BEFORE_LABEL)).toBeInTheDocument();
    const requests = server.callsTo(EDITS_TEXT_PATH);
    expect(requests).toHaveLength(2);
    expect(requests[0]?.headers.get(IDEMPOTENCY_HEADER)).toBe(
      requests[1]?.headers.get(IDEMPOTENCY_HEADER),
    );
    cleanup();

    const busyServer = new FakeEditServer();
    busyServer.textResponse = () => apiError(409, "busy", "Запрос уже выполняется.");
    renderAi({ server: busyServer });
    const busyDialog = await openAiFromChapter();
    const busyField = await switchToText(busyDialog);
    fireEvent.change(busyField, { target: { value: "Сократи абзац." } });
    fireEvent.click(
      within(busyDialog).getByRole("button", { name: AI_EDIT_APPLY_LABEL }),
    );
    expect(await within(busyDialog).findByText(AI_EDIT_BUSY_MESSAGE)).toBeInTheDocument();
    expect(busyField).toHaveValue("Сократи абзац.");
  });

  it("ошибка голосовой отправки сохраняет запись и повторяет с тем же ключом", async () => {
    const server = new FakeEditServer();
    const harness = createRecorderHarness();
    const uploader = new FakeEditUploader();
    renderAi({ server, recorder: harness.recorder, uploader });
    const dialog = await openAiFromChapter();
    fireEvent.click(
      within(dialog).getByRole("button", { name: AI_EDIT_RECORD_START }),
    );
    fireEvent.click(
      await within(dialog).findByRole("button", {
        name: AI_EDIT_RECORD_STOP,
      }),
    );
    await waitFor(() => {
      expect(uploader.calls).toHaveLength(1);
    });
    await act(async () => {
      uploader.fail(
        new ApiError(502, "asr_failed", "Не удалось расшифровать аудио."),
      );
    });
    expect(
      await within(dialog).findByText("Не удалось расшифровать аудио."),
    ).toBeInTheDocument();

    fireEvent.click(
      within(dialog).getByRole("button", { name: AI_EDIT_RETRY_LABEL }),
    );
    await waitFor(() => {
      expect(uploader.calls).toHaveLength(2);
    });
    expect(uploader.calls[1]?.request.idempotencyKey).toBe(
      uploader.calls[0]?.request.idempotencyKey,
    );
    const preview = previewResponse();
    server.registerPreview(preview);
    await act(async () => {
      uploader.succeed(preview);
    });
    expect(await within(dialog).findByText(AI_EDIT_BEFORE_LABEL)).toBeInTheDocument();
  });
});

describe("AiEditOverlay: загрузка, ошибки чтения и лимиты голоса", () => {
  it("показывает «Загрузка главы…», затем ошибку с повтором; 404 — «Не найдено.» без активации", async () => {
    const server = new FakeEditServer();
    server.chapterGate = deferred<void>();
    renderAi({ server });
    const trigger = screen.getByRole("button", {
      name: "Открыть ИИ-правку абзаца",
    });
    fireEvent.click(trigger);
    const dialog = await screen.findByRole("dialog", {
      name: AI_EDIT_OVERLAY_TITLE,
    });
    expect(within(dialog).getByRole("status")).toHaveTextContent(
      AI_EDIT_LOADING,
    );
    await act(async () => {
      server.chapterGate?.resolve();
      await Promise.resolve();
    });
    expect(
      await within(dialog).findByRole("tab", { name: AI_EDIT_TAB_TEXT }),
    ).toBeInTheDocument();
    expect(server.callsTo(`/api/chapters/${EDIT_CHAPTER_ID}/activate`)).toHaveLength(1);
    cleanup();

    const missing = new FakeEditServer();
    missing.chapterResponse = () =>
      apiError(404, "not_found", "Не найдено.");
    renderAi({ server: missing });
    fireEvent.click(
      screen.getByRole("button", { name: "Открыть ИИ-правку абзаца" }),
    );
    const notFoundDialog = await screen.findByRole("dialog", {
      name: AI_EDIT_OVERLAY_TITLE,
    });
    expect(await within(notFoundDialog).findByText(AI_EDIT_NOT_FOUND)).toBeInTheDocument();
    expect(
      within(notFoundDialog).getByText(AI_EDIT_NOT_FOUND_MESSAGE),
    ).toBeInTheDocument();
    expect(
      within(notFoundDialog).queryByRole("button", { name: AI_EDIT_RETRY_LABEL }),
    ).toBeNull();
    expect(
      missing.calls.some((call) => call.url.includes("/activate")),
    ).toBe(false);
    cleanup();

    const failing = new FakeEditServer();
    failing.chapterResponse = () =>
      apiError(503, "tma_unavailable", "Сервис временно недоступен.");
    renderAi({ server: failing });
    fireEvent.click(
      screen.getByRole("button", { name: "Открыть ИИ-правку абзаца" }),
    );
    const errorDialog = await screen.findByRole("dialog", {
      name: AI_EDIT_OVERLAY_TITLE,
    });
    const alert = await within(errorDialog).findByRole("alert");
    expect(alert).toHaveTextContent("Сервис временно недоступен.");
    failing.chapterResponse = null;
    fireEvent.click(
      within(alert).getByRole("button", { name: AI_EDIT_RETRY_LABEL }),
    );
    expect(
      await within(errorDialog).findByRole("tab", { name: AI_EDIT_TAB_TEXT }),
    ).toBeInTheDocument();
  });

  it("ошибка активации показывает русский текст и повтор, не отправляя правку до активации", async () => {
    const server = new FakeEditServer();
    const original = server.fetch;
    let failed = false;
    server.fetch = async (input, init) => {
      if (String(input).endsWith("/activate") && !failed) {
        failed = true;
        return apiError(500, "internal_error", "Внутренняя ошибка сервиса.");
      }
      return original(input, init);
    };
    renderAi({ server });
    fireEvent.click(
      screen.getByRole("button", { name: "Открыть ИИ-правку абзаца" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: AI_EDIT_OVERLAY_TITLE,
    });
    const alert = await within(dialog).findByRole("alert");
    expect(alert).toHaveTextContent("Внутренняя ошибка сервиса.");
    expect(server.calls.some((call) => call.url.startsWith("/api/edits"))).toBe(false);

    fireEvent.click(
      within(alert).getByRole("button", { name: AI_EDIT_RETRY_LABEL }),
    );
    expect(
      await within(dialog).findByRole("tab", { name: AI_EDIT_TAB_TEXT }),
    ).toBeInTheDocument();
    expect(server.calls.some((call) => call.url.startsWith("/api/edits"))).toBe(false);
  });

  it("голосовая инструкция не останавливается на 10-й минуте и не показывает лимит 10 минут", async () => {
    const server = new FakeEditServer();
    const harness = createRecorderHarness();
    const uploader = new FakeEditUploader();
    renderAi({ server, recorder: harness.recorder, uploader });
    const dialog = await openAiFromChapter();
    await within(dialog).findByRole("button", { name: AI_EDIT_RECORD_START });

    vi.useFakeTimers();
    try {
      fireEvent.click(
        within(dialog).getByRole("button", { name: AI_EDIT_RECORD_START }),
      );
      await act(async () => {
        await Promise.resolve();
      });
      await act(async () => {
        vi.advanceTimersByTime(610_000);
      });
      expect(
        within(dialog).getByRole("timer", { name: "Длительность записи" }),
      ).toHaveTextContent("10:10");
      expect(within(dialog).queryByText(/10 минут|До лимита|осталось 30/u)).toBeNull();
      expect(uploader.calls).toHaveLength(0);
      expect(
        within(dialog).getByRole("button", { name: AI_EDIT_RECORD_STOP }),
      ).toBeEnabled();

      fireEvent.click(
        within(dialog).getByRole("button", { name: AI_EDIT_RECORD_STOP }),
      );
      await act(async () => {
        await Promise.resolve();
      });
      expect(uploader.calls).toHaveLength(1);
      expect(uploader.last().request.durationSec).toBe(610);
    } finally {
      vi.useRealTimers();
    }
  });

  it("закрытие во время текстовой инструкции обрывает запрос и не открывает предпросмотр", async () => {
    const server = new FakeEditServer();
    server.textGate = deferred<void>();
    renderAi({ server });
    const dialog = await openAiFromChapter();
    const field = await switchToText(dialog);
    fireEvent.change(field, { target: { value: "Сократи первый абзац." } });
    fireEvent.click(within(dialog).getByRole("button", { name: AI_EDIT_APPLY_LABEL }));
    const [request] = server.callsTo(EDITS_TEXT_PATH);
    expect(request).toBeDefined();

    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: AI_EDIT_OVERLAY_TITLE })).toBeNull();
    });
    await waitFor(() => {
      expect(request?.signal?.aborted).toBe(true);
    });
    await act(async () => {
      server.textGate?.resolve();
      await Promise.resolve();
    });
    expect(await screen.findByRole("dialog", { name: CHAPTER_TITLE })).toBeInTheDocument();
    expect(screen.queryByText(AI_EDIT_BEFORE_LABEL)).toBeNull();
  });
});

describe("AiEditOverlay: активация, решение и ошибки", () => {
  it("активирует книгу, затем главу и только потом отправляет инструкцию", async () => {
    const server = new FakeEditServer({ activeChapterId: null });
    server.book.isActive = false;
    renderAi({ server });
    const dialog = await openAiFromChapter();
    const field = await switchToText(dialog);
    fireEvent.change(field, { target: { value: "Сократи первый абзац." } });
    fireEvent.click(within(dialog).getByRole("button", { name: AI_EDIT_APPLY_LABEL }));
    await within(dialog).findByText(AI_EDIT_BEFORE_LABEL);

    const bookCall = server.calls.findIndex(
      (call) => call.url === `/api/books/${EDIT_BOOK_ID}/activate`,
    );
    const chapterCall = server.calls.findIndex(
      (call) => call.url === `/api/chapters/${EDIT_CHAPTER_ID}/activate`,
    );
    const editCall = server.calls.findIndex(
      (call) => call.url === EDITS_TEXT_PATH,
    );
    expect(bookCall).toBeGreaterThanOrEqual(0);
    expect(chapterCall).toBeGreaterThan(bookCall);
    expect(editCall).toBeGreaterThan(chapterCall);
  });

  it("«Применить» меняет текст, возвращает в главу, обновляет кэши и показывает тост «Глава поправлена» + «Отменить» (6,5 с), откат возвращает главу", async () => {
    const setTimeoutSpy = vi.spyOn(window, "setTimeout");
    const server = new FakeEditServer();
    server.registerPreview(previewResponse());
    const queryClient = createAppQueryClient();
    const structure: ChapterStructure = {
      book: { ...server.book },
      activeChapterId: EDIT_CHAPTER_ID,
      chapters: [
        {
          id: EDIT_CHAPTER_ID,
          title: CHAPTER_TITLE,
          position: 0,
          wordCount: 6,
        },
      ],
      totalWords: 6,
    };
    queryClient.setQueryData(queryKeys.structure(EDIT_BOOK_ID), structure);
    renderAi({ server, queryClient });
    const dialog = await openAiFromChapter();
    await proposeText(dialog);

    fireEvent.click(within(dialog).getByRole("button", { name: AI_EDIT_APPLY_LABEL }));
    const toastText = await screen.findByText(AI_EDIT_APPLIED_TOAST);
    expect(toastText.closest(".desk-toast")).toHaveAttribute("role", "status");
    expect(screen.queryByRole("dialog", { name: AI_EDIT_OVERLAY_TITLE })).toBeNull();
    expect(server.callsTo(`/api/edits/${EDIT_ID}/apply`)).toHaveLength(1);
    await waitFor(() => {
      expect(
        setTimeoutSpy.mock.calls.some(
          ([, delay]) => delay === TOAST_ACTION_DURATION_MS,
        ),
      ).toBe(true);
    });
    expect(TOAST_ACTION_DURATION_MS).toBe(6500);

    const undoButton = screen.getByRole("button", { name: AI_EDIT_UNDO_LABEL });
    expect(undoButton).toHaveClass("desk-toast__action");

    const chapter = await screen.findByRole("dialog", { name: CHAPTER_TITLE });
    expect(
      await within(chapter).findByRole("button", { name: "Первый абзац главы." }),
    ).toBeInTheDocument();
    expect(within(chapter).queryByRole("button", { name: PARAGRAPHS[1]! })).toBeNull();
    expect(within(chapter).getByText(`3 слова · ${BOOK_TITLE}`)).toBeInTheDocument();
    expect(
      queryClient.getQueryData<{ chapter: { text: string; wordCount: number } }>(
        queryKeys.chapter(EDIT_CHAPTER_ID),
      )?.chapter.text,
    ).toBe("Первый абзац главы.");
    const cachedStructure = queryClient.getQueryData<ChapterStructure>(
      queryKeys.structure(EDIT_BOOK_ID),
    );
    expect(cachedStructure?.chapters[0]?.wordCount).toBe(3);
    expect(cachedStructure?.totalWords).toBe(3);

    fireEvent.click(undoButton);
    expect(await screen.findByText(AI_EDIT_UNDO_DONE_TOAST)).toBeInTheDocument();
    expect(server.callsTo("/api/edits/undo")).toHaveLength(1);
    expect(server.chapters[0]?.text).toBe(CHAPTER_TEXT);
    await waitFor(() => {
      const restoredStructure = queryClient.getQueryData<ChapterStructure>(
        queryKeys.structure(EDIT_BOOK_ID),
      );
      expect(restoredStructure?.chapters[0]?.wordCount).toBe(6);
      expect(restoredStructure?.totalWords).toBe(6);
    });
    const undoChapter = await screen.findByRole("dialog", { name: CHAPTER_TITLE });
    expect(
      await within(undoChapter).findByRole("button", { name: PARAGRAPHS[0]! }),
    ).toBeInTheDocument();
    expect(
      within(undoChapter).getByRole("button", { name: PARAGRAPHS[1]! }),
    ).toBeInTheDocument();
    expect(
      queryClient.getQueryData<{ chapter: { text: string } }>(
        queryKeys.chapter(EDIT_CHAPTER_ID),
      )?.chapter.text,
    ).toBe(CHAPTER_TEXT);
  });

  it("«Отмена» в предпросмотре вызывает reject, не меняет главу и возвращает в главу", async () => {
    const server = new FakeEditServer();
    server.registerPreview(previewResponse());
    renderAi({ server });
    const dialog = await openAiFromChapter();
    await proposeText(dialog);

    fireEvent.click(within(dialog).getByRole("button", { name: AI_EDIT_CANCEL_LABEL }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: AI_EDIT_OVERLAY_TITLE })).toBeNull();
    });
    expect(server.callsTo(`/api/edits/${EDIT_ID}/reject`)).toHaveLength(1);
    expect(server.chapters[0]?.text).toBe(CHAPTER_TEXT);
    expect(await screen.findByRole("dialog", { name: CHAPTER_TITLE })).toBeInTheDocument();
  });

  it("Escape и фон в предпросмотре тоже отклоняют план, а без предпросмотра просто закрывают", async () => {
    const server = new FakeEditServer();
    server.registerPreview(previewResponse());
    renderAi({ server });
    let dialog = await openAiFromChapter();
    await proposeText(dialog);
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: AI_EDIT_OVERLAY_TITLE })).toBeNull();
    });
    expect(server.callsTo(`/api/edits/${EDIT_ID}/reject`)).toHaveLength(1);
    cleanup();

    const server2 = new FakeEditServer();
    renderAi({ server: server2 });
    dialog = await openAiFromChapter();
    const backdrop = dialog.parentElement!.querySelector(".desk-overlay__backdrop")!;
    fireEvent.click(backdrop);
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: AI_EDIT_OVERLAY_TITLE })).toBeNull();
    });
    expect(server2.calls.some((call) => call.url.includes("/reject"))).toBe(false);
    expect(server2.calls.some((call) => call.url.includes("/apply"))).toBe(false);
  });

  it("409 edit_stale/edit_already_decided/no_active_chapter и сеть показывают русский текст, сохраняют инструкцию и дают повторить/построить заново", async () => {
    const cases: ReadonlyArray<{
      readonly status: number;
      readonly code: string;
      readonly message: string;
      readonly retrySucceeds?: boolean;
    }> = [
      {
        status: 409,
        code: "edit_stale",
        message: "Глава изменилась после предпросмотра. Постройте правку заново.",
        retrySucceeds: true,
      },
      {
        status: 409,
        code: "edit_already_decided",
        message: "Решение по правке уже принято.",
      },
      {
        status: 409,
        code: "no_active_chapter",
        message: "Сначала выберите главу.",
      },
      {
        status: 0,
        code: "network_error",
        message: "Нет соединения с сервером. Проверьте сеть.",
      },
    ];

    for (const item of cases) {
      cleanup();
      const server = new FakeEditServer();
      server.registerPreview(previewResponse());
      renderAi({ server });
      const dialog = await openAiFromChapter();
      const field = await switchToText(dialog);
      fireEvent.change(field, { target: { value: "Сократи первый абзац." } });
      fireEvent.click(within(dialog).getByRole("button", { name: AI_EDIT_APPLY_LABEL }));
      await within(dialog).findByText(AI_EDIT_BEFORE_LABEL);

      if (item.code === "network_error") {
        const original = server.fetch;
        server.fetch = async (input, init) => {
          if (String(input) === `/api/edits/${EDIT_ID}/apply`) {
            throw new TypeError("network down");
          }
          return original(input, init);
        };
      } else {
        server.applyResponse = apiError(item.status, item.code, item.message);
      }
      fireEvent.click(within(dialog).getByRole("button", { name: AI_EDIT_APPLY_LABEL }));

      expect(await within(dialog).findByText(item.message), item.code).toBeInTheDocument();
      expect(screen.getByRole("dialog", { name: AI_EDIT_OVERLAY_TITLE })).toBeInTheDocument();
      expect(within(dialog).getByText(AI_EDIT_BEFORE_LABEL)).toBeInTheDocument();
      expect(within(dialog).getByText(AI_EDIT_AFTER_LABEL)).toBeInTheDocument();
      expect(field).toHaveValue("Сократи первый абзац.");
      expect(server.chapters[0]?.text).toBe(CHAPTER_TEXT);

      if (item.retrySucceeds === true) {
        server.applyResponse = null;
        // «Построить правку заново» возвращает к инструкции без потери текста.
        fireEvent.click(
          within(dialog).getByRole("button", { name: AI_EDIT_REBUILD_LABEL }),
        );
        expect(within(dialog).queryByText(AI_EDIT_BEFORE_LABEL)).toBeNull();
        expect(field).toHaveValue("Сократи первый абзац.");
        fireEvent.click(within(dialog).getByRole("button", { name: AI_EDIT_APPLY_LABEL }));
        await within(dialog).findByText(AI_EDIT_BEFORE_LABEL);
        fireEvent.click(within(dialog).getByRole("button", { name: AI_EDIT_APPLY_LABEL }));
        await waitFor(() => {
          expect(
            screen.queryByRole("dialog", { name: AI_EDIT_OVERLAY_TITLE }),
          ).toBeNull();
        });
        expect(server.chapters[0]?.text).toBe("Первый абзац главы.");
      }
    }
  });

  it("ошибка reject оставляет предпросмотр и даёт повторить", async () => {
    const server = new FakeEditServer();
    server.registerPreview(previewResponse());
    server.rejectResponse = apiError(
      409,
      "edit_already_decided",
      "Решение по правке уже принято.",
    );
    renderAi({ server });
    const dialog = await openAiFromChapter();
    await proposeText(dialog);
    fireEvent.click(within(dialog).getByRole("button", { name: AI_EDIT_CANCEL_LABEL }));
    expect(
      await within(dialog).findByText("Решение по правке уже принято."),
    ).toBeInTheDocument();
    expect(within(dialog).getByText(AI_EDIT_BEFORE_LABEL)).toBeInTheDocument();
    expect(server.chapters[0]?.text).toBe(CHAPTER_TEXT);

    server.rejectResponse = null;
    fireEvent.click(within(dialog).getByRole("button", { name: AI_EDIT_RETRY_LABEL }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: AI_EDIT_OVERLAY_TITLE })).toBeNull();
    });
    expect(server.callsTo(`/api/edits/${EDIT_ID}/reject`)).toHaveLength(2);
    expect(server.chapters[0]?.text).toBe(CHAPTER_TEXT);
  });

  it("ошибки отмены nothing_to_undo/chapter_changed/no_active_chapter показывают русский тост и не меняют главу молча", async () => {
    const cases: ReadonlyArray<{ readonly code: string; readonly message: string }> = [
      { code: "nothing_to_undo", message: "Нечего отменять." },
      {
        code: "chapter_changed",
        message: "Глава изменилась после правки. Отмена невозможна.",
      },
      { code: "no_active_chapter", message: "Сначала выберите главу." },
    ];

    for (const item of cases) {
      cleanup();
      const server = new FakeEditServer();
      server.registerPreview(previewResponse());
      server.undoResponse = apiError(409, item.code, item.message);
      renderAi({ server });
      const dialog = await openAiFromChapter();
      await proposeText(dialog);
      fireEvent.click(within(dialog).getByRole("button", { name: AI_EDIT_APPLY_LABEL }));
      await screen.findByText(AI_EDIT_APPLIED_TOAST);
      fireEvent.click(screen.getByRole("button", { name: AI_EDIT_UNDO_LABEL }));

      const errorToast = await screen.findByRole("alert");
      expect(errorToast, item.code).toHaveTextContent(item.message);
      expect(server.chapters[0]?.text, item.code).toBe("Первый абзац главы.");
      expect(
        screen.queryByRole("dialog", { name: AI_EDIT_OVERLAY_TITLE }),
      ).toBeNull();
    }
  });

  it("фокус удерживается в диалоге, Tab не выходит наружу, возврат фокуса — на триггер", async () => {
    const { server } = renderAi();
    const trigger = screen.getByRole("button", { name: "Открыть ИИ-правку абзаца" });
    trigger.focus();
    fireEvent.click(trigger);
    const dialog = await screen.findByRole("dialog", { name: AI_EDIT_OVERLAY_TITLE });
    await within(dialog).findByRole("tab", { name: AI_EDIT_TAB_TEXT });
    expect(dialog.contains(document.activeElement)).toBe(true);

    const focusables = within(dialog).getAllByRole("tab");
    fireEvent.keyDown(document, { key: "Tab" });
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(document.activeElement).not.toBe(document.body);
    expect(focusables.length).toBe(2);

    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: AI_EDIT_OVERLAY_TITLE })).toBeNull();
    });
    expect(trigger).toHaveFocus();
    expect(server.calls.some((call) => call.url.includes("/reject"))).toBe(false);
  });
});

describe("AiEditOverlay: clearPreview отклоняет старый proposed", () => {
  it("смена инструкции при открытом предпросмотре шлёт один reject и очищает предпросмотр", async () => {
    const server = new FakeEditServer();
    renderAi({ server });
    const dialog = await openAiFromChapter();
    await proposeText(dialog);
    const field = within(dialog).getByRole("textbox", {
      name: AI_EDIT_FIELD_LABEL,
    }) as HTMLTextAreaElement;
    expect(within(dialog).getByText(AI_EDIT_BEFORE_LABEL)).toBeInTheDocument();
    expect(within(dialog).getByText(AI_EDIT_AFTER_LABEL)).toBeInTheDocument();

    fireEvent.change(field, { target: { value: "Сократи второй абзац." } });
    expect(within(dialog).queryByText(AI_EDIT_BEFORE_LABEL)).toBeNull();
    expect(within(dialog).queryByText(AI_EDIT_AFTER_LABEL)).toBeNull();
    expect(field).toHaveValue("Сократи второй абзац.");
    await waitFor(() => {
      expect(server.callsTo(`/api/edits/${EDIT_ID}/reject`)).toHaveLength(1);
    });

    // Быстрые повторные изменения инструкции не дублируют reject.
    fireEvent.change(field, { target: { value: "Сократи третий абзац." } });
    fireEvent.change(field, { target: { value: "Сократи второй абзац." } });
    await act(async () => {
      await Promise.resolve();
    });
    const rejectCalls = server.callsTo(`/api/edits/${EDIT_ID}/reject`);
    expect(rejectCalls).toHaveLength(1);
    expect(rejectCalls[0]?.method).toBe("POST");
    expect(server.chapters[0]?.text).toBe(CHAPTER_TEXT);
    expect(server.calls.some((call) => call.url.endsWith("/apply"))).toBe(false);
  });

  it("старт новой записи отклоняет старый предпросмотр", async () => {
    const server = new FakeEditServer();
    const harness = createRecorderHarness();
    const uploader = new FakeEditUploader();
    renderAi({ server, recorder: harness.recorder, uploader });
    const dialog = await openAiFromChapter();
    await proposeText(dialog);
    expect(within(dialog).getByText(AI_EDIT_BEFORE_LABEL)).toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole("tab", { name: AI_EDIT_TAB_VOICE }));
    fireEvent.click(
      within(dialog).getByRole("button", { name: AI_EDIT_RECORD_START }),
    );
    expect(
      await within(dialog).findByRole("button", {
        name: AI_EDIT_RECORD_CANCEL,
      }),
    ).toBeInTheDocument();
    expect(within(dialog).queryByText(AI_EDIT_BEFORE_LABEL)).toBeNull();
    await waitFor(() => {
      expect(server.callsTo(`/api/edits/${EDIT_ID}/reject`)).toHaveLength(1);
    });
    expect(server.chapters[0]?.text).toBe(CHAPTER_TEXT);

    fireEvent.click(
      within(dialog).getByRole("button", { name: AI_EDIT_RECORD_CANCEL }),
    );
  });

  it("rebuildPreview отклоняет старый предпросмотр и сбрасывает ошибку решения", async () => {
    const server = new FakeEditServer();
    server.registerPreview(previewResponse());
    server.applyResponse = apiError(
      409,
      "edit_stale",
      "Глава изменилась после предпросмотра. Постройте правку заново.",
    );
    renderAi({ server });
    const dialog = await openAiFromChapter();
    await proposeText(dialog);
    fireEvent.click(
      within(dialog).getByRole("button", { name: AI_EDIT_APPLY_LABEL }),
    );
    expect(
      await within(dialog).findByText(
        "Глава изменилась после предпросмотра. Постройте правку заново.",
      ),
    ).toBeInTheDocument();
    expect(within(dialog).getByText(AI_EDIT_BEFORE_LABEL)).toBeInTheDocument();

    server.applyResponse = null;
    fireEvent.click(
      within(dialog).getByRole("button", { name: AI_EDIT_REBUILD_LABEL }),
    );
    expect(within(dialog).queryByText(AI_EDIT_BEFORE_LABEL)).toBeNull();
    expect(within(dialog).queryByRole("alert")).toBeNull();
    await waitFor(() => {
      expect(server.callsTo(`/api/edits/${EDIT_ID}/reject`)).toHaveLength(1);
    });
    expect(server.chapters[0]?.text).toBe(CHAPTER_TEXT);
    expect(server.callsTo(`/api/edits/${EDIT_ID}/apply`)).toHaveLength(1);
  });

  it("без предпросмотра reject не отправляется", async () => {
    const server = new FakeEditServer();
    const harness = createRecorderHarness();
    const uploader = new FakeEditUploader();
    renderAi({ server, recorder: harness.recorder, uploader });
    const dialog = await openAiFromChapter();
    const field = await switchToText(dialog);
    fireEvent.change(field, { target: { value: "Сократи первый абзац." } });
    fireEvent.click(within(dialog).getByRole("tab", { name: AI_EDIT_TAB_VOICE }));
    fireEvent.click(
      within(dialog).getByRole("button", { name: AI_EDIT_RECORD_START }),
    );
    expect(
      await within(dialog).findByRole("button", {
        name: AI_EDIT_RECORD_CANCEL,
      }),
    ).toBeInTheDocument();
    fireEvent.click(
      within(dialog).getByRole("button", { name: AI_EDIT_RECORD_CANCEL }),
    );
    await act(async () => {
      await Promise.resolve();
    });
    expect(server.calls.some((call) => call.url.includes("/reject"))).toBe(false);
    expect(server.callsTo(`/api/edits/${EDIT_ID}/reject`)).toHaveLength(0);
  });

  it("ошибка reject не ломает новую инструкцию и запись и не показывает ложное применение", async () => {
    const server = new FakeEditServer();
    const harness = createRecorderHarness();
    const uploader = new FakeEditUploader();
    server.registerPreview(previewResponse());
    server.rejectResponse = apiError(
      503,
      "tma_unavailable",
      "Сервис временно недоступен.",
    );
    renderAi({ server, recorder: harness.recorder, uploader });
    const dialog = await openAiFromChapter();
    await proposeText(dialog);
    const field = within(dialog).getByRole("textbox", {
      name: AI_EDIT_FIELD_LABEL,
    }) as HTMLTextAreaElement;
    fireEvent.change(field, { target: { value: "Сократи второй абзац." } });
    await waitFor(() => {
      expect(server.callsTo(`/api/edits/${EDIT_ID}/reject`)).toHaveLength(1);
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(within(dialog).queryByText(AI_EDIT_BEFORE_LABEL)).toBeNull();
    expect(within(dialog).queryByRole("alert")).toBeNull();
    expect(
      within(dialog).queryByText("Сервис временно недоступен."),
    ).toBeNull();
    expect(server.chapters[0]?.text).toBe(CHAPTER_TEXT);
    expect(server.calls.some((call) => call.url.endsWith("/apply"))).toBe(false);

    // Новая инструкция строится как обычно, несмотря на ошибку reject.
    server.rejectResponse = null;
    fireEvent.click(
      within(dialog).getByRole("button", { name: AI_EDIT_APPLY_LABEL }),
    );
    expect(
      await within(dialog).findByText(AI_EDIT_BEFORE_LABEL),
    ).toBeInTheDocument();
    expect(server.callsTo(EDITS_TEXT_PATH)).toHaveLength(2);
    cleanup();

    // Старт новой записи при ошибке reject тоже не блокируется.
    const voiceServer = new FakeEditServer();
    voiceServer.registerPreview(previewResponse());
    voiceServer.rejectResponse = apiError(
      503,
      "tma_unavailable",
      "Сервис временно недоступен.",
    );
    const voiceHarness = createRecorderHarness();
    renderAi({
      server: voiceServer,
      recorder: voiceHarness.recorder,
      uploader: new FakeEditUploader(),
    });
    const voiceDialog = await openAiFromChapter();
    await proposeText(voiceDialog);
    fireEvent.click(
      within(voiceDialog).getByRole("tab", { name: AI_EDIT_TAB_VOICE }),
    );
    fireEvent.click(
      within(voiceDialog).getByRole("button", { name: AI_EDIT_RECORD_START }),
    );
    expect(
      await within(voiceDialog).findByRole("button", {
        name: AI_EDIT_RECORD_CANCEL,
      }),
    ).toBeInTheDocument();
    expect(
      within(voiceDialog).queryByText(AI_EDIT_BEFORE_LABEL),
    ).toBeNull();
    await waitFor(() => {
      expect(
        voiceServer.callsTo(`/api/edits/${EDIT_ID}/reject`),
      ).toHaveLength(1);
    });
    expect(voiceServer.chapters[0]?.text).toBe(CHAPTER_TEXT);
    fireEvent.click(
      within(voiceDialog).getByRole("button", { name: AI_EDIT_RECORD_CANCEL }),
    );
  });
});

describe("AiEditOverlay: стили, длинный текст и доступность", () => {
  it("держит зоны ≥44 px, прокрутку карточки без обрезки, reduced-motion и токены", () => {
    expect(cssRule(".ai-edit")).toMatch(/min-width:\s*0/u);
    expect(cssRule(".ai-edit")).toMatch(/min-height:\s*0/u);
    expect(cssRule(".ai-edit__input")).toMatch(/min-height:\s*calc\(var\(--tap-min\)/u);
    expect(cssRule(".ai-edit__input")).toMatch(/overflow-wrap:\s*anywhere/u);
    expect(cssRule(".ai-edit__row > .desk-button")).toMatch(
      /min-height:\s*var\(--tap-min\)/u,
    );
    expect(cssRule(".ai-edit__actions > .desk-button")).toMatch(
      /min-height:\s*var\(--tap-min\)/u,
    );
    expect(cssRule(".ai-edit__actions")).toMatch(/grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/u);
    expect(cssRule(".ai-edit__card")).toMatch(/min-width:\s*0/u);
    expect(cssRule(".ai-edit__card")).toMatch(/border-radius:\s*var\(--radius-card\)/u);
    expect(cssRule(".ai-edit__card-text")).toMatch(/white-space:\s*pre-wrap/u);
    expect(cssRule(".ai-edit__card-text")).toMatch(/overflow-y:\s*auto/u);
    expect(cssRule(".ai-edit__card-text")).toMatch(/max-height:[^;]+;/u);
    expect(cssRule(".ai-edit__card-text")).not.toMatch(/overflow:\s*hidden|text-overflow/u);
    expect(cssRule(".ai-edit__card-text")).toMatch(/overflow-wrap:\s*anywhere/u);
    expect(cssRule(".ai-edit .tabs__panel[hidden]")).toMatch(/display:\s*none/u);
    expect(CSS).toMatch(/@media \(prefers-reduced-motion: reduce\)/u);
    expect(CSS).toMatch(/\.desk-button:active:not\(:disabled\)/u);
    expect(CSS).toMatch(/\.desk-wave__bar/u);
    expect(SOURCE).not.toMatch(/animation:|@keyframes/u);
  });

  it("показывает длинный текст «До»/«После» без обрезки и без innerHTML/утечек", async () => {
    const before = Array.from(
      { length: 200 },
      (_, index) => `Строка ${index + 1}: длинный абзац правки.`,
    ).join("\n\n");
    const after = "Короткий абзац.";
    const server = new FakeEditServer({ before, after });
    renderAi({ server });
    const dialog = await openAiFromChapter();
    await proposeText(dialog);
    const texts = [
      ...dialog.querySelectorAll<HTMLElement>(".ai-edit__card-text"),
    ];
    expect(texts).toHaveLength(2);
    expect(texts[0]?.textContent).toBe(before);
    expect(texts[1]?.textContent).toBe(after);
    expect(texts[0]?.textContent?.split("\n\n")).toHaveLength(200);
    expect(dialog.querySelector("[style]")).toBeNull();
    expect(document.documentElement.outerHTML).not.toContain(TEST_INIT_DATA);
    expect(SOURCE).not.toMatch(/innerHTML|dangerouslySetInnerHTML|outerHTML/u);
  });
});

describe("AiEditOverlay: разбор id возобновлённой правки", () => {
  it("принимает только UUID после префикса и отвергает строку с дефисами", () => {
    expect(parseAiEditPreviewOverlayId(`ai-edit-preview:${EDIT_ID}`)).toBe(
      EDIT_ID,
    );
    expect(parseAiEditPreviewOverlayId("ai-edit-preview:not-a-uuid")).toBeNull();
    expect(
      parseAiEditPreviewOverlayId("ai-edit-preview:foo-bar-baz-qux-quux"),
    ).toBeNull();
    expect(parseAiEditPreviewOverlayId("other:not-a-uuid")).toBeNull();
  });
});

/**
 * Офлайн-связка «Стола» с ручными правками, прикреплением, действиями главы
 * и чанками записи (specs/011-sofia-desk/spec.md FR-14, T-032).
 *
 * Каждый сценарий работает через настоящий `DeskOfflineProvider`, in-memory
 * `OutboxStorage`, фейковый API и события `online/offline` без сети:
 * - ручная правка главы/абзаца/листа сохраняется в очередь при обрыве и
 *   досылается с тем же `Idempotency-Key` без дублей;
 * - `409` показывает панель конфликта с «Повторить» (актуальная версия),
 *   «Скопировать текст» и явным удалением записи;
 * - прикрепление, перенос главы в книгу и возврат листом ставятся в очередь
 *   и автоматически отправляются при возврате сети;
 * - чанк записи уходит через сохранённый ключ и заголовки части/чанка.
 */
import {
  useCallback,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiClient } from "../api/client";
import { ApiClientProvider } from "../api/context";
import { createAppQueryClient } from "../api/query";
import { ToastHost, type ToastMessage } from "../components/ToastHost";
import { InMemoryOutboxStorage } from "../offline/outbox";
import { TelegramProvider } from "../telegram/context";
import type { TelegramContext } from "../telegram/adapter";
import { LampProvider } from "../theme/context";
import {
  fakeTelegramWithBack,
  jsonResponse,
  TEST_INIT_DATA,
} from "../test/fakes";
import {
  ChapterFakeServer,
  CHAPTER_ID,
  CHAPTER_TEXT,
} from "../test/chapter-fakes";
import { DraftsFakeServer, DRAFT_TEXT_ID_1 } from "../test/drafts-fakes";
import {
  ACTION_BOOK_A,
  ACTION_BOOK_B,
  ACTION_CHAPTER_A1,
  DeskActionFakeServer,
  actionFakeBooks,
} from "../test/desk-actions-fakes";
import {
  ActionSheet,
  ACTION_SHEET_TO_SHEET_LABEL,
  ACTION_SHEET_TO_SHEET_UNDO_LABEL,
  ACTION_SHEET_TITLE,
} from "./ActionSheet";
import { AttachPicker, ATTACH_PICKER_TITLE } from "./AttachPicker";
import { DeskOverlayStack, useDeskOverlays } from "./DeskOverlayStack";
import {
  MANUAL_CHAPTER_PLACEHOLDER,
  MANUAL_CHAPTER_TITLE,
  ManualChapterEdit,
  manualChapterOverlayId,
  parseManualChapterOverlayId,
} from "./ManualChapterEdit";
import {
  MANUAL_SHEET_PLACEHOLDER,
  MANUAL_SHEET_TITLE,
  ManualSheetEdit,
} from "./ManualSheetEdit";
import { MoveBookSheet } from "./MoveBookSheet";
import {
  DESK_LOCAL_SAVED_TOAST,
  DESK_OFFLINE_TOAST,
  DESK_ONLINE_SENT_TOAST,
  DeskOfflineProvider,
  useDeskOffline,
  type DeskOfflineEnvironment,
} from "./offline";
import {
  DeskOutboxConflictBar,
  OUTBOX_CONFLICT_COPY_LABEL,
  OUTBOX_CONFLICT_REMOVE_CONFIRM_LABEL,
  OUTBOX_CONFLICT_REMOVE_CONFIRM_MESSAGE,
  OUTBOX_CONFLICT_REMOVE_LABEL,
  OUTBOX_CONFLICT_RETRY_LABEL,
} from "./OutboxConflictBar";
import { enqueueAudioChunk } from "./record-uploads";
import type { AudioUploader } from "../api/upload";

const OWNER_A = "v1-aaaaaaaaaaaaaaaa";
const RECORDING_ID = "44444444-4444-4444-8444-444444444444";
const ATTACH_TEXT_ID = "55555555-5555-4555-8555-555555555555";
const ATTACH_CHAPTER_ID = "66666666-6666-4666-8666-666666666666";
const ATTACH_BOOK_ID = "77777777-7777-4777-8777-777777777777";
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

function telegramFor(ownerScope: string): TelegramContext {
  return { ...fakeTelegramWithBack(TEST_INIT_DATA), ownerScope };
}

function dispatchOffline(): void {
  act(() => {
    window.dispatchEvent(new Event("offline"));
  });
}

function dispatchOnline(): void {
  act(() => {
    window.dispatchEvent(new Event("online"));
  });
}

interface WrapperProps {
  readonly client: ApiClient;
  readonly queryClient: ReturnType<typeof createAppQueryClient>;
  readonly storage: InMemoryOutboxStorage;
  readonly environment?: DeskOfflineEnvironment | undefined;
  readonly onToast: (toast: Omit<ToastMessage, "id">) => void;
  readonly children: ReactNode;
}

function OfflineWrapper({
  client,
  queryClient,
  storage,
  environment,
  onToast,
  children,
}: WrapperProps): ReactNode {
  return (
    <LampProvider>
      <TelegramProvider context={telegramFor(OWNER_A)}>
        <ApiClientProvider client={client}>
          <QueryClientProvider client={queryClient}>
            <DeskOfflineProvider
              environment={{
                storage,
                eventTarget: window,
                ...environment,
              }}
              onToast={onToast}
            >
              {children}
              <DeskOutboxConflictBar />
            </DeskOfflineProvider>
          </QueryClientProvider>
        </ApiClientProvider>
      </TelegramProvider>
    </LampProvider>
  );
}

function OfflineTestShell({
  client,
  queryClient,
  storage,
  environment,
  children,
}: {
  readonly client: ApiClient;
  readonly queryClient: ReturnType<typeof createAppQueryClient>;
  readonly storage: InMemoryOutboxStorage;
  readonly environment?: DeskOfflineEnvironment | undefined;
  readonly children: (pushToast: (toast: Omit<ToastMessage, "id">) => void) => ReactNode;
}): ReactNode {
  const { pushToast, toastElement } = useToastController();
  return (
    <OfflineWrapper
      client={client}
      queryClient={queryClient}
      storage={storage}
      environment={environment}
      onToast={pushToast}
    >
      {children(pushToast)}
      {toastElement}
    </OfflineWrapper>
  );
}

function useToastController(): {
  readonly pushToast: (toast: Omit<ToastMessage, "id">) => void;
  readonly toastElement: ReactNode;
} {
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const seqRef = useRef(0);
  const pushToast = useCallback((next: Omit<ToastMessage, "id">) => {
    seqRef.current += 1;
    setToast({ id: `toast-${String(seqRef.current)}`, ...next });
  }, []);
  return {
    pushToast,
    toastElement: (
      <ToastHost
        toast={toast}
        onDismiss={(id) => {
          setToast((current) => (current?.id === id ? null : current));
        }}
      />
    ),
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/");
});

describe("DeskOffline: ручная правка главы и абзаца", () => {
  function ManualChapterHarness({
    server,
    storage,
    paragraphIndex,
    clipboard,
    environment,
  }: {
    readonly server: ChapterFakeServer;
    readonly storage: InMemoryOutboxStorage;
    readonly paragraphIndex?: number | undefined;
    readonly clipboard?: { writeText: (text: string) => Promise<void> | void } | undefined;
    readonly environment?: DeskOfflineEnvironment | undefined;
  }): ReactNode {
    const queryClient = useMemo(() => createAppQueryClient(), []);
    const client = useMemo(
      () =>
        new ApiClient({
          getInitData: () => TEST_INIT_DATA,
          fetchImpl: server.fetch as typeof fetch,
        }),
      [server],
    );
    const { pushToast, toastElement } = useToastController();
    function Opener(): ReactNode {
      const overlays = useDeskOverlays();
      return (
        <button
          type="button"
          onClick={() => {
            overlays.open(
              manualChapterOverlayId(CHAPTER_ID, paragraphIndex),
              { title: MANUAL_CHAPTER_TITLE, closeKind: "close" },
            );
          }}
        >
          Открыть правку
        </button>
      );
    }
    return (
      <OfflineWrapper
        client={client}
        queryClient={queryClient}
        storage={storage}
        environment={{
          ...(clipboard === undefined ? {} : { clipboard }),
          ...environment,
        }}
        onToast={pushToast}
      >
        <DeskOverlayStack
          renderOverlay={(entry) => {
            const parsed = parseManualChapterOverlayId(entry.id);
            if (parsed === null) {
              return null;
            }
            return (
              <ManualChapterEdit
                chapterId={parsed.chapterId}
                overlayId={entry.id}
                paragraphIndex={parsed.paragraphIndex}
                onToast={(text) => {
                  pushToast({ text });
                }}
                clipboard={clipboard}
              />
            );
          }}
        >
          <Opener />
        </DeskOverlayStack>
        {toastElement}
      </OfflineWrapper>
    );
  }

  it("сохраняет правку главы офлайн в очередь и досылает её при возврате сети с тем же ключом", async () => {
    const server = new ChapterFakeServer();
    const storage = new InMemoryOutboxStorage();
    const { unmount } = render(
      <ManualChapterHarness server={server} storage={storage} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Открыть правку" }));
    const field = (await screen.findByPlaceholderText(
      MANUAL_CHAPTER_PLACEHOLDER,
    )) as HTMLTextAreaElement;
    await waitFor(() => {
      expect(field).toHaveValue(CHAPTER_TEXT);
    });

    dispatchOffline();
    fireEvent.change(field, { target: { value: "Мой новый текст главы." } });
    fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));
    expect(await screen.findByText(DESK_LOCAL_SAVED_TOAST)).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.queryByPlaceholderText(MANUAL_CHAPTER_PLACEHOLDER)).toBeNull();
    });

    const queued = await storage.list(OWNER_A);
    expect(queued).toHaveLength(1);
    const record = queued[0]!;
    expect(record.kind).toBe("chapterTextEdit");
    expect(record.ownerScope).toBe(OWNER_A);
    expect(record.idempotencyKey).toMatch(UUID_PATTERN);
    expect(record.payload).toMatchObject({
      chapterId: CHAPTER_ID,
      scope: "chapter",
      text: "Мой новый текст главы.",
      expectedText: CHAPTER_TEXT,
      expectedUpdatedAt: "2026-02-14T10:00:00.000Z",
    });
    expect(server.callsTo(`/api/chapters/${CHAPTER_ID}/text`, "PATCH")).toHaveLength(0);

    dispatchOnline();
    expect(await screen.findByText(DESK_ONLINE_SENT_TOAST)).toBeInTheDocument();
    await waitFor(() => {
      expect(server.chapter.text).toBe("Мой новый текст главы.");
    });
    const patches = server.callsTo(`/api/chapters/${CHAPTER_ID}/text`, "PATCH");
    expect(patches).toHaveLength(1);
    expect(patches[0]!.headers.get("Idempotency-Key")).toBe(
      record.idempotencyKey,
    );
    expect(JSON.parse(patches[0]!.body ?? "{}")).toMatchObject({
      scope: "chapter",
      text: "Мой новый текст главы.",
    });
    expect(await storage.list(OWNER_A)).toHaveLength(0);

    dispatchOnline();
    await act(async () => {
      await Promise.resolve();
    });
    expect(server.callsTo(`/api/chapters/${CHAPTER_ID}/text`, "PATCH")).toHaveLength(1);
    unmount();
  });

  it("сохраняет правку абзаца офлайн с paragraphIndex и абзацным текстом", async () => {
    const server = new ChapterFakeServer();
    const storage = new InMemoryOutboxStorage();
    render(
      <ManualChapterHarness
        server={server}
        storage={storage}
        paragraphIndex={1}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Открыть правку" }));
    const field = (await screen.findByPlaceholderText(
      MANUAL_CHAPTER_PLACEHOLDER,
    )) as HTMLTextAreaElement;
    await waitFor(() => {
      expect(field).toHaveValue("Второй абзац главы про веранду.");
    });
    dispatchOffline();
    fireEvent.change(field, { target: { value: "Новый второй абзац." } });
    fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));
    await screen.findByText(DESK_LOCAL_SAVED_TOAST);

    const record = (await storage.list(OWNER_A))[0]!;
    expect(record.payload).toMatchObject({
      chapterId: CHAPTER_ID,
      scope: "paragraph",
      paragraphIndex: 1,
      paragraphText: "Новый второй абзац.",
    });

    dispatchOnline();
    await screen.findByText(DESK_ONLINE_SENT_TOAST);
    await waitFor(() => {
      expect(server.chapter.text).toBe(
        "Первый абзац главы с поездом.\n\nНовый второй абзац.",
      );
    });
    const patches = server.callsTo(`/api/chapters/${CHAPTER_ID}/text`, "PATCH");
    expect(patches).toHaveLength(1);
    expect(patches[0]!.headers.get("Idempotency-Key")).toBe(
      record.idempotencyKey,
    );
    expect(JSON.parse(patches[0]!.body ?? "{}")).toMatchObject({
      scope: "paragraph",
      paragraphIndex: 1,
      paragraphText: "Новый второй абзац.",
    });
  });

  it("конфликт 409 не перезаписывает главу молча: «Повторить» с актуальной версией и «Скопировать текст»", async () => {
    const server = new ChapterFakeServer();
    const storage = new InMemoryOutboxStorage();
    const writeText = vi.fn(async () => undefined);
    render(
      <ManualChapterHarness
        server={server}
        storage={storage}
        clipboard={{ writeText }}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Открыть правку" }));
    const field = await screen.findByPlaceholderText(MANUAL_CHAPTER_PLACEHOLDER);
    await waitFor(() => expect(field).toHaveValue(CHAPTER_TEXT));
    dispatchOffline();
    fireEvent.change(field, { target: { value: "Текст поверх чужой правки." } });
    fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));
    await screen.findByText(DESK_LOCAL_SAVED_TOAST);
    const queued = (await storage.list(OWNER_A))[0]!;
    expect(queued.status).toBe("pending");

    server.externalEdit({
      text: "Чужой новый текст главы.",
      updatedAt: "2026-02-14T11:00:00.000Z",
    });
    dispatchOnline();
    const conflictBar = await screen.findByRole("alert", {
      name: "Запись не отправлена",
    });
    expect(conflictBar).toHaveTextContent(/изменил/iu);

    const conflicted = (await storage.list(OWNER_A))[0]!;
    expect(conflicted.status).toBe("conflict");
    expect(conflicted.payload).toMatchObject({
      text: "Текст поверх чужой правки.",
    });
    expect(server.chapter.text).toBe("Чужой новый текст главы.");

    fireEvent.click(
      within(conflictBar).getByRole("button", {
        name: OUTBOX_CONFLICT_COPY_LABEL,
      }),
    );
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith("Текст поверх чужой правки.");
    });
    expect((await storage.list(OWNER_A))[0]?.status).toBe("conflict");
    expect(
      screen.getByRole("alert", { name: "Запись не отправлена" }),
    ).toBeInTheDocument();

    fireEvent.click(
      within(
        screen.getByRole("alert", { name: "Запись не отправлена" }),
      ).getByRole("button", { name: OUTBOX_CONFLICT_RETRY_LABEL }),
    );
    await waitFor(() => {
      expect(
        screen.queryByRole("alert", { name: "Запись не отправлена" }),
      ).toBeNull();
    });
    await waitFor(() => {
      expect(server.chapter.text).toBe("Текст поверх чужой правки.");
    });
    expect(await storage.list(OWNER_A)).toHaveLength(0);
    const patches = server.callsTo(`/api/chapters/${CHAPTER_ID}/text`, "PATCH");
    expect(patches).toHaveLength(2);
    expect(patches[0]!.headers.get("Idempotency-Key")).toBe(
      queued.idempotencyKey,
    );
    expect(patches[1]!.headers.get("Idempotency-Key")).toBe(
      queued.idempotencyKey,
    );
    expect(JSON.parse(patches[1]!.body ?? "{}")).toMatchObject({
      expectedText: "Чужой новый текст главы.",
      expectedUpdatedAt: "2026-02-14T11:00:00.000Z",
      text: "Текст поверх чужой правки.",
    });
  });

  it("удаление конфликтной записи требует явного подтверждения и не теряет текст при отмене", async () => {
    const server = new ChapterFakeServer();
    const storage = new InMemoryOutboxStorage();
    render(<ManualChapterHarness server={server} storage={storage} />);
    fireEvent.click(screen.getByRole("button", { name: "Открыть правку" }));
    const field = await screen.findByPlaceholderText(MANUAL_CHAPTER_PLACEHOLDER);
    await waitFor(() => expect(field).toHaveValue(CHAPTER_TEXT));
    dispatchOffline();
    fireEvent.change(field, { target: { value: "Текст для конфликта." } });
    fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));
    await screen.findByText(DESK_LOCAL_SAVED_TOAST);
    server.externalEdit({
      text: "Чужой текст.",
      updatedAt: "2026-02-14T12:00:00.000Z",
    });
    dispatchOnline();
    const bar = await screen.findByRole("alert", {
      name: "Запись не отправлена",
    });
    fireEvent.click(
      within(
        screen.getByRole("alert", { name: "Запись не отправлена" }),
      ).getByRole("button", { name: OUTBOX_CONFLICT_REMOVE_LABEL }),
    );
    expect(
      await screen.findByText(OUTBOX_CONFLICT_REMOVE_CONFIRM_MESSAGE),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Отмена" }));
    expect((await storage.list(OWNER_A))[0]?.payload).toMatchObject({
      text: "Текст для конфликта.",
    });
    expect(
      screen.getByRole("alert", { name: "Запись не отправлена" }),
    ).toBeInTheDocument();

    fireEvent.click(
      within(
        screen.getByRole("alert", { name: "Запись не отправлена" }),
      ).getByRole("button", { name: OUTBOX_CONFLICT_REMOVE_LABEL }),
    );
    fireEvent.click(
      await screen.findByRole("button", {
        name: OUTBOX_CONFLICT_REMOVE_CONFIRM_LABEL,
      }),
    );
    await waitFor(() => {
      expect(
        screen.queryByRole("alert", { name: "Запись не отправлена" }),
      ).toBeNull();
    });
    expect(await storage.list(OWNER_A)).toHaveLength(0);
    expect(server.chapter.text).toBe("Чужой текст.");
    expect(server.callsTo(`/api/chapters/${CHAPTER_ID}/text`, "PATCH")).toHaveLength(1);
  });
});

describe("DeskOffline: ручная правка листа", () => {
  function ManualSheetHarness({
    server,
    storage,
  }: {
    readonly server: DraftsFakeServer;
    readonly storage: InMemoryOutboxStorage;
  }): ReactNode {
    const queryClient = useMemo(() => createAppQueryClient(), []);
    const client = useMemo(
      () =>
        new ApiClient({
          getInitData: () => TEST_INIT_DATA,
          fetchImpl: server.fetch as typeof fetch,
        }),
      [server],
    );
    const { pushToast, toastElement } = useToastController();
    function Opener(): ReactNode {
      const overlays = useDeskOverlays();
      return (
        <button
          type="button"
          onClick={() => {
            overlays.open(`manual-sheet:${DRAFT_TEXT_ID_1}`, {
              title: MANUAL_SHEET_TITLE,
              closeKind: "close",
            });
          }}
        >
          Открыть лист
        </button>
      );
    }
    return (
      <OfflineWrapper
        client={client}
        queryClient={queryClient}
        storage={storage}
        onToast={pushToast}
      >
        <DeskOverlayStack
          renderOverlay={(entry) =>
            entry.id === `manual-sheet:${DRAFT_TEXT_ID_1}` ? (
              <ManualSheetEdit
                textId={DRAFT_TEXT_ID_1}
                overlayId={entry.id}
                variant="formatted"
                onToast={(text) => {
                  pushToast({ text });
                }}
              />
            ) : null
          }
        >
          <Opener />
        </DeskOverlayStack>
        {toastElement}
      </OfflineWrapper>
    );
  }

  it("сохраняет правку листа офлайн и досылает её тем же ключом без дублей", async () => {
    const server = new DraftsFakeServer();
    server.addText({
      id: DRAFT_TEXT_ID_1,
      title: "Поезд",
      rawText: "Сырой текст поезда.",
      formattedText: "Готовый текст поезда.",
      formatStatus: "ready",
      state: "draft",
    });
    const storage = new InMemoryOutboxStorage();
    render(<ManualSheetHarness server={server} storage={storage} />);
    fireEvent.click(screen.getByRole("button", { name: "Открыть лист" }));
    const field = await screen.findByPlaceholderText(MANUAL_SHEET_PLACEHOLDER);
    await waitFor(() => expect(field).toHaveValue("Готовый текст поезда."));

    dispatchOffline();
    fireEvent.change(field, { target: { value: "Новый текст листа." } });
    fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));
    await screen.findByText(DESK_LOCAL_SAVED_TOAST);

    const record = (await storage.list(OWNER_A))[0]!;
    expect(record.kind).toBe("sheetTextEdit");
    expect(record.ownerScope).toBe(OWNER_A);
    expect(record.idempotencyKey).toMatch(UUID_PATTERN);
    expect(record.payload).toMatchObject({
      textId: DRAFT_TEXT_ID_1,
      variant: "formatted",
      text: "Новый текст листа.",
      expectedText: "Готовый текст поезда.",
      expectedUpdatedAt: "2026-02-14T10:00:00.000Z",
    });
    const path = `/api/dictation/texts/${DRAFT_TEXT_ID_1}/text`;
    expect(server.callsTo(path, "PATCH")).toHaveLength(0);

    dispatchOnline();
    await screen.findByText(DESK_ONLINE_SENT_TOAST);
    await waitFor(() => {
      expect(server.details.get(DRAFT_TEXT_ID_1)?.formattedText).toBe(
        "Новый текст листа.",
      );
    });
    const patches = server.callsTo(path, "PATCH");
    expect(patches).toHaveLength(1);
    expect(patches[0]!.headers.get("Idempotency-Key")).toBe(
      record.idempotencyKey,
    );
    expect(await storage.list(OWNER_A)).toHaveLength(0);

    dispatchOnline();
    await act(async () => {
      await Promise.resolve();
    });
    expect(server.callsTo(path, "PATCH")).toHaveLength(1);
  });

  it("конфликт листа 409 сохраняет текст и повторяется по актуальной версии", async () => {
    const server = new DraftsFakeServer();
    server.addText({
      id: DRAFT_TEXT_ID_1,
      title: "Поезд",
      rawText: "Сырой текст поезда.",
      formattedText: "Готовый текст поезда.",
      formatStatus: "ready",
      state: "draft",
    });
    const storage = new InMemoryOutboxStorage();
    render(<ManualSheetHarness server={server} storage={storage} />);
    fireEvent.click(screen.getByRole("button", { name: "Открыть лист" }));
    const field = await screen.findByPlaceholderText(MANUAL_SHEET_PLACEHOLDER);
    await waitFor(() => expect(field).toHaveValue("Готовый текст поезда."));
    dispatchOffline();
    fireEvent.change(field, { target: { value: "Мой текст листа." } });
    fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));
    await screen.findByText(DESK_LOCAL_SAVED_TOAST);
    const queued = (await storage.list(OWNER_A))[0]!;

    server.externalEdit(DRAFT_TEXT_ID_1, {
      formattedText: "Чужой текст листа.",
      updatedAt: "2026-02-14T11:30:00.000Z",
    });
    dispatchOnline();
    const bar = await screen.findByRole("alert", {
      name: "Запись не отправлена",
    });
    expect(bar).toHaveTextContent(/изменил/iu);
    expect((await storage.list(OWNER_A))[0]?.status).toBe("conflict");
    expect(server.details.get(DRAFT_TEXT_ID_1)?.formattedText).toBe(
      "Чужой текст листа.",
    );

    fireEvent.click(
      within(bar).getByRole("button", { name: OUTBOX_CONFLICT_RETRY_LABEL }),
    );
    await waitFor(() => {
      expect(
        screen.queryByRole("alert", { name: "Запись не отправлена" }),
      ).toBeNull();
    });
    await waitFor(() => {
      expect(server.details.get(DRAFT_TEXT_ID_1)?.formattedText).toBe(
        "Мой текст листа.",
      );
    });
    expect(await storage.list(OWNER_A)).toHaveLength(0);
    const patches = server.callsTo(
      `/api/dictation/texts/${DRAFT_TEXT_ID_1}/text`,
      "PATCH",
    );
    expect(patches).toHaveLength(2);
    expect(patches[1]!.headers.get("Idempotency-Key")).toBe(
      queued.idempotencyKey,
    );
    expect(JSON.parse(patches[1]!.body ?? "{}")).toMatchObject({
      variant: "formatted",
      text: "Мой текст листа.",
      expectedText: "Чужой текст листа.",
      expectedUpdatedAt: "2026-02-14T11:30:00.000Z",
    });
  });
});

describe("DeskOffline: прикрепление и действия главы", () => {
  class AttachApiFake {
    readonly calls: {
      readonly method: string;
      readonly path: string;
      readonly headers: Headers;
      readonly body: string | null;
    }[] = [];
    fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const url = String(input);
      const path = new URL(url, "http://attach.test").pathname;
      const method = init?.method ?? "GET";
      const headers = new Headers(init?.headers);
      const body = typeof init?.body === "string" ? init.body : null;
      this.calls.push({ method, path, headers, body });
      if (method === "GET" && path === "/api/books") {
        return jsonResponse({
          books: [
            {
              id: ATTACH_BOOK_ID,
              title: "Книга для листа",
              isActive: true,
              createdAt: "2026-03-12T10:00:00.000Z",
            },
          ],
          activeBookId: ATTACH_BOOK_ID,
        });
      }
      if (
        method === "GET" &&
        path === `/api/books/${ATTACH_BOOK_ID}/chapters`
      ) {
        return jsonResponse({
          book: {
            id: ATTACH_BOOK_ID,
            title: "Книга для листа",
            isActive: true,
            createdAt: "2026-03-12T10:00:00.000Z",
          },
          activeChapterId: ATTACH_CHAPTER_ID,
          chapters: [
            {
              id: ATTACH_CHAPTER_ID,
              title: "Глава для прикрепления",
              position: 0,
              wordCount: 2,
            },
          ],
          totalWords: 2,
        });
      }
      if (method === "POST" && path === "/api/attachments") {
        return jsonResponse({});
      }
      return jsonResponse(
        { error: { code: "not_found", message: "Не найдено." } },
        404,
      );
    };
  }

  function AttachHarness({
    server,
    storage,
  }: {
    readonly server: AttachApiFake;
    readonly storage: InMemoryOutboxStorage;
  }): ReactNode {
    const queryClient = useMemo(() => createAppQueryClient(), []);
    const client = useMemo(
      () =>
        new ApiClient({
          getInitData: () => TEST_INIT_DATA,
          fetchImpl: server.fetch as typeof fetch,
        }),
      [server],
    );
    const { pushToast, toastElement } = useToastController();
    function Opener(): ReactNode {
      const overlays = useDeskOverlays();
      return (
        <button
          type="button"
          onClick={() => {
            overlays.open(`attach:${ATTACH_TEXT_ID}`, {
              title: ATTACH_PICKER_TITLE,
              closeKind: "close",
            });
          }}
        >
          Открыть прикрепление
        </button>
      );
    }
    return (
      <OfflineWrapper
        client={client}
        queryClient={queryClient}
        storage={storage}
        onToast={pushToast}
      >
        <DeskOverlayStack
          renderOverlay={(entry) =>
            entry.id === `attach:${ATTACH_TEXT_ID}` ? (
              <AttachPicker
                textId={ATTACH_TEXT_ID}
                variant="formatted"
                overlayId={entry.id}
                onQueued={() => {
                  pushToast({ text: DESK_LOCAL_SAVED_TOAST });
                }}
              />
            ) : null
          }
        >
          <Opener />
        </DeskOverlayStack>
        {toastElement}
      </OfflineWrapper>
    );
  }

  it("прикрепляет лист офлайн, сохраняет в очередь и отправляет при возврате сети", async () => {
    const server = new AttachApiFake();
    const storage = new InMemoryOutboxStorage();
    render(<AttachHarness server={server} storage={storage} />);
    fireEvent.click(
      screen.getByRole("button", { name: "Открыть прикрепление" }),
    );
    const chapterRow = await screen.findByRole("button", {
      name: /Глава для прикрепления/u,
    });
    dispatchOffline();
    fireEvent.click(chapterRow);
    expect(await screen.findByText(DESK_LOCAL_SAVED_TOAST)).toBeInTheDocument();
    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: ATTACH_PICKER_TITLE }),
      ).toBeNull();
    });

    const record = (await storage.list(OWNER_A))[0]!;
    expect(record.kind).toBe("attach");
    expect(record.ownerScope).toBe(OWNER_A);
    expect(record.idempotencyKey).toMatch(UUID_PATTERN);
    expect(record.payload).toEqual({
      textId: ATTACH_TEXT_ID,
      variant: "formatted",
      target: { kind: "chapter", chapterId: ATTACH_CHAPTER_ID },
    });
    expect(
      server.calls.filter(
        (call) => call.method === "POST" && call.path === "/api/attachments",
      ),
    ).toHaveLength(0);

    dispatchOnline();
    await screen.findByText(DESK_ONLINE_SENT_TOAST);
    const posts = server.calls.filter(
      (call) => call.method === "POST" && call.path === "/api/attachments",
    );
    expect(posts).toHaveLength(1);
    expect(posts[0]!.headers.get("Idempotency-Key")).toBe(
      record.idempotencyKey,
    );
    expect(JSON.parse(posts[0]!.body ?? "{}")).toEqual({
      textId: ATTACH_TEXT_ID,
      variant: "formatted",
      target: { kind: "chapter", chapterId: ATTACH_CHAPTER_ID },
    });
    expect(await storage.list(OWNER_A)).toHaveLength(0);

    dispatchOnline();
    await act(async () => {
      await Promise.resolve();
    });
    expect(
      server.calls.filter(
        (call) => call.method === "POST" && call.path === "/api/attachments",
      ),
    ).toHaveLength(1);
  });

  function ActionsServerFake() {
    const { books, chaptersByBook } = actionFakeBooks();
    return new DeskActionFakeServer({ books, chaptersByBook });
  }

  it("возвращает главу листом офлайн и отправляет to-sheet при возврате сети", async () => {
    const server = ActionsServerFake();
    const storage = new InMemoryOutboxStorage();
    const queryClient = createAppQueryClient();
    const client = new ApiClient({
      getInitData: () => TEST_INIT_DATA,
      fetchImpl: server.fetch as typeof fetch,
    });
    function SheetHarness({
      onToast,
    }: {
      readonly onToast: (toast: Omit<ToastMessage, "id">) => void;
    }): ReactNode {
      const [open, setOpen] = useState(true);
      const triggerRef = useRef<HTMLButtonElement | null>(null);
      return (
        <DeskOverlayStack renderOverlay={() => null}>
          <ActionSheet
            open={open}
            target={{
              kind: "chapter",
              bookId: ACTION_BOOK_A,
              chapterId: ACTION_CHAPTER_A1,
              title: "Первая глава",
            }}
            onClose={() => {
              setOpen(false);
            }}
            returnFocusRef={triggerRef}
            onToast={onToast}
          />
        </DeskOverlayStack>
      );
    }
    render(
      <OfflineTestShell
        client={client}
        queryClient={queryClient}
        storage={storage}
      >
        {(pushToast) => <SheetHarness onToast={pushToast} />}
      </OfflineTestShell>,
    );
    const toSheet = await screen.findByRole("button", {
      name: ACTION_SHEET_TO_SHEET_LABEL,
    });
    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");
    dispatchOffline();
    fireEvent.click(toSheet);
    expect(await screen.findByText(DESK_LOCAL_SAVED_TOAST)).toBeInTheDocument();
    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: ACTION_SHEET_TITLE }),
      ).toBeNull();
    });

    const record = (await storage.list(OWNER_A))[0]!;
    expect(record.kind).toBe("chapterToSheet");
    expect(record.ownerScope).toBe(OWNER_A);
    expect(record.idempotencyKey).toMatch(UUID_PATTERN);
    expect(record.payload).toEqual({
      chapterId: ACTION_CHAPTER_A1,
      removeChapter: true,
    });
    const path = `/api/chapters/${ACTION_CHAPTER_A1}/to-sheet`;
    expect(server.callsToPath(path, "POST")).toHaveLength(0);

    dispatchOnline();
    await screen.findByText(DESK_ONLINE_SENT_TOAST);
    const posts = server.callsToPath(path, "POST");
    expect(posts).toHaveLength(1);
    expect(posts[0]!.headers.get("Idempotency-Key")).toBe(
      record.idempotencyKey,
    );
    expect(JSON.parse(posts[0]!.body ?? "{}")).toEqual({ removeChapter: true });
    expect(await storage.list(OWNER_A)).toHaveLength(0);
    expect(invalidateSpy).toHaveBeenCalled();
  });

  it("отменяет возврат главы листом при сетевом сбое, сохраняет operationUndo и досылает при возврате сети", async () => {
    const server = ActionsServerFake();
    const storage = new InMemoryOutboxStorage();
    const queryClient = createAppQueryClient();
    const client = new ApiClient({
      getInitData: () => TEST_INIT_DATA,
      fetchImpl: server.fetch as typeof fetch,
    });
    function SheetHarness({
      onToast,
    }: {
      readonly onToast: (toast: Omit<ToastMessage, "id">) => void;
    }): ReactNode {
      const [open, setOpen] = useState(true);
      const triggerRef = useRef<HTMLButtonElement | null>(null);
      return (
        <DeskOverlayStack renderOverlay={() => null}>
          <ActionSheet
            open={open}
            target={{
              kind: "chapter",
              bookId: ACTION_BOOK_A,
              chapterId: ACTION_CHAPTER_A1,
              title: "Первая глава",
            }}
            onClose={() => {
              setOpen(false);
            }}
            returnFocusRef={triggerRef}
            onToast={onToast}
          />
        </DeskOverlayStack>
      );
    }
    render(
      <OfflineTestShell
        client={client}
        queryClient={queryClient}
        storage={storage}
      >
        {(pushToast) => <SheetHarness onToast={pushToast} />}
      </OfflineTestShell>,
    );
    fireEvent.click(
      await screen.findByRole("button", { name: ACTION_SHEET_TO_SHEET_LABEL }),
    );
    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: ACTION_SHEET_TITLE }),
      ).toBeNull();
    });
    const operationId = server.lastOperationId ?? "";
    expect(operationId).toMatch(UUID_PATTERN);
    const undoButton = await screen.findByRole("button", {
      name: ACTION_SHEET_TO_SHEET_UNDO_LABEL,
    });
    const undoPath = `/api/operations/${operationId}/undo`;
    server.override = (call) => {
      if (call.method === "POST" && call.path === undoPath) {
        throw new TypeError("Failed to fetch");
      }
      return undefined;
    };
    fireEvent.click(undoButton);
    expect(await screen.findByText(DESK_OFFLINE_TOAST)).toBeInTheDocument();
    await waitFor(async () => {
      expect(await storage.list(OWNER_A)).toHaveLength(1);
    });
    const record = (await storage.list(OWNER_A))[0]!;
    expect(record.kind).toBe("operationUndo");
    expect(record.ownerScope).toBe(OWNER_A);
    expect(record.idempotencyKey).toMatch(UUID_PATTERN);
    expect(record.payload).toEqual({ operationId });
    expect(server.callsToPath(undoPath, "POST")).toHaveLength(1);
    expect(server.callsToPath(undoPath, "POST")[0]!.headers.get("Idempotency-Key")).toBe(
      record.idempotencyKey,
    );
    expect(
      server.chaptersByBook.get(ACTION_BOOK_A)?.some(
        (chapter) => chapter.id === ACTION_CHAPTER_A1,
      ),
    ).toBe(false);

    server.override = null;
    dispatchOnline();
    expect(await screen.findByText(DESK_ONLINE_SENT_TOAST)).toBeInTheDocument();
    const undoCalls = server.callsToPath(undoPath, "POST");
    expect(undoCalls).toHaveLength(2);
    expect(undoCalls[1]!.headers.get("Idempotency-Key")).toBe(
      record.idempotencyKey,
    );
    expect(await storage.list(OWNER_A)).toHaveLength(0);
    expect(
      server.chaptersByBook.get(ACTION_BOOK_A)?.some(
        (chapter) => chapter.id === ACTION_CHAPTER_A1,
      ),
    ).toBe(true);
  });

  it("переносит главу в другую книгу офлайн и отправляет move-to-book при возврате сети", async () => {
    const server = ActionsServerFake();
    const storage = new InMemoryOutboxStorage();
    const queryClient = createAppQueryClient();
    const client = new ApiClient({
      getInitData: () => TEST_INIT_DATA,
      fetchImpl: server.fetch as typeof fetch,
    });
    render(
      <OfflineTestShell
        client={client}
        queryClient={queryClient}
        storage={storage}
      >
        {(pushToast) => (
          <MoveBookSheet
            open
            chapterId={ACTION_CHAPTER_A1}
            currentBookId={ACTION_BOOK_A}
            onClose={() => undefined}
            onToast={pushToast}
          />
        )}
      </OfflineTestShell>,
    );
    const targetRow = await screen.findByRole("button", {
      name: /Вторая книга/u,
    });
    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");
    dispatchOffline();
    fireEvent.click(targetRow);
    expect(await screen.findByText(DESK_LOCAL_SAVED_TOAST)).toBeInTheDocument();

    const record = (await storage.list(OWNER_A))[0]!;
    expect(record.kind).toBe("moveChapter");
    expect(record.ownerScope).toBe(OWNER_A);
    expect(record.idempotencyKey).toMatch(UUID_PATTERN);
    expect(record.payload).toEqual({
      chapterId: ACTION_CHAPTER_A1,
      targetBookId: ACTION_BOOK_B,
    });
    const path = `/api/chapters/${ACTION_CHAPTER_A1}/move-to-book`;
    expect(server.callsToPath(path, "POST")).toHaveLength(0);

    dispatchOnline();
    await screen.findByText(DESK_ONLINE_SENT_TOAST);
    const posts = server.callsToPath(path, "POST");
    expect(posts).toHaveLength(1);
    expect(posts[0]!.headers.get("Idempotency-Key")).toBe(
      record.idempotencyKey,
    );
    expect(JSON.parse(posts[0]!.body ?? "{}")).toEqual({
      targetBookId: ACTION_BOOK_B,
    });
    expect(await storage.list(OWNER_A)).toHaveLength(0);
    expect(invalidateSpy).toHaveBeenCalled();
    expect(
      server.chaptersByBook.get(ACTION_BOOK_B)?.some(
        (chapter) => chapter.id === ACTION_CHAPTER_A1,
      ),
    ).toBe(true);
  });
});

describe("DeskOffline: чанк записи", () => {
  function ChunkButton(): ReactNode {
    const controller = useDeskOffline();
    if (controller === null) {
      return null;
    }
    return (
      <button
        type="button"
        onClick={() => {
          void controller.getQueue().then((queue) =>
            enqueueAudioChunk(queue, {
              recordingId: RECORDING_ID,
              partIndex: 1,
              chunkIndex: 0,
              durationSec: 5,
              contentType: "audio/webm",
              blob: new Blob(["звук"], { type: "audio/webm" }),
            }),
          );
        }}
      >
        Записать чанк
      </button>
    );
  }

  it("отправляет чанк записи из очереди с ключом и заголовками части при возврате сети", async () => {
    const storage = new InMemoryOutboxStorage();
    const uploads: {
      path?: string;
      idempotencyKey?: string;
      headers?: Readonly<Record<string, string>>;
      durationSec: number;
      contentType: string;
      audioSize: number;
    }[] = [];
    const uploader: AudioUploader = {
      upload: <T,>(request: Parameters<AudioUploader["upload"]>[0]) => {
        uploads.push({
          ...(request.path === undefined ? {} : { path: request.path }),
          ...(request.idempotencyKey === undefined
            ? {}
            : { idempotencyKey: request.idempotencyKey }),
          ...(request.headers === undefined ? {} : { headers: request.headers }),
          durationSec: request.durationSec,
          contentType: request.contentType,
          audioSize: request.audio.size,
        });
        return {
          promise: Promise.resolve({} as T),
          abort: () => undefined,
        };
      },
    };
    const queryClient = createAppQueryClient();
    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");
    const client = new ApiClient({
      getInitData: () => TEST_INIT_DATA,
      fetchImpl: async () => jsonResponse({}, 200),
    });
    render(
      <OfflineTestShell
        client={client}
        queryClient={queryClient}
        storage={storage}
        environment={{ uploader }}
      >
        {() => <ChunkButton />}
      </OfflineTestShell>,
    );
    dispatchOffline();
    fireEvent.click(screen.getByRole("button", { name: "Записать чанк" }));
    await waitFor(async () => {
      expect(await storage.list(OWNER_A)).toHaveLength(1);
    });
    const record = (await storage.list(OWNER_A))[0]!;
    expect(record.kind).toBe("audioChunk");
    expect(record.ownerScope).toBe(OWNER_A);
    expect(record.idempotencyKey).toMatch(UUID_PATTERN);
    expect(record.blob).toBeDefined();
    expect(record.payload).toMatchObject({
      recordingId: RECORDING_ID,
      partIndex: 1,
      chunkIndex: 0,
      durationSec: 5,
    });
    expect(uploads).toHaveLength(0);

    dispatchOnline();
    expect(await screen.findByText(DESK_ONLINE_SENT_TOAST)).toBeInTheDocument();
    expect(uploads).toHaveLength(1);
    expect(uploads[0]).toMatchObject({
      path: `/api/dictation/recordings/${RECORDING_ID}/chunks`,
      idempotencyKey: record.idempotencyKey,
      durationSec: 5,
      contentType: "audio/webm",
      audioSize: record.blob?.size,
      headers: {
        "X-Recording-Part": "1",
        "X-Chunk-Index": "0",
        "X-Chunk-Duration-Sec": "5",
      },
    });
    expect(await storage.list(OWNER_A)).toHaveLength(0);
    expect(invalidateSpy).toHaveBeenCalled();

    dispatchOnline();
    await act(async () => {
      await Promise.resolve();
    });
    expect(uploads).toHaveLength(1);
  });
});

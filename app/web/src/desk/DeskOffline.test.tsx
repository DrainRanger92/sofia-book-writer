/**
 * Офлайн-UI «Стола» (specs/011-sofia-desk/spec.md FR-14, T-032).
 *
 * Проверяются плашка и сдвиг стола, тосты офлайна/возврата сети, сохранение
 * текстовой заметки в `OutboxStorage` с `ownerScope` и `Idempotency-Key`,
 * автодосылка с инвалидацией кэшей без дублей, переживание перезагрузки,
 * смена владельца, деградация недоступного хранилища с повтором и отсутствие
 * утечек `initData`/текста. Сеть не используется: `fetch` — фейковый сервер,
 * очередь — in-memory `OutboxStorage`.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClientProvider, onlineManager } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DictationTextDetail } from "@contracts";
import { ApiClient } from "../api/client";
import { ApiClientProvider } from "../api/context";
import { createAppQueryClient } from "../api/query";
import { OFFLINE_BANNER_TEXT } from "../components/OfflineBanner";
import {
  InMemoryOutboxStorage,
  OUTBOX_STORAGE_UNAVAILABLE_MESSAGE,
} from "../offline/outbox";
import { TelegramProvider } from "../telegram/context";
import { LampProvider } from "../theme/context";
import type { TelegramContext } from "../telegram/adapter";
import {
  fakeTelegramWithBack,
  jsonResponse,
  TEST_INIT_DATA,
} from "../test/fakes";
import { DESK_PATH } from "./paths";
import { DeskScreen } from "./DeskScreen";
import { DESK_HINTS_WITH_RECORDS } from "./DeskScreen";
import {
  DESK_LOCAL_SAVED_TOAST,
  DESK_OFFLINE_TOAST,
  DESK_ONLINE_SENT_TOAST,
  type DeskOfflineEnvironment,
} from "./offline";
import {
  RECORD_DONE_LABEL,
  RECORD_TEXT_PLACEHOLDER,
  RECORD_TEXT_TAB,
  RECORD_VOICE_TAB,
} from "./RecordSheet";

const OWNER_A = "v1-aaaaaaaaaaaaaaaa";
const OWNER_B = "v1-bbbbbbbbbbbbbbbb";
const BOOK_ID = "11111111-1111-4111-8111-111111111111";
const CHAPTER_ID = "22222222-2222-4222-8222-222222222222";
const SECRET_TEXT = "Секретный черновик про поезд и веранду.";
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

interface RecordedRequest {
  readonly method: string;
  readonly path: string;
  readonly headers: Headers;
  readonly body: string | null;
}

function makeDetail(id: string, text: string): DictationTextDetail {
  return {
    id,
    title: null,
    state: "unconfirmed",
    formatStatus: "idle",
    rawText: text,
    formattedText: null,
    target: null,
    createdAt: "2026-03-12T10:00:00.000Z",
    updatedAt: "2026-03-12T10:00:00.000Z",
  };
}

function listItem(detail: DictationTextDetail) {
  return {
    id: detail.id,
    title: detail.title,
    state: detail.state,
    formatStatus: detail.formatStatus,
    preview: detail.rawText.slice(0, 120),
    hasFormatted: detail.formattedText !== null,
    target: detail.target,
    createdAt: detail.createdAt,
    updatedAt: detail.updatedAt,
  };
}

class NotesFakeServer {
  readonly calls: RecordedRequest[] = [];
  readonly texts: DictationTextDetail[] = [];
  readonly replays = new Map<string, { body: string; detail: DictationTextDetail }>();
  notesError: Response | null = null;
  notesFailOnce = false;
  private seq = 0;

  callsTo(path: string, method?: string): RecordedRequest[] {
    return this.calls.filter(
      (call) =>
        call.path === path && (method === undefined || call.method === method),
    );
  }

  fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    const path = new URL(url, "http://desk.test").pathname;
    const method = init?.method ?? "GET";
    const headers = new Headers(init?.headers);
    const body = typeof init?.body === "string" ? init.body : null;
    this.calls.push({ method, path, headers, body });

    if (path === "/api/session" && method === "GET") {
      return jsonResponse({
        activeBook: { id: BOOK_ID, title: "Тихая книга" },
        activeChapter: {
          id: CHAPTER_ID,
          title: "Первая глава",
          position: 0,
        },
        botUsername: "sofia_test_bot",
      });
    }
    if (path === "/api/books" && method === "GET") {
      return jsonResponse({
        books: [
          {
            id: BOOK_ID,
            title: "Тихая книга",
            isActive: true,
            createdAt: "2026-03-12T10:00:00.000Z",
          },
        ],
        activeBookId: BOOK_ID,
      });
    }
    if (
      path === `/api/books/${BOOK_ID}/chapters` &&
      method === "GET"
    ) {
      return jsonResponse({
        book: {
          id: BOOK_ID,
          title: "Тихая книга",
          isActive: true,
          createdAt: "2026-03-12T10:00:00.000Z",
        },
        activeChapterId: CHAPTER_ID,
        chapters: [
          {
            id: CHAPTER_ID,
            title: "Первая глава",
            position: 0,
            wordCount: 3,
          },
        ],
        totalWords: 3,
      });
    }
    if (path === "/api/dictation/texts" && method === "GET") {
      return jsonResponse({ items: this.texts.map(listItem) });
    }
    if (path === "/api/dictation/notes" && method === "POST") {
      const key = headers.get("Idempotency-Key") ?? "";
      if (this.notesFailOnce) {
        this.notesFailOnce = false;
        throw new TypeError("Failed to fetch");
      }
      if (this.notesError !== null) {
        return this.notesError;
      }
      const replay = this.replays.get(key);
      if (replay && replay.body === (body ?? "")) {
        return jsonResponse({ text: replay.detail });
      }
      const parsed = JSON.parse(body ?? "{}") as { text?: unknown };
      const text = typeof parsed.text === "string" ? parsed.text : "";
      this.seq += 1;
      const detail = makeDetail(
        `33333333-3333-4333-8333-${String(this.seq).padStart(12, "0")}`,
        text,
      );
      this.texts.unshift(detail);
      this.replays.set(key, { body: body ?? "", detail });
      return jsonResponse({ text: detail });
    }
    return jsonResponse(
      { error: { code: "not_found", message: "Не найдено." } },
      404,
    );
  };
}

function telegramFor(ownerScope: string): TelegramContext {
  return {
    ...fakeTelegramWithBack(TEST_INIT_DATA),
    ownerScope,
  };
}

interface RenderDeskOptions {
  readonly server?: NotesFakeServer;
  readonly storage?: InMemoryOutboxStorage;
  readonly ownerA?: string;
  readonly ownerB?: string;
  readonly environment?: DeskOfflineEnvironment;
  readonly telegram?: TelegramContext;
}

function renderOfflineDesk(options: RenderDeskOptions = {}) {
  const server = options.server ?? new NotesFakeServer();
  const envProvided = options.environment;
  const storage =
    options.storage ??
    (envProvided?.storage === undefined &&
    envProvided?.openStorage === undefined
      ? new InMemoryOutboxStorage()
      : undefined);
  const telegram = options.telegram ?? telegramFor(OWNER_A);
  const client = new ApiClient({
    getInitData: () => TEST_INIT_DATA,
    fetchImpl: server.fetch as typeof fetch,
  });
  const queryClient = createAppQueryClient();
  const environment: DeskOfflineEnvironment = {
    eventTarget: window,
    ...(storage === undefined ? {} : { storage }),
    ...envProvided,
  };
  const tree = (telegramValue: TelegramContext) => (
    <LampProvider>
      <TelegramProvider context={telegramValue}>
        <ApiClientProvider client={client}>
          <QueryClientProvider client={queryClient}>
            <MemoryRouter initialEntries={[DESK_PATH]}>
              <DeskScreen offlineEnvironment={environment} />
            </MemoryRouter>
          </QueryClientProvider>
        </ApiClientProvider>
      </TelegramProvider>
    </LampProvider>
  );
  const view = render(tree(telegram));
  return {
    ...view,
    server,
    storage,
    queryClient,
    client,
    environment,
    rerenderWithTelegram: (next: TelegramContext) => {
      view.rerender(tree(next));
    },
  };
}

async function waitDeskReady(): Promise<void> {
  await screen.findByText("Здесь пока пусто.");
}

async function openRecordText(): Promise<HTMLElement> {
  fireEvent.click(screen.getByRole("button", { name: "Диктовать" }));
  const dialog = await screen.findByRole("dialog", { name: "Новая запись" });
  fireEvent.click(within(dialog).getByRole("tab", { name: RECORD_TEXT_TAB }));
  expect(
    within(dialog).getByRole("tab", { name: RECORD_VOICE_TAB }),
  ).toBeInTheDocument();
  return dialog;
}

async function saveTextNote(dialog: HTMLElement, text: string): Promise<void> {
  const field = within(dialog).getByPlaceholderText(RECORD_TEXT_PLACEHOLDER);
  fireEvent.change(field, { target: { value: text } });
  fireEvent.click(within(dialog).getByRole("button", { name: RECORD_DONE_LABEL }));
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

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  window.history.replaceState(null, "", DESK_PATH);
});

describe("DeskOffline: плашка, сдвиг и тосты", () => {
  it("показывает плашку под статус-баром со сдвигом стола и тост офлайна, скрывает при возврате сети", async () => {
    window.history.replaceState(null, "", DESK_PATH);
    renderOfflineDesk();
    await waitDeskReady();

    const main = screen.getByRole("main", { name: "Стол" });
    expect(main).not.toHaveClass("desk-screen--offline");
    expect(screen.queryByText(OFFLINE_BANNER_TEXT)).toBeNull();

    dispatchOffline();
    expect(main).toHaveClass("desk-screen--offline");
    expect(screen.getByText(OFFLINE_BANNER_TEXT)).toHaveClass("offline-banner");
    expect(screen.getByText(DESK_OFFLINE_TOAST)).toBeInTheDocument();

    const css = readFileSync(
      join(import.meta.dirname, "../styles/components.css"),
      "utf8",
    ).replace(/\/\*[\s\S]*?\*\//gu, "");
    const rule = /\.desk-screen--offline\s*\{([^}]*)\}/u.exec(css)?.[1] ?? "";
    expect(rule).toMatch(/padding-top:\s*calc\(/u);
    expect(rule).toContain("var(--safe-top)");
    expect(rule).toContain("var(--space-6)");

    dispatchOnline();
    await waitFor(() => {
      expect(screen.queryByText(OFFLINE_BANNER_TEXT)).toBeNull();
    });
    expect(main).not.toHaveClass("desk-screen--offline");
  });

  it("не добавляет лишних видимых элементов при онлайне", async () => {
    window.history.replaceState(null, "", DESK_PATH);
    renderOfflineDesk();
    await waitDeskReady();
    expect(screen.queryByText(OFFLINE_BANNER_TEXT)).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(
      screen.queryByText(
        "Нет сети · всё сохраняется локально и отправится позже",
      ),
    ).toBeNull();
  });
});

describe("DeskOffline: текстовая заметка, автодосылка и восстановление", () => {
  it("сохраняет заметку в OutboxStorage при обрыве и отправляет её при возврате сети без дублей", async () => {
    window.history.replaceState(null, "", DESK_PATH);
    const server = new NotesFakeServer();
    const storage = new InMemoryOutboxStorage();
    const { queryClient } = renderOfflineDesk({ server, storage });
    await waitDeskReady();

    dispatchOffline();
    const dialog = await openRecordText();
    await saveTextNote(dialog, SECRET_TEXT);

    expect(await screen.findByText(DESK_LOCAL_SAVED_TOAST)).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "Новая запись" })).toBeNull();
    });
    expect(server.callsTo("/api/dictation/notes", "POST")).toHaveLength(0);

    const queued = await storage.list(OWNER_A);
    expect(queued).toHaveLength(1);
    const record = queued[0]!;
    expect(record.kind).toBe("textNote");
    expect(record.ownerScope).toBe(OWNER_A);
    expect(record.idempotencyKey).toMatch(UUID_PATTERN);
    expect(record.payload).toEqual({ text: SECRET_TEXT });
    expect(record.status).toBe("pending");

    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");
    const listCallsBefore = server.callsTo("/api/dictation/texts", "GET").length;

    dispatchOnline();
    expect(await screen.findByText(DESK_ONLINE_SENT_TOAST)).toBeInTheDocument();
    const posts = server.callsTo("/api/dictation/notes", "POST");
    expect(posts).toHaveLength(1);
    expect(posts[0]!.headers.get("Idempotency-Key")).toBe(record.idempotencyKey);
    expect(JSON.parse(posts[0]!.body ?? "{}")).toEqual({ text: SECRET_TEXT });
    expect(await storage.list(OWNER_A)).toHaveLength(0);
    expect(invalidateSpy).toHaveBeenCalled();
    expect(server.texts).toHaveLength(1);
    await waitFor(() => {
      expect(server.callsTo("/api/dictation/texts", "GET").length).toBeGreaterThan(
        listCallsBefore,
      );
    });
    expect(screen.queryByText(OFFLINE_BANNER_TEXT)).toBeNull();

    // Повторное событие online не отправляет заметку второй раз.
    dispatchOnline();
    await act(async () => {
      await Promise.resolve();
    });
    expect(server.callsTo("/api/dictation/notes", "POST")).toHaveLength(1);
  });

  it("при сетевой ошибке онлайн показывает плашку/тост, сохраняет заметку и досылает по таймеру", async () => {
    window.history.replaceState(null, "", DESK_PATH);
    const server = new NotesFakeServer();
    server.notesFailOnce = true;
    const storage = new InMemoryOutboxStorage();
    renderOfflineDesk({
      server,
      storage,
      environment: { retryBaseDelayMs: 5, retryMaxDelayMs: 20 },
    });
    await waitDeskReady();

    const dialog = await openRecordText();
    await saveTextNote(dialog, "Заметка после сетевого сбоя.");

    await waitFor(async () => {
      const queued = await storage.list(OWNER_A);
      expect(queued).toHaveLength(1);
    });
    expect(screen.getByText(OFFLINE_BANNER_TEXT)).toBeInTheDocument();
    expect(screen.getByText(DESK_OFFLINE_TOAST)).toBeInTheDocument();

    expect(await screen.findByText(DESK_ONLINE_SENT_TOAST)).toBeInTheDocument();
    expect(server.callsTo("/api/dictation/notes", "POST")).toHaveLength(2);
    const posts = server.callsTo("/api/dictation/notes", "POST");
    expect(posts[1]!.headers.get("Idempotency-Key")).toBe(
      posts[0]!.headers.get("Idempotency-Key"),
    );
    expect(await storage.list(OWNER_A)).toHaveLength(0);
    await waitFor(() => {
      expect(screen.queryByText(OFFLINE_BANNER_TEXT)).toBeNull();
    });
  });

  it("отправляет несколько заметок в порядке очереди и не создаёт дублей", async () => {
    window.history.replaceState(null, "", DESK_PATH);
    const server = new NotesFakeServer();
    const storage = new InMemoryOutboxStorage();
    renderOfflineDesk({ server, storage });
    await waitDeskReady();
    dispatchOffline();
    const firstDialog = await openRecordText();
    await saveTextNote(firstDialog, "Первая заметка очереди.");
    await screen.findByText(DESK_LOCAL_SAVED_TOAST);
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "Новая запись" })).toBeNull();
    });
    const secondDialog = await openRecordText();
    await saveTextNote(secondDialog, "Вторая заметка очереди.");
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "Новая запись" })).toBeNull();
    });
    const queued = await storage.list(OWNER_A);
    expect(queued).toHaveLength(2);
    expect(queued[0]!.createdAt).toBeLessThan(queued[1]!.createdAt);

    dispatchOnline();
    expect(await screen.findByText(DESK_ONLINE_SENT_TOAST)).toBeInTheDocument();
    const posts = server.callsTo("/api/dictation/notes", "POST");
    expect(posts).toHaveLength(2);
    expect(posts.map((call) => JSON.parse(call.body ?? "{}").text)).toEqual([
      "Первая заметка очереди.",
      "Вторая заметка очереди.",
    ]);
    expect(await storage.list(OWNER_A)).toHaveLength(0);
    expect(server.texts).toHaveLength(2);
  });

  it("переживает перезагрузку: очередь из хранилища досылается после нового монтирования", async () => {
    window.history.replaceState(null, "", DESK_PATH);
    const server = new NotesFakeServer();
    const storage = new InMemoryOutboxStorage();
    const first = renderOfflineDesk({ server, storage });
    await waitDeskReady();
    dispatchOffline();
    const dialog = await openRecordText();
    await saveTextNote(dialog, "Черновик переживает перезагрузку.");
    await screen.findByText(DESK_LOCAL_SAVED_TOAST);
    const queued = await storage.list(OWNER_A);
    expect(queued).toHaveLength(1);
    const savedKey = queued[0]!.idempotencyKey;
    first.unmount();

    expect(server.callsTo("/api/dictation/notes", "POST")).toHaveLength(0);
    onlineManager.setOnline(true);
    renderOfflineDesk({ server, storage });
    expect(
      await screen.findByText(DESK_HINTS_WITH_RECORDS[0]),
    ).toBeInTheDocument();
    await waitFor(() => {
      expect(server.callsTo("/api/dictation/notes", "POST")).toHaveLength(1);
    });
    const posts = server.callsTo("/api/dictation/notes", "POST");
    expect(posts[0]!.headers.get("Idempotency-Key")).toBe(savedKey);
    expect(JSON.parse(posts[0]!.body ?? "{}")).toEqual({
      text: "Черновик переживает перезагрузку.",
    });
    expect(await storage.list(OWNER_A)).toHaveLength(0);
  });

  it("досылает отложенную очередь при возврате вкладки из фона без ожидания таймера", async () => {
    window.history.replaceState(null, "", DESK_PATH);
    const server = new NotesFakeServer();
    server.notesFailOnce = true;
    const storage = new InMemoryOutboxStorage();
    renderOfflineDesk({
      server,
      storage,
      environment: { retryBaseDelayMs: 600_000, retryMaxDelayMs: 600_000 },
    });
    await waitDeskReady();
    const dialog = await openRecordText();
    await saveTextNote(dialog, "Заметка после возврата из фона.");
    await waitFor(async () => {
      expect(await storage.list(OWNER_A)).toHaveLength(1);
    });
    const queued = (await storage.list(OWNER_A))[0]!;
    expect(queued.status).toBe("pending");
    expect(server.callsTo("/api/dictation/notes", "POST")).toHaveLength(1);

    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(await screen.findByText(DESK_ONLINE_SENT_TOAST)).toBeInTheDocument();
    await waitFor(() => {
      expect(server.callsTo("/api/dictation/notes", "POST")).toHaveLength(2);
    });
    const posts = server.callsTo("/api/dictation/notes", "POST");
    expect(posts[1]!.headers.get("Idempotency-Key")).toBe(queued.idempotencyKey);
    expect(await storage.list(OWNER_A)).toHaveLength(0);
  });
});

describe("DeskOffline: владелец и деградация хранилища", () => {
  it("при смене владельца очищает очередь старого и не отправляет его записи", async () => {
    window.history.replaceState(null, "", DESK_PATH);
    const server = new NotesFakeServer();
    const storage = new InMemoryOutboxStorage();
    const view = renderOfflineDesk({ server, storage });
    await waitDeskReady();
    dispatchOffline();
    const dialog = await openRecordText();
    await saveTextNote(dialog, "Текст старого владельца.");
    await screen.findByText(DESK_LOCAL_SAVED_TOAST);
    expect(await storage.list(OWNER_A)).toHaveLength(1);

    view.rerenderWithTelegram(telegramFor(OWNER_B));
    await waitFor(async () => {
      expect(await storage.list(OWNER_A)).toHaveLength(0);
    });
    expect(await storage.list(OWNER_B)).toHaveLength(0);

    dispatchOnline();
    await act(async () => {
      await Promise.resolve();
    });
    expect(server.callsTo("/api/dictation/notes", "POST")).toHaveLength(0);
    expect(screen.queryByText(DESK_ONLINE_SENT_TOAST)).toBeNull();
  });

  it("деградирует в память при недоступном хранилище, показывает предупреждение с повтором и не блокирует запись", async () => {
    window.history.replaceState(null, "", DESK_PATH);
    const server = new NotesFakeServer();
    let failOpen = true;
    let openedStorage: InMemoryOutboxStorage | null = null;
    const environment: DeskOfflineEnvironment = {
      openStorage: async () => {
        if (failOpen) {
          throw new Error("IndexedDB unavailable");
        }
        openedStorage = new InMemoryOutboxStorage();
        return openedStorage;
      },
    };
    renderOfflineDesk({ server, environment });
    await waitDeskReady();
    await screen.findByText(OUTBOX_STORAGE_UNAVAILABLE_MESSAGE);
    expect(
      screen.getByRole("button", { name: "Повторить" }),
    ).toBeInTheDocument();

    dispatchOffline();
    const dialog = await openRecordText();
    await saveTextNote(dialog, "Заметка в памяти.");
    expect(await screen.findByText(DESK_LOCAL_SAVED_TOAST)).toBeInTheDocument();
    expect(server.callsTo("/api/dictation/notes", "POST")).toHaveLength(0);
    expect(openedStorage).toBeNull();

    dispatchOnline();
    expect(await screen.findByText(DESK_ONLINE_SENT_TOAST)).toBeInTheDocument();
    expect(server.callsTo("/api/dictation/notes", "POST")).toHaveLength(1);
    expect(screen.queryByText(OFFLINE_BANNER_TEXT)).toBeNull();
  });

  it("повторное открытие хранилища по кнопке «Повторить» снимает предупреждение", async () => {
    window.history.replaceState(null, "", DESK_PATH);
    const server = new NotesFakeServer();
    let failOpen = true;
    let openedStorage: InMemoryOutboxStorage | null = null;
    const environment: DeskOfflineEnvironment = {
      openStorage: async () => {
        if (failOpen) {
          throw new Error("IndexedDB unavailable");
        }
        openedStorage = new InMemoryOutboxStorage();
        return openedStorage;
      },
    };
    renderOfflineDesk({ server, environment });
    await waitDeskReady();
    await screen.findByText(OUTBOX_STORAGE_UNAVAILABLE_MESSAGE);
    // Первый повтор ещё неудачен: предупреждение остаётся с той же кнопкой.
    fireEvent.click(screen.getByRole("button", { name: "Повторить" }));
    expect(
      await screen.findByText(OUTBOX_STORAGE_UNAVAILABLE_MESSAGE),
    ).toBeInTheDocument();
    expect(openedStorage).toBeNull();

    failOpen = false;
    fireEvent.click(screen.getByRole("button", { name: "Повторить" }));
    await waitFor(() => {
      expect(openedStorage).not.toBeNull();
    });
    await waitFor(() => {
      expect(
        screen.queryByText(OUTBOX_STORAGE_UNAVAILABLE_MESSAGE),
      ).toBeNull();
    });
  });

  it("не логирует initData и текст, не кладёт секреты в DOM и очередь", async () => {
    window.history.replaceState(null, "", DESK_PATH);
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const server = new NotesFakeServer();
    const storage = new InMemoryOutboxStorage();
    dispatchOnline();
    renderOfflineDesk({ server, storage });
    await waitDeskReady();
    dispatchOffline();
    const dialog = await openRecordText();
    await saveTextNote(dialog, SECRET_TEXT);
    await screen.findByText(DESK_LOCAL_SAVED_TOAST);

    const queued = await storage.list(OWNER_A);
    expect(queued).toHaveLength(1);
    expect(JSON.stringify(queued[0]!.payload)).not.toContain(TEST_INIT_DATA);
    expect(document.body.textContent ?? "").not.toContain(TEST_INIT_DATA);
    for (const spy of [logSpy, warnSpy]) {
      for (const call of spy.mock.calls) {
        const joined = call.map(String).join(" ");
        expect(joined).not.toContain(TEST_INIT_DATA);
        expect(joined).not.toContain(SECRET_TEXT);
      }
    }

    dispatchOnline();
    expect(await screen.findByText(DESK_ONLINE_SENT_TOAST)).toBeInTheDocument();
    for (const spy of [logSpy, warnSpy]) {
      for (const call of spy.mock.calls) {
        const joined = call.map(String).join(" ");
        expect(joined).not.toContain(TEST_INIT_DATA);
        expect(joined).not.toContain(SECRET_TEXT);
      }
    }
    expect(document.body.textContent ?? "").not.toContain(TEST_INIT_DATA);
  });
});

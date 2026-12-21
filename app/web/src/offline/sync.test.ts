import { afterEach, describe, expect, it, vi } from "vitest";
import type { OfflineApi } from "../api/offline";
import { ApiError } from "../api/client";
import {
  InMemoryOutboxBackend,
  InMemoryOutboxStorage,
  type OutboxKind,
  type OutboxPayload,
  type OutboxRecord,
} from "./outbox";
import {
  OUTBOX_MEMORY_OWNER_SCOPE,
  OutboxQueue,
} from "./outbox-queue";
import {
  createOfflineOutboxSender,
  OUTBOX_INVALID_PAYLOAD_MESSAGE,
  OutboxPayloadError,
  sortOutboxRecordsForSend,
  type OutboxSender,
} from "./operations";
import {
  createOutboxSync,
  OUTBOX_COPY_FAILED_MESSAGE,
  OUTBOX_NO_TEXT_MESSAGE,
  OUTBOX_RECORD_NOT_FOUND_MESSAGE,
  OUTBOX_RETRY_NOT_CONFLICT_MESSAGE,
  type OutboxSync,
  type OutboxSyncEvent,
  type OutboxSyncOptions,
  type OutboxSyncQueue,
} from "./sync";

const OWNER_A = "v1-aaaaaaaaaaaaaaaa";
const OWNER_B = "v1-bbbbbbbbbbbbbbbb";

function uuid(n: number): string {
  return `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
}

function key(n: number): string {
  return `10000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
}

const ID_1 = uuid(1);
const ID_2 = uuid(2);
const ID_3 = uuid(3);
const ID_4 = uuid(4);
const KEY_1 = key(1);
const KEY_2 = key(2);
const KEY_3 = key(3);
const KEY_4 = key(4);
const CHAPTER_ID = uuid(101);
const TEXT_ID = uuid(102);
const BOOK_ID = uuid(103);
const RECORDING_ID = uuid(104);

const engines: OutboxSync[] = [];

afterEach(() => {
  for (const engine of engines.splice(0)) {
    engine.dispose();
  }
  vi.useRealTimers();
});

function track(engine: OutboxSync): OutboxSync {
  engines.push(engine);
  return engine;
}

function createEngine(options: OutboxSyncOptions): OutboxSync {
  return track(
    createOutboxSync({
      eventTarget: null,
      onEvent: () => undefined,
      now: () => 1_000,
      ...options,
    }),
  );
}

async function makeQueue(
  ownerScope: string | null = OWNER_A,
  backend: InMemoryOutboxBackend = new InMemoryOutboxBackend(),
): Promise<OutboxQueue> {
  return OutboxQueue.create({
    ownerScope,
    storage: new InMemoryOutboxStorage({ backend, now: () => 1_000 }),
    onWarning: () => undefined,
  });
}

interface AddRecordOptions {
  idempotencyKey?: string;
  createdAt?: number;
  blob?: Blob | undefined;
}

async function addRecord(
  queue: OutboxQueue,
  id: string,
  kind: OutboxKind,
  payload: OutboxPayload,
  options: AddRecordOptions = {},
): Promise<OutboxRecord> {
  return queue.add({
    id,
    kind,
    payload,
    idempotencyKey: options.idempotencyKey ?? KEY_1,
    createdAt: options.createdAt ?? 1_000,
    ...(options.blob === undefined ? {} : { blob: options.blob }),
  });
}

function deferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason: unknown) => void;
} {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function collectEvents(engine: OutboxSync): OutboxSyncEvent[] {
  const events: OutboxSyncEvent[] = [];
  engine.onEvent((event) => events.push(event));
  return events;
}

function fakeQueryClient() {
  return { invalidateQueries: vi.fn(async (): Promise<void> => undefined) };
}

function errorWithStatus(
  status: number,
  code: string,
  message: string,
): ApiError {
  return new ApiError(status, code, message);
}

describe("OutboxSync: успешная отправка и инвалидация", () => {
  it("отправляет запись с сохранённым ключом, удаляет её, инвалидирует кэши и шлёт событие", async () => {
    const queue = await makeQueue();
    const record = await addRecord(queue, ID_1, "textNote", { text: "Заметка" }, {
      idempotencyKey: KEY_1,
    });
    const send = vi.fn<OutboxSender["send"]>(async () => ({ text: { id: TEXT_ID } }));
    const queryClient = fakeQueryClient();
    const events: OutboxSyncEvent[] = [];
    const sync = track(
      createOutboxSync({
        queue,
        sender: { send },
        queryClient,
        eventTarget: null,
        now: () => 1_000,
        onEvent: (event) => events.push(event),
      }),
    );

    const result = await sync.sync();

    expect(result).toMatchObject({ ok: true, sent: 1, sentIds: [ID_1] });
    expect(send).toHaveBeenCalledTimes(1);
    const sentRecord = send.mock.calls[0]![0] as OutboxRecord;
    expect(sentRecord.id).toBe(record.id);
    expect(sentRecord.idempotencyKey).toBe(KEY_1);
    expect(sentRecord.payload).toEqual({ text: "Заметка" });
    expect(await queue.list()).toEqual([]);
    expect(queryClient.invalidateQueries).toHaveBeenCalledTimes(1);
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "sent",
        record: expect.objectContaining({
          id: ID_1,
          kind: "textNote",
          status: "sent",
        }),
      }),
    );
  });

  it("использует отправитель по умолчанию поверх OfflineApi", async () => {
    const queue = await makeQueue();
    await addRecord(queue, ID_1, "textNote", { text: "Привет" }, {
      idempotencyKey: KEY_1,
    });
    const note = vi.fn(async () => ({ text: { id: TEXT_ID } }));
    const api = { note } as unknown as OfflineApi;
    const sync = createEngine({
      queue,
      sender: createOfflineOutboxSender(api),
    });

    const result = await sync.sync();

    expect(result.sent).toBe(1);
    expect(note).toHaveBeenCalledWith(
      "Привет",
      KEY_1,
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(await queue.list()).toEqual([]);
  });
});

describe("OutboxSync: сетевые ошибки, таймаут и 5xx", () => {
  it("после сетевой ошибки повторяет по таймеру тем же ключом и не создаёт дубль", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2025-01-01T00:00:00.000Z"));
    const queue = await makeQueue();
    await addRecord(queue, ID_1, "textNote", { text: "Одноразовая заметка" }, {
      idempotencyKey: KEY_1,
    });

    let created = 0;
    const serverResults = new Map<string, unknown>();
    let failNext = true;
    const send = vi.fn(async (record: OutboxRecord) => {
      const saved = serverResults.get(record.idempotencyKey);
      if (saved !== undefined) {
        return saved;
      }
      created += 1;
      const result = { text: { id: TEXT_ID, created } };
      serverResults.set(record.idempotencyKey, result);
      if (failNext) {
        failNext = false;
        throw errorWithStatus(
          0,
          "network_error",
          "Нет соединения с сервером. Проверьте сеть.",
        );
      }
      return result;
    });
    const queryClient = fakeQueryClient();
    const events = collectEvents(
      createEngine({
        queue,
        sender: { send },
        queryClient,
        now: () => Date.now(),
        retryBaseDelayMs: 1_000,
        retryMaxDelayMs: 10_000,
      }),
    );
    const sync = engines.at(-1)!;
    events.length = 0;

    const first = await sync.sync();
    expect(first).toMatchObject({ sent: 0, stoppedBy: "retry" });
    expect(created).toBe(1);
    let records = await queue.list();
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      status: "pending",
      attempts: 1,
      errorCode: "network_error",
      idempotencyKey: KEY_1,
      payload: { text: "Одноразовая заметка" },
    });
    expect(records[0]!.nextAttemptAt).toBeGreaterThan(Date.now());
    expect(queryClient.invalidateQueries).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1_000);
    // Таймер мог уже завершить проход; повторный вызов либо присоединяется,
    // либо видит пустую очередь.
    await sync.sync();

    expect(send).toHaveBeenCalledTimes(2);
    expect(
      send.mock.calls.map((call) => (call[0] as OutboxRecord).idempotencyKey),
    ).toEqual([KEY_1, KEY_1]);
    expect(created).toBe(1);
    expect(serverResults.size).toBe(1);
    expect(await queue.list()).toEqual([]);
    expect(queryClient.invalidateQueries).toHaveBeenCalledTimes(1);
    expect(events.map((event) => event.type)).toEqual(["retry", "sent"]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("повторяет 503 и таймаут с тем же ключом при ручном запуске", async () => {
    const failures = [
      errorWithStatus(503, "tma_unavailable", "Сервис временно недоступен."),
      errorWithStatus(0, "timeout", "Превышено время ожидания ответа."),
      errorWithStatus(500, "http_500", "Ошибка сервера."),
    ];
    for (const failure of failures) {
      const queue = await makeQueue();
      await addRecord(queue, ID_1, "textNote", { text: "Повтор" }, {
        idempotencyKey: KEY_1,
      });
      const send = vi
        .fn<OutboxSender["send"]>()
        .mockRejectedValueOnce(failure)
        .mockResolvedValueOnce({ ok: true });
      const sync = createEngine({
        queue,
        sender: { send },
        retryBaseDelayMs: 1_000,
      });

      const first = await sync.sync();
      expect(first.stoppedBy).toBe("retry");
      const pending = await queue.list();
      expect(pending[0]).toMatchObject({
        status: "pending",
        attempts: 1,
        idempotencyKey: KEY_1,
      });
      expect(pending[0]!.errorCode).toBe(
        failure.code === "http_500" ? "http_500" : failure.code,
      );

      const second = await sync.sync();
      expect(second.sent).toBe(1);
      expect(
        send.mock.calls.map((call) => (call[0] as OutboxRecord).idempotencyKey),
      ).toEqual([KEY_1, KEY_1]);
      expect(await queue.list()).toEqual([]);
    }
  });
});

describe("OutboxSync: конфликт 409 и действия пользователя", () => {
  it("409 переводит запись в conflict, сохраняет текст и останавливает авто-повтор", async () => {
    vi.useFakeTimers();
    const queue = await makeQueue();
    await addRecord(queue, ID_1, "textNote", { text: "Введённый текст" }, {
      idempotencyKey: KEY_1,
    });
    const send = vi.fn<OutboxSender["send"]>(async () => {
      throw errorWithStatus(
        409,
        "chapter_changed",
        "Глава изменилась. Обновите её и повторите правку.",
      );
    });
    const events: OutboxSyncEvent[] = [];
    const sync = track(
      createOutboxSync({
        queue,
        sender: { send },
        eventTarget: null,
        now: () => 1_000,
        onEvent: (event) => events.push(event),
      }),
    );

    const result = await sync.sync();

    expect(result).toMatchObject({ sent: 0, stoppedBy: "conflict" });
    const records = await queue.list();
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      id: ID_1,
      status: "conflict",
      errorCode: "chapter_changed",
      attempts: 1,
      nextAttemptAt: null,
      idempotencyKey: KEY_1,
      payload: { text: "Введённый текст" },
    });
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "conflict",
        record: expect.objectContaining({ id: ID_1, status: "conflict" }),
      }),
    );
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("неразрешимый 400 конфликтного характера тоже даёт conflict с сохранением данных", async () => {
    const queue = await makeQueue();
    await addRecord(queue, ID_1, "sheetTextEdit", {
      textId: TEXT_ID,
      variant: "raw",
      expectedText: "Старый",
      expectedUpdatedAt: "2025-01-01T00:00:00.000Z",
      text: "Новый лист",
    }, { idempotencyKey: KEY_1 });
    const send = vi.fn<OutboxSender["send"]>(async () => {
      throw errorWithStatus(400, "sheet_empty", "Лист не может быть пустым");
    });
    const sync = createEngine({ queue, sender: { send } });

    const result = await sync.sync();

    expect(result.stoppedBy).toBe("conflict");
    const records = await queue.list();
    expect(records[0]).toMatchObject({
      status: "conflict",
      errorCode: "sheet_empty",
      payload: {
        textId: TEXT_ID,
        variant: "raw",
        text: "Новый лист",
      },
    });
  });

  it("«Скопировать текст» пишет в буфер, а при сбое возвращает ошибку без потери записи", async () => {
    const queue = await makeQueue();
    await addRecord(queue, ID_1, "textNote", { text: "Текст для копирования" }, {
      idempotencyKey: KEY_1,
    });
    const send = vi.fn<OutboxSender["send"]>(async () => {
      throw errorWithStatus(409, "chapter_changed", "Глава изменилась.");
    });
    const writeText = vi
      .fn<(text: string) => Promise<void>>()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("буфер недоступен"));
    const sync = createEngine({
      queue,
      sender: { send },
      clipboard: { writeText },
    });
    await sync.sync();

    const copied = await sync.copyConflictText(ID_1);
    expect(copied).toEqual({ ok: true, status: "copied" });
    expect(writeText).toHaveBeenCalledWith("Текст для копирования");

    const failed = await sync.copyConflictText(ID_1);
    expect(failed).toEqual({
      ok: false,
      code: "clipboard_unavailable",
      message: OUTBOX_COPY_FAILED_MESSAGE,
    });
    expect(await queue.list()).toEqual([
      expect.objectContaining({
        id: ID_1,
        status: "conflict",
        payload: { text: "Текст для копирования" },
      }),
    ]);

    const withoutClipboard = createEngine({
      queue,
      sender: { send },
      clipboard: null,
    });
    expect(await withoutClipboard.copyConflictText(ID_1)).toEqual({
      ok: false,
      code: "clipboard_unavailable",
      message: OUTBOX_COPY_FAILED_MESSAGE,
    });
    expect(await sync.copyConflictText("ffffffff-ffff-4fff-8fff-ffffffffffff")).toEqual({
      ok: false,
      code: "not_found",
      message: OUTBOX_RECORD_NOT_FOUND_MESSAGE,
    });
  });

  it("«Повторить» отправляет конфликтную правку главы с актуальной версией и тем же ключом", async () => {
    const queue = await makeQueue();
    const payload = {
      chapterId: CHAPTER_ID,
      scope: "chapter" as const,
      expectedText: "Старый текст главы",
      expectedUpdatedAt: "2025-01-01T00:00:00.000Z",
      text: "Текст пользователя",
    };
    await addRecord(queue, ID_1, "chapterTextEdit", payload, {
      idempotencyKey: KEY_1,
    });
    const editChapterText = vi
      .fn()
      .mockRejectedValueOnce(
        errorWithStatus(
          409,
          "chapter_changed",
          "Глава изменилась. Обновите её и повторите правку.",
        ),
      )
      .mockResolvedValueOnce({ chapter: { id: CHAPTER_ID } });
    const chapter = vi.fn(async () => ({
      chapter: {
        id: CHAPTER_ID,
        text: "Новый текст главы",
        updatedAt: "2025-01-02T00:00:00.000Z",
      },
    }));
    const api = { editChapterText, chapter } as unknown as OfflineApi;
    const queryClient = fakeQueryClient();
    const events: OutboxSyncEvent[] = [];
    const sync = track(
      createOutboxSync({
        queue,
        sender: createOfflineOutboxSender(api),
        queryClient,
        eventTarget: null,
        onEvent: (event) => events.push(event),
      }),
    );

    await sync.sync();
    expect((await queue.list())[0]).toMatchObject({
      status: "conflict",
      errorCode: "chapter_changed",
    });
    expect(editChapterText).toHaveBeenCalledTimes(1);
    expect(editChapterText.mock.calls[0]!.slice(0, 3)).toEqual([
      CHAPTER_ID,
      {
        scope: "chapter",
        expectedText: "Старый текст главы",
        expectedUpdatedAt: "2025-01-01T00:00:00.000Z",
        text: "Текст пользователя",
      },
      KEY_1,
    ]);
    expect(chapter).not.toHaveBeenCalled();

    const retried = await sync.retryConflict(ID_1);

    expect(retried).toEqual({ ok: true, status: "sent" });
    expect(chapter).toHaveBeenCalledWith(CHAPTER_ID, {});
    expect(editChapterText).toHaveBeenCalledTimes(2);
    expect(editChapterText.mock.calls[1]!.slice(0, 3)).toEqual([
      CHAPTER_ID,
      {
        scope: "chapter",
        expectedText: "Новый текст главы",
        expectedUpdatedAt: "2025-01-02T00:00:00.000Z",
        text: "Текст пользователя",
      },
      KEY_1,
    ]);
    expect(await queue.list()).toEqual([]);
    expect(queryClient.invalidateQueries).toHaveBeenCalledTimes(1);
    expect(events.map((event) => event.type)).toEqual(["conflict", "sent"]);
  });

  it("неизменяемый не-конфликт повторяется только явно и с переданным payload", async () => {
    const queue = await makeQueue();
    await addRecord(queue, ID_1, "textNote", { text: "Текст" }, {
      idempotencyKey: KEY_1,
    });
    const send = vi.fn<OutboxSender["send"]>(async () => {
      throw errorWithStatus(409, "chapter_changed", "Конфликт.");
    });
    const sync = createEngine({ queue, sender: { send } });
    await sync.sync();

    expect(await sync.retryConflict(ID_1, { skipRefresh: true })).toEqual({
      ok: false,
      code: "chapter_changed",
      message: "Запись снова не совпала с актуальной версией. Текст сохранён.",
    });
    expect(await queue.list()).toEqual([
      expect.objectContaining({ id: ID_1, status: "conflict" }),
    ]);

    const secondQueue = await makeQueue();
    await addRecord(secondQueue, ID_2, "textNote", { text: "Обычная" }, {
      idempotencyKey: KEY_2,
    });
    const secondSync = createEngine({
      queue: secondQueue,
      sender: { send: vi.fn(async () => ({ ok: true })) },
    });
    expect(await secondSync.retryConflict(ID_2)).toEqual({
      ok: false,
      code: "invalid_state",
      message: OUTBOX_RETRY_NOT_CONFLICT_MESSAGE,
    });
  });

  it("нет текста для копирования — понятная ошибка без изменения записи", async () => {
    const queue = await makeQueue();
    await addRecord(queue, ID_1, "chapterToSheet", {
      chapterId: CHAPTER_ID,
      removeChapter: false,
    }, { idempotencyKey: KEY_1 });
    const send = vi.fn<OutboxSender["send"]>(async () => {
      throw errorWithStatus(409, "chapter_empty", "Глава пуста. Лист не создан.");
    });
    const writeText = vi.fn(async () => undefined);
    const sync = createEngine({
      queue,
      sender: { send },
      clipboard: { writeText },
    });
    await sync.sync();

    expect(await sync.copyConflictText(ID_1)).toEqual({
      ok: false,
      code: "no_text",
      message: OUTBOX_NO_TEXT_MESSAGE,
    });
    expect(writeText).not.toHaveBeenCalled();
    expect((await queue.list())[0]).toMatchObject({
      id: ID_1,
      status: "conflict",
      payload: { chapterId: CHAPTER_ID, removeChapter: false },
    });
  });
});

describe("OutboxSync: порядок очереди и чанков", () => {
  it("отправляет чанки по partIndex → chunkIndex, а остальное — FIFO, с сохранёнными ключами", async () => {
    const queue = await makeQueue();
    const audio = (): Blob => new Blob(["audio"], { type: "audio/webm" });
    await addRecord(queue, ID_1, "audioChunk", {
      recordingId: RECORDING_ID,
      partIndex: 2,
      chunkIndex: 0,
      durationSec: 5,
    }, { idempotencyKey: KEY_1, createdAt: 100, blob: audio() });
    await addRecord(queue, ID_2, "audioChunk", {
      recordingId: RECORDING_ID,
      partIndex: 1,
      chunkIndex: 0,
      durationSec: 5,
    }, { idempotencyKey: KEY_2, createdAt: 200, blob: audio() });
    await addRecord(queue, ID_3, "audioChunk", {
      recordingId: RECORDING_ID,
      partIndex: 1,
      chunkIndex: 1,
      durationSec: 5,
    }, { idempotencyKey: KEY_3, createdAt: 300, blob: audio() });
    await addRecord(queue, ID_4, "textNote", { text: "После чанков" }, {
      idempotencyKey: KEY_4,
      createdAt: 400,
    });
    const sent: Array<{ id: string; key: string }> = [];
    const send = vi.fn(async (record: OutboxRecord) => {
      sent.push({ id: record.id, key: record.idempotencyKey });
      return { ok: true };
    });
    const sync = createEngine({ queue, sender: { send } });

    const result = await sync.sync();

    expect(result.sent).toBe(4);
    expect(sent).toEqual([
      { id: ID_2, key: KEY_2 },
      { id: ID_3, key: KEY_3 },
      { id: ID_1, key: KEY_1 },
      { id: ID_4, key: KEY_4 },
    ]);
    expect(await queue.list()).toEqual([]);
  });

  it("сортировка сохраняет FIFO остальных записей и упорядочивает чанки", () => {
    const record = (
      id: string,
      kind: OutboxKind,
      createdAt: number,
      payload: OutboxPayload,
    ): OutboxRecord => ({
      id,
      ownerScope: OWNER_A,
      kind,
      payload,
      idempotencyKey: key(1),
      createdAt,
      attempts: 0,
      nextAttemptAt: null,
      status: "pending",
      errorCode: null,
    });
    const ordered = sortOutboxRecordsForSend([
      record(ID_1, "audioChunk", 100, { partIndex: 2, chunkIndex: 0 }),
      record(ID_2, "textNote", 150, { text: "заметка" }),
      record(ID_3, "audioChunk", 200, { partIndex: 1, chunkIndex: 1 }),
      record(ID_4, "audioChunk", 300, { partIndex: 1, chunkIndex: 0 }),
    ]);
    expect(ordered.map((item) => item.id)).toEqual([
      ID_4,
      ID_2,
      ID_3,
      ID_1,
    ]);
  });
});

describe("OutboxSync: частичный успех и 404", () => {
  it("при частичном успехе удаляет отправленное, остальное оставляет с прежними ключами", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2025-01-01T00:00:00.000Z"));
    const queue = await makeQueue();
    await addRecord(queue, ID_1, "textNote", { text: "A" }, {
      idempotencyKey: KEY_1,
      createdAt: 100,
    });
    await addRecord(queue, ID_2, "textNote", { text: "B" }, {
      idempotencyKey: KEY_2,
      createdAt: 200,
    });
    await addRecord(queue, ID_3, "textNote", { text: "C" }, {
      idempotencyKey: KEY_3,
      createdAt: 300,
    });
    const calls: string[] = [];
    let failB = true;
    const send = vi.fn(async (record: OutboxRecord) => {
      calls.push(record.id);
      if (record.id === ID_2 && failB) {
        throw errorWithStatus(503, "tma_unavailable", "Сервис временно недоступен.");
      }
      return { ok: true };
    });
    const queryClient = fakeQueryClient();
    const events = collectEvents(
      createEngine({
        queue,
        sender: { send },
        queryClient,
        now: () => Date.now(),
        retryBaseDelayMs: 1_000,
      }),
    );
    const sync = engines.at(-1)!;
    events.length = 0;

    const first = await sync.sync();

    expect(first).toMatchObject({ sent: 1, sentIds: [ID_1], stoppedBy: "retry" });
    expect(calls).toEqual([ID_1, ID_2]);
    expect(queryClient.invalidateQueries).toHaveBeenCalledTimes(1);
    let records = await queue.list();
    expect(records.map((record) => record.id)).toEqual([ID_2, ID_3]);
    expect(records[0]).toMatchObject({
      id: ID_2,
      status: "pending",
      attempts: 1,
      errorCode: "tma_unavailable",
      idempotencyKey: KEY_2,
      payload: { text: "B" },
    });
    expect(records[1]).toMatchObject({
      id: ID_3,
      status: "pending",
      attempts: 0,
      errorCode: null,
      idempotencyKey: KEY_3,
      payload: { text: "C" },
    });

    failB = false;
    await vi.advanceTimersByTimeAsync(1_000);
    await sync.sync();

    expect(calls).toEqual([ID_1, ID_2, ID_2, ID_3]);
    expect(records).toHaveLength(2);
    expect(
      (send.mock.calls.at(-1)![0] as OutboxRecord).idempotencyKey,
    ).toBe(KEY_3);
    expect(await queue.list()).toEqual([]);
    expect(queryClient.invalidateQueries).toHaveBeenCalledTimes(3);
    expect(events.map((event) => event.type)).toEqual([
      "sent",
      "retry",
      "sent",
      "sent",
    ]);
  });

  it("404 переводит запись в failed без автоповтора и не зацикливает остальные", async () => {
    vi.useFakeTimers();
    const queue = await makeQueue();
    await addRecord(queue, ID_1, "textNote", { text: "Удалённая глава" }, {
      idempotencyKey: KEY_1,
      createdAt: 100,
    });
    await addRecord(queue, ID_2, "textNote", { text: "Следующая" }, {
      idempotencyKey: KEY_2,
      createdAt: 200,
    });
    const calls: string[] = [];
    const send = vi.fn(async (record: OutboxRecord) => {
      calls.push(record.id);
      if (record.id === ID_1) {
        throw errorWithStatus(404, "not_found", "Не найдено.");
      }
      return { ok: true };
    });
    const events = collectEvents(
      createEngine({
        queue,
        sender: { send },
        now: () => 1_000,
        retryBaseDelayMs: 1_000,
      }),
    );
    const sync = engines.at(-1)!;
    events.length = 0;

    const first = await sync.sync();

    expect(first).toMatchObject({ sent: 1, sentIds: [ID_2] });
    expect(calls).toEqual([ID_1, ID_2]);
    expect(events.map((event) => event.type)).toEqual(["failed", "sent"]);
    const records = await queue.list();
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      id: ID_1,
      status: "failed",
      errorCode: "not_found",
      attempts: 1,
      nextAttemptAt: null,
      idempotencyKey: KEY_1,
      payload: { text: "Удалённая глава" },
    });
    expect(vi.getTimerCount()).toBe(0);

    await vi.advanceTimersByTimeAsync(120_000);
    const second = await sync.sync();
    expect(second.sent).toBe(0);
    expect(calls).toEqual([ID_1, ID_2]);
  });
});

describe("OutboxSync: владелец, параллельность и хранилище", () => {
  it("при смене владельца останавливает старую очередь и не отправляет чужие записи", async () => {
    const backend = new InMemoryOutboxBackend();
    const queue = await makeQueue(OWNER_A, backend);
    await addRecord(queue, ID_1, "textNote", { text: "Чужая запись" }, {
      idempotencyKey: KEY_1,
      createdAt: 100,
    });
    const called = deferred<void>();
    const oldSend = deferred<unknown>();
    let capturedSignal: AbortSignal | undefined;
    const sentIds: string[] = [];
    const send = vi.fn(
      async (record: OutboxRecord, context?: { signal?: AbortSignal }) => {
        if (record.id === ID_1) {
          capturedSignal = context?.signal;
          called.resolve();
          return oldSend.promise;
        }
        sentIds.push(record.id);
        return { ok: true };
      },
    );
    const queryClient = fakeQueryClient();
    const events: OutboxSyncEvent[] = [];
    const sync = track(
      createOutboxSync({
        queue,
        sender: { send },
        queryClient,
        eventTarget: null,
        onEvent: (event) => events.push(event),
      }),
    );

    const oldRun = sync.sync();
    await called.promise;

    await queue.setOwnerScope(OWNER_B);
    expect(capturedSignal?.aborted).toBe(true);
    expect(await queue.list()).toEqual([]);

    await addRecord(queue, ID_2, "textNote", { text: "Новая запись" }, {
      idempotencyKey: KEY_2,
      createdAt: 200,
    });
    const newRun = await sync.sync();
    expect(newRun.sent).toBe(1);
    expect(sentIds).toEqual([ID_2]);

    oldSend.resolve({ ok: true });
    const oldResult = await oldRun;
    expect(oldResult).toMatchObject({ ok: false, stoppedBy: "aborted", sent: 0 });
    expect(sentIds).toEqual([ID_2]);
    expect(await queue.list()).toEqual([]);
    expect(queryClient.invalidateQueries).toHaveBeenCalledTimes(1);
    expect(
      events.filter((event) => event.type === "sent").map((event) =>
        event.type === "sent" ? event.record.id : "",
      ),
    ).toEqual([ID_2]);
    expect(send.mock.calls.map((call) => (call[0] as OutboxRecord).ownerScope)).toEqual([
      OWNER_A,
      OWNER_B,
    ]);
  });

  it("не отправляет записи с чужим ownerScope, если адаптер вернул их", async () => {
    const foreign: OutboxRecord = {
      id: ID_1,
      ownerScope: OWNER_A,
      kind: "textNote",
      payload: { text: "Чужая" },
      idempotencyKey: KEY_1,
      createdAt: 100,
      attempts: 0,
      nextAttemptAt: null,
      status: "pending",
      errorCode: null,
    };
    const queue: OutboxSyncQueue = {
      ownerScope: OWNER_B,
      list: async () => [foreign],
      get: async () => foreign,
      update: async () => foreign,
      remove: async () => false,
      registerSyncStop: () => () => undefined,
    };
    const send = vi.fn(async () => ({ ok: true }));
    const sync = createEngine({ queue, sender: { send } });

    const result = await sync.sync();

    expect(result.sent).toBe(0);
    expect(send).not.toHaveBeenCalled();
  });

  it("одновременные запуски не отправляют одну запись дважды", async () => {
    const queue = await makeQueue();
    await addRecord(queue, ID_1, "textNote", { text: "Одна запись" }, {
      idempotencyKey: KEY_1,
    });
    const sendDeferred = deferred<unknown>();
    const sendCalled = deferred<void>();
    const send = vi.fn(async () => {
      sendCalled.resolve();
      return sendDeferred.promise;
    });
    const sync = createEngine({ queue, sender: { send } });

    const first = sync.sync();
    const second = sync.sync();
    expect(first).toBe(second);
    await sendCalled.promise;
    expect(send).toHaveBeenCalledTimes(1);

    sendDeferred.resolve({ ok: true });
    const [firstResult, secondResult] = await Promise.all([first, second]);
    expect(firstResult.sent).toBe(1);
    expect(secondResult.sent).toBe(1);
    expect(send).toHaveBeenCalledTimes(1);
    expect(await queue.list()).toEqual([]);
  });

  it("работает при недоступном IndexedDB и не падает при сбое хранилища", async () => {
    const memoryQueue = await OutboxQueue.create({
      ownerScope: OWNER_A,
      indexedDB: null,
      onWarning: () => undefined,
    });
    expect(memoryQueue.storageMode).toBe("memory");
    await addRecord(memoryQueue, ID_1, "textNote", { text: "В памяти" }, {
      idempotencyKey: KEY_1,
    });
    const memorySend = vi.fn(async () => ({ ok: true }));
    const memorySync = createEngine({
      queue: memoryQueue,
      sender: { send: memorySend },
      now: () => 1_000,
    });
    expect((await memorySync.sync()).sent).toBe(1);
    expect(await memoryQueue.list()).toEqual([]);

    const events: OutboxSyncEvent[] = [];
    const brokenQueue: OutboxSyncQueue = {
      ownerScope: OWNER_A,
      list: async () => {
        throw new Error("IndexedDB недоступна");
      },
      get: async () => undefined,
      update: async () => undefined,
      remove: async () => false,
      registerSyncStop: () => () => undefined,
    };
    const brokenSend = vi.fn(async () => ({ ok: true }));
    const brokenSync = track(
      createOutboxSync({
        queue: brokenQueue,
        sender: { send: brokenSend },
        eventTarget: null,
        onEvent: (event) => events.push(event),
      }),
    );
    const brokenResult = await brokenSync.sync();
    expect(brokenResult).toMatchObject({
      ok: false,
      sent: 0,
      stoppedBy: "storage",
      errorCode: "storage_unavailable",
    });
    expect(brokenSend).not.toHaveBeenCalled();
    expect(events).toContainEqual({
      type: "error",
      code: "storage_unavailable",
      message: "Не удалось обратиться к очереди. Попробуйте ещё раз.",
    });

    const failingUpdate: OutboxSyncQueue = {
      ownerScope: OWNER_A,
      list: async () => [
        {
          id: ID_1,
          ownerScope: OWNER_A,
          kind: "textNote",
          payload: { text: "Текст" },
          idempotencyKey: KEY_1,
          createdAt: 100,
          attempts: 0,
          nextAttemptAt: null,
          status: "pending",
          errorCode: null,
        },
      ],
      get: async () => undefined,
      update: async () => {
        throw new Error("запись недоступна");
      },
      remove: async () => false,
      registerSyncStop: () => () => undefined,
    };
    const updateSync = createEngine({
      queue: failingUpdate,
      sender: { send: brokenSend },
    });
    const updateResult = await updateSync.sync();
    expect(updateResult.stoppedBy).toBe("storage");
    expect(brokenSend).not.toHaveBeenCalled();
  });

  it("без Telegram использует memory-only область владельца", async () => {
    const queue = await makeQueue(null);
    await addRecord(queue, ID_1, "textNote", { text: "Без владельца" }, {
      idempotencyKey: KEY_1,
    });
    const send = vi.fn(async (record: OutboxRecord) => {
      expect(record.ownerScope).toBe(OUTBOX_MEMORY_OWNER_SCOPE);
      return { ok: true };
    });
    const sync = createEngine({ queue, sender: { send } });
    expect(sync.ownerScope).toBe(OUTBOX_MEMORY_OWNER_SCOPE);
    expect((await sync.sync()).sent).toBe(1);
  });
});

describe("OutboxSync: события online/offline", () => {
  it("слушает online/offline, не отправляет офлайн и автоматически досылает при возврате сети", async () => {
    const target = new EventTarget();
    const queue = await makeQueue();
    await addRecord(queue, ID_1, "textNote", { text: "Офлайн-заметка" }, {
      idempotencyKey: KEY_1,
    });
    const send = vi.fn(async () => ({ ok: true }));
    const events: OutboxSyncEvent[] = [];
    const sync = track(
      createOutboxSync({
        queue,
        sender: { send },
        eventTarget: target,
        isOnline: () => true,
        now: () => 1_000,
        onEvent: (event) => events.push(event),
      }),
    );

    target.dispatchEvent(new Event("offline"));
    expect(sync.isOnline).toBe(false);
    expect(events).toEqual([{ type: "offline" }]);

    const offlineResult = await sync.sync();
    expect(offlineResult).toEqual({
      ok: false,
      sent: 0,
      sentIds: [],
      skipped: "offline",
    });
    expect(send).not.toHaveBeenCalled();
    expect((await queue.list())[0]).toMatchObject({
      id: ID_1,
      status: "pending",
      payload: { text: "Офлайн-заметка" },
    });

    target.dispatchEvent(new Event("online"));
    expect(sync.isOnline).toBe(true);
    const onlineResult = await sync.sync();

    expect(onlineResult.sent).toBe(1);
    expect(send).toHaveBeenCalledTimes(1);
    expect(await queue.list()).toEqual([]);
    expect(events.map((event) => event.type)).toEqual([
      "offline",
      "online",
      "sent",
    ]);
  });

  it("не шлёт сетевую ошибку в консоль и не раскрывает текст/ключ в событиях", async () => {
    const spies = (["log", "info", "warn", "debug"] as const).map((name) =>
      vi.spyOn(console, name).mockImplementation(() => undefined),
    );
    try {
      const queue = await makeQueue();
      const secretText = "Секретный текст рукописи";
      await addRecord(queue, ID_1, "textNote", { text: secretText }, {
        idempotencyKey: KEY_1,
      });
      const events: OutboxSyncEvent[] = [];
      const send = vi.fn<OutboxSender["send"]>(async () => {
        throw errorWithStatus(409, "chapter_changed", "Глава изменилась.");
      });
      const writeText = vi.fn(async () => {
        throw new Error("clipboard denied");
      });
      const sync = track(
        createOutboxSync({
          queue,
          sender: { send },
          clipboard: { writeText },
          eventTarget: null,
          now: () => 1_000,
          onEvent: (event) => events.push(event),
        }),
      );

      await sync.sync();
      await sync.copyConflictText(ID_1);

      for (const spy of spies) {
        expect(spy).not.toHaveBeenCalled();
      }
      const serialized = JSON.stringify(events);
      expect(serialized).not.toContain(secretText);
      expect(serialized).not.toContain(KEY_1);
      expect(await queue.list()).toEqual([
        expect.objectContaining({
          id: ID_1,
          status: "conflict",
          payload: { text: secretText },
          idempotencyKey: KEY_1,
        }),
      ]);
    } finally {
      for (const spy of spies) {
        spy.mockRestore();
      }
    }
  });

  it("повреждённый payload становится conflict без сетевого вызова и без потери данных", async () => {
    const queue = await makeQueue();
    await addRecord(queue, ID_1, "textNote", { text: 42 }, {
      idempotencyKey: KEY_1,
    });
    const note = vi.fn(async () => ({ text: { id: TEXT_ID } }));
    const api = { note } as unknown as OfflineApi;
    const events = collectEvents(
      createEngine({
        queue,
        sender: createOfflineOutboxSender(api),
      }),
    );
    const sync = engines.at(-1)!;
    events.length = 0;

    const result = await sync.sync();

    expect(result.stoppedBy).toBe("conflict");
    expect(note).not.toHaveBeenCalled();
    const records = await queue.list();
    expect(records[0]).toMatchObject({
      id: ID_1,
      status: "conflict",
      errorCode: "invalid_payload",
      payload: { text: 42 },
      idempotencyKey: KEY_1,
    });
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "conflict",
        message: OUTBOX_INVALID_PAYLOAD_MESSAGE,
      }),
    );

    const malformed = createOfflineOutboxSender(api);
    await expect(
      malformed.send({
        ...records[0]!,
        payload: { text: "ok" },
        kind: "audioChunk",
      }),
    ).rejects.toBeInstanceOf(OutboxPayloadError);
  });
});

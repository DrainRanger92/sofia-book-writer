import { describe, expect, it } from "vitest";
import {
  InMemoryOutboxBackend,
  InMemoryOutboxStorage,
  OUTBOX_KINDS,
  OUTBOX_LIMIT_ERROR_MESSAGE,
  OUTBOX_MAX_BYTES,
  OUTBOX_MAX_RECORDS,
  OutboxLimitError,
  OutboxValidationError,
  estimateOutboxRecordBytes,
  type OutboxRecordInput,
} from "./outbox";

const ID_1 = "11111111-1111-4111-8111-111111111111";
const ID_2 = "22222222-2222-4222-8222-222222222222";
const ID_3 = "33333333-3333-4333-8333-333333333333";
const OWNER_A = "scope-owner-a";
const OWNER_B = "scope-owner-b";

function note(
  id: string,
  createdAt: number,
  extra: Partial<OutboxRecordInput> = {},
): OutboxRecordInput {
  return {
    id,
    ownerScope: OWNER_A,
    kind: "textNote",
    payload: { text: `заметка ${id}` },
    idempotencyKey: `key-${id}`,
    createdAt,
    ...extra,
  };
}

describe("in-memory OutboxStorage: CRUD и порядок", () => {
  it("добавляет, читает, обновляет и удаляет записи с полным форматом", async () => {
    const storage = new InMemoryOutboxStorage({ now: () => 1_000 });
    const added = await storage.add(note(ID_1, 1_000));

    expect(added).toMatchObject({
      id: ID_1,
      ownerScope: OWNER_A,
      kind: "textNote",
      payload: { text: `заметка ${ID_1}` },
      idempotencyKey: `key-${ID_1}`,
      createdAt: 1_000,
      attempts: 0,
      nextAttemptAt: null,
      status: "pending",
      errorCode: null,
    });
    expect(added.blob).toBeUndefined();
    expect(await storage.get(OWNER_A, ID_1)).toEqual(added);

    const updated = await storage.update(OWNER_A, ID_1, {
      status: "sending",
      attempts: 2,
      nextAttemptAt: 5_000,
      errorCode: "network_error",
      payload: { text: "исправлено" },
    });
    expect(updated).toMatchObject({
      id: ID_1,
      createdAt: 1_000,
      status: "sending",
      attempts: 2,
      nextAttemptAt: 5_000,
      errorCode: "network_error",
      payload: { text: "исправлено" },
    });
    expect(await storage.update(OWNER_A, ID_3, { status: "failed" })).toBeUndefined();

    expect(await storage.remove(OWNER_A, ID_1)).toBe(true);
    expect(await storage.get(OWNER_A, ID_1)).toBeUndefined();
    expect(await storage.remove(OWNER_A, ID_1)).toBe(false);
  });

  it("выдаёт список FIFO по createdAt и не зависит от порядка вставки", async () => {
    const storage = new InMemoryOutboxStorage({ now: () => 1_000 });
    await storage.add(note(ID_2, 2_000));
    await storage.add(note(ID_1, 1_000));
    await storage.add(note(ID_3, 3_000));

    expect((await storage.list(OWNER_A)).map((record) => record.id)).toEqual([
      ID_1,
      ID_2,
      ID_3,
    ]);
  });

  it("генерирует id и idempotencyKey, если они не переданы, и сохраняет blob", async () => {
    const storage = new InMemoryOutboxStorage({ now: () => 500 });
    const blob = new Blob(["аудио"], { type: "audio/webm" });
    const added = await storage.add({
      ownerScope: OWNER_A,
      kind: "audioChunk",
      payload: { partIndex: 0, chunkIndex: 1 },
      blob,
    });

    expect(added.id).toMatch(/^[0-9a-f-]{36}$/u);
    expect(added.idempotencyKey).toMatch(/^[0-9a-f-]{36}$/u);
    expect(added.blob).toBe(blob);
    expect(added.createdAt).toBe(500);
    expect(added.status).toBe("pending");
  });

  it("принимает все доменные виды записей", async () => {
    const storage = new InMemoryOutboxStorage({ now: () => 1_000 });
    const stored = [];
    for (const [index, kind] of OUTBOX_KINDS.entries()) {
      stored.push(
        await storage.add({
          id: `00000000-0000-4000-8000-00000000000${index}`,
          ownerScope: OWNER_A,
          kind,
          payload: { index },
          idempotencyKey: `key-${kind}`,
          createdAt: index + 1,
        }),
      );
    }
    expect(stored.map((record) => record.kind)).toEqual([...OUTBOX_KINDS]);
    expect((await storage.list(OWNER_A)).map((record) => record.kind)).toEqual([
      ...OUTBOX_KINDS,
    ]);
  });

  it("не смешивает владельцев: ключ включает ownerScope", async () => {
    const storage = new InMemoryOutboxStorage({ now: () => 1_000 });
    await storage.add(note(ID_1, 1_000));
    await storage.add(note(ID_1, 1_000, { ownerScope: OWNER_B, payload: { text: "чужое" } }));
    await storage.add(note(ID_2, 2_000, { ownerScope: OWNER_B }));

    expect((await storage.list(OWNER_A)).map((record) => record.id)).toEqual([ID_1]);
    expect((await storage.list(OWNER_A))[0]?.payload).toEqual({
      text: `заметка ${ID_1}`,
    });
    expect((await storage.list(OWNER_B)).map((record) => record.id)).toEqual([
      ID_1,
      ID_2,
    ]);
    expect((await storage.get(OWNER_A, ID_2))).toBeUndefined();
    expect((await storage.get(OWNER_B, ID_1))?.payload).toEqual({ text: "чужое" });
  });

  it("очищает записи владельца и всё хранилище", async () => {
    const storage = new InMemoryOutboxStorage({ now: () => 1_000 });
    await storage.add(note(ID_1, 1_000));
    await storage.add(note(ID_2, 2_000));
    await storage.add(note(ID_3, 3_000, { ownerScope: OWNER_B }));

    await storage.clear(OWNER_A);
    expect(await storage.list(OWNER_A)).toEqual([]);
    expect((await storage.list(OWNER_B)).map((record) => record.id)).toEqual([ID_3]);

    await storage.clear();
    expect(await storage.list(OWNER_B)).toEqual([]);
  });

  it("удаляет успешно отправленную запись, сохраняя порядок остальных", async () => {
    const storage = new InMemoryOutboxStorage({ now: () => 1_000 });
    await storage.add(note(ID_1, 1_000));
    await storage.add(note(ID_2, 2_000));
    await storage.add(note(ID_3, 3_000));

    expect(await storage.remove(OWNER_A, ID_2)).toBe(true);
    expect((await storage.list(OWNER_A)).map((record) => record.id)).toEqual([
      ID_1,
      ID_3,
    ]);
  });
});

describe("in-memory OutboxStorage: приватность и нормализация", () => {
  it("отбрасывает initData, токены, ключи и лишние поля записи и payload", async () => {
    const storage = new InMemoryOutboxStorage({ now: () => 1_000 });
    const rawInput = {
      id: ID_1,
      ownerScope: OWNER_A,
      kind: "sheetTextEdit",
      payload: {
        text: "правка",
        initData: "raw-init-data-value",
        nested: {
          token: "secret-token-value",
          apiKey: "secret-api-key",
          keep: "оставить",
        },
        list: [{ accessToken: "secret-access" }, { ok: true }],
      },
      idempotencyKey: "key-1",
      createdAt: 1_000,
      initData: "raw-init-data-value",
      token: "secret-token-value",
      extraField: "лишнее",
    } as unknown as OutboxRecordInput;

    const added = await storage.add(rawInput);

    expect(Object.keys(added).sort()).toEqual([
      "attempts",
      "createdAt",
      "errorCode",
      "id",
      "idempotencyKey",
      "kind",
      "nextAttemptAt",
      "ownerScope",
      "payload",
      "status",
    ]);
    expect(added.payload).toEqual({
      text: "правка",
      nested: { keep: "оставить" },
      list: [{}, { ok: true }],
    });
    const serialized = JSON.stringify(await storage.list(OWNER_A));
    expect(serialized).not.toContain("raw-init-data-value");
    expect(serialized).not.toContain("secret-token-value");
    expect(serialized).not.toContain("secret-api-key");
    expect(serialized).not.toContain("secret-access");
    expect(serialized).not.toContain("лишнее");
  });

  it("отклоняет некорректные запись, вид, владельца, id и payload", async () => {
    const storage = new InMemoryOutboxStorage();

    await expect(
      storage.add(note(ID_1, 1_000, { kind: "unknown" as never })),
    ).rejects.toBeInstanceOf(OutboxValidationError);
    await expect(
      storage.add(note(ID_1, 1_000, { ownerScope: "   " })),
    ).rejects.toBeInstanceOf(OutboxValidationError);
    await expect(
      storage.add(note("not-a-uuid", 1_000)),
    ).rejects.toBeInstanceOf(OutboxValidationError);
    await expect(
      storage.add(note(ID_1, 1_000, { payload: "строка" as never })),
    ).rejects.toBeInstanceOf(OutboxValidationError);
    await expect(
      storage.add(note(ID_1, 1_000, { status: "broken" as never })),
    ).rejects.toBeInstanceOf(OutboxValidationError);
    expect(await storage.list(OWNER_A)).toEqual([]);
  });

  it("не отдаёт внутренние объекты наружу: изменение результата не мутирует очередь", async () => {
    const storage = new InMemoryOutboxStorage({ now: () => 1_000 });
    const added = await storage.add(note(ID_1, 1_000, { payload: { nested: { text: "исходный" } } }));
    (added.payload["nested"] as { text: string }).text = "изменено";
    added.payload["новое"] = true;

    const stored = await storage.get(OWNER_A, ID_1);
    expect(stored?.payload).toEqual({ nested: { text: "исходный" } });
  });
});

describe("in-memory OutboxStorage: лимиты и переполнение", () => {
  it("использует доменные константы лимита по умолчанию", () => {
    expect(OUTBOX_MAX_RECORDS).toBe(200);
    expect(OUTBOX_MAX_BYTES).toBe(100 * 1024 * 1024);
  });

  it("не теряет данные при переполнении по числу записей и позволяет повторить после очистки", async () => {
    const storage = new InMemoryOutboxStorage({
      limits: { maxRecords: 2 },
      now: () => 1_000,
    });
    await storage.add(note(ID_1, 1_000));
    await storage.add(note(ID_2, 2_000));

    let error: unknown;
    try {
      await storage.add(note(ID_3, 3_000));
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(OutboxLimitError);
    expect((error as Error).message).toBe(OUTBOX_LIMIT_ERROR_MESSAGE);
    expect((error as Error).message).toMatch(/Очередь переполнена/u);
    expect((error as Error).message).toMatch(/повторите/iu);
    expect((await storage.list(OWNER_A)).map((record) => record.id)).toEqual([
      ID_1,
      ID_2,
    ]);

    expect(await storage.remove(OWNER_A, ID_1)).toBe(true);
    const retried = await storage.add(note(ID_3, 3_000));
    expect(retried.id).toBe(ID_3);
    expect((await storage.list(OWNER_A)).map((record) => record.id)).toEqual([
      ID_2,
      ID_3,
    ]);
  });

  it("считает объём записей и блобов и не сохраняет переполняющую запись", async () => {
    const storage = new InMemoryOutboxStorage({
      limits: { maxBytes: 1_000 },
      now: () => 1_000,
    });
    const first = await storage.add(note(ID_1, 1_000, { payload: { text: "коротко" } }));
    expect(estimateOutboxRecordBytes(first)).toBeLessThan(1_000);

    const huge = new Blob(["а".repeat(1_200)], { type: "audio/webm" });
    await expect(
      storage.add(
        note(ID_2, 2_000, {
          kind: "audioChunk",
          payload: { partIndex: 0 },
          blob: huge,
        }),
      ),
    ).rejects.toBeInstanceOf(OutboxLimitError);
    expect((await storage.list(OWNER_A)).map((record) => record.id)).toEqual([ID_1]);

    await expect(
      storage.update(OWNER_A, ID_1, { payload: { text: "б".repeat(2_000) } }),
    ).rejects.toBeInstanceOf(OutboxLimitError);
    expect((await storage.get(OWNER_A, ID_1))?.payload).toEqual({ text: "коротко" });
  });

  it("считает лимит отдельно для каждого владельца", async () => {
    const storage = new InMemoryOutboxStorage({
      limits: { maxRecords: 1 },
      now: () => 1_000,
    });
    await storage.add(note(ID_1, 1_000));
    const foreign = await storage.add(note(ID_2, 1_000, { ownerScope: OWNER_B }));
    expect(foreign.ownerScope).toBe(OWNER_B);
    await expect(storage.add(note(ID_3, 2_000))).rejects.toBeInstanceOf(
      OutboxLimitError,
    );
  });
});

describe("in-memory OutboxStorage: переживание пересоздания экземпляра", () => {
  it("новый экземпляр на том же бэкенде видит записи и изменения (эмуляция reload)", async () => {
    const backend = new InMemoryOutboxBackend();
    const first = new InMemoryOutboxStorage({ backend, now: () => 1_000 });
    await first.add(note(ID_2, 2_000));
    await first.add(note(ID_1, 1_000));

    const reloaded = new InMemoryOutboxStorage({ backend });
    expect((await reloaded.list(OWNER_A)).map((record) => record.id)).toEqual([
      ID_1,
      ID_2,
    ]);
    await reloaded.update(OWNER_A, ID_1, { status: "sending", attempts: 1 });
    expect(await first.get(OWNER_A, ID_1)).toMatchObject({
      status: "sending",
      attempts: 1,
    });
    expect(await reloaded.remove(OWNER_A, ID_2)).toBe(true);
    expect(await first.get(OWNER_A, ID_2)).toBeUndefined();
  });
});

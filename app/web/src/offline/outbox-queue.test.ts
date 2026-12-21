import { describe, expect, it, vi } from "vitest";
import {
  InMemoryOutboxBackend,
  InMemoryOutboxStorage,
  OutboxLimitError,
  OutboxStorageUnavailableError,
  type OutboxRecordInput,
  type OutboxStorage,
} from "./outbox";
import {
  OUTBOX_MEMORY_OWNER_SCOPE,
  OUTBOX_UNAVAILABLE_WARNING,
  OutboxQueue,
} from "./outbox-queue";

const ID_1 = "11111111-1111-4111-8111-111111111111";
const ID_2 = "22222222-2222-4222-8222-222222222222";
const ID_3 = "33333333-3333-4333-8333-333333333333";
const SCOPE_A = "v1-aaaaaaaaaaaaaaaa";
const SCOPE_B = "v1-bbbbbbbbbbbbbbbb";

function item(
  id: string,
  extra: Partial<Omit<OutboxRecordInput, "ownerScope">> = {},
): Omit<OutboxRecordInput, "ownerScope"> {
  return {
    id,
    kind: "textNote",
    payload: { text: `заметка ${id}` },
    idempotencyKey: `key-${id}`,
    createdAt: 1_000,
    ...extra,
  };
}

describe("OutboxQueue: владелец и память", () => {
  it("без идентификатора владельца работает только в памяти, даже если IndexedDB есть", async () => {
    const opening = vi.fn<() => Promise<OutboxStorage>>();
    const warnings: Array<string | null> = [];
    const queue = await OutboxQueue.create({
      ownerScope: null,
      openStorage: opening,
      onWarning: (message) => warnings.push(message),
    });

    expect(queue.storageMode).toBe("memory");
    expect(queue.ownerScope).toBeNull();
    expect(opening).not.toHaveBeenCalled();
    expect(warnings).toEqual([]);

    const added = await queue.add(item(ID_1));
    expect(added.ownerScope).toBe(OUTBOX_MEMORY_OWNER_SCOPE);
    expect((await queue.list()).map((record) => record.id)).toEqual([ID_1]);
    expect(opening).not.toHaveBeenCalled();
  });

  it("без IndexedDB переходит в память с предупреждением и не блокирует ввод", async () => {
    const warnings: Array<string | null> = [];
    const queue = await OutboxQueue.create({
      ownerScope: SCOPE_A,
      indexedDB: null,
      onWarning: (message) => warnings.push(message),
    });

    expect(queue.storageMode).toBe("memory");
    expect(queue.warning).toBe(OUTBOX_UNAVAILABLE_WARNING);
    expect(warnings).toContain(OUTBOX_UNAVAILABLE_WARNING);
    expect(warnings[warnings.length - 1]).toBe(OUTBOX_UNAVAILABLE_WARNING);

    const added = await queue.add(item(ID_1));
    expect(added.ownerScope).toBe(SCOPE_A);
    expect((await queue.list()).map((record) => record.id)).toEqual([ID_1]);
    expect(await queue.update(ID_1, { status: "sending" })).toMatchObject({
      status: "sending",
    });
    expect(await queue.remove(ID_1)).toBe(true);
    expect(await queue.list()).toEqual([]);
  });

  it("переживает пересоздание очереди на том же хранилище (эмуляция reload)", async () => {
    const backend = new InMemoryOutboxBackend();
    const first = await OutboxQueue.create({
      ownerScope: SCOPE_A,
      storage: new InMemoryOutboxStorage({ backend, now: () => 1_000 }),
      onWarning: () => undefined,
    });
    await first.add(item(ID_2, { createdAt: 2_000 }));
    await first.add(item(ID_1, { createdAt: 1_000 }));
    first.close();

    const reloaded = await OutboxQueue.create({
      ownerScope: SCOPE_A,
      storage: new InMemoryOutboxStorage({ backend }),
      onWarning: () => undefined,
    });
    expect((await reloaded.list()).map((record) => record.id)).toEqual([
      ID_1,
      ID_2,
    ]);
    expect(await reloaded.get(ID_1)).toMatchObject({ ownerScope: SCOPE_A });
  });
});

describe("OutboxQueue: смена владельца", () => {
  it("останавливает синхронизацию старого владельца и очищает его записи", async () => {
    const backend = new InMemoryOutboxBackend();
    const storage = new InMemoryOutboxStorage({ backend, now: () => 1_000 });
    const queue = await OutboxQueue.create({
      ownerScope: SCOPE_A,
      storage,
      onWarning: () => undefined,
    });

    await queue.add(item(ID_1));
    await queue.add(item(ID_2, { createdAt: 2_000 }));
    const stopped: Array<string | null> = [];
    const changes: Array<{ previous: string | null; next: string | null }> = [];
    const unsubscribe = queue.registerSyncStop((ownerScope) => {
      stopped.push(ownerScope);
    });
    queue.onOwnerChange((change) => {
      changes.push(change);
    });

    expect(await queue.setOwnerScope(SCOPE_B)).toBe(true);
    expect(stopped).toEqual([SCOPE_A]);
    expect(changes).toEqual([{ previous: SCOPE_A, next: SCOPE_B }]);
    expect(queue.ownerScope).toBe(SCOPE_B);
    expect(await queue.list()).toEqual([]);
    expect(await storage.list(SCOPE_A)).toEqual([]);
    expect(await storage.list(SCOPE_B)).toEqual([]);

    const foreign = await queue.add(item(ID_3));
    expect(foreign.ownerScope).toBe(SCOPE_B);
    expect((await storage.list(SCOPE_A)).length).toBe(0);
    expect((await storage.list(SCOPE_B)).map((record) => record.id)).toEqual([
      ID_3,
    ]);

    expect(await queue.setOwnerScope(SCOPE_A)).toBe(true);
    expect(stopped).toEqual([SCOPE_A, SCOPE_B]);
    expect(await storage.list(SCOPE_B)).toEqual([]);
    expect(await queue.list()).toEqual([]);

    unsubscribe();
    expect(await queue.setOwnerScope(SCOPE_B)).toBe(true);
    expect(stopped).toEqual([SCOPE_A, SCOPE_B]);
  });

  it("очищает и память при смене владельца без IndexedDB", async () => {
    const queue = await OutboxQueue.create({
      ownerScope: SCOPE_A,
      indexedDB: null,
      onWarning: () => undefined,
    });
    await queue.add(item(ID_1));
    expect((await queue.list()).length).toBe(1);

    await queue.setOwnerScope(SCOPE_B);
    expect(queue.storageMode).toBe("memory");
    expect(await queue.list()).toEqual([]);

    const added = await queue.add(item(ID_2));
    expect(added.ownerScope).toBe(SCOPE_B);
    expect((await queue.list()).map((record) => record.id)).toEqual([ID_2]);

    await queue.setOwnerScope(null);
    expect(await queue.list()).toEqual([]);
    const anonymous = await queue.add(item(ID_3));
    expect(anonymous.ownerScope).toBe(OUTBOX_MEMORY_OWNER_SCOPE);
  });

  it("не смешивает записи разных владельцев в общем хранилище", async () => {
    const backend = new InMemoryOutboxBackend();
    const queueA = await OutboxQueue.create({
      ownerScope: SCOPE_A,
      storage: new InMemoryOutboxStorage({ backend }),
      onWarning: () => undefined,
    });
    const queueB = await OutboxQueue.create({
      ownerScope: SCOPE_B,
      storage: new InMemoryOutboxStorage({ backend }),
      onWarning: () => undefined,
    });

    await queueA.add(item(ID_1));
    await queueB.add(item(ID_2));
    expect((await queueA.list()).map((record) => record.id)).toEqual([ID_1]);
    expect((await queueB.list()).map((record) => record.id)).toEqual([ID_2]);
    expect(await queueA.get(ID_2)).toBeUndefined();
    expect(await queueB.get(ID_1)).toBeUndefined();
  });
});

describe("OutboxQueue: недоступное хранилище, повтор и лимиты", () => {
  it("после ошибки открытия повторяет IndexedDB и переносит записи из памяти", async () => {
    const primaryBackend = new InMemoryOutboxBackend();
    let available = false;
    const opened: InMemoryOutboxStorage[] = [];
    const warnings: Array<string | null> = [];
    const queue = await OutboxQueue.create({
      ownerScope: SCOPE_A,
      openStorage: async () => {
        if (!available) {
          throw new OutboxStorageUnavailableError();
        }
        const storage = new InMemoryOutboxStorage({ backend: primaryBackend });
        opened.push(storage);
        return storage;
      },
      onWarning: (message) => warnings.push(message),
    });

    expect(queue.storageMode).toBe("memory");
    expect(queue.warning).toBe(OUTBOX_UNAVAILABLE_WARNING);
    expect(await queue.retryStorage()).toBe(false);
    expect(queue.storageMode).toBe("memory");

    await queue.add(item(ID_1));
    await queue.add(item(ID_2, { createdAt: 2_000 }));
    expect((await queue.list()).map((record) => record.id)).toEqual([
      ID_1,
      ID_2,
    ]);

    available = true;
    expect(await queue.retryStorage()).toBe(true);
    expect(queue.storageMode).toBe("indexeddb");
    expect(queue.warning).toBeNull();
    expect(warnings[warnings.length - 1]).toBeNull();
    expect((await queue.list()).map((record) => record.id)).toEqual([
      ID_1,
      ID_2,
    ]);
    expect(opened).toHaveLength(1);
    expect(
      (await opened[0]?.list(SCOPE_A))?.map((record) => record.id),
    ).toEqual([ID_1, ID_2]);
  });

  it("при ошибке записи в основное хранилище сохраняет запись в памяти, не блокируя ввод", async () => {
    const primary = new InMemoryOutboxStorage();
    const addOriginal = primary.add.bind(primary);
    let failWrites = true;
    primary.add = async (input) => {
      if (failWrites) {
        throw new OutboxStorageUnavailableError();
      }
      return addOriginal(input);
    };
    const queue = await OutboxQueue.create({
      ownerScope: SCOPE_A,
      storage: primary,
      onWarning: () => undefined,
    });

    const added = await queue.add(item(ID_1));
    expect(added.id).toBe(ID_1);
    expect(queue.storageMode).toBe("memory");
    expect(queue.warning).toBe(OUTBOX_UNAVAILABLE_WARNING);
    expect((await queue.list()).map((record) => record.id)).toEqual([ID_1]);

    failWrites = false;
    expect(await queue.retryStorage()).toBe(true);
    expect(queue.storageMode).toBe("indexeddb");
    expect((await primary.list(SCOPE_A)).map((record) => record.id)).toEqual([
      ID_1,
    ]);
  });

  it("соблюдает лимит очереди и позволяет повторить после очистки", async () => {
    const queue = await OutboxQueue.create({
      ownerScope: SCOPE_A,
      limits: { maxRecords: 1 },
      indexedDB: null,
      onWarning: () => undefined,
    });
    await queue.add(item(ID_1));
    await expect(queue.add(item(ID_2, { createdAt: 2_000 }))).rejects.toBeInstanceOf(
      OutboxLimitError,
    );
    expect((await queue.list()).map((record) => record.id)).toEqual([ID_1]);

    expect(await queue.remove(ID_1)).toBe(true);
    await queue.add(item(ID_2, { createdAt: 2_000 }));
    expect((await queue.list()).map((record) => record.id)).toEqual([ID_2]);
  });
});

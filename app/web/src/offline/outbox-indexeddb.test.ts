import { describe, expect, it } from "vitest";
import {
  IndexedDbOutboxStorage,
  OUTBOX_DB_NAME,
  OutboxLimitError,
  OutboxStorageUnavailableError,
  type OutboxRecord,
  type OutboxRecordInput,
} from "./outbox";

const ID_1 = "11111111-1111-4111-8111-111111111111";
const ID_2 = "22222222-2222-4222-8222-222222222222";
const ID_3 = "33333333-3333-4333-8333-333333333333";
const OWNER_A = "scope-owner-a";
const OWNER_B = "scope-owner-b";

function cloneValue<T>(value: T): T {
  if (typeof structuredClone === "function") {
    try {
      return structuredClone(value);
    } catch {
      // Ниже — JSON-копия для простых записей.
    }
  }
  return JSON.parse(JSON.stringify(value)) as T;
}

interface FakeRequest {
  result: unknown;
  error: unknown;
  onsuccess: (() => void) | null;
  onerror: (() => void) | null;
  onupgradeneeded: (() => void) | null;
  onblocked: (() => void) | null;
}

interface StoreData {
  readonly keyPath: string[];
  readonly records: Map<string, unknown>;
}

class FakeTransaction {
  error: unknown = null;
  oncomplete: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  private readonly queue: Array<{
    request: FakeRequest;
    execute: (request: FakeRequest) => void;
  }> = [];
  private scheduled = false;
  private aborted = false;

  constructor(private readonly data: StoreData) {}

  objectStore(): FakeObjectStoreHandle {
    return new FakeObjectStoreHandle(this, this.data);
  }

  abort(): void {
    if (this.aborted) {
      return;
    }
    this.aborted = true;
    this.queue.length = 0;
    const handler = this.onabort;
    this.onabort = null;
    queueMicrotask(() => handler?.());
  }

  enqueue(execute: (request: FakeRequest) => void): FakeRequest {
    const request: FakeRequest = {
      result: undefined,
      error: null,
      onsuccess: null,
      onerror: null,
      onupgradeneeded: null,
      onblocked: null,
    };
    if (this.aborted) {
      request.error = new Error("TransactionInactiveError");
      queueMicrotask(() => request.onerror?.());
      return request;
    }
    this.queue.push({ request, execute });
    this.schedule();
    return request;
  }

  private schedule(): void {
    if (this.scheduled) {
      return;
    }
    this.scheduled = true;
    queueMicrotask(() => this.flush());
  }

  private flush(): void {
    this.scheduled = false;
    if (this.aborted) {
      return;
    }
    const next = this.queue.shift();
    if (!next) {
      const complete = this.oncomplete;
      this.oncomplete = null;
      complete?.();
      return;
    }
    try {
      next.execute(next.request);
    } catch (error) {
      next.request.error = error;
    }
    if (next.request.error !== null && next.request.error !== undefined) {
      next.request.onerror?.();
    } else {
      next.request.onsuccess?.();
    }
    this.schedule();
  }
}

class FakeObjectStoreHandle {
  constructor(
    private readonly tx: FakeTransaction,
    private readonly data: StoreData,
  ) {}

  private keyFor(value: unknown): string {
    const record = value as Record<string, unknown>;
    return JSON.stringify(this.data.keyPath.map((key) => record[key]));
  }

  getAll(): FakeRequest {
    return this.tx.enqueue((request) => {
      request.result = [...this.data.records.values()].map(cloneValue);
    });
  }

  get(key: unknown): FakeRequest {
    return this.tx.enqueue((request) => {
      request.result = this.data.records.get(JSON.stringify(key));
    });
  }

  add(value: unknown): FakeRequest {
    return this.tx.enqueue((request) => {
      const key = this.keyFor(value);
      if (this.data.records.has(key)) {
        throw new Error("ConstraintError");
      }
      this.data.records.set(key, cloneValue(value));
      request.result = key;
    });
  }

  put(value: unknown): FakeRequest {
    return this.tx.enqueue((request) => {
      const key = this.keyFor(value);
      this.data.records.set(key, cloneValue(value));
      request.result = key;
    });
  }

  delete(key: unknown): FakeRequest {
    return this.tx.enqueue((request) => {
      this.data.records.delete(JSON.stringify(key));
      request.result = undefined;
    });
  }

  clear(): FakeRequest {
    return this.tx.enqueue((request) => {
      this.data.records.clear();
      request.result = undefined;
    });
  }
}

class FakeDatabase {
  readonly stores: Map<string, StoreData>;
  onversionchange: (() => void) | null = null;
  closed = false;

  constructor(stores?: Map<string, StoreData>) {
    this.stores = stores ?? new Map<string, StoreData>();
  }

  get objectStoreNames(): { contains(name: string): boolean } {
    return {
      contains: (name: string) => this.stores.has(name),
    };
  }

  createObjectStore(
    name: string,
    options?: { keyPath?: string | string[] },
  ): object {
    const rawKeyPath = options?.keyPath ?? "id";
    const keyPath = Array.isArray(rawKeyPath) ? rawKeyPath : [rawKeyPath];
    this.stores.set(name, { keyPath, records: new Map() });
    return {};
  }

  transaction(name: string): FakeTransaction {
    if (this.closed) {
      throw new Error("InvalidStateError");
    }
    const data = this.stores.get(name);
    if (!data) {
      throw new Error("NotFoundError");
    }
    return new FakeTransaction(data);
  }

  close(): void {
    this.closed = true;
  }
}

class FakeIDBFactory {
  openedNames: string[] = [];
  openCount = 0;
  failNextOpen = false;
  readonly openedDatabases = new Map<string, FakeDatabase>();

  databases(): Promise<IDBDatabaseInfo[]> {
    return Promise.resolve(
      [...this.openedDatabases.keys()].map((name) => ({ name, version: 1 })),
    );
  }

  cmp(first: unknown, second: unknown): number {
    const left = String(first);
    const right = String(second);
    return left === right ? 0 : left < right ? -1 : 1;
  }

  deleteDatabase(name: string): IDBOpenDBRequest {
    this.openedDatabases.delete(name);
    return this.open(name);
  }

  open(name: string): IDBOpenDBRequest {
    this.openCount += 1;
    this.openedNames.push(name);
    const request: FakeRequest = {
      result: undefined,
      error: null,
      onsuccess: null,
      onerror: null,
      onupgradeneeded: null,
      onblocked: null,
    };
    const shouldFail = this.failNextOpen;
    this.failNextOpen = false;
    queueMicrotask(() => {
      if (shouldFail) {
        request.error = new Error("open failed");
        request.onerror?.();
        return;
      }
      let db = this.openedDatabases.get(name);
      const isNew = !db;
      if (!db) {
        db = new FakeDatabase();
        this.openedDatabases.set(name, db);
      } else if (db.closed) {
        // Новое подключение к той же базе: данные сохраняются, соединение новое.
        db = new FakeDatabase(db.stores);
        this.openedDatabases.set(name, db);
      }
      request.result = db;
      if (isNew) {
        request.onupgradeneeded?.();
      }
      request.onsuccess?.();
    });
    return request as unknown as IDBOpenDBRequest;
  }
}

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

describe("IndexedDB-адаптер OutboxStorage", () => {
  it("открывает базу sofia-desk-outbox и хранит ключ [ownerScope, id]", async () => {
    const factory = new FakeIDBFactory();
    const storage = await IndexedDbOutboxStorage.open({ factory });

    expect(factory.openCount).toBe(1);
    expect(factory.openedNames).toEqual([OUTBOX_DB_NAME]);
    const db = factory.openedDatabases.get(OUTBOX_DB_NAME);
    const store = db?.stores.get("outbox");
    expect(store?.keyPath).toEqual(["ownerScope", "id"]);

    await storage.add(note(ID_1, 1_000));
    await storage.add(note(ID_1, 1_000, { ownerScope: OWNER_B, payload: { text: "чужие данные" } }));
    await storage.add(note(ID_2, 2_000));

    expect((await storage.list(OWNER_A)).map((record) => record.id)).toEqual([
      ID_1,
      ID_2,
    ]);
    expect(await storage.get(OWNER_A, ID_1)).toMatchObject({
      ownerScope: OWNER_A,
      payload: { text: `заметка ${ID_1}` },
    });
    expect(await storage.get(OWNER_B, ID_1)).toMatchObject({
      ownerScope: OWNER_B,
      payload: { text: "чужие данные" },
    });
    expect(await storage.get(OWNER_A, ID_3)).toBeUndefined();
    storage.close();
  });

  it("обновляет, удаляет и очищает записи без смешивания владельцев", async () => {
    const factory = new FakeIDBFactory();
    const storage = await IndexedDbOutboxStorage.open({
      factory,
      dbName: "crud-db",
    });
    await storage.add(note(ID_1, 1_000));
    await storage.add(note(ID_2, 2_000));
    await storage.add(note(ID_1, 1_000, { ownerScope: OWNER_B }));

    const updated = await storage.update(OWNER_A, ID_1, {
      status: "conflict",
      attempts: 3,
      errorCode: "chapter_changed",
      nextAttemptAt: 9_000,
    });
    expect(updated).toMatchObject({
      status: "conflict",
      attempts: 3,
      errorCode: "chapter_changed",
      nextAttemptAt: 9_000,
    });
    expect((await storage.get(OWNER_B, ID_1))?.status).toBe("pending");
    expect(await storage.update(OWNER_B, ID_2, { status: "failed" })).toBeUndefined();

    expect(await storage.remove(OWNER_A, ID_2)).toBe(true);
    expect(await storage.remove(OWNER_A, ID_2)).toBe(false);
    expect((await storage.list(OWNER_A)).map((record) => record.id)).toEqual([
      ID_1,
    ]);

    await storage.clear(OWNER_A);
    expect(await storage.list(OWNER_A)).toEqual([]);
    expect((await storage.list(OWNER_B)).map((record) => record.id)).toEqual([
      ID_1,
    ]);

    await storage.add(note(ID_2, 2_000));
    await storage.add(note(ID_3, 3_000, { ownerScope: OWNER_B }));
    await storage.clearExcept(OWNER_B);
    expect(await storage.list(OWNER_A)).toEqual([]);
    expect((await storage.list(OWNER_B)).map((record) => record.id)).toEqual([
      ID_1,
      ID_3,
    ]);

    await storage.clear();
    expect(await storage.list(OWNER_B)).toEqual([]);
    storage.close();
  });

  it("соблюдает лимиты записей и не теряет существующие записи при переполнении", async () => {
    const factory = new FakeIDBFactory();
    const storage = await IndexedDbOutboxStorage.open({
      factory,
      dbName: "limit-db",
      limits: { maxRecords: 2 },
    });
    await storage.add(note(ID_1, 1_000));
    await storage.add(note(ID_2, 2_000));

    await expect(storage.add(note(ID_3, 3_000))).rejects.toBeInstanceOf(
      OutboxLimitError,
    );
    expect((await storage.list(OWNER_A)).map((record) => record.id)).toEqual([
      ID_1,
      ID_2,
    ]);

    expect(await storage.remove(OWNER_A, ID_1)).toBe(true);
    await storage.add(note(ID_3, 3_000));
    expect((await storage.list(OWNER_A)).map((record) => record.id)).toEqual([
      ID_2,
      ID_3,
    ]);
    storage.close();
  });

  it("переживает пересоздание экземпляра на той же базе (эмуляция reload)", async () => {
    const factory = new FakeIDBFactory();
    const first = await IndexedDbOutboxStorage.open({
      factory,
      dbName: "reload-db",
      now: () => 1_000,
    });
    await first.add(note(ID_2, 2_000));
    await first.add(note(ID_1, 1_000));
    first.close();

    const reloaded = await IndexedDbOutboxStorage.open({
      factory,
      dbName: "reload-db",
    });
    const records: OutboxRecord[] = await reloaded.list(OWNER_A);
    expect(records.map((record) => record.id)).toEqual([ID_1, ID_2]);
    await reloaded.update(OWNER_A, ID_1, { status: "sending", attempts: 2 });
    reloaded.close();

    const again = await IndexedDbOutboxStorage.open({
      factory,
      dbName: "reload-db",
    });
    expect(await again.get(OWNER_A, ID_1)).toMatchObject({
      status: "sending",
      attempts: 2,
    });
    again.close();
  });

  it("сообщает о недоступной IndexedDB до и после открытия", async () => {
    await expect(
      IndexedDbOutboxStorage.open({ factory: null }),
    ).rejects.toBeInstanceOf(OutboxStorageUnavailableError);

    const failing = new FakeIDBFactory();
    failing.failNextOpen = true;
    await expect(
      IndexedDbOutboxStorage.open({ factory: failing }),
    ).rejects.toBeInstanceOf(OutboxStorageUnavailableError);

    const factory = new FakeIDBFactory();
    const storage = await IndexedDbOutboxStorage.open({ factory });
    storage.close();
    await expect(storage.list(OWNER_A)).rejects.toBeInstanceOf(
      OutboxStorageUnavailableError,
    );
  });
});

/**
 * Владелец локальной офлайн-очереди «Стола» (specs/011-sofia-desk/plan.md
 * §2.10, T-014).
 *
 * `OutboxQueue` связывает адаптер хранилища с текущим владельцем:
 * - пишет и читает только записи своего `ownerScope` (непрозрачный отпечаток
 *   из `telegram/adapter.ts`), без идентификатора работает только в памяти;
 * - при смене владельца останавливает синхронизацию старого владельца и
 *   очищает его записи и в IndexedDB, и в памяти;
 * - при недоступной IndexedDB переходит на in-memory адаптер с предупреждением
 *   и позволяет повторить открытие (`retryStorage`), не блокируя ввод.
 */
import {
  IndexedDbOutboxStorage,
  InMemoryOutboxStorage,
  OUTBOX_STORAGE_UNAVAILABLE_MESSAGE,
  OutboxLimitError,
  OutboxStorageUnavailableError,
  OutboxValidationError,
  resolveOutboxLimits,
  type OutboxLimits,
  type OutboxRecord,
  type OutboxRecordInput,
  type OutboxRecordPatch,
  type OutboxStorage,
} from "./outbox";

/** Служебный владелец записей, когда Telegram не дал идентификатор. */
export const OUTBOX_MEMORY_OWNER_SCOPE = "memory-only";
export const OUTBOX_UNAVAILABLE_WARNING = OUTBOX_STORAGE_UNAVAILABLE_MESSAGE;

export type OutboxStorageMode = "indexeddb" | "memory";

/** Новая запись очереди: владельца подставляет сама очередь. */
export type OutboxQueueItemInput = Omit<OutboxRecordInput, "ownerScope">;

export interface OutboxOwnerChange {
  readonly previous: string | null;
  readonly next: string | null;
}

export type OutboxSyncStopHandler = (
  ownerScope: string | null,
) => void | Promise<void>;

export type OutboxOwnerChangeListener = (change: OutboxOwnerChange) => void;

export interface OutboxQueueOptions {
  /** Отпечаток владельца из `TelegramContext.ownerScope`; `null` — без Telegram. */
  ownerScope?: string | null | undefined;
  limits?: Partial<OutboxLimits> | undefined;
  /** Готовый in-memory адаптер (например, с общим бэкендом для тестов). */
  memory?: InMemoryOutboxStorage | undefined;
  /** Готовое основное хранилище для тестов/интеграции. */
  storage?: OutboxStorage | null | undefined;
  /** Фабрика основного хранилища; по умолчанию IndexedDB. */
  openStorage?: (() => Promise<OutboxStorage>) | undefined;
  /** Подмена `indexedDB` (тесты); `null` отключает IndexedDB. */
  indexedDB?: IDBFactory | null | undefined;
  dbName?: string | undefined;
  storeName?: string | undefined;
  now?: (() => number) | undefined;
  /** Предупреждение о деградации хранилища; `null` — хранилище восстановлено. */
  onWarning?: ((message: string | null) => void) | undefined;
}

function normalizeOwnerScope(value: string | null | undefined): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
}

function isFallbackError(error: unknown): boolean {
  return (
    !(error instanceof OutboxLimitError) &&
    !(error instanceof OutboxValidationError)
  );
}

export class OutboxQueue {
  private ownerValue: string | null;
  private readonly limits: OutboxLimits;
  private readonly memory: InMemoryOutboxStorage;
  private readonly now: () => number;
  private readonly opener: (() => Promise<OutboxStorage>) | null;
  private readonly onWarning: (message: string | null) => void;
  private readonly syncStopHandlers = new Set<OutboxSyncStopHandler>();
  private readonly ownerChangeListeners = new Set<OutboxOwnerChangeListener>();
  private primary: OutboxStorage | null = null;
  private modeValue: OutboxStorageMode = "memory";
  private warningValue: string | null = null;
  private initialized: Promise<void> | null = null;

  private constructor(options: OutboxQueueOptions) {
    this.ownerValue = normalizeOwnerScope(options.ownerScope);
    this.limits = resolveOutboxLimits(options.limits);
    this.memory =
      options.memory ??
      new InMemoryOutboxStorage({ limits: this.limits, now: options.now });
    this.now = options.now ?? Date.now;
    this.onWarning =
      options.onWarning ??
      ((message) => {
        if (message !== null) {
          console.warn(`[outbox] ${message}`);
        }
      });
    this.opener = buildOpener(options, this.limits, this.now);
  }

  static async create(options: OutboxQueueOptions = {}): Promise<OutboxQueue> {
    const queue = new OutboxQueue(options);
    await queue.ready();
    return queue;
  }

  get ownerScope(): string | null {
    return this.ownerValue;
  }

  get storageMode(): OutboxStorageMode {
    return this.modeValue;
  }

  get warning(): string | null {
    return this.warningValue;
  }

  get limitsValue(): OutboxLimits {
    return { ...this.limits };
  }

  private effectiveScope(): string {
    return this.ownerValue ?? OUTBOX_MEMORY_OWNER_SCOPE;
  }

  private async ready(): Promise<void> {
    this.initialized ??= this.initialize();
    await this.initialized;
  }

  private setWarning(message: string | null): void {
    if (this.warningValue === message) {
      return;
    }
    this.warningValue = message;
    this.onWarning(message);
  }

  private async initialize(): Promise<void> {
    if (this.ownerValue === null || this.opener === null) {
      this.modeValue = "memory";
      return;
    }
    let storage: OutboxStorage | null = null;
    try {
      storage = await this.opener();
      await this.activatePrimary(storage);
    } catch {
      this.closeStorage(storage);
      this.primary = null;
      this.modeValue = "memory";
      this.setWarning(OUTBOX_UNAVAILABLE_WARNING);
    }
  }

  private closeStorage(storage: OutboxStorage | null): void {
    if (storage === null) {
      return;
    }
    const candidate = storage as { close?: () => void };
    if (typeof candidate.close === "function") {
      try {
        candidate.close();
      } catch {
        // Закрытие вспомогательное: ошибка не должна ломать смену владельца.
      }
    }
  }

  private async activatePrimary(storage: OutboxStorage): Promise<void> {
    const scope = this.effectiveScope();
    await storage.clearExcept(scope);
    const pending = await this.memory.list(scope);
    for (const record of pending) {
      const existing = await storage.get(scope, record.id);
      if (existing === undefined) {
        await storage.add(record);
      }
    }
    await this.memory.clear(scope);
    if (this.primary !== null && this.primary !== storage) {
      this.closeStorage(this.primary);
    }
    this.primary = storage;
    this.modeValue = "indexeddb";
    this.setWarning(null);
  }

  private async switchToMemory(): Promise<void> {
    const failed = this.primary;
    this.primary = null;
    this.modeValue = "memory";
    this.setWarning(OUTBOX_UNAVAILABLE_WARNING);
    if (failed !== null) {
      try {
        const records = await failed.list(this.effectiveScope());
        for (const record of records) {
          try {
            await this.memory.add(record);
          } catch {
            // Уже есть в памяти или не проходит лимит — запись не теряем молча
            // там, где она была в памяти; ошибка самого хранилища уже показана.
          }
        }
      } catch {
        // Не удалось прочитать недоступное хранилище — работаем с памятью.
      } finally {
        this.closeStorage(failed);
      }
    }
  }

  private async withStorage<T>(
    operation: (storage: OutboxStorage) => Promise<T>,
  ): Promise<T> {
    await this.ready();
    if (this.modeValue === "indexeddb" && this.primary !== null) {
      try {
        return await operation(this.primary);
      } catch (error) {
        if (!isFallbackError(error)) {
          throw error;
        }
        await this.switchToMemory();
      }
    }
    return operation(this.memory);
  }

  /**
   * Повторяет открытие IndexedDB после деградации в память. Записи из памяти
   * переносятся в основное хранилище; при неудаче очередь остаётся в памяти.
   */
  async retryStorage(): Promise<boolean> {
    await this.ready();
    if (this.ownerValue === null || this.opener === null) {
      return false;
    }
    if (this.primary !== null) {
      return true;
    }
    let storage: OutboxStorage | null = null;
    try {
      storage = await this.opener();
      await this.activatePrimary(storage);
      return true;
    } catch {
      this.closeStorage(storage);
      this.modeValue = "memory";
      this.setWarning(OUTBOX_UNAVAILABLE_WARNING);
      return false;
    }
  }

  /** Подписка синхронизации на остановку при смене владельца. */
  registerSyncStop(handler: OutboxSyncStopHandler): () => void {
    this.syncStopHandlers.add(handler);
    return () => {
      this.syncStopHandlers.delete(handler);
    };
  }

  onOwnerChange(listener: OutboxOwnerChangeListener): () => void {
    this.ownerChangeListeners.add(listener);
    return () => {
      this.ownerChangeListeners.delete(listener);
    };
  }

  private async stopSync(previous: string | null): Promise<void> {
    for (const handler of [...this.syncStopHandlers]) {
      try {
        await handler(previous);
      } catch {
        // Ошибка остановки синхронизации не должна мешать очистке владельца.
      }
    }
  }

  /**
   * Меняет владельца: останавливает синхронизацию старого, очищает его записи
   * в IndexedDB и памяти и только потом начинает работать с новым владельцем.
   */
  async setOwnerScope(nextOwnerScope: string | null | undefined): Promise<boolean> {
    const next = normalizeOwnerScope(nextOwnerScope);
    await this.ready();
    const previous = this.ownerValue;
    if (next === previous) {
      return false;
    }

    await this.stopSync(previous);
    const previousScope = previous ?? OUTBOX_MEMORY_OWNER_SCOPE;

    if (this.primary !== null) {
      const currentPrimary = this.primary;
      try {
        await currentPrimary.clear(previousScope);
      } catch {
        // Если IndexedDB недоступна, старые записи очистятся при следующем
        // успешном открытии (clearExcept нового владельца).
        this.primary = null;
        this.closeStorage(currentPrimary);
        this.modeValue = "memory";
        this.setWarning(OUTBOX_UNAVAILABLE_WARNING);
      }
    }
    await this.memory.clear(previousScope);

    this.ownerValue = next;

    if (next === null) {
      this.closeStorage(this.primary);
      this.primary = null;
      this.modeValue = "memory";
      this.setWarning(null);
    } else if (this.primary !== null) {
      try {
        await this.primary.clearExcept(next);
        this.modeValue = "indexeddb";
        this.setWarning(null);
      } catch {
        await this.switchToMemory();
      }
    } else if (this.opener !== null) {
      let storage: OutboxStorage | null = null;
      try {
        storage = await this.opener();
        await this.activatePrimary(storage);
      } catch {
        this.closeStorage(storage);
        this.modeValue = "memory";
        this.setWarning(OUTBOX_UNAVAILABLE_WARNING);
      }
    }

    for (const listener of [...this.ownerChangeListeners]) {
      try {
        listener({ previous, next });
      } catch {
        // Слушатель не должен ломать переключение владельца.
      }
    }
    return true;
  }

  async add(input: OutboxQueueItemInput): Promise<OutboxRecord> {
    const scope = this.effectiveScope();
    return this.withStorage((storage) =>
      storage.add({ ...input, ownerScope: scope }),
    );
  }

  async get(id: string): Promise<OutboxRecord | undefined> {
    const scope = this.effectiveScope();
    return this.withStorage((storage) => storage.get(scope, id));
  }

  async list(): Promise<OutboxRecord[]> {
    const scope = this.effectiveScope();
    return this.withStorage((storage) => storage.list(scope));
  }

  async update(
    id: string,
    patch: OutboxRecordPatch,
  ): Promise<OutboxRecord | undefined> {
    const scope = this.effectiveScope();
    return this.withStorage((storage) => storage.update(scope, id, patch));
  }

  async remove(id: string): Promise<boolean> {
    const scope = this.effectiveScope();
    return this.withStorage((storage) => storage.remove(scope, id));
  }

  /** Очищает записи текущего владельца (включая fallback-память). */
  async clear(): Promise<void> {
    const scope = this.effectiveScope();
    await this.withStorage((storage) => storage.clear(scope));
  }

  /** Закрывает основное хранилище; очередь после этого не используется. */
  close(): void {
    this.closeStorage(this.primary);
    this.primary = null;
  }
}

function buildOpener(
  options: OutboxQueueOptions,
  limits: OutboxLimits,
  now: () => number,
): (() => Promise<OutboxStorage>) | null {
  if (options.storage !== undefined && options.storage !== null) {
    const storage = options.storage;
    return () => Promise.resolve(storage);
  }
  if (options.openStorage !== undefined) {
    return options.openStorage;
  }
  return () => {
    const factory =
      options.indexedDB === undefined
        ? (globalThis as { indexedDB?: IDBFactory | null }).indexedDB
        : options.indexedDB;
    if (!factory) {
      return Promise.reject(new OutboxStorageUnavailableError());
    }
    return IndexedDbOutboxStorage.open({
      factory,
      ...(options.dbName === undefined ? {} : { dbName: options.dbName }),
      ...(options.storeName === undefined
        ? {}
        : { storeName: options.storeName }),
      limits,
      now,
    });
  };
}

/** Удобная фабрика очереди: то же, что `OutboxQueue.create`. */
export function createOutboxQueue(
  options: OutboxQueueOptions = {},
): Promise<OutboxQueue> {
  return OutboxQueue.create(options);
}

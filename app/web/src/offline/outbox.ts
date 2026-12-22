/**
 * Локальная офлайн-очередь «Стола» (specs/011-sofia-desk/plan.md §2.10, T-014).
 *
 * Модуль даёт единый контракт `OutboxStorage` и два адаптера без новых
 * зависимостей:
 * - `IndexedDbOutboxStorage` — база `sofia-desk-outbox` с ключом
 *   `[ownerScope, id]` (владелец входит в ключ, записи разных владельцев не
 *   смешиваются);
 * - `InMemoryOutboxStorage` — тестовый адаптер и fallback, когда IndexedDB
 *   недоступна. Общее хранилище можно передать через `backend`, чтобы
 *   эмулировать перезагрузку страницы.
 *
 * Запись очереди содержит только разрешённые поля: `id`, `ownerScope`, `kind`,
 * `payload`, опциональный `blob`, `idempotencyKey`, `createdAt`, `attempts`,
 * `nextAttemptAt`, `status`, `errorCode`. Сырой `initData`, токены, ключи и
 * лишние поля отбрасываются при нормализации; в `ownerScope` лежит только
 * непрозрачный отпечаток из `telegram/adapter.ts`.
 */
import { isUuid, newIdempotencyKey } from "../lib/uuid";

/** Имя базы IndexedDB очереди (specs/011-sofia-desk/plan.md §2.10). */
export const OUTBOX_DB_NAME = "sofia-desk-outbox";
export const OUTBOX_STORE_NAME = "outbox";
export const OUTBOX_DB_VERSION = 1;

/** Доменные лимиты очереди: число записей и общий объём вместе с блобами. */
export const OUTBOX_MAX_RECORDS = 200;
export const OUTBOX_MAX_BYTES = 100 * 1024 * 1024;

export const OUTBOX_LIMIT_ERROR_CODE = "outbox_full";
export const OUTBOX_LIMIT_ERROR_MESSAGE =
  "Очередь переполнена. Очистите отправленные записи и повторите.";
export const OUTBOX_VALIDATION_ERROR_MESSAGE = "Некорректная запись очереди.";
export const OUTBOX_STORAGE_UNAVAILABLE_MESSAGE =
  "Локальное хранилище недоступно. Записи сохраняются в памяти.";

export const OUTBOX_KINDS = [
  "audioChunk",
  "textNote",
  "chapterTextEdit",
  "sheetTextEdit",
  "attach",
  "chapterToSheet",
  "moveChapter",
  "operationUndo",
] as const;
export type OutboxKind = (typeof OUTBOX_KINDS)[number];

export const OUTBOX_STATUSES = [
  "pending",
  "sending",
  "conflict",
  "failed",
] as const;
export type OutboxStatus = (typeof OUTBOX_STATUSES)[number];

/** Полезная нагрузка операции: только JSON-совместимые данные. */
export type OutboxPayload = Record<string, unknown>;

export interface OutboxRecord {
  id: string;
  ownerScope: string;
  kind: OutboxKind;
  payload: OutboxPayload;
  blob?: Blob;
  idempotencyKey: string;
  createdAt: number;
  attempts: number;
  /** Когда повторить запись; `null` — немедленно/по событию. */
  nextAttemptAt: number | null;
  status: OutboxStatus;
  /** Машинный код последней ошибки; `null` — ошибки нет. */
  errorCode: string | null;
}

export interface OutboxRecordInput {
  id?: string | undefined;
  ownerScope: string;
  kind: OutboxKind;
  payload: OutboxPayload;
  blob?: Blob | undefined;
  idempotencyKey?: string | undefined;
  createdAt?: number | undefined;
  attempts?: number | undefined;
  nextAttemptAt?: number | null | undefined;
  status?: OutboxStatus | undefined;
  errorCode?: string | null | undefined;
}

/** Поля, которые можно менять при обновлении записи. */
export interface OutboxRecordPatch {
  payload?: OutboxPayload | undefined;
  /** `null` удаляет прикреплённый блоб. */
  blob?: Blob | null | undefined;
  attempts?: number | undefined;
  nextAttemptAt?: number | null | undefined;
  status?: OutboxStatus | undefined;
  errorCode?: string | null | undefined;
}

export interface OutboxLimits {
  maxRecords: number;
  maxBytes: number;
}

export const DEFAULT_OUTBOX_LIMITS: Readonly<OutboxLimits> = {
  maxRecords: OUTBOX_MAX_RECORDS,
  maxBytes: OUTBOX_MAX_BYTES,
};

export interface OutboxStorage {
  add(record: OutboxRecordInput): Promise<OutboxRecord>;
  get(ownerScope: string, id: string): Promise<OutboxRecord | undefined>;
  list(ownerScope: string): Promise<OutboxRecord[]>;
  update(
    ownerScope: string,
    id: string,
    patch: OutboxRecordPatch,
  ): Promise<OutboxRecord | undefined>;
  remove(ownerScope: string, id: string): Promise<boolean>;
  /** Очищает записи владельца, а без аргумента — всё хранилище адаптера. */
  clear(ownerScope?: string): Promise<void>;
  /** Очищает записи всех владельцев, кроме указанного. */
  clearExcept(ownerScope: string): Promise<void>;
}

export class OutboxValidationError extends Error {
  override readonly name = "OutboxValidationError";

  constructor(message: string = OUTBOX_VALIDATION_ERROR_MESSAGE) {
    super(message);
  }
}

export class OutboxLimitError extends Error {
  override readonly name = "OutboxLimitError";
  readonly code = OUTBOX_LIMIT_ERROR_CODE;

  constructor(
    readonly limit: "records" | "bytes",
    readonly actual: number,
    readonly max: number,
  ) {
    super(OUTBOX_LIMIT_ERROR_MESSAGE);
  }
}

export class OutboxStorageUnavailableError extends Error {
  override readonly name = "OutboxStorageUnavailableError";
  readonly code = "outbox_storage_unavailable";

  constructor(message: string = OUTBOX_STORAGE_UNAVAILABLE_MESSAGE) {
    super(message);
  }
}

export function isOutboxKind(value: unknown): value is OutboxKind {
  return (
    typeof value === "string" &&
    (OUTBOX_KINDS as readonly string[]).includes(value)
  );
}

export function isOutboxStatus(value: unknown): value is OutboxStatus {
  return (
    typeof value === "string" &&
    (OUTBOX_STATUSES as readonly string[]).includes(value)
  );
}

export function resolveOutboxLimits(
  overrides?: Partial<OutboxLimits> | undefined,
): OutboxLimits {
  const maxRecords = positiveLimit(overrides?.maxRecords, OUTBOX_MAX_RECORDS);
  const maxBytes = positiveLimit(overrides?.maxBytes, OUTBOX_MAX_BYTES);
  return { maxRecords, maxBytes };
}

function positiveLimit(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? Math.floor(value)
    : fallback;
}

/** Ключи, которые никогда не должны попасть в локальное хранилище. */
const FORBIDDEN_PAYLOAD_KEYS = new Set([
  "initdata",
  "telegraminitdata",
  "token",
  "tokens",
  "accesstoken",
  "refreshtoken",
  "idtoken",
  "bottoken",
  "apikey",
  "secret",
  "clientsecret",
  "authorization",
  "password",
  "queryid",
  "authdate",
]);

function normalizedKey(key: string): string {
  return key.toLowerCase().replace(/[^a-z0-9]/gu, "");
}

function isForbiddenKey(key: string): boolean {
  return FORBIDDEN_PAYLOAD_KEYS.has(normalizedKey(key));
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value) as unknown;
  return prototype === Object.prototype || prototype === null;
}

function sanitizeValue(value: unknown, seen: WeakSet<object>): unknown {
  if (value === null) {
    return null;
  }
  if (typeof value === "string" || typeof value === "boolean") {
    return value;
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value !== "object") {
    return undefined;
  }
  const object = value as object;
  if (seen.has(object)) {
    return undefined;
  }
  seen.add(object);
  try {
    if (Array.isArray(value)) {
      return value.map((entry) => {
        const sanitized = sanitizeValue(entry, seen);
        return sanitized === undefined ? null : sanitized;
      });
    }
    if (!isPlainObject(value)) {
      return undefined;
    }
    const result: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      if (
        key === "__proto__" ||
        key === "constructor" ||
        key === "prototype" ||
        isForbiddenKey(key)
      ) {
        continue;
      }
      const sanitized = sanitizeValue(entry, seen);
      if (sanitized !== undefined) {
        result[key] = sanitized;
      }
    }
    return result;
  } finally {
    seen.delete(object);
  }
}

function sanitizePayload(value: unknown): OutboxPayload {
  if (!isPlainObject(value)) {
    throw new OutboxValidationError("Полезные данные записи должны быть объектом.");
  }
  const sanitized = sanitizeValue(value, new WeakSet<object>());
  return (sanitized ?? {}) as OutboxPayload;
}

function clonePayload(value: OutboxPayload): OutboxPayload {
  const sanitized = sanitizeValue(value, new WeakSet<object>());
  return (sanitized ?? {}) as OutboxPayload;
}

function isBlobLike(value: unknown): value is Blob {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as Blob).size === "number" &&
    typeof (value as Blob).slice === "function"
  );
}

function requireOwnerScope(value: unknown): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new OutboxValidationError("Не указан владелец записи очереди.");
  }
  return value.trim();
}

function requireString(
  value: unknown,
  message: string,
  maxLength = 512,
): string {
  if (
    typeof value !== "string" ||
    value.trim() === "" ||
    value.length > maxLength
  ) {
    throw new OutboxValidationError(message);
  }
  return value;
}

function normalizeCreatedAt(value: unknown): number {
  if (
    typeof value !== "number" ||
    !Number.isFinite(value) ||
    value < 0
  ) {
    throw new OutboxValidationError("Некорректное время создания записи очереди.");
  }
  return value;
}

function normalizeAttempts(value: unknown): number {
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < 0
  ) {
    throw new OutboxValidationError("Некорректное число попыток записи очереди.");
  }
  return value;
}

function normalizeNextAttemptAt(value: unknown): number | null {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw new OutboxValidationError("Некорректное время повтора записи очереди.");
  }
  return value;
}

function normalizeErrorCode(value: unknown): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value !== "string") {
    throw new OutboxValidationError("Некорректный код ошибки записи очереди.");
  }
  const trimmed = value.trim();
  if (trimmed === "") {
    return null;
  }
  if (trimmed.length > 200) {
    throw new OutboxValidationError("Слишком длинный код ошибки записи очереди.");
  }
  return trimmed;
}

export interface NormalizeOutboxOptions {
  /** Время создания, если оно не задано во входной записи. */
  createdAt?: number | undefined;
  now?: (() => number) | undefined;
}

/**
 * Приводит входную запись к разрешённому формату: генерирует id и
 * idempotencyKey при отсутствии, отбрасывает лишние и секретные поля.
 */
export function normalizeOutboxRecord(
  input: OutboxRecordInput,
  options: NormalizeOutboxOptions = {},
): OutboxRecord {
  if (!isPlainObject(input)) {
    throw new OutboxValidationError(OUTBOX_VALIDATION_ERROR_MESSAGE);
  }
  const ownerScope = requireOwnerScope(input.ownerScope);
  if (!isOutboxKind(input.kind)) {
    throw new OutboxValidationError("Неизвестный тип записи очереди.");
  }
  const payload = sanitizePayload(input.payload);

  const id = input.id === undefined ? newIdempotencyKey() : input.id;
  if (!isUuid(id)) {
    throw new OutboxValidationError("Некорректный идентификатор записи очереди.");
  }
  const idempotencyKey =
    input.idempotencyKey === undefined
      ? newIdempotencyKey()
      : requireString(
          input.idempotencyKey,
          "Не указан ключ идемпотентности записи очереди.",
        );

  const now = options.now ?? Date.now;
  const createdAt = normalizeCreatedAt(
    input.createdAt ?? options.createdAt ?? now(),
  );
  const attempts =
    input.attempts === undefined ? 0 : normalizeAttempts(input.attempts);

  const status = input.status ?? "pending";
  if (!isOutboxStatus(status)) {
    throw new OutboxValidationError("Неизвестный статус записи очереди.");
  }
  const nextAttemptAt = normalizeNextAttemptAt(input.nextAttemptAt);
  const errorCode = normalizeErrorCode(input.errorCode);

  let blob: Blob | undefined;
  if (input.blob !== undefined && input.blob !== null) {
    if (!isBlobLike(input.blob)) {
      throw new OutboxValidationError("Некорректное вложение записи очереди.");
    }
    blob = input.blob;
  }

  if (blob !== undefined) {
    return {
      id,
      ownerScope,
      kind: input.kind,
      payload,
      blob,
      idempotencyKey,
      createdAt,
      attempts,
      nextAttemptAt,
      status,
      errorCode,
    };
  }
  return {
    id,
    ownerScope,
    kind: input.kind,
    payload,
    idempotencyKey,
    createdAt,
    attempts,
    nextAttemptAt,
    status,
    errorCode,
  };
}

/** Обновляет разрешённые поля записи, сохраняя id, владельца и время создания. */
export function applyOutboxPatch(
  record: OutboxRecord,
  patch: OutboxRecordPatch,
): OutboxRecord {
  const rawPatch: unknown = patch;
  if (!isPlainObject(rawPatch)) {
    throw new OutboxValidationError(OUTBOX_VALIDATION_ERROR_MESSAGE);
  }
  const blob = patch.blob === undefined ? record.blob : patch.blob;
  const input: OutboxRecordInput = {
    id: record.id,
    ownerScope: record.ownerScope,
    kind: record.kind,
    payload: patch.payload === undefined ? record.payload : patch.payload,
    idempotencyKey: record.idempotencyKey,
    createdAt: record.createdAt,
    attempts: patch.attempts === undefined ? record.attempts : patch.attempts,
    nextAttemptAt:
      patch.nextAttemptAt === undefined
        ? record.nextAttemptAt
        : patch.nextAttemptAt,
    status: patch.status === undefined ? record.status : patch.status,
    errorCode: patch.errorCode === undefined ? record.errorCode : patch.errorCode,
  };
  if (blob !== undefined && blob !== null) {
    input.blob = blob;
  }
  return normalizeOutboxRecord(input);
}

export function cloneOutboxRecord(record: OutboxRecord): OutboxRecord {
  return {
    ...record,
    payload: clonePayload(record.payload),
  };
}

function compareOutboxRecords(a: OutboxRecord, b: OutboxRecord): number {
  if (a.createdAt !== b.createdAt) {
    return a.createdAt - b.createdAt;
  }
  if (a.id === b.id) {
    return 0;
  }
  return a.id < b.id ? -1 : 1;
}

const textEncoder = new TextEncoder();

/** Приблизительный размер записи: JSON без блоба в UTF-8 плюс размер блоба. */
export function estimateOutboxRecordBytes(record: OutboxRecord): number {
  const { blob, ...rest } = record;
  let serialized = "";
  try {
    serialized = JSON.stringify(rest) ?? "";
  } catch {
    serialized = "";
  }
  const blobSize =
    blob !== undefined && typeof blob.size === "number" ? blob.size : 0;
  return textEncoder.encode(serialized).length + blobSize;
}

/**
 * Проверяет лимит очереди владельца до записи. При переполнении бросает
 * `OutboxLimitError` с понятным русским текстом: данные не теряются молча, а
 * после очистки операцию можно повторить.
 */
export function assertOutboxCapacity(
  existing: readonly OutboxRecord[],
  candidate: OutboxRecord,
  limits: OutboxLimits,
  replacingId?: string,
): void {
  let records = 0;
  let bytes = 0;
  for (const record of existing) {
    if (record.ownerScope !== candidate.ownerScope) {
      continue;
    }
    if (replacingId !== undefined && record.id === replacingId) {
      continue;
    }
    records += 1;
    bytes += estimateOutboxRecordBytes(record);
  }
  const nextRecords = records + 1;
  const nextBytes = bytes + estimateOutboxRecordBytes(candidate);
  if (nextRecords > limits.maxRecords) {
    throw new OutboxLimitError("records", nextRecords, limits.maxRecords);
  }
  if (nextBytes > limits.maxBytes) {
    throw new OutboxLimitError("bytes", nextBytes, limits.maxBytes);
  }
}

export class InMemoryOutboxBackend {
  readonly owners = new Map<string, Map<string, OutboxRecord>>();
}

export interface InMemoryOutboxStorageOptions {
  limits?: Partial<OutboxLimits> | undefined;
  /** Общий бэкенд для эмуляции перезагрузки или нескольких экземпляров. */
  backend?: InMemoryOutboxBackend | undefined;
  now?: (() => number) | undefined;
}

/**
 * In-memory адаптер очереди: тесты и fallback при недоступной IndexedDB.
 * Операции упорядочены по `createdAt` (при равенстве — по `id`).
 */
export class InMemoryOutboxStorage implements OutboxStorage {
  private readonly limits: OutboxLimits;
  private readonly backend: InMemoryOutboxBackend;
  private readonly now: () => number;

  constructor(options: InMemoryOutboxStorageOptions = {}) {
    this.limits = resolveOutboxLimits(options.limits);
    this.backend = options.backend ?? new InMemoryOutboxBackend();
    this.now = options.now ?? Date.now;
  }

  private ownerMap(ownerScope: string): Map<string, OutboxRecord> {
    let map = this.backend.owners.get(ownerScope);
    if (!map) {
      map = new Map<string, OutboxRecord>();
      this.backend.owners.set(ownerScope, map);
    }
    return map;
  }

  private existingOwnerRecords(ownerScope: string): OutboxRecord[] {
    const map = this.backend.owners.get(ownerScope);
    return map ? [...map.values()] : [];
  }

  async add(input: OutboxRecordInput): Promise<OutboxRecord> {
    if (!isPlainObject(input)) {
      throw new OutboxValidationError(OUTBOX_VALIDATION_ERROR_MESSAGE);
    }
    const ownerScope = requireOwnerScope(input.ownerScope);
    const map = this.ownerMap(ownerScope);
    const existing = [...map.values()];
    const now = this.now();
    const maxCreatedAt = existing.reduce(
      (max, record) => Math.max(max, record.createdAt),
      -1,
    );
    const defaultCreatedAt = Math.max(now, maxCreatedAt + 1);
    const record = normalizeOutboxRecord(
      { ...input, ownerScope },
      { createdAt: defaultCreatedAt },
    );
    if (map.has(record.id)) {
      throw new OutboxValidationError(
        "Запись с таким идентификатором уже есть в очереди.",
      );
    }
    assertOutboxCapacity(existing, record, this.limits);
    const stored = cloneOutboxRecord(record);
    map.set(stored.id, stored);
    return cloneOutboxRecord(stored);
  }

  async get(ownerScope: string, id: string): Promise<OutboxRecord | undefined> {
    const record = this.backend.owners.get(ownerScope)?.get(id);
    return record ? cloneOutboxRecord(record) : undefined;
  }

  async list(ownerScope: string): Promise<OutboxRecord[]> {
    return this.existingOwnerRecords(ownerScope)
      .sort(compareOutboxRecords)
      .map(cloneOutboxRecord);
  }

  async update(
    ownerScope: string,
    id: string,
    patch: OutboxRecordPatch,
  ): Promise<OutboxRecord | undefined> {
    const map = this.backend.owners.get(ownerScope);
    const current = map?.get(id);
    if (!map || !current) {
      return undefined;
    }
    const existing = [...map.values()];
    const updated = applyOutboxPatch(current, patch);
    assertOutboxCapacity(existing, updated, this.limits, current.id);
    const stored = cloneOutboxRecord(updated);
    map.set(stored.id, stored);
    return cloneOutboxRecord(stored);
  }

  async remove(ownerScope: string, id: string): Promise<boolean> {
    const map = this.backend.owners.get(ownerScope);
    if (!map) {
      return false;
    }
    const removed = map.delete(id);
    if (map.size === 0) {
      this.backend.owners.delete(ownerScope);
    }
    return removed;
  }

  async clear(ownerScope?: string): Promise<void> {
    if (ownerScope === undefined) {
      this.backend.owners.clear();
      return;
    }
    this.backend.owners.delete(ownerScope);
  }

  async clearExcept(ownerScope: string): Promise<void> {
    for (const owner of [...this.backend.owners.keys()]) {
      if (owner !== ownerScope) {
        this.backend.owners.delete(owner);
      }
    }
  }
}

export interface IndexedDbOutboxOptions {
  /** Фабрика IndexedDB; по умолчанию `globalThis.indexedDB`. */
  factory?: IDBFactory | null | undefined;
  dbName?: string | undefined;
  storeName?: string | undefined;
  limits?: Partial<OutboxLimits> | undefined;
  now?: (() => number) | undefined;
}

function toOutboxError(error: unknown): Error {
  if (
    error instanceof OutboxLimitError ||
    error instanceof OutboxValidationError ||
    error instanceof OutboxStorageUnavailableError
  ) {
    return error;
  }
  return new OutboxStorageUnavailableError();
}

function openOutboxDatabase(
  factory: IDBFactory,
  dbName: string,
  storeName: string,
): Promise<IDBDatabase> {
  return new Promise<IDBDatabase>((resolve, reject) => {
    let request: IDBOpenDBRequest;
    try {
      request = factory.open(dbName, OUTBOX_DB_VERSION);
    } catch {
      reject(new OutboxStorageUnavailableError());
      return;
    }

    let settled = false;
    const fail = (): void => {
      if (settled) {
        return;
      }
      settled = true;
      reject(new OutboxStorageUnavailableError());
    };
    const closeResult = (): void => {
      try {
        request.result?.close?.();
      } catch {
        // База могла не открыться: закрывать нечего.
      }
    };

    request.onupgradeneeded = () => {
      try {
        const db = request.result;
        if (!db.objectStoreNames.contains(storeName)) {
          db.createObjectStore(storeName, { keyPath: ["ownerScope", "id"] });
        }
      } catch {
        fail();
      }
    };
    request.onsuccess = () => {
      if (settled) {
        closeResult();
        return;
      }
      settled = true;
      const db = request.result;
      try {
        db.onversionchange = () => {
          db.close();
        };
      } catch {
        // Старые/фейковые реализации могут не поддерживать onversionchange.
      }
      resolve(db);
    };
    request.onerror = fail;
    request.onblocked = fail;
  });
}

interface TransactionContext<T> {
  store: IDBObjectStore;
  done: (value: T) => void;
  fail: (error: unknown) => void;
}

function asStoredRecords(value: unknown): OutboxRecord[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter(
    (entry): entry is OutboxRecord =>
      typeof entry === "object" && entry !== null && "id" in entry,
  );
}

/**
 * Адаптер IndexedDB (`sofia-desk-outbox`). Ключ записи — `[ownerScope, id]`,
 * поэтому выборки и очистка ограничены владельцем. При любой недоступности
 * базы адаптер бросает `OutboxStorageUnavailableError`; очередь переходит на
 * память и умеет повторить открытие.
 */
export class IndexedDbOutboxStorage implements OutboxStorage {
  private readonly db: IDBDatabase;
  private readonly storeName: string;
  private readonly limits: OutboxLimits;
  private readonly now: () => number;

  private constructor(
    db: IDBDatabase,
    storeName: string,
    limits: OutboxLimits,
    now: () => number,
  ) {
    this.db = db;
    this.storeName = storeName;
    this.limits = limits;
    this.now = now;
  }

  static async open(
    options: IndexedDbOutboxOptions = {},
  ): Promise<IndexedDbOutboxStorage> {
    const explicit = options.factory;
    const factory =
      explicit === undefined
        ? (globalThis as { indexedDB?: IDBFactory | null }).indexedDB
        : explicit;
    if (!factory) {
      throw new OutboxStorageUnavailableError();
    }
    const dbName = options.dbName ?? OUTBOX_DB_NAME;
    const storeName = options.storeName ?? OUTBOX_STORE_NAME;
    const db = await openOutboxDatabase(factory, dbName, storeName);
    return new IndexedDbOutboxStorage(
      db,
      storeName,
      resolveOutboxLimits(options.limits),
      options.now ?? Date.now,
    );
  }

  close(): void {
    try {
      this.db.close();
    } catch {
      // Повторное закрытие безопасно.
    }
  }

  private run<T>(
    mode: IDBTransactionMode,
    body: (context: TransactionContext<T>) => void,
  ): Promise<T> {
    let transaction: IDBTransaction;
    let store: IDBObjectStore;
    try {
      transaction = this.db.transaction(this.storeName, mode);
      store = transaction.objectStore(this.storeName);
    } catch (error) {
      return Promise.reject(toOutboxError(error));
    }

    return new Promise<T>((resolve, reject) => {
      let settled = false;
      let hasResult = false;
      let result!: T;

      const rejectWith = (error: unknown): void => {
        if (settled) {
          return;
        }
        settled = true;
        reject(toOutboxError(error));
      };
      const fail = (error: unknown): void => {
        rejectWith(error);
        try {
          transaction.abort();
        } catch {
          // Транзакция уже завершена.
        }
      };
      const done = (value: T): void => {
        result = value;
        hasResult = true;
      };

      transaction.oncomplete = () => {
        if (settled) {
          return;
        }
        if (!hasResult) {
          rejectWith(new Error("Транзакция завершилась без результата."));
          return;
        }
        settled = true;
        resolve(result);
      };
      transaction.onerror = () => {
        rejectWith(transaction.error ?? new Error("Ошибка транзакции IndexedDB."));
      };
      transaction.onabort = () => {
        rejectWith(transaction.error ?? new Error("Транзакция IndexedDB прервана."));
      };

      try {
        body({ store, done, fail });
      } catch (error) {
        fail(error);
      }
    });
  }

  async add(input: OutboxRecordInput): Promise<OutboxRecord> {
    if (!isPlainObject(input)) {
      throw new OutboxValidationError(OUTBOX_VALIDATION_ERROR_MESSAGE);
    }
    const ownerScope = requireOwnerScope(input.ownerScope);
    return this.run<OutboxRecord>("readwrite", ({ store, done, fail }) => {
      const listRequest = store.getAll();
      listRequest.onerror = () =>
        fail(listRequest.error ?? new Error("Не удалось прочитать очередь."));
      listRequest.onsuccess = () => {
        try {
          const existing = asStoredRecords(listRequest.result).filter(
            (record) => record.ownerScope === ownerScope,
          );
          const now = this.now();
          const maxCreatedAt = existing.reduce(
            (max, record) => Math.max(max, record.createdAt),
            -1,
          );
          const record = normalizeOutboxRecord(
            { ...input, ownerScope },
            { createdAt: Math.max(now, maxCreatedAt + 1) },
          );
          if (existing.some((item) => item.id === record.id)) {
            throw new OutboxValidationError(
              "Запись с таким идентификатором уже есть в очереди.",
            );
          }
          assertOutboxCapacity(existing, record, this.limits);
          const request = store.add(record);
          request.onerror = () =>
            fail(request.error ?? new Error("Не удалось сохранить запись очереди."));
          request.onsuccess = () => {
            done(cloneOutboxRecord(record));
          };
        } catch (error) {
          fail(error);
        }
      };
    });
  }

  async get(ownerScope: string, id: string): Promise<OutboxRecord | undefined> {
    return this.run<OutboxRecord | undefined>(
      "readonly",
      ({ store, done, fail }) => {
        const request = store.get([ownerScope, id]);
        request.onerror = () =>
          fail(request.error ?? new Error("Не удалось прочитать запись очереди."));
        request.onsuccess = () => {
          const value = request.result as OutboxRecord | undefined;
          done(
            value !== undefined && value !== null
              ? cloneOutboxRecord(value)
              : undefined,
          );
        };
      },
    );
  }

  async list(ownerScope: string): Promise<OutboxRecord[]> {
    return this.run<OutboxRecord[]>("readonly", ({ store, done, fail }) => {
      const request = store.getAll();
      request.onerror = () =>
        fail(request.error ?? new Error("Не удалось прочитать очередь."));
      request.onsuccess = () => {
        const records = asStoredRecords(request.result)
          .filter((record) => record.ownerScope === ownerScope)
          .sort(compareOutboxRecords)
          .map(cloneOutboxRecord);
        done(records);
      };
    });
  }

  async update(
    ownerScope: string,
    id: string,
    patch: OutboxRecordPatch,
  ): Promise<OutboxRecord | undefined> {
    return this.run<OutboxRecord | undefined>(
      "readwrite",
      ({ store, done, fail }) => {
        const listRequest = store.getAll();
        listRequest.onerror = () =>
          fail(listRequest.error ?? new Error("Не удалось прочитать очередь."));
        listRequest.onsuccess = () => {
          try {
            const ownerRecords = asStoredRecords(listRequest.result).filter(
              (record) => record.ownerScope === ownerScope,
            );
            const current = ownerRecords.find((record) => record.id === id);
            if (!current) {
              done(undefined);
              return;
            }
            const updated = applyOutboxPatch(current, patch);
            assertOutboxCapacity(ownerRecords, updated, this.limits, current.id);
            const request = store.put(updated);
            request.onerror = () =>
              fail(request.error ?? new Error("Не удалось обновить запись очереди."));
            request.onsuccess = () => {
              done(cloneOutboxRecord(updated));
            };
          } catch (error) {
            fail(error);
          }
        };
      },
    );
  }

  async remove(ownerScope: string, id: string): Promise<boolean> {
    return this.run<boolean>("readwrite", ({ store, done, fail }) => {
      const getRequest = store.get([ownerScope, id]);
      getRequest.onerror = () =>
        fail(getRequest.error ?? new Error("Не удалось прочитать запись очереди."));
      getRequest.onsuccess = () => {
        if (getRequest.result === undefined || getRequest.result === null) {
          done(false);
          return;
        }
        const deleteRequest = store.delete([ownerScope, id]);
        deleteRequest.onerror = () =>
          fail(deleteRequest.error ?? new Error("Не удалось удалить запись очереди."));
        deleteRequest.onsuccess = () => {
          done(true);
        };
      };
    });
  }

  async clear(ownerScope?: string): Promise<void> {
    await this.run<void>("readwrite", ({ store, done, fail }) => {
      if (ownerScope === undefined) {
        const request = store.clear();
        request.onerror = () =>
          fail(request.error ?? new Error("Не удалось очистить очередь."));
        request.onsuccess = () => {
          done(undefined);
        };
        return;
      }
      const listRequest = store.getAll();
      listRequest.onerror = () =>
        fail(listRequest.error ?? new Error("Не удалось прочитать очередь."));
      listRequest.onsuccess = () => {
        try {
          const records = asStoredRecords(listRequest.result).filter(
            (record) => record.ownerScope === ownerScope,
          );
          for (const record of records) {
            store.delete([record.ownerScope, record.id]);
          }
          done(undefined);
        } catch (error) {
          fail(error);
        }
      };
    });
  }

  async clearExcept(ownerScope: string): Promise<void> {
    await this.run<void>("readwrite", ({ store, done, fail }) => {
      const listRequest = store.getAll();
      listRequest.onerror = () =>
        fail(listRequest.error ?? new Error("Не удалось прочитать очередь."));
      listRequest.onsuccess = () => {
        try {
          const records = asStoredRecords(listRequest.result).filter(
            (record) => record.ownerScope !== ownerScope,
          );
          for (const record of records) {
            store.delete([record.ownerScope, record.id]);
          }
          done(undefined);
        } catch (error) {
          fail(error);
        }
      };
    });
  }
}

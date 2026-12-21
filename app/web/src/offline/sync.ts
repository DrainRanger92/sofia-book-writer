/**
 * Движок синхронизации офлайн-очереди «Стола» (specs/011-sofia-desk/plan.md
 * §2.10, T-015).
 *
 * Что делает движок:
 * - слушает `online/offline`, автоматически досылает очередь при возврате
 *   сети, повторяет с экспоненциальной задержкой по таймеру и умеет
 *   запускаться вручную (`sync()`);
 * - отправляет записи в порядке очереди (чанки — по `partIndex → chunkIndex`),
 *   каждой передаёт сохранённый `idempotencyKey`, поэтому повтор после
 *   сетевой ошибки/`5xx`/таймаута не создаёт дублей листов/абзацев/глав/чанков;
 * - после успеха удаляет запись из очереди, инвалидирует кэши TanStack Query
 *   и отправляет наружу событие обновления для UI;
 * - `409` (и неразрешимый `400`/`422` конфликтного характера) переводит запись
 *   в `conflict` и останавливает авто-повтор: запись и введённый текст
 *   сохраняются, для неё доступны явные действия «Повторить» (с актуальной
 *   версией/подтверждением пользователя) и «Скопировать текст» (буфер обмена,
 *   ошибка без потери данных);
 * - `404`/удалённая сущность не зацикливает очередь: запись становится
 *   `failed` с кодом `not_found`, остальные записи продолжают отправляться;
 * - при смене владельца останавливает старую очередь (таймеры и текущий проход
 *   отменяются) и не трогает чужие записи; при недоступном хранилище отдаёт
 *   ошибку без падения; одновременные запуски не отправляют запись дважды;
 *   при частичном успехе отправленное удаляется, остальное остаётся с прежними
 *   ключами; секреты, аудио и текст не логируются.
 *
 * Модуль не импортирует React/Telegram SDK: событие `online`/`offline` и
 * буфер обмена передаются через `EventTarget`/`OutboxClipboard`, поэтому тесты
 * работают в jsdom без сети и токенов.
 */
import type { OutboxRecord, OutboxRecordPatch, OutboxPayload } from "./outbox";
import {
  OUTBOX_MEMORY_OWNER_SCOPE,
  type OutboxSyncStopHandler,
} from "./outbox-queue";
import {
  extractOutboxText,
  OUTBOX_INVALID_PAYLOAD_MESSAGE,
  OutboxPayloadError,
  sortOutboxRecordsForSend,
  type OutboxSender,
} from "./operations";

/** Базовая и предельная задержка экспоненциального повтора. */
export const OUTBOX_RETRY_BASE_DELAY_MS = 1_000;
export const OUTBOX_RETRY_MAX_DELAY_MS = 60_000;

export const OUTBOX_NETWORK_RETRY_MESSAGE =
  "Не удалось отправить запись. Повторим позже.";
export const OUTBOX_CONFLICT_MESSAGE =
  "Запись устарела или данные изменились. Повторите отправку или скопируйте текст.";
export const OUTBOX_COPY_FAILED_MESSAGE =
  "Не удалось скопировать текст. Текст сохранён в очереди.";
export const OUTBOX_NO_TEXT_MESSAGE =
  "В этой записи нет текста для копирования.";
export const OUTBOX_RECORD_NOT_FOUND_MESSAGE = "Запись очереди не найдена.";
export const OUTBOX_RETRY_NOT_CONFLICT_MESSAGE =
  "Повтор доступен только для конфликтной записи.";
export const OUTBOX_STORAGE_ERROR_MESSAGE =
  "Не удалось обратиться к очереди. Попробуйте ещё раз.";
export const OUTBOX_REFRESH_CONFLICT_FAILED_MESSAGE =
  "Не удалось получить актуальную версию. Запись сохранена.";
export const OUTBOX_RETRY_STILL_CONFLICT_MESSAGE =
  "Запись снова не совпала с актуальной версией. Текст сохранён.";
export const OUTBOX_RETRY_FAILED_MESSAGE =
  "Не удалось отправить запись. Она сохранена в очереди.";
export const OUTBOX_DISPOSED_MESSAGE = "Синхронизация очереди остановлена.";

/** Минимальный контракт очереди, нужный движку (его реализует `OutboxQueue`). */
export interface OutboxSyncQueue {
  readonly ownerScope: string | null;
  list(): Promise<OutboxRecord[]>;
  get(id: string): Promise<OutboxRecord | undefined>;
  update(id: string, patch: OutboxRecordPatch): Promise<OutboxRecord | undefined>;
  remove(id: string): Promise<boolean>;
  registerSyncStop(handler: OutboxSyncStopHandler): () => void;
}

/** Инвалидация кэшей TanStack Query; подходит `QueryClient`. */
export interface OutboxCacheInvalidator {
  invalidateQueries(): Promise<void> | void;
}

/** Буфер обмена для действия «Скопировать текст». */
export interface OutboxClipboard {
  writeText(text: string): Promise<void> | void;
}

/** Сводка записи в событии: без payload, blob и ключа. */
export interface OutboxSyncEventRecord {
  id: string;
  kind: OutboxRecord["kind"];
  status: OutboxRecord["status"] | "sent";
  attempts: number;
  errorCode: string | null;
  nextAttemptAt: number | null;
}

export type OutboxSyncEvent =
  | { type: "online" }
  | { type: "offline" }
  | {
      type: "sent";
      record: OutboxSyncEventRecord;
      message: string;
    }
  | {
      type: "conflict";
      record: OutboxSyncEventRecord;
      message: string;
    }
  | {
      type: "failed";
      record: OutboxSyncEventRecord;
      message: string;
    }
  | {
      type: "retry";
      record: OutboxSyncEventRecord;
      nextAttemptAt: number;
      message: string;
    }
  | { type: "error"; code: string; message: string };

export type OutboxSyncStopReason =
  | "conflict"
  | "retry"
  | "waiting"
  | "storage"
  | "aborted";

export interface OutboxSyncResult {
  readonly ok: boolean;
  readonly sent: number;
  readonly sentIds: string[];
  readonly skipped?: "offline" | "disposed";
  readonly stoppedBy?: OutboxSyncStopReason;
  readonly errorCode?: string;
}

export interface OutboxSyncFilters {
  /** Явный/ручной запуск и возврат сети шлют даже записи с будущим `nextAttemptAt`. */
  force?: boolean | undefined;
}

export interface OutboxSyncOptions {
  queue: OutboxSyncQueue;
  sender: OutboxSender;
  /** Кэш TanStack Query: после каждого успеха вызывает `invalidateQueries()`. */
  queryClient?: OutboxCacheInvalidator | null | undefined;
  /** Источник событий `online/offline`; по умолчанию `globalThis`/`window`. */
  eventTarget?: EventTarget | null | undefined;
  /** Начальное состояние сети; по умолчанию `navigator.onLine !== false`. */
  isOnline?: (() => boolean) | undefined;
  now?: (() => number) | undefined;
  clipboard?: OutboxClipboard | null | undefined;
  onEvent?: ((event: OutboxSyncEvent) => void) | undefined;
  retryBaseDelayMs?: number | undefined;
  retryMaxDelayMs?: number | undefined;
}

export type OutboxActionStatus = "sent" | "queued" | "copied";

export type OutboxActionOutcome =
  | { ok: true; status: OutboxActionStatus }
  | { ok: false; code: string; message: string };

export interface RetryConflictOptions {
  /** Явно подготовленный payload с актуальной версией (приоритетнее refresh). */
  payload?: OutboxPayload | undefined;
  /** Не запрашивать актуальную версию у отправителя (`false` по умолчанию). */
  skipRefresh?: boolean | undefined;
  signal?: AbortSignal | undefined;
}

interface MutableSyncResult {
  ok: boolean;
  sent: number;
  sentIds: string[];
  skipped?: "offline" | "disposed";
  stoppedBy?: OutboxSyncStopReason;
  errorCode?: string;
}

interface ActiveRun {
  controller: AbortController;
  promise: Promise<OutboxSyncResult>;
}

type SendOutcome =
  | { kind: "sent" }
  | { kind: "retry" }
  | { kind: "conflict" }
  | { kind: "failed" }
  | { kind: "gone" }
  | { kind: "aborted" }
  | { kind: "storage"; error: unknown };

function initialOnline(isOnline: (() => boolean) | undefined): boolean {
  if (isOnline !== undefined) {
    try {
      return isOnline();
    } catch {
      return false;
    }
  }
  const navigatorValue = (
    globalThis as {
      navigator?: { onLine?: boolean };
    }
  ).navigator;
  return navigatorValue?.onLine !== false;
}

function defaultEventTarget(): EventTarget | null {
  const candidate = globalThis as {
    addEventListener?: unknown;
    removeEventListener?: unknown;
  };
  return typeof candidate.addEventListener === "function" &&
    typeof candidate.removeEventListener === "function"
    ? (globalThis as unknown as EventTarget)
    : null;
}

function defaultClipboard(): OutboxClipboard | null {
  const clipboard = (
    globalThis as {
      navigator?: {
        clipboard?: { writeText?: (text: string) => Promise<void> };
      };
    }
  ).navigator?.clipboard;
  if (clipboard === undefined || typeof clipboard.writeText !== "function") {
    return null;
  }
  return {
    writeText: (text: string) => clipboard.writeText!(text),
  };
}

function positiveDelay(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? Math.floor(value)
    : fallback;
}

function computeRetryDelay(
  attempts: number,
  baseDelayMs: number,
  maxDelayMs: number,
): number {
  const exponent = Math.max(0, attempts - 1);
  const delay = baseDelayMs * 2 ** Math.min(exponent, 30);
  return Math.min(maxDelayMs, Math.max(0, Math.floor(delay)));
}

function eventRecord(
  record: OutboxRecord,
  status?: "sent",
): OutboxSyncEventRecord {
  return {
    id: record.id,
    kind: record.kind,
    status: status ?? record.status,
    attempts: record.attempts,
    errorCode: record.errorCode,
    nextAttemptAt: record.nextAttemptAt,
  };
}

interface NormalizedSendError {
  status: number;
  code: string;
  message: string;
}

function normalizeSendError(error: unknown): NormalizedSendError {
  if (typeof error === "object" && error !== null) {
    const candidate = error as {
      status?: unknown;
      code?: unknown;
      message?: unknown;
    };
    if (
      typeof candidate.status === "number" &&
      Number.isFinite(candidate.status)
    ) {
      const status = candidate.status;
      const rawCode =
        typeof candidate.code === "string" ? candidate.code.trim() : "";
      const code =
        rawCode !== ""
          ? rawCode
          : status >= 400
            ? `http_${status}`
            : "network_error";
      const rawMessage =
        typeof candidate.message === "string" ? candidate.message.trim() : "";
      const message =
        rawMessage !== ""
          ? rawMessage
          : status === 409 || status === 400 || status === 422
            ? OUTBOX_CONFLICT_MESSAGE
            : status === 404
              ? "Не найдено."
              : OUTBOX_NETWORK_RETRY_MESSAGE;
      return { status, code, message };
    }
  }
  // Произвольная ошибка сети/транспорта: без текста исключения в события.
  return {
    status: 0,
    code: "network_error",
    message: OUTBOX_NETWORK_RETRY_MESSAGE,
  };
}

function isRetryableStatus(status: number): boolean {
  return (
    status <= 0 ||
    status === 408 ||
    status === 425 ||
    status === 429 ||
    status >= 500
  );
}

function isConflictStatus(status: number): boolean {
  return status === 400 || status === 409 || status === 422;
}

function skippedResult(skipped: "offline" | "disposed"): OutboxSyncResult {
  return { ok: false, sent: 0, sentIds: [], skipped };
}

export class OutboxSync {
  private readonly queue: OutboxSyncQueue;
  private readonly sender: OutboxSender;
  private readonly queryClient: OutboxCacheInvalidator | null;
  private readonly eventTarget: EventTarget | null;
  private readonly nowValue: () => number;
  private readonly clipboard: OutboxClipboard | null;
  private readonly eventCallback: ((event: OutboxSyncEvent) => void) | undefined;
  private readonly retryBaseDelayMs: number;
  private readonly retryMaxDelayMs: number;
  private readonly listeners = new Set<(event: OutboxSyncEvent) => void>();
  private readonly handleOnline = (): void => {
    if (this.disposed) {
      return;
    }
    const changed = !this.onlineValue;
    this.onlineValue = true;
    this.clearTimer();
    if (changed) {
      this.emit({ type: "online" });
    }
    void this.sync({ force: true });
  };
  private readonly handleOffline = (): void => {
    if (this.disposed) {
      return;
    }
    const changed = this.onlineValue;
    this.onlineValue = false;
    this.clearTimer();
    if (changed) {
      this.emit({ type: "offline" });
    }
  };
  private readonly handleOwnerStop: OutboxSyncStopHandler = (): void => {
    this.halt();
  };

  private onlineValue: boolean;
  private disposed = false;
  private attached = false;
  private unregisterSyncStop: (() => void) | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private activeRun: ActiveRun | null = null;
  /** Поколение запуска: смена владельца/остановка делают старый проход устаревшим. */
  private generation = 0;

  constructor(options: OutboxSyncOptions) {
    this.queue = options.queue;
    this.sender = options.sender;
    this.queryClient = options.queryClient ?? null;
    this.eventTarget =
      options.eventTarget === undefined ? defaultEventTarget() : options.eventTarget;
    this.nowValue = options.now ?? Date.now;
    this.clipboard =
      options.clipboard === undefined ? defaultClipboard() : options.clipboard;
    this.eventCallback = options.onEvent;
    this.retryBaseDelayMs = positiveDelay(
      options.retryBaseDelayMs,
      OUTBOX_RETRY_BASE_DELAY_MS,
    );
    this.retryMaxDelayMs = positiveDelay(
      options.retryMaxDelayMs,
      OUTBOX_RETRY_MAX_DELAY_MS,
    );
    this.onlineValue = initialOnline(options.isOnline);
    this.start();
  }

  /** Текущее состояние сети глазами движка. */
  get isOnline(): boolean {
    return this.onlineValue;
  }

  /** Текущий владелец очереди (или `memory-only`, если Telegram не дал id). */
  get ownerScope(): string {
    return this.effectiveOwnerScope();
  }

  /** Подписка на события движка; возвращает функцию отписки. */
  onEvent(listener: (event: OutboxSyncEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /**
   * Подключает обработчики `online/offline` и остановку при смене владельца.
   * Вызывается конструктором; повторный вызов безопасен.
   */
  start(): void {
    if (this.attached || this.disposed) {
      return;
    }
    this.attached = true;
    this.eventTarget?.addEventListener("online", this.handleOnline);
    this.eventTarget?.addEventListener("offline", this.handleOffline);
    this.unregisterSyncStop = this.queue.registerSyncStop(this.handleOwnerStop);
  }

  /**
   * Останавливает текущую работу очереди (таймер и проход), не отписывая
   * слушателей: после смены владельца движок готов к новой очереди.
   */
  stop(): void {
    this.halt();
  }

  /** Полностью отключает движок: снимает слушателей, таймер и подписку очереди. */
  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.halt();
    if (this.attached) {
      this.attached = false;
      this.eventTarget?.removeEventListener("online", this.handleOnline);
      this.eventTarget?.removeEventListener("offline", this.handleOffline);
    }
    this.unregisterSyncStop?.();
    this.unregisterSyncStop = null;
    this.listeners.clear();
  }

  /**
   * Запускает проход отправки. Одновременные вызовы присоединяются к уже
   * идущему проходу и не отправляют запись дважды.
   */
  sync(filters: OutboxSyncFilters = {}): Promise<OutboxSyncResult> {
    return this.triggerSync(filters.force !== false);
  }

  /**
   * Явный повтор конфликтной записи: только по действию пользователя.
   * Сбрасывает статус в `pending`, сохраняя тот же `idempotencyKey`,
   * подставляет актуальную версию (payload или чтение сущности отправителем)
   * и запускает отправку. Автоматическая перезапись без этого вызова
   * невозможна: `sync()` конфликтные записи не отправляет.
   */
  async retryConflict(
    id: string,
    options: RetryConflictOptions = {},
  ): Promise<OutboxActionOutcome> {
    if (this.disposed) {
      return { ok: false, code: "disposed", message: OUTBOX_DISPOSED_MESSAGE };
    }
    let record: OutboxRecord | undefined;
    try {
      record = await this.queue.get(id);
    } catch {
      return {
        ok: false,
        code: "storage_unavailable",
        message: OUTBOX_STORAGE_ERROR_MESSAGE,
      };
    }
    if (record === undefined) {
      return {
        ok: false,
        code: "not_found",
        message: OUTBOX_RECORD_NOT_FOUND_MESSAGE,
      };
    }
    if (record.status !== "conflict") {
      return {
        ok: false,
        code: "invalid_state",
        message: OUTBOX_RETRY_NOT_CONFLICT_MESSAGE,
      };
    }

    let nextPayload = options.payload;
    if (
      nextPayload === undefined &&
      options.skipRefresh !== true &&
      typeof this.sender.refreshConflictPayload === "function"
    ) {
      try {
        const refreshed = await this.sender.refreshConflictPayload(
          record,
          options.signal === undefined ? {} : { signal: options.signal },
        );
        if (refreshed !== null) {
          nextPayload = refreshed;
        }
      } catch (error) {
        if (error instanceof OutboxPayloadError) {
          return {
            ok: false,
            code: error.code,
            message: OUTBOX_INVALID_PAYLOAD_MESSAGE,
          };
        }
        const normalized = normalizeSendError(error);
        return {
          ok: false,
          code: normalized.code,
          message: OUTBOX_REFRESH_CONFLICT_FAILED_MESSAGE,
        };
      }
    }

    const patch: OutboxRecordPatch = {
      status: "pending",
      attempts: 0,
      nextAttemptAt: null,
      errorCode: null,
    };
    if (nextPayload !== undefined) {
      patch.payload = nextPayload;
    }
    let updated: OutboxRecord | undefined;
    try {
      updated = await this.queue.update(id, patch);
    } catch {
      return {
        ok: false,
        code: "storage_unavailable",
        message: OUTBOX_STORAGE_ERROR_MESSAGE,
      };
    }
    if (updated === undefined) {
      return {
        ok: false,
        code: "not_found",
        message: OUTBOX_RECORD_NOT_FOUND_MESSAGE,
      };
    }

    const result = await this.sync({ force: true });
    if (result.stoppedBy === "storage") {
      return {
        ok: false,
        code: result.errorCode ?? "storage_unavailable",
        message: OUTBOX_STORAGE_ERROR_MESSAGE,
      };
    }

    let after: OutboxRecord | undefined;
    try {
      after = await this.queue.get(id);
    } catch {
      return {
        ok: false,
        code: "storage_unavailable",
        message: OUTBOX_STORAGE_ERROR_MESSAGE,
      };
    }
    if (after === undefined) {
      return { ok: true, status: "sent" };
    }
    if (after.status === "conflict") {
      return {
        ok: false,
        code: after.errorCode ?? "conflict",
        message: OUTBOX_RETRY_STILL_CONFLICT_MESSAGE,
      };
    }
    if (after.status === "failed") {
      return {
        ok: false,
        code: after.errorCode ?? "failed",
        message: OUTBOX_RETRY_FAILED_MESSAGE,
      };
    }
    return { ok: true, status: "queued" };
  }

  /**
   * Явное действие «Скопировать текст» для записи (обычно конфликтной).
   * При недоступном буфере возвращает ошибку, не меняя и не удаляя запись.
   */
  async copyConflictText(id: string): Promise<OutboxActionOutcome> {
    let record: OutboxRecord | undefined;
    try {
      record = await this.queue.get(id);
    } catch {
      return {
        ok: false,
        code: "storage_unavailable",
        message: OUTBOX_STORAGE_ERROR_MESSAGE,
      };
    }
    if (record === undefined) {
      return {
        ok: false,
        code: "not_found",
        message: OUTBOX_RECORD_NOT_FOUND_MESSAGE,
      };
    }
    const text = extractOutboxText(record);
    if (text === null) {
      return { ok: false, code: "no_text", message: OUTBOX_NO_TEXT_MESSAGE };
    }
    if (this.clipboard === null) {
      return {
        ok: false,
        code: "clipboard_unavailable",
        message: OUTBOX_COPY_FAILED_MESSAGE,
      };
    }
    try {
      await this.clipboard.writeText(text);
    } catch {
      return {
        ok: false,
        code: "clipboard_unavailable",
        message: OUTBOX_COPY_FAILED_MESSAGE,
      };
    }
    return { ok: true, status: "copied" };
  }

  private triggerSync(force: boolean): Promise<OutboxSyncResult> {
    if (this.disposed) {
      return Promise.resolve(skippedResult("disposed"));
    }
    if (this.activeRun !== null) {
      return this.activeRun.promise;
    }
    if (!this.onlineValue) {
      return Promise.resolve(skippedResult("offline"));
    }
    this.clearTimer();
    const controller = new AbortController();
    const generation = this.generation;
    let run: ActiveRun;
    const promise = this.runSync(generation, controller.signal, force)
      .catch((error: unknown) => this.unexpectedFailure(error))
      .finally(() => {
        if (this.activeRun === run) {
          this.activeRun = null;
        }
      });
    run = { controller, promise };
    this.activeRun = run;
    return promise;
  }

  private async runSync(
    generation: number,
    signal: AbortSignal,
    force: boolean,
  ): Promise<OutboxSyncResult> {
    const result: MutableSyncResult = { ok: true, sent: 0, sentIds: [] };
    let records: OutboxRecord[];
    try {
      records = await this.queue.list();
    } catch (error) {
      return this.storageFailure(result, error);
    }
    if (this.isStale(generation, signal)) {
      return this.abortedResult(result);
    }

    const ownerScope = this.effectiveOwnerScope();
    const ordered = sortOutboxRecordsForSend(records);
    for (const record of ordered) {
      if (this.isStale(generation, signal)) {
        return this.abortedResult(result);
      }
      // Чужие записи не отправляются даже при ошибке хранилища/подмене адаптера.
      if (record.ownerScope !== ownerScope) {
        continue;
      }
      // Терминальные записи (404/удалённая сущность) не зацикливают очередь.
      if (record.status === "failed") {
        continue;
      }
      // Конфликтная запись останавливает проход до явного действия пользователя.
      if (record.status === "conflict") {
        this.clearTimer();
        return this.withStoppedBy(result, "conflict");
      }
      if (
        !force &&
        record.status === "pending" &&
        record.nextAttemptAt !== null &&
        record.nextAttemptAt > this.nowValue()
      ) {
        this.scheduleTimer(record.nextAttemptAt, generation);
        return this.withStoppedBy(result, "waiting");
      }

      const outcome = await this.sendRecord(record, generation, signal);
      if (outcome.kind === "aborted") {
        return this.abortedResult(result);
      }
      if (outcome.kind === "storage") {
        return this.storageFailure(result, outcome.error);
      }
      if (outcome.kind === "sent") {
        result.sent += 1;
        result.sentIds.push(record.id);
        continue;
      }
      if (outcome.kind === "failed" || outcome.kind === "gone") {
        continue;
      }
      if (outcome.kind === "conflict") {
        this.clearTimer();
        return this.withStoppedBy(result, "conflict");
      }
      if (outcome.kind === "retry") {
        return this.withStoppedBy(result, "retry");
      }
    }
    return result;
  }

  private async sendRecord(
    record: OutboxRecord,
    generation: number,
    signal: AbortSignal,
  ): Promise<SendOutcome> {
    let sending: OutboxRecord | undefined;
    try {
      sending = await this.queue.update(record.id, {
        status: "sending",
        errorCode: null,
      });
    } catch (error) {
      return { kind: "storage", error };
    }
    if (this.isStale(generation, signal)) {
      return { kind: "aborted" };
    }
    if (sending === undefined) {
      return { kind: "gone" };
    }

    try {
      await this.sender.send(sending, { signal });
    } catch (error) {
      if (this.isStale(generation, signal)) {
        return { kind: "aborted" };
      }
      return this.handleSendFailure(sending, error, generation);
    }
    if (this.isStale(generation, signal)) {
      return { kind: "aborted" };
    }

    try {
      await this.queue.remove(record.id);
    } catch (error) {
      return { kind: "storage", error };
    }
    if (this.isStale(generation, signal)) {
      return { kind: "aborted" };
    }
    await this.invalidateCaches();
    if (this.isStale(generation, signal)) {
      return { kind: "aborted" };
    }
    this.emit({
      type: "sent",
      record: eventRecord(sending, "sent"),
      message: "Запись отправлена.",
    });
    return { kind: "sent" };
  }

  private async handleSendFailure(
    record: OutboxRecord,
    error: unknown,
    generation: number,
  ): Promise<SendOutcome> {
    if (error instanceof OutboxPayloadError) {
      return this.markConflict(
        record,
        error.code,
        OUTBOX_INVALID_PAYLOAD_MESSAGE,
        generation,
      );
    }
    const normalized = normalizeSendError(error);
    if (isConflictStatus(normalized.status)) {
      return this.markConflict(
        record,
        normalized.code,
        normalized.message,
        generation,
      );
    }
    if (isRetryableStatus(normalized.status)) {
      return this.markRetry(record, normalized, generation);
    }
    return this.markFailed(record, normalized.code, normalized.message, generation);
  }

  private async markRetry(
    record: OutboxRecord,
    error: NormalizedSendError,
    generation: number,
  ): Promise<SendOutcome> {
    const attempts = record.attempts + 1;
    const nextAttemptAt =
      this.nowValue() +
      computeRetryDelay(attempts, this.retryBaseDelayMs, this.retryMaxDelayMs);
    let updated: OutboxRecord | undefined;
    try {
      updated = await this.queue.update(record.id, {
        status: "pending",
        attempts,
        nextAttemptAt,
        errorCode: error.code,
      });
    } catch (updateError) {
      return { kind: "storage", error: updateError };
    }
    if (this.isStale(generation)) {
      return { kind: "aborted" };
    }
    if (updated === undefined) {
      return { kind: "gone" };
    }
    this.emit({
      type: "retry",
      record: eventRecord(updated),
      nextAttemptAt,
      message: error.message,
    });
    if (this.onlineValue && !this.disposed) {
      this.scheduleTimer(nextAttemptAt, generation);
    }
    return { kind: "retry" };
  }

  private async markConflict(
    record: OutboxRecord,
    code: string,
    message: string,
    generation: number,
  ): Promise<SendOutcome> {
    let updated: OutboxRecord | undefined;
    try {
      updated = await this.queue.update(record.id, {
        status: "conflict",
        attempts: record.attempts + 1,
        nextAttemptAt: null,
        errorCode: code,
      });
    } catch (error) {
      return { kind: "storage", error };
    }
    if (this.isStale(generation)) {
      return { kind: "aborted" };
    }
    if (updated === undefined) {
      return { kind: "gone" };
    }
    this.emit({
      type: "conflict",
      record: eventRecord(updated),
      message,
    });
    return { kind: "conflict" };
  }

  private async markFailed(
    record: OutboxRecord,
    code: string,
    message: string,
    generation: number,
  ): Promise<SendOutcome> {
    let updated: OutboxRecord | undefined;
    try {
      updated = await this.queue.update(record.id, {
        status: "failed",
        attempts: record.attempts + 1,
        nextAttemptAt: null,
        errorCode: code,
      });
    } catch (error) {
      return { kind: "storage", error };
    }
    if (this.isStale(generation)) {
      return { kind: "aborted" };
    }
    if (updated === undefined) {
      return { kind: "gone" };
    }
    this.emit({
      type: "failed",
      record: eventRecord(updated),
      message,
    });
    return { kind: "failed" };
  }

  private async invalidateCaches(): Promise<void> {
    if (this.queryClient === null) {
      return;
    }
    try {
      await this.queryClient.invalidateQueries();
    } catch {
      // Сбой инвалидации не должен отменять успешную отправку и удаление записи.
    }
  }

  private scheduleTimer(nextAttemptAt: number, generation: number): void {
    this.clearTimer();
    if (this.disposed || !this.onlineValue) {
      return;
    }
    const delay = Math.max(0, nextAttemptAt - this.nowValue());
    this.timer = setTimeout(() => {
      this.timer = null;
      if (
        this.disposed ||
        generation !== this.generation ||
        !this.onlineValue
      ) {
        return;
      }
      void this.triggerSync(false);
    }, delay);
  }

  private clearTimer(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  /** Останавливает текущий проход и таймер; старый проход больше не меняет очередь. */
  private halt(): void {
    this.generation += 1;
    this.clearTimer();
    const run = this.activeRun;
    if (run !== null) {
      this.activeRun = null;
      run.controller.abort();
    }
  }

  private effectiveOwnerScope(): string {
    return this.queue.ownerScope ?? OUTBOX_MEMORY_OWNER_SCOPE;
  }

  private isStale(generation: number, signal?: AbortSignal): boolean {
    return (
      this.disposed ||
      generation !== this.generation ||
      (signal !== undefined && signal.aborted)
    );
  }

  private withStoppedBy(
    result: MutableSyncResult,
    stoppedBy: OutboxSyncStopReason,
  ): OutboxSyncResult {
    result.stoppedBy = stoppedBy;
    return result;
  }

  private abortedResult(result: MutableSyncResult): OutboxSyncResult {
    result.ok = false;
    result.stoppedBy = "aborted";
    result.errorCode = "aborted";
    return result;
  }

  private storageFailure(
    result: MutableSyncResult,
    _error: unknown,
  ): OutboxSyncResult {
    this.emit({
      type: "error",
      code: "storage_unavailable",
      message: OUTBOX_STORAGE_ERROR_MESSAGE,
    });
    result.ok = false;
    result.stoppedBy = "storage";
    result.errorCode = "storage_unavailable";
    return result;
  }

  private unexpectedFailure(_error: unknown): OutboxSyncResult {
    this.emit({
      type: "error",
      code: "sync_error",
      message: OUTBOX_STORAGE_ERROR_MESSAGE,
    });
    return {
      ok: false,
      sent: 0,
      sentIds: [],
      stoppedBy: "storage",
      errorCode: "sync_error",
    };
  }

  private emit(event: OutboxSyncEvent): void {
    for (const listener of [...this.listeners]) {
      try {
        listener(event);
      } catch {
        // Ошибка подписчика UI не должна ломать синхронизацию.
      }
    }
    if (this.eventCallback !== undefined) {
      try {
        this.eventCallback(event);
      } catch {
        // То же для колбэка из опций.
      }
    }
  }
}

/** Удобная фабрика: создаёт подключённый к `online/offline` движок. */
export function createOutboxSync(options: OutboxSyncOptions): OutboxSync {
  return new OutboxSync(options);
}

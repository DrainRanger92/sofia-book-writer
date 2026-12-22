/**
 * Офлайн-связка «Стола» (specs/011-sofia-desk/plan.md §2.10, T-032).
 *
 * Провайдер создаёт одну `OutboxQueue` (IndexedDB с fallback в память и
 * предупреждением/повтором) и один `OutboxSync` на экран «Стол»:
 * - держит владельца из `TelegramContext.ownerScope`, при его смене
 *   останавливает старую синхронизацию и очищает чужие записи;
 * - слушает `online/offline` и сетевые сбои операций, показывает плашку
 *   «Нет сети…» и тосты «Офлайн: всё сохраняется локально» / «Сеть вернулась —
 *   всё отправилось»;
 * - `run` пытается выполнить операцию напрямую, а при известном офлайне или
 *   сетевой ошибке кладёт её в очередь с `ownerScope` и `Idempotency-Key` (тем
 *   же, что у неудавшейся попытки) и планирует автодосылку;
 * - после успешной отправки `OutboxSync` инвалидирует кэши TanStack Query;
 * - конфликт `409` не перезаписывает данные молча: запись остаётся в очереди
 *   (`status: "conflict"`), а UI получает сообщение с действиями «Повторить»
 *   (актуальная версия/явное подтверждение) и «Скопировать текст».
 *
 * Реактивный контекст нужен только UI «Стола»; компоненты вне провайдера
 * (изолированные компонентные тесты) работают по-прежнему напрямую. Секреты,
 * `initData`, аудио и текст не логируются: тосты и события содержат только
 * русские сообщения и сводку записи.
 */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { ApiError } from "../api/client";
import { useApiClient } from "../api/context";
import { createOfflineApi } from "../api/offline";
import type { AudioUploader } from "../api/upload";
import type { ToastMessage } from "../components/ToastHost";
import type {
  OutboxKind,
  OutboxLimits,
  OutboxPayload,
  OutboxRecord,
  OutboxStorage,
} from "../offline/outbox";
import {
  createOutboxQueue,
  OUTBOX_UNAVAILABLE_WARNING,
  type OutboxQueue,
} from "../offline/outbox-queue";
import {
  createOfflineOutboxSender,
  extractOutboxText,
} from "../offline/operations";
import {
  createOutboxSync,
  OUTBOX_CONFLICT_MESSAGE,
  OUTBOX_RETRY_BASE_DELAY_MS,
  type OutboxActionOutcome,
  type OutboxClipboard,
  type OutboxSync,
  type OutboxSyncEvent,
} from "../offline/sync";
import { useTelegram } from "../telegram/context";

/** Точные тексты офлайн-тостов «Стола» (spec.md FR-14). */
export const DESK_OFFLINE_TOAST = "Офлайн: всё сохраняется локально";
export const DESK_ONLINE_SENT_TOAST = "Сеть вернулась — всё отправилось";

/** Тост локального сохранения операции, когда сеть недоступна. */
export const DESK_LOCAL_SAVED_TOAST = "Сохранено локально";

export const DESK_OFFLINE_STORAGE_RETRY_LABEL = "Повторить";
export const DESK_OFFLINE_COPY_FAILED_MESSAGE =
  "Не удалось скопировать текст. Текст сохранён в очереди.";
export const DESK_OFFLINE_COPY_DONE_TOAST = "Текст скопирован";
export const DESK_OFFLINE_RETRY_SENT_TOAST = "Запись отправлена";
export const DESK_OFFLINE_REMOVED_TOAST = "Запись убрана из очереди";
export const DESK_OFFLINE_CONFLICT_ACTIONS_BUSY_MESSAGE =
  "Синхронизация ещё не готова. Попробуйте ещё раз.";

/** Окружение провайдера: в приложении по умолчанию IndexedDB и window. */
export interface DeskOfflineEnvironment {
  readonly storage?: OutboxStorage | null | undefined;
  readonly openStorage?: (() => Promise<OutboxStorage>) | undefined;
  readonly uploader?: AudioUploader | undefined;
  readonly clipboard?: OutboxClipboard | null | undefined;
  readonly eventTarget?: EventTarget | null | undefined;
  readonly isOnline?: (() => boolean) | undefined;
  readonly now?: (() => number) | undefined;
  readonly retryBaseDelayMs?: number | undefined;
  readonly retryMaxDelayMs?: number | undefined;
  readonly limits?: Partial<OutboxLimits> | undefined;
  readonly indexedDB?: IDBFactory | null | undefined;
  readonly dbName?: string | undefined;
  readonly storeName?: string | undefined;
}

export interface OfflineRunInput<T> {
  /** Прямая сетевая попытка, пока сеть доступна. */
  readonly run: () => Promise<T>;
  readonly kind: OutboxKind;
  readonly payload: OutboxPayload;
  /** Ключ идемпотентности: тот же уйдёт при автодосылке из очереди. */
  readonly idempotencyKey: string;
  readonly blob?: Blob | undefined;
}

export type OfflineRunResult<T> =
  | { readonly status: "done"; readonly value: T }
  | {
      readonly status: "queued";
      readonly record: OutboxRecord;
      /** Тост «Офлайн: всё сохраняется локально» уже показан этим переходом. */
      readonly announced?: boolean | undefined;
    }
  | { readonly status: "failed"; readonly error: unknown };

export interface DeskOutboxConflict {
  readonly id: string;
  readonly kind: OutboxKind;
  readonly message: string;
  readonly hasText: boolean;
}

export interface DeskOffline {
  /** Плашка «Нет сети…» должна быть видима. */
  readonly isOffline: boolean;
  readonly storageWarning: string | null;
  readonly conflicts: readonly DeskOutboxConflict[];
  readonly pendingCount: number;
  run<T>(input: OfflineRunInput<T>): Promise<OfflineRunResult<T>>;
  getQueue(): Promise<OutboxQueue>;
  reportNetworkError(): void;
  retryStorage(): Promise<boolean>;
  retryConflict(id: string): Promise<OutboxActionOutcome>;
  copyConflictText(id: string): Promise<OutboxActionOutcome>;
  removeConflict(id: string): Promise<boolean>;
  refreshConflicts(): Promise<void>;
}

export type DeskToastSink = (toast: Omit<ToastMessage, "id">) => void;

export interface DeskOfflineProviderProps {
  readonly environment?: DeskOfflineEnvironment | undefined;
  readonly onToast?: DeskToastSink | undefined;
  readonly children: ReactNode;
}

const DeskOfflineContext = createContext<DeskOffline | null>(null);

/** Контроллер очереди «Стола»; `null` вне `DeskOfflineProvider`. */
export function useDeskOffline(): DeskOffline | null {
  return useContext(DeskOfflineContext);
}

/** Сетевая ошибка/таймаут транспорта: повод сохранить операцию локально. */
export function isNetworkFailure(error: unknown): boolean {
  if (error instanceof ApiError) {
    return (
      error.status === 0 &&
      (error.code === "network_error" || error.code === "timeout")
    );
  }
  return error instanceof TypeError;
}

/** Коды ошибок отправки, означающие сетевой сбой (для событий `retry`). */
export function isNetworkErrorCode(code: string | null | undefined): boolean {
  return code === "network_error" || code === "timeout";
}

/** Коды ошибок чанка записи, при которых сегмент сохранён локально. */
export function isNetworkChunkCode(code: string | null | undefined): boolean {
  return isNetworkErrorCode(code) || code === "send_failed";
}

function readInitialOnline(env: DeskOfflineEnvironment): boolean {
  if (env.isOnline !== undefined) {
    try {
      return env.isOnline();
    } catch {
      return false;
    }
  }
  const navigatorValue = (
    globalThis as { navigator?: { onLine?: boolean } }
  ).navigator;
  return navigatorValue?.onLine !== false;
}

function resolveNow(env: DeskOfflineEnvironment): number {
  return env.now === undefined ? Date.now() : env.now();
}

function resolveRetryDelay(env: DeskOfflineEnvironment): number {
  const value = env.retryBaseDelayMs;
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? Math.floor(value)
    : OUTBOX_RETRY_BASE_DELAY_MS;
}

function hasConfiguredStorage(env: DeskOfflineEnvironment): boolean {
  return (
    env.storage !== undefined ||
    env.openStorage !== undefined ||
    env.indexedDB !== undefined
  );
}

function sameConflicts(
  left: readonly DeskOutboxConflict[],
  right: readonly DeskOutboxConflict[],
): boolean {
  if (left.length !== right.length) {
    return false;
  }
  return left.every((item, index) => {
    const other = right[index];
    return (
      other !== undefined &&
      item.id === other.id &&
      item.kind === other.kind &&
      item.message === other.message &&
      item.hasText === other.hasText
    );
  });
}

export function DeskOfflineProvider({
  environment,
  onToast,
  children,
}: DeskOfflineProviderProps): ReactNode {
  const client = useApiClient();
  const queryClient: QueryClient = useQueryClient();
  const telegram = useTelegram();
  const ownerScope = telegram.ownerScope ?? null;

  const envRef = useRef<DeskOfflineEnvironment>(environment ?? {});
  const onToastRef = useRef<DeskToastSink | undefined>(onToast);
  onToastRef.current = onToast;

  const initialOnlineRef = useRef<boolean | null>(null);
  if (initialOnlineRef.current === null) {
    initialOnlineRef.current = readInitialOnline(envRef.current);
  }
  const onlineRef = useRef<boolean>(initialOnlineRef.current);
  const networkDownRef = useRef(false);
  const offlineEpisodeRef = useRef(!initialOnlineRef.current);
  const recoveryCandidateRef = useRef(false);
  const offlineUiRef = useRef(!initialOnlineRef.current);
  const mountedRef = useRef(true);
  const disposedRef = useRef(false);
  const ownerScopeRef = useRef<string | null>(ownerScope);
  ownerScopeRef.current = ownerScope;

  const [isOffline, setIsOffline] = useState(!initialOnlineRef.current);
  const [storageWarning, setStorageWarning] = useState<string | null>(null);
  const [conflicts, setConflicts] = useState<readonly DeskOutboxConflict[]>(
    [],
  );
  const [pendingCount, setPendingCount] = useState(0);

  const queuePromiseRef = useRef<Promise<OutboxQueue> | null>(null);
  const syncRef = useRef<OutboxSync | null>(null);
  const conflictMessagesRef = useRef(new Map<string, string>());
  const retryStorageRef = useRef<() => Promise<boolean>>(
    async () => false,
  );

  const enterOffline = useCallback((): boolean => {
    offlineEpisodeRef.current = true;
    recoveryCandidateRef.current = true;
    if (offlineUiRef.current) {
      return false;
    }
    offlineUiRef.current = true;
    if (mountedRef.current) {
      setIsOffline(true);
    }
    onToastRef.current?.({ text: DESK_OFFLINE_TOAST });
    return true;
  }, []);

  const exitOffline = useCallback((): void => {
    if (!offlineUiRef.current) {
      return;
    }
    offlineUiRef.current = false;
    if (mountedRef.current) {
      setIsOffline(false);
    }
  }, []);

  const handleWarning = useCallback((message: string | null): void => {
    if (disposedRef.current) {
      return;
    }
    // В jsdom без IndexedDB (и без явно переданного хранилища) очередь просто
    // живёт в памяти: шумное предупреждение показываем только там, где
    // хранилище действительно ожидалось или было подменено тестом/оболочкой.
    if (
      message === OUTBOX_UNAVAILABLE_WARNING &&
      !hasConfiguredStorage(envRef.current) &&
      typeof (globalThis as { indexedDB?: unknown }).indexedDB === "undefined"
    ) {
      return;
    }
    setStorageWarning(message);
    if (message === null) {
      return;
    }
    onToastRef.current?.({
      tone: "service",
      text: message,
      actionLabel: DESK_OFFLINE_STORAGE_RETRY_LABEL,
      onAction: () => {
        void retryStorageRef.current();
      },
    });
  }, []);

  const getQueue = useCallback((): Promise<OutboxQueue> => {
    if (queuePromiseRef.current === null) {
      const env = envRef.current;
      queuePromiseRef.current = createOutboxQueue({
        ownerScope: ownerScopeRef.current,
        onWarning: handleWarning,
        ...(env.limits === undefined ? {} : { limits: env.limits }),
        ...(env.storage === undefined ? {} : { storage: env.storage }),
        ...(env.openStorage === undefined
          ? {}
          : { openStorage: env.openStorage }),
        ...(env.now === undefined ? {} : { now: env.now }),
        ...(env.indexedDB === undefined ? {} : { indexedDB: env.indexedDB }),
        ...(env.dbName === undefined ? {} : { dbName: env.dbName }),
        ...(env.storeName === undefined ? {} : { storeName: env.storeName }),
      });
    }
    return queuePromiseRef.current;
  }, [handleWarning]);

  const refreshConflicts = useCallback(async (): Promise<void> => {
    const queueP = queuePromiseRef.current;
    if (queueP === null) {
      return;
    }
    try {
      const queue = await queueP;
      const records = await queue.list();
      if (disposedRef.current) {
        return;
      }
      const conflictRecords = records.filter(
        (record) => record.status === "conflict",
      );
      const nextConflicts = conflictRecords.map((record) => ({
        id: record.id,
        kind: record.kind,
        message:
          conflictMessagesRef.current.get(record.id) ??
          OUTBOX_CONFLICT_MESSAGE,
        hasText: extractOutboxText(record) !== null,
      }));
      setConflicts((current) =>
        sameConflicts(current, nextConflicts) ? current : nextConflicts,
      );
      setPendingCount((current) =>
        current === records.length ? current : records.length,
      );
      const activeIds = new Set(conflictRecords.map((record) => record.id));
      for (const id of [...conflictMessagesRef.current.keys()]) {
        if (!activeIds.has(id)) {
          conflictMessagesRef.current.delete(id);
        }
      }
    } catch {
      // Ошибка чтения очереди не ломает экран: предупреждение уже у очереди.
    }
  }, []);

  const handleAfterSent = useCallback(async (): Promise<void> => {
    await refreshConflicts();
    const queueP = queuePromiseRef.current;
    if (queueP === null) {
      return;
    }
    let records: OutboxRecord[];
    try {
      const queue = await queueP;
      records = await queue.list();
    } catch {
      return;
    }
    if (disposedRef.current) {
      return;
    }
    setPendingCount((current) =>
      current === records.length ? current : records.length,
    );
    const sendableLeft = records.some(
      (record) => record.status === "pending" || record.status === "sending",
    );
    if (sendableLeft) {
      return;
    }
    const allSent = records.length === 0;
    const shouldToast =
      allSent &&
      offlineEpisodeRef.current &&
      recoveryCandidateRef.current;
    offlineEpisodeRef.current = false;
    recoveryCandidateRef.current = false;
    networkDownRef.current = false;
    exitOffline();
    if (shouldToast) {
      onToastRef.current?.({ text: DESK_ONLINE_SENT_TOAST });
    }
  }, [exitOffline, refreshConflicts]);

  const handleOfflineSignal = useCallback((): void => {
    onlineRef.current = false;
    enterOffline();
  }, [enterOffline]);

  const handleOnlineSignal = useCallback((): void => {
    onlineRef.current = true;
    networkDownRef.current = false;
    exitOffline();
    const queueP = queuePromiseRef.current;
    if (queueP === null) {
      return;
    }
    void queueP
      .then((queue) => queue.list())
      .then((records) => {
        if (disposedRef.current) {
          return;
        }
        const sendable = records.some(
          (record) =>
            record.status === "pending" || record.status === "sending",
        );
        if (sendable) {
          recoveryCandidateRef.current = true;
        } else {
          offlineEpisodeRef.current = false;
          recoveryCandidateRef.current = false;
        }
        setPendingCount((current) =>
          current === records.length ? current : records.length,
        );
      })
      .catch(() => undefined);
  }, [exitOffline]);

  const handleSyncEvent = useCallback(
    (event: OutboxSyncEvent): void => {
      switch (event.type) {
        case "offline":
          handleOfflineSignal();
          break;
        case "online":
          handleOnlineSignal();
          break;
        case "sent":
          void handleAfterSent();
          break;
        case "retry":
          if (isNetworkErrorCode(event.record.errorCode)) {
            networkDownRef.current = true;
            enterOffline();
          }
          break;
        case "conflict": {
          conflictMessagesRef.current.set(
            event.record.id,
            event.message.trim() === "" ? OUTBOX_CONFLICT_MESSAGE : event.message,
          );
          networkDownRef.current = false;
          offlineEpisodeRef.current = false;
          recoveryCandidateRef.current = false;
          exitOffline();
          void refreshConflicts();
          break;
        }
        case "failed":
          networkDownRef.current = false;
          offlineEpisodeRef.current = false;
          recoveryCandidateRef.current = false;
          exitOffline();
          void refreshConflicts();
          if (event.message.trim() !== "") {
            onToastRef.current?.({ tone: "error", text: event.message });
          }
          break;
        case "error":
          void refreshConflicts();
          break;
      }
    },
    [
      enterOffline,
      exitOffline,
      handleAfterSent,
      handleOfflineSignal,
      handleOnlineSignal,
      refreshConflicts,
    ],
  );

  useEffect(() => {
    mountedRef.current = true;
    disposedRef.current = false;
    const env = envRef.current;
    const queueP = getQueue();
    const target =
      env.eventTarget === undefined
        ? typeof window === "undefined"
          ? null
          : window
        : env.eventTarget;
    const onDomOffline = (): void => {
      handleOfflineSignal();
    };
    const onDomOnline = (): void => {
      handleOnlineSignal();
    };
    // Возврат во вкладку/из свёрнутого TMA: досылаем отложенную очередь
    // сразу, не дожидаясь таймера экспоненциального повтора. Конфликтные
    // записи по-прежнему ждут явного «Повторить» (sync их не отправляет).
    const visibilityDocument =
      typeof document === "undefined" ? null : document;
    const onVisibilityChange = (): void => {
      if (visibilityDocument?.visibilityState === "hidden") {
        return;
      }
      const sync = syncRef.current;
      if (sync !== null && sync.isOnline) {
        void sync.sync({ force: true });
      }
    };
    target?.addEventListener("offline", onDomOffline);
    target?.addEventListener("online", onDomOnline);
    visibilityDocument?.addEventListener(
      "visibilitychange",
      onVisibilityChange,
    );

    void queueP
      .then((queue) => {
        if (disposedRef.current) {
          return;
        }
        const offlineApi = createOfflineApi(
          client,
          env.uploader === undefined ? {} : { uploader: env.uploader },
        );
        const sender = createOfflineOutboxSender(offlineApi);
        const sync = createOutboxSync({
          queue,
          sender,
          queryClient,
          ...(env.clipboard === undefined
            ? {}
            : { clipboard: env.clipboard }),
          ...(env.eventTarget === undefined
            ? {}
            : { eventTarget: env.eventTarget }),
          ...(env.isOnline === undefined ? {} : { isOnline: env.isOnline }),
          ...(env.now === undefined ? {} : { now: env.now }),
          ...(env.retryBaseDelayMs === undefined
            ? {}
            : { retryBaseDelayMs: env.retryBaseDelayMs }),
          ...(env.retryMaxDelayMs === undefined
            ? {}
            : { retryMaxDelayMs: env.retryMaxDelayMs }),
          onEvent: handleSyncEvent,
        });
        if (disposedRef.current) {
          sync.dispose();
          return;
        }
        syncRef.current = sync;
        void refreshConflicts();
        if (!sync.isOnline) {
          offlineEpisodeRef.current = true;
          if (!offlineUiRef.current) {
            offlineUiRef.current = true;
            setIsOffline(true);
          }
        } else {
          void sync.sync({ force: true });
        }
      })
      .catch(() => undefined);

    return () => {
      mountedRef.current = false;
      disposedRef.current = true;
      target?.removeEventListener("offline", onDomOffline);
      target?.removeEventListener("online", onDomOnline);
      visibilityDocument?.removeEventListener(
        "visibilitychange",
        onVisibilityChange,
      );
      const sync = syncRef.current;
      syncRef.current = null;
      sync?.dispose();
      const pendingQueue = queuePromiseRef.current;
      queuePromiseRef.current = null;
      if (pendingQueue !== null) {
        void pendingQueue
          .then((queue) => {
            queue.close();
          })
          .catch(() => undefined);
      }
    };
  }, [
    client,
    getQueue,
    handleOfflineSignal,
    handleOnlineSignal,
    handleSyncEvent,
    queryClient,
    refreshConflicts,
  ]);

  // Смена владельца: старая синхронизация останавливается, чужие записи
  // очищаются, новые не смешиваются со старыми.
  const previousOwnerRef = useRef<string | null>(ownerScope);
  useEffect(() => {
    if (previousOwnerRef.current === ownerScope) {
      return;
    }
    previousOwnerRef.current = ownerScope;
    void getQueue()
      .then(async (queue) => {
        if (disposedRef.current) {
          return;
        }
        await queue.setOwnerScope(ownerScope);
        if (disposedRef.current) {
          return;
        }
        conflictMessagesRef.current.clear();
        setConflicts([]);
        await refreshConflicts();
        if (disposedRef.current) {
          return;
        }
        const sync = syncRef.current;
        if (sync !== null && onlineRef.current) {
          void sync.sync({ force: true });
        }
      })
      .catch(() => undefined);
  }, [getQueue, ownerScope, refreshConflicts]);

  const enqueueRecord = useCallback(
    async (
      input: Pick<OfflineRunInput<unknown>, "kind" | "payload" | "idempotencyKey" | "blob">,
    ): Promise<OutboxRecord> => {
      const queue = await getQueue();
      const env = envRef.current;
      const delay = resolveRetryDelay(env);
      const nextAttemptAt = onlineRef.current
        ? resolveNow(env) + delay
        : null;
      const record = await queue.add({
        kind: input.kind,
        payload: input.payload,
        ...(input.blob === undefined ? {} : { blob: input.blob }),
        idempotencyKey: input.idempotencyKey,
        ...(nextAttemptAt === null ? {} : { nextAttemptAt }),
      });
      if (onlineRef.current) {
        const sync = syncRef.current;
        if (sync !== null) {
          void sync.sync({ force: false });
        }
      }
      if (!disposedRef.current) {
        setPendingCount((current) => current + 1);
      }
      return record;
    },
    [getQueue],
  );

  const run = useCallback(
    async <T,>(input: OfflineRunInput<T>): Promise<OfflineRunResult<T>> => {
      const offlineNow = !onlineRef.current || networkDownRef.current;
      if (!offlineNow) {
        try {
          const value = await input.run();
          return { status: "done", value };
        } catch (error) {
          if (!isNetworkFailure(error)) {
            return { status: "failed", error };
          }
          networkDownRef.current = true;
          const announced = enterOffline();
          try {
            const record = await enqueueRecord(input);
            return { status: "queued", record, announced };
          } catch (enqueueError) {
            return { status: "failed", error: enqueueError };
          }
        }
      }
      try {
        const record = await enqueueRecord(input);
        return { status: "queued", record };
      } catch (error) {
        return { status: "failed", error };
      }
    },
    [enqueueRecord, enterOffline],
  );

  const reportNetworkError = useCallback((): void => {
    networkDownRef.current = true;
    enterOffline();
    const queueP = queuePromiseRef.current;
    if (queueP === null) {
      return;
    }
    const env = envRef.current;
    const delay = resolveRetryDelay(env);
    void queueP
      .then(async (queue) => {
        try {
          const records = await queue.list();
          const now = resolveNow(env);
          for (const record of records) {
            if (record.status === "pending" && record.nextAttemptAt === null) {
              await queue.update(record.id, { nextAttemptAt: now + delay });
            }
          }
        } catch {
          return;
        }
        if (disposedRef.current) {
          return;
        }
        if (onlineRef.current) {
          void syncRef.current?.sync({ force: false });
        }
      })
      .catch(() => undefined);
  }, [enterOffline]);

  const retryStorage = useCallback(async (): Promise<boolean> => {
    let queue: OutboxQueue;
    try {
      queue = await getQueue();
    } catch {
      return false;
    }
    let ok = false;
    try {
      ok = await queue.retryStorage();
    } catch {
      ok = false;
    }
    if (!ok) {
      if (mountedRef.current) {
        setStorageWarning(OUTBOX_UNAVAILABLE_WARNING);
      }
      onToastRef.current?.({
        tone: "service",
        text: OUTBOX_UNAVAILABLE_WARNING,
        actionLabel: DESK_OFFLINE_STORAGE_RETRY_LABEL,
        onAction: () => {
          void retryStorageRef.current();
        },
      });
    }
    return ok;
  }, [getQueue]);
  retryStorageRef.current = retryStorage;

  const retryConflict = useCallback(
    async (id: string): Promise<OutboxActionOutcome> => {
      const sync = syncRef.current;
      if (sync === null) {
        return {
          ok: false,
          code: "unavailable",
          message: DESK_OFFLINE_CONFLICT_ACTIONS_BUSY_MESSAGE,
        };
      }
      const outcome = await sync.retryConflict(id);
      await refreshConflicts();
      if (outcome.ok && outcome.status === "sent") {
        onToastRef.current?.({ text: DESK_OFFLINE_RETRY_SENT_TOAST });
      }
      return outcome;
    },
    [refreshConflicts],
  );

  const copyConflictText = useCallback(
    async (id: string): Promise<OutboxActionOutcome> => {
      const sync = syncRef.current;
      if (sync === null) {
        return {
          ok: false,
          code: "unavailable",
          message: DESK_OFFLINE_CONFLICT_ACTIONS_BUSY_MESSAGE,
        };
      }
      const outcome = await sync.copyConflictText(id);
      onToastRef.current?.({
        ...(outcome.ok ? {} : { tone: "error" as const }),
        text: outcome.ok ? DESK_OFFLINE_COPY_DONE_TOAST : outcome.message,
      });
      return outcome;
    },
    [],
  );

  const removeConflict = useCallback(
    async (id: string): Promise<boolean> => {
      try {
        const queue = await getQueue();
        const removed = await queue.remove(id);
        await refreshConflicts();
        if (removed) {
          onToastRef.current?.({ text: DESK_OFFLINE_REMOVED_TOAST });
          if (onlineRef.current) {
            void syncRef.current?.sync({ force: true });
          }
        }
        return removed;
      } catch {
        return false;
      }
    },
    [getQueue, refreshConflicts],
  );

  const value = useMemo<DeskOffline>(
    () => ({
      isOffline,
      storageWarning,
      conflicts,
      pendingCount,
      run,
      getQueue,
      reportNetworkError,
      retryStorage,
      retryConflict,
      copyConflictText,
      removeConflict,
      refreshConflicts,
    }),
    [
      isOffline,
      storageWarning,
      conflicts,
      pendingCount,
      run,
      getQueue,
      reportNetworkError,
      retryStorage,
      retryConflict,
      copyConflictText,
      removeConflict,
      refreshConflicts,
    ],
  );

  return (
    <DeskOfflineContext.Provider value={value}>
      {children}
    </DeskOfflineContext.Provider>
  );
}

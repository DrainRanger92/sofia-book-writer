/**
 * Локальная подсказка о незавершённой сессии записи «Стола» (T-020).
 *
 * Номер сессии (`POST /api/dictation/recordings` → `recording.id`) хранится в
 * `sessionStorage`, чтобы при повторном открытии шторки и возврате в TMA
 * можно было восстановить активную сессию через
 * `GET /api/dictation/recordings/:id`. Права на сессию проверяет сервер:
 * локальная запись — только подсказка для навигации; `ownerScope` не даёт
 * перепутать владельцев в одной вкладке. Текст и `initData` не сохраняются.
 */
import { isUuid } from "../lib/uuid";

export const RECORDING_SESSION_STORAGE_KEY = "sofia.desk.recording";

export interface StoredRecordingSession {
  readonly ownerScope: string | null;
  readonly recordingId: string;
}

function sessionStorageSafe(): Storage | null {
  try {
    return globalThis.sessionStorage ?? null;
  } catch {
    return null;
  }
}

function normalizeOwnerScope(value: string | null | undefined): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
}

export function readStoredRecordingSession(
  ownerScope: string | null | undefined,
): string | null {
  const parsed = readStoredRecordingSessionEntry(ownerScope);
  return parsed === null ? null : parsed.recordingId;
}

export function readStoredRecordingSessionEntry(
  ownerScope: string | null | undefined,
): StoredRecordingSession | null {
  const storage = sessionStorageSafe();
  if (storage === null) {
    return null;
  }
  let raw: string | null;
  try {
    raw = storage.getItem(RECORDING_SESSION_STORAGE_KEY);
  } catch {
    return null;
  }
  if (raw === null) {
    return null;
  }
  let value: unknown;
  try {
    value = JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null) {
    return null;
  }
  const entry = value as { ownerScope?: unknown; recordingId?: unknown };
  if (
    typeof entry.recordingId !== "string" ||
    !isUuid(entry.recordingId)
  ) {
    return null;
  }
  const storedScope = normalizeOwnerScope(
    typeof entry.ownerScope === "string" ? entry.ownerScope : null,
  );
  if (storedScope !== normalizeOwnerScope(ownerScope)) {
    return null;
  }
  return { ownerScope: storedScope, recordingId: entry.recordingId };
}

export function writeStoredRecordingSession(
  ownerScope: string | null | undefined,
  recordingId: string,
): void {
  if (!isUuid(recordingId)) {
    return;
  }
  const storage = sessionStorageSafe();
  if (storage === null) {
    return;
  }
  const entry: StoredRecordingSession = {
    ownerScope: normalizeOwnerScope(ownerScope),
    recordingId,
  };
  try {
    storage.setItem(RECORDING_SESSION_STORAGE_KEY, JSON.stringify(entry));
  } catch {
    // Недоступное хранилище не мешает записи; сессия живёт до закрытия шторки.
  }
}

export function clearStoredRecordingSession(): void {
  const storage = sessionStorageSafe();
  if (storage === null) {
    return;
  }
  try {
    storage.removeItem(RECORDING_SESSION_STORAGE_KEY);
  } catch {
    // Очистка вспомогательная и не должна ломать завершение записи.
  }
}

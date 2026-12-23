/**
 * Ручной режим лампы TMA (specs/009-tma-prototype-redesign/plan.md §2, T-007;
 * specs/014-desk-drag-and-session-fixes T-004).
 *
 * Чистый слой без React, сети и импортов API/экранов:
 * - режим хранится на устройстве в `localStorage` под ключом
 *   `sofia.lamp.mode`, чтобы выбор переживал новое открытие TMA, новую
 *   вкладку и новый WebView; значение по умолчанию — дневная тема `daylight`
 *   («Бумага»), вечерняя — `evening` («Свеча»);
 * - любое обращение к `localStorage`/`sessionStorage` обёрнуто в `try/catch`:
 *   при недоступном `localStorage` чтение и запись безопасно переходят на
 *   `sessionStorage`, а при недоступном и нём — на память `LampProvider`;
 * - `applyLampMode` выставляет `data-lamp` на `<html>` и синхронизирует
 *   `meta[name="theme-color"]` с фоном выбранной палитры.
 */

export type LampMode = "evening" | "daylight";

export const DEFAULT_LAMP_MODE: LampMode = "daylight";
export const LAMP_STORAGE_KEY = "sofia.lamp.mode";
export const LAMP_ATTRIBUTE = "data-lamp";

const LAMP_THEME_COLORS: Readonly<Record<LampMode, string>> = {
  evening: "#18130E",
  daylight: "#EBE3D2",
};

export function isLampMode(value: unknown): value is LampMode {
  return value === "evening" || value === "daylight";
}

function getLocalStorage(): Storage | null {
  try {
    return typeof globalThis.localStorage === "undefined"
      ? null
      : globalThis.localStorage;
  } catch {
    return null;
  }
}

function getSessionStorage(): Storage | null {
  try {
    return typeof globalThis.sessionStorage === "undefined"
      ? null
      : globalThis.sessionStorage;
  } catch {
    return null;
  }
}

/**
 * Читает одно хранилище: валидный режим, `null` при отсутствии/невалидном
 * значении, `undefined` при недоступном хранилище или ошибке чтения.
 */
function readFromStorage(storage: Storage | null): LampMode | null | undefined {
  if (!storage) {
    return undefined;
  }
  try {
    const value = storage.getItem(LAMP_STORAGE_KEY);
    return isLampMode(value) ? value : null;
  } catch {
    return undefined;
  }
}

function writeToStorage(storage: Storage | null, mode: LampMode): boolean {
  if (!storage) {
    return false;
  }
  try {
    storage.setItem(LAMP_STORAGE_KEY, mode);
    return true;
  } catch {
    return false;
  }
}

/**
 * Читает сохранённый режим. Если `localStorage` доступен, его отсутствующее
 * или невалидное значение даёт `null` (без обращения к `sessionStorage`).
 * Fallback на `sessionStorage` используется только при недоступном или
 * бросившем исключение `localStorage`.
 */
export function readStoredLampMode(): LampMode | null {
  const local = readFromStorage(getLocalStorage());
  if (local !== undefined) {
    return local;
  }
  return readFromStorage(getSessionStorage()) ?? null;
}

/**
 * Записывает режим в `localStorage`, при недоступном хранилище — в
 * `sessionStorage`. Возвращает `true` только при успешной записи; любая
 * ошибка хранилища или невалидный режим — `false` (режим остаётся в памяти
 * провайдера).
 */
export function writeStoredLampMode(mode: LampMode): boolean {
  if (!isLampMode(mode)) {
    return false;
  }
  if (writeToStorage(getLocalStorage(), mode)) {
    return true;
  }
  return writeToStorage(getSessionStorage(), mode);
}

/** Валидное сохранённое значение, иначе дневной режим по умолчанию `daylight`. */
export function resolveLampMode(): LampMode {
  return readStoredLampMode() ?? DEFAULT_LAMP_MODE;
}

/**
 * Применяет режим к документу: атрибут `data-lamp` на `<html>` и
 * `meta[name="theme-color"]` цветом фона палитры.
 */
export function applyLampMode(mode: LampMode, doc?: Document): void {
  if (!isLampMode(mode)) {
    return;
  }
  const target = doc ?? (typeof document === "undefined" ? undefined : document);
  if (!target) {
    return;
  }
  const root = target.documentElement;
  if (root) {
    root.setAttribute(LAMP_ATTRIBUTE, mode);
  }
  const color = LAMP_THEME_COLORS[mode];
  const existing = target.querySelector('meta[name="theme-color"]');
  if (existing) {
    existing.setAttribute("content", color);
    return;
  }
  if (typeof target.createElement !== "function") {
    return;
  }
  const meta = target.createElement("meta");
  meta.setAttribute("name", "theme-color");
  meta.setAttribute("content", color);
  target.head?.appendChild(meta);
}

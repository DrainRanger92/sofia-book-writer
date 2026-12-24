/**
 * Параметр запуска TMA (`startapp`) для inline-кнопок `web_app` (015/T-001).
 *
 * Значения ограничены белым списком: кнопка может открыть только форму
 * «Новая книга» или раскрытый список книг и глав, но не произвольный адрес
 * или редирект. Базовый URL — только настроенный `TMA_PUBLIC_URL`.
 */

export const START_APP_VALUES = ["newbook", "mybooks"] as const;

export type StartApp = (typeof START_APP_VALUES)[number];

const START_APPS: ReadonlySet<string> = new Set(START_APP_VALUES);

/** Проверка значения параметра запуска по белому списку. */
export function isStartApp(value: string): value is StartApp {
  return START_APPS.has(value);
}

/**
 * Имя query-параметра с учётом percent-кодирования и `+` в ключе.
 * Нужно, чтобы заменить существующий `startapp`, не трогая остальные
 * параметры и их исходное кодирование.
 */
function queryKeyOf(segment: string): string {
  const rawKey = segment.split("=", 1)[0] ?? "";
  try {
    return decodeURIComponent(rawKey.replace(/\+/gu, " "));
  } catch {
    return rawKey;
  }
}

/**
 * Добавляет `startapp=<значение>` к настроенному `TMA_PUBLIC_URL`, сохраняя
 * путь, уже имеющиеся query-параметры (включая их исходное кодирование) и
 * хеш. Существующий `startapp` заменяется на месте, дубли удаляются, лишние
 * `?`/`&` не появляются. Недопустимое значение или URL — ошибка: кнопка не
 * должна вести на произвольный адрес.
 */
export function buildStartAppUrl(baseUrl: string, startApp: StartApp): string {
  if (!isStartApp(startApp)) {
    throw new RangeError("Недопустимый параметр запуска мини-приложения");
  }
  let parsed: URL;
  try {
    parsed = new URL(baseUrl);
  } catch {
    throw new TypeError("TMA_PUBLIC_URL должен быть http(s)-адресом");
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new TypeError("TMA_PUBLIC_URL должен быть http(s)-адресом");
  }

  const trimmed = baseUrl.trim();
  const hashIndex = trimmed.indexOf("#");
  const beforeHash = hashIndex === -1 ? trimmed : trimmed.slice(0, hashIndex);
  const hash = hashIndex === -1 ? "" : trimmed.slice(hashIndex);
  const queryIndex = beforeHash.indexOf("?");
  const rawQuery = queryIndex === -1 ? "" : beforeHash.slice(queryIndex + 1);

  const segments =
    rawQuery === ""
      ? []
      : rawQuery.split("&").filter((segment) => segment !== "");
  const nextSegments: string[] = [];
  let replaced = false;
  for (const segment of segments) {
    if (queryKeyOf(segment) === "startapp") {
      if (!replaced) {
        nextSegments.push(`startapp=${startApp}`);
        replaced = true;
      }
      continue;
    }
    nextSegments.push(segment);
  }
  if (!replaced) {
    nextSegments.push(`startapp=${startApp}`);
  }

  return `${parsed.origin}${parsed.pathname}?${nextSegments.join("&")}${hash}`;
}

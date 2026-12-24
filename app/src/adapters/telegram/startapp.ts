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
 * Добавляет `startapp=<значение>` к настроенному `TMA_PUBLIC_URL`, сохраняя
 * путь, уже имеющиеся query-параметры и хеш. Существующий `startapp`
 * заменяется, лишние `?`/`&` не появляются. Недопустимое значение или URL —
 * ошибка: кнопка не должна вести на произвольный адрес.
 */
export function buildStartAppUrl(baseUrl: string, startApp: StartApp): string {
  if (!isStartApp(startApp)) {
    throw new RangeError("Недопустимый параметр запуска мини-приложения");
  }
  const url = new URL(baseUrl);
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new TypeError("TMA_PUBLIC_URL должен быть http(s)-адресом");
  }
  url.searchParams.set("startapp", startApp);
  return url.toString();
}

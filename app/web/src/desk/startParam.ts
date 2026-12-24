/**
 * Стартовый параметр TMA (specs/015-bot-legacy-commands/plan.md §2.3,
 * T-003).
 *
 * Чистый модуль без React и истории: читает query-параметры `startapp` и/или
 * `tgWebAppStartParam`, распознаёт только значения белого списка и умеет
 * собрать URL без стартового параметра, сохраняя путь, остальные query и хеш.
 * Никаких запросов, редиректов и сущностей параметр не создаёт.
 */

/** Действия, которые разрешено запускать стартовым параметром. */
export type DeskStartAction = "newbook" | "mybooks";

/** Действия белого списка: «новая книга» и «мои книги». */
export const DESK_START_ACTIONS: readonly DeskStartAction[] = [
  "newbook",
  "mybooks",
] as const;

/**
 * Ключи URL, которыми Telegram/бот передают стартовый параметр. Порядок
 * задаёт приоритет, если заданы оба.
 */
export const DESK_START_PARAM_KEYS = [
  "startapp",
  "tgWebAppStartParam",
] as const;

function isDeskStartAction(value: string | null): value is DeskStartAction {
  return value === "newbook" || value === "mybooks";
}

/**
 * Разбирает стартовый параметр из query-строки. Возвращает действие только
 * для значений белого списка `newbook`/`mybooks`; отсутствующий, пустой или
 * неизвестный параметр даёт `null` без побочных эффектов.
 */
export function parseStartParam(search: string): DeskStartAction | null {
  const params = new URLSearchParams(search);
  for (const key of DESK_START_PARAM_KEYS) {
    const value = params.get(key);
    if (isDeskStartAction(value)) {
      return value;
    }
  }
  return null;
}

function queryKeyOf(segment: string): string {
  const rawKey = segment.split("=", 1)[0] ?? "";
  try {
    return decodeURIComponent(rawKey.replace(/\+/gu, " "));
  } catch {
    return rawKey;
  }
}

/**
 * Убирает стартовые параметры из URL, сохраняя путь, остальные query-параметры
 * (включая их исходное кодирование) и хеш. Пустая query-строка не оставляет
 * лишний `?`.
 */
export function clearStartParamUrl(
  pathname: string,
  search: string,
  hash = "",
): string {
  const rawQuery = search.startsWith("?") ? search.slice(1) : search;
  const remaining =
    rawQuery === ""
      ? []
      : rawQuery
          .split("&")
          .filter((segment) => {
            if (segment === "") {
              return false;
            }
            const key = queryKeyOf(segment);
            return !(DESK_START_PARAM_KEYS as readonly string[]).includes(key);
          });
  return `${pathname}${remaining.length === 0 ? "" : `?${remaining.join("&")}`}${hash}`;
}

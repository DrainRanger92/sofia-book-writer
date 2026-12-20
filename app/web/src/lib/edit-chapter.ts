/**
 * Связь правки с главой в пределах вкладки (T-015).
 *
 * `POST /api/edits/text|audio` возвращает `editId`, но не id главы, а
 * `GET /api/edits/:editId`, `reject` и `undo` — тоже без него (текст рукописи и
 * лишние id наружу не отдаются, ADR-023/ADR-024). Поэтому экран правки
 * запоминает `chapterId` рядом с `editId` в `sessionStorage`: после перезагрузки
 * `/edits/:editId` кнопки «Применить» и «Отменить» возвращают в ту же главу, а
 * не в список книг либо «назад» из WebView.
 *
 * `sessionStorage` — только подсказка для навигации: права и данные проверяет
 * сервер, а `apply` возвращает главу сам. Поэтому недоступное хранилище
 * (приватный режим, отключённые cookies) не ошибка — экран просто вернётся к
 * книге по `chapterId` из ответа `apply` или на `/books`.
 */
import { isUuid } from "./uuid";

const KEY_PREFIX = "sofia.edit.chapter.";

/**
 * Сколько подсказок держим в `sessionStorage`. Правка, которую так и не
 * решили, не удаляется сама, поэтому без предела хранилище росло бы за время
 * вкладки; старые подсказки не нужны — они лишь ведут на уже чужой экран.
 */
const MAX_HINTS = 20;

/**
 * Метка «в главе применена правка, доступна отмена» (T-015, 010/T-005).
 * Живёт в `sessionStorage` по `chapterId`: отмена на сервере работает с
 * активной главой, но пункт «Отменить последнюю правку» в шторке действий
 * показывается только когда в этой вкладке правку действительно применили.
 * Если хранилище недоступно, экран получает тот же признак из состояния
 * перехода (`editApplied`) и не теряет отмену до ухода с экрана.
 */
const APPLIED_KEY_PREFIX = "sofia.edit.applied.";
const MAX_APPLIED = 20;

function storage(): Storage | null {
  try {
    // В jsdom и обычном WebView `sessionStorage` есть; в среде без него —
    // `undefined`, и экран работает без подсказки.
    return globalThis.sessionStorage ?? null;
  } catch {
    return null;
  }
}

/** Удаляет самые старые подсказки, оставляя место для новой. */
function pruneHints(store: Storage, keepKey: string): void {
  prunePrefix(store, KEY_PREFIX, keepKey, MAX_HINTS);
}

/** Удаляет самые старые записи с префиксом, оставляя `max - 1` чужих. */
function prunePrefix(
  store: Storage,
  prefix: string,
  keepKey: string,
  max: number,
): void {
  const keys: string[] = [];
  for (let index = 0; index < store.length; index += 1) {
    const key = store.key(index);
    if (key?.startsWith(prefix) === true && key !== keepKey) {
      keys.push(key);
    }
  }
  // Новая запись тоже занимает место, поэтому оставляем max - 1 чужих.
  for (const key of keys.slice(0, Math.max(0, keys.length - (max - 1)))) {
    store.removeItem(key);
  }
}

/** Запоминает главу правки, чтобы решение вернуло автора в неё. */
export function rememberEditChapter(editId: string, chapterId: string): void {
  if (!isUuid(editId) || !isUuid(chapterId)) {
    return;
  }
  const key = `${KEY_PREFIX}${editId}`;
  try {
    const store = storage();
    if (!store) {
      return;
    }
    // Повторная запись делает подсказку самой новой, а не оставляет её в
    // начале очереди на удаление.
    store.removeItem(key);
    pruneHints(store, key);
    store.setItem(key, chapterId);
  } catch {
    // Хранилище может быть переполнено или запрещено: это не мешает правке.
  }
}

/** Глава правки из этой вкладки; `null` — правку открыли по прямой ссылке. */
export function readEditChapter(editId: string): string | null {
  if (!isUuid(editId)) {
    return null;
  }
  try {
    const value = storage()?.getItem(`${KEY_PREFIX}${editId}`);
    return typeof value === "string" && isUuid(value) ? value : null;
  } catch {
    return null;
  }
}

/** Решение принято: адрес правки больше не нужен. */
export function forgetEditChapter(editId: string): void {
  if (!isUuid(editId)) {
    return;
  }
  try {
    storage()?.removeItem(`${KEY_PREFIX}${editId}`);
  } catch {
    // Удаление подсказки не влияет на результат правки.
  }
}

/** Правка применена к главе: отмена последней правки теперь доступна. */
export function rememberAppliedEdit(chapterId: string): void {
  if (!isUuid(chapterId)) {
    return;
  }
  const key = `${APPLIED_KEY_PREFIX}${chapterId}`;
  try {
    const store = storage();
    if (!store) {
      return;
    }
    store.removeItem(key);
    prunePrefix(store, APPLIED_KEY_PREFIX, key, MAX_APPLIED);
    store.setItem(key, "1");
  } catch {
    // Хранилище может быть запрещено: экран возьмёт признак из перехода.
  }
}

/** В этой вкладке к главе применяли правку и отмена ещё не снята. */
export function readAppliedEdit(chapterId: string): boolean {
  if (!isUuid(chapterId)) {
    return false;
  }
  try {
    return storage()?.getItem(`${APPLIED_KEY_PREFIX}${chapterId}`) === "1";
  } catch {
    return false;
  }
}

/** Отмена выполнена или стала невозможна: метка больше не нужна. */
export function forgetAppliedEdit(chapterId: string): void {
  if (!isUuid(chapterId)) {
    return;
  }
  try {
    storage()?.removeItem(`${APPLIED_KEY_PREFIX}${chapterId}`);
  } catch {
    // Удаление метки не влияет на текст главы и кэши.
  }
}

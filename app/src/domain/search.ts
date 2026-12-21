import { createHash } from "node:crypto";

/**
 * Прямой и семантический поиск по листам, главам и книгам
 * (specs/011-sofia-desk, T-010, T-011).
 *
 * Модуль чистый: здесь только константы лимитов/порога/порядка, типы
 * результата, нормализация текста для эмбеддинга, хэш содержимого, косинусная
 * близость и построение сниппета. SQL и HTTP живут в
 * репозиториях/сервисе/обработчике, поэтому правила проверяются без базы.
 *
 * Семантический слой добавляет совпадения с `semantic: true`; прямой поиск
 * всегда отдаёт `semantic: false`. Владелец в результат не входит.
 */

/** Максимальная длина поискового запроса в code points. */
export const SEARCH_QUERY_MAX_LENGTH = 200;

/** Сколько результатов отдаётся в каждой группе (`sheets`/`chapters`/`books`). */
export const SEARCH_GROUP_LIMIT = 20;

/** Предел сниппета в code points (включая многоточия). */
export const SEARCH_SNIPPET_MAX_LENGTH = 200;

/** Сколько строк текста максимум попадает в сниппет. */
export const SEARCH_SNIPPET_MAX_LINES = 2;

/** Тип сущности, которую индексирует семантический слой. */
export const SEMANTIC_ENTITY_TYPES = ["sheet", "chapter", "book"] as const;
export type SemanticEntityType = (typeof SEMANTIC_ENTITY_TYPES)[number];

/** Минимальная косинусная близость, чтобы считать совпадение семантическим. */
export const SEMANTIC_SIMILARITY_THRESHOLD = 0.7;

/** Сколько семантических совпадений максимум добавляется в каждую группу. */
export const SEMANTIC_SEARCH_TOP_N = 5;

/** Бюджет запроса эмбеддинга для гибридного поиска, если не задан конфигом. */
export const SEMANTIC_SEARCH_TIMEOUT_MS = 10_000;

/**
 * Порядок выдачи в группе: новые первыми, `id` — детерминированный
 * tie-breaker. Репозитории применяют `created_at desc, id desc`, поэтому
 * повторный запрос возвращает тот же порядок.
 */
export const SEARCH_ORDER_BY = "created_at" as const;
export const SEARCH_ORDER_DIRECTION = "desc" as const;

export type SearchEntityKind = "sheet" | "chapter" | "book";

/** Мета листа: дата/время и целевые книга/глава (только доступные владельцу). */
export interface SearchSheetMeta {
  createdAt: string;
  updatedAt: string;
  bookId: string | null;
  bookTitle: string | null;
  chapterId: string | null;
  chapterTitle: string | null;
}

/** Мета главы: книга, к которой она относится, и время последнего изменения. */
export interface SearchChapterMeta {
  bookId: string;
  bookTitle: string;
  updatedAt: string;
}

/** Мета книги: число глав и суммарный объём в словах. */
export interface SearchBookMeta {
  chaptersCount: number;
  wordsCount: number;
}

export interface SearchSheetItem {
  kind: "sheet";
  id: string;
  /** Название листа; `null` — название не задано (фолбэк — только в UI). */
  title: string | null;
  snippet: string;
  semantic: boolean;
  meta: SearchSheetMeta;
}

export interface SearchChapterItem {
  kind: "chapter";
  id: string;
  title: string;
  snippet: string;
  semantic: boolean;
  meta: SearchChapterMeta;
}

export interface SearchBookItem {
  kind: "book";
  id: string;
  title: string;
  snippet: string;
  semantic: boolean;
  meta: SearchBookMeta;
}

export type SearchItem = SearchSheetItem | SearchChapterItem | SearchBookItem;

export interface SearchGroups {
  sheets: SearchSheetItem[];
  chapters: SearchChapterItem[];
  books: SearchBookItem[];
}

export interface SearchResult {
  query: string;
  groups: SearchGroups;
}

/**
 * Нормализует часть текста для эмбеддинга: переводы строк к `\n`, повторные
 * пробелы/табы к одному, пустые строки убираются. Функция идемпотентна, поэтому
 * один и тот же текст всегда даёт один `content_hash`.
 */
export function normalizeSemanticText(
  parts: readonly (string | null | undefined)[],
): string {
  return parts
    .filter((part): part is string => typeof part === "string" && part.trim() !== "")
    .map((part) =>
      part
        .replace(/\r\n?/gu, "\n")
        .split("\n")
        .map((line) => line.replace(/[ \t\f\v]+/gu, " ").trim())
        .filter((line) => line !== "")
        .join("\n"),
    )
    .filter((part) => part !== "")
    .join("\n\n");
}

/** Текст листа для эмбеддинга: название и готовый вариант (иначе сырой). */
export function buildSheetSemanticText(input: {
  title: string | null;
  rawText: string;
  formattedText: string | null;
}): string {
  const body =
    input.formattedText !== null && input.formattedText.trim() !== ""
      ? input.formattedText
      : input.rawText;
  return normalizeSemanticText([input.title, body]);
}

/** Текст главы для эмбеддинга: название и канонический текст. */
export function buildChapterSemanticText(input: {
  title: string;
  text: string;
}): string {
  return normalizeSemanticText([input.title, input.text]);
}

/** Текст книги для эмбеддинга: только название. */
export function buildBookSemanticText(input: { title: string }): string {
  return normalizeSemanticText([input.title]);
}

/** SHA-256 нормализованного содержимого: сверка актуальности эмбеддинга. */
export function semanticContentHash(text: string): string {
  return createHash("sha256")
    .update(normalizeSemanticText([text]), "utf8")
    .digest("hex");
}

/**
 * Косинусная близость двух векторов одинаковой длины; `null` — размерность не
 * совпала или вектор пустой/нулевой/с нечисловыми элементами (совпадением не
 * считается).
 */
export function cosineSimilarity(
  left: readonly number[],
  right: readonly number[],
): number | null {
  if (left.length === 0 || left.length !== right.length) {
    return null;
  }
  let dot = 0;
  let leftNorm = 0;
  let rightNorm = 0;
  for (let index = 0; index < left.length; index += 1) {
    const a = left[index];
    const b = right[index];
    if (
      a === undefined ||
      b === undefined ||
      !Number.isFinite(a) ||
      !Number.isFinite(b)
    ) {
      return null;
    }
    dot += a * b;
    leftNorm += a * a;
    rightNorm += b * b;
  }
  if (leftNorm === 0 || rightNorm === 0) {
    return null;
  }
  const similarity = dot / (Math.sqrt(leftNorm) * Math.sqrt(rightNorm));
  return Number.isFinite(similarity) ? similarity : null;
}

/** Нормализует запрос: `undefined` и пробелы по краям дают пустую строку. */
export function normalizeSearchQuery(query: string | undefined): string {
  return query?.trim() ?? "";
}

/** Есть ли запрос в тексте без учёта регистра (та же семантика, что у SQL `like`). */
export function containsSearchQuery(text: string, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (needle === "") {
    return false;
  }
  return text.toLowerCase().includes(needle);
}

/**
 * Обрезает сниппет до `SEARCH_SNIPPET_MAX_LENGTH` code points и
 * `SEARCH_SNIPPET_MAX_LINES` строк. Если запрос найден, окно строится вокруг
 * совпадения, чтобы фрагмент оставался полезным; многоточия входят в предел.
 */
export function buildSearchSnippet(source: string, query: string): string {
  const lines = source
    .replace(/\r\n?/gu, "\n")
    .split("\n")
    .map((line) => line.replace(/[ \t\f\v]+/gu, " ").trim())
    .filter((line) => line !== "");
  if (lines.length === 0) {
    return "";
  }

  const needle = query.trim().toLowerCase();
  let startLine = 0;
  if (needle !== "") {
    const matchedLine = lines.findIndex((line) =>
      line.toLowerCase().includes(needle),
    );
    if (matchedLine >= 0) {
      startLine = matchedLine;
    }
  }

  const combined = lines
    .slice(startLine, startLine + SEARCH_SNIPPET_MAX_LINES)
    .join("\n");
  const characters = [...combined];
  if (characters.length <= SEARCH_SNIPPET_MAX_LENGTH) {
    return combined;
  }

  let matchIndex = -1;
  if (needle !== "") {
    const flat = characters.join("");
    const unitIndex = flat.toLowerCase().indexOf(needle);
    if (unitIndex >= 0) {
      matchIndex = [...flat.slice(0, unitIndex)].length;
    }
  }

  const maxStart = Math.max(
    0,
    characters.length - SEARCH_SNIPPET_MAX_LENGTH,
  );
  let start = 0;
  if (matchIndex > SEARCH_SNIPPET_MAX_LENGTH - 20) {
    start = Math.min(matchIndex - 20, maxStart);
  }
  const end = Math.min(characters.length, start + SEARCH_SNIPPET_MAX_LENGTH);
  const prefix = start > 0 ? "…" : "";
  const suffix = end < characters.length ? "…" : "";
  let content = characters.slice(start, end);
  const reserved =
    [...prefix].length + [...suffix].length;
  if (content.length + reserved > SEARCH_SNIPPET_MAX_LENGTH) {
    content = content.slice(
      0,
      SEARCH_SNIPPET_MAX_LENGTH - reserved,
    );
  }
  return `${prefix}${content.join("")}${suffix}`.trim();
}

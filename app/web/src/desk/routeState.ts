/**
 * Разбор URL «Стола» в состояние экрана (specs/011-sofia-desk/plan.md §2.4,
 * T-033).
 *
 * Чистый модуль без React: по `pathname`/`search` определяет, какой оверлей
 * или базовая зона «Стола» открыты, не делая запросов и не доверяя id без
 * проверки UUID. Невалидный id/неизвестный путь дают базовый «Стол» — guard
 * маршрутов всё равно отсекает невалидные id до рендера.
 */
import { isUuid } from "../lib/uuid";

type DeskUuidPath =
  | {
      readonly kind: "chapter";
      readonly id: string;
      readonly tail: "text" | "edit" | null;
    }
  | { readonly kind: "editPreview"; readonly id: string }
  | {
      readonly kind: "sheet";
      readonly id: string;
      readonly tail: "edit" | null;
    };

/** Путь без хвостовых `/`: React Router матчит их и не различает регистр. */
function normalizeDeskPathname(pathname: string): string {
  const stripped = pathname.replace(/\/+$/u, "");
  return stripped === "" ? "/" : stripped;
}

/**
 * Общий разбор путей с id «Стола» для guard-а и `parseDeskRoute`:
 * статические сегменты матчатся регистронезависимо и с хвостовым `/`, как в
 * React Router, а id сохраняет исходный регистр для запросов.
 */
function matchDeskUuidPath(pathname: string): DeskUuidPath | null {
  const path = normalizeDeskPathname(pathname);
  const chapter = /^\/chapters\/([^/]+)(?:\/(text|edit))?$/iu.exec(path);
  if (chapter !== null) {
    const tail = chapter[2]?.toLowerCase();
    return {
      kind: "chapter",
      id: chapter[1] ?? "",
      tail: tail === "text" || tail === "edit" ? tail : null,
    };
  }
  const edit = /^\/edits\/([^/]+)$/iu.exec(path);
  if (edit !== null) {
    return { kind: "editPreview", id: edit[1] ?? "" };
  }
  const sheet = /^\/sheets\/([^/]+)(?:\/(edit))?$/iu.exec(path);
  if (sheet !== null) {
    return {
      kind: "sheet",
      id: sheet[1] ?? "",
      tail: sheet[2]?.toLowerCase() === "edit" ? "edit" : null,
    };
  }
  return null;
}

/**
 * Невалидный UUID в пути состояния «Стола» (`/chapters/:id[/text|/edit]`,
 * `/edits/:id`, `/sheets/:id[/edit]`). Проверяется до рендера экрана и
 * запросов: такой путь ведёт на `/`.
 */
export function hasInvalidDeskUuidPath(pathname: string): boolean {
  const route = matchDeskUuidPath(pathname);
  return route !== null && !isUuid(route.id);
}

/** 0-основанный индекс абзаца из `?paragraph=N`; всё прочее — без области. */
export function parseParagraphIndex(search: string): number | undefined {
  const raw = new URLSearchParams(search).get("paragraph");
  if (raw === null || !/^\d+$/u.test(raw)) {
    return undefined;
  }
  const value = Number(raw);
  return Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

/** Запрос поиска из `?q=…`; отсутствие параметра — пустая строка. */
export function parseSearchQuery(search: string): string {
  return new URLSearchParams(search).get("q") ?? "";
}

export interface ExportQuerySelection {
  readonly bookId: string | null;
  readonly chapterId: string | null;
  readonly sheetId: string | null;
  readonly hasAny: boolean;
}

/** Валидные UUID из query экспорта; невалидные id отбрасываются до запросов. */
export function parseExportQuerySelection(search: string): ExportQuerySelection {
  const params = new URLSearchParams(search);
  const id = (name: string): string | null => {
    const value = params.get(name) ?? undefined;
    return isUuid(value) ? value : null;
  };
  const bookId = id("bookId");
  const chapterId = id("chapterId");
  const sheetId = id("sheetId");
  return {
    bookId,
    chapterId,
    sheetId,
    hasAny: bookId !== null || chapterId !== null || sheetId !== null,
  };
}

export type DeskRouteState =
  | { readonly kind: "home" }
  | { readonly kind: "toc" }
  | { readonly kind: "drafts" }
  | { readonly kind: "dictation" }
  | { readonly kind: "chapter"; readonly chapterId: string }
  | {
      readonly kind: "chapterText";
      readonly chapterId: string;
      readonly paragraphIndex: number | undefined;
    }
  | {
      readonly kind: "chapterEdit";
      readonly chapterId: string;
      readonly paragraphIndex: number | undefined;
    }
  | { readonly kind: "editPreview"; readonly editId: string }
  | { readonly kind: "sheet"; readonly textId: string }
  | { readonly kind: "sheetEdit"; readonly textId: string }
  | { readonly kind: "export" }
  | { readonly kind: "search" };

/**
 * Состояние «Стола» по пути. Прежний `/desk` в приложении редиректит на `/`
 * (`routes.tsx`), а здесь любой неизвестный путь даёт базовый «Стол».
 */
export function parseDeskRoute(
  pathname: string,
  search: string,
): DeskRouteState {
  const path = normalizeDeskPathname(pathname);
  const normalizedPath = path.toLowerCase();
  if (normalizedPath === "/") {
    return { kind: "home" };
  }
  if (normalizedPath === "/toc") {
    return { kind: "toc" };
  }
  if (normalizedPath === "/drafts") {
    return { kind: "drafts" };
  }
  if (normalizedPath === "/dictation") {
    return { kind: "dictation" };
  }
  if (normalizedPath === "/export") {
    return { kind: "export" };
  }
  if (normalizedPath === "/search") {
    return { kind: "search" };
  }

  const route = matchDeskUuidPath(path);
  if (route === null) {
    return { kind: "home" };
  }
  if (!isUuid(route.id)) {
    return { kind: "home" };
  }
  if (route.kind === "chapter") {
    if (route.tail === "text") {
      return {
        kind: "chapterText",
        chapterId: route.id,
        paragraphIndex: parseParagraphIndex(search),
      };
    }
    if (route.tail === "edit") {
      return {
        kind: "chapterEdit",
        chapterId: route.id,
        paragraphIndex: parseParagraphIndex(search),
      };
    }
    return { kind: "chapter", chapterId: route.id };
  }
  if (route.kind === "editPreview") {
    return { kind: "editPreview", editId: route.id };
  }
  return route.tail === "edit"
    ? { kind: "sheetEdit", textId: route.id }
    : { kind: "sheet", textId: route.id };
}

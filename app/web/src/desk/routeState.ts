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
  if (pathname === "/" || pathname === "") {
    return { kind: "home" };
  }
  if (pathname === "/toc") {
    return { kind: "toc" };
  }
  if (pathname === "/drafts") {
    return { kind: "drafts" };
  }
  if (pathname === "/dictation") {
    return { kind: "dictation" };
  }
  if (pathname === "/export") {
    return { kind: "export" };
  }
  if (pathname === "/search") {
    return { kind: "search" };
  }

  const chapterMatch = /^\/chapters\/([^/]+)(?:\/(text|edit))?$/u.exec(pathname);
  if (chapterMatch !== null) {
    const chapterId = chapterMatch[1] ?? "";
    const tail = chapterMatch[2];
    if (!isUuid(chapterId)) {
      return { kind: "home" };
    }
    if (tail === "text") {
      return {
        kind: "chapterText",
        chapterId,
        paragraphIndex: parseParagraphIndex(search),
      };
    }
    if (tail === "edit") {
      return {
        kind: "chapterEdit",
        chapterId,
        paragraphIndex: parseParagraphIndex(search),
      };
    }
    return { kind: "chapter", chapterId };
  }

  const editPreviewMatch = /^\/edits\/([^/]+)$/u.exec(pathname);
  if (editPreviewMatch !== null) {
    const editId = editPreviewMatch[1] ?? "";
    if (isUuid(editId)) {
      return { kind: "editPreview", editId };
    }
    return { kind: "home" };
  }

  const sheetMatch = /^\/sheets\/([^/]+)(?:\/(edit))?$/u.exec(pathname);
  if (sheetMatch !== null) {
    const textId = sheetMatch[1] ?? "";
    if (!isUuid(textId)) {
      return { kind: "home" };
    }
    return sheetMatch[2] === "edit"
      ? { kind: "sheetEdit", textId }
      : { kind: "sheet", textId };
  }

  return { kind: "home" };
}

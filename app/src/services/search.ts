/**
 * Гибридный поиск «Стола» по активным листам, главам и книгам владельца
 * (specs/011-sofia-desk, T-010, T-011).
 *
 * Прямой регистронезависимый поиск выполняется всегда: он не меняет статусы и
 * не вызывает LLM/ASR. Семантический слой опционален: если провайдер настроен и
 * доступен, запрос эмбеддится, по косинусной близости эмбеддингов владельца
 * добавляются совпадения с `semantic: true` (порог/top-N — в `domain/search.ts`).
 * Прямые совпадения имеют приоритет и не дублируются; семантические позиции
 * добавляются только в свободные места группы. Любая ошибка/таймаут/отключённый
 * провайдер деградирует до прямого поиска без тега и без ошибки пользователю.
 *
 * Владелец — первый аргумент каждого запроса к репозиториям, поэтому чужие
 * книги, главы, листы и их мета не попадают в результат. В логи попадают только
 * статус деградации и код причины — без текста запроса, названий, рукописи,
 * URL и ключей.
 */
import type { DictationText } from "../domain/dictation-texts.js";
import type { Book, Chapter } from "../domain/types.js";
import {
  SEARCH_GROUP_LIMIT,
  SEMANTIC_SEARCH_TOP_N,
  buildSearchSnippet,
  containsSearchQuery,
  normalizeSearchQuery,
  type SearchBookItem,
  type SearchChapterItem,
  type SearchResult,
  type SearchSheetItem,
} from "../domain/search.js";
import { countTotalWords, countWords } from "../domain/word-count.js";
import type { Logger } from "../logging.js";
import type {
  BookRepository,
  ChapterRepository,
  DictationTextRepository,
} from "../ports/repositories.js";
import {
  findSemanticMatches,
  semanticFailureReason,
  type SemanticSearchDeps,
  type SemanticSearchMatch,
} from "./semantic-search.js";

export interface SearchServiceDeps {
  books: BookRepository;
  chapters: ChapterRepository;
  texts: DictationTextRepository;
  /** Семантический слой; без него поиск всегда прямой. */
  semantic?: SemanticSearchDeps | undefined;
  /** Лог деградации семантического слоя; без текста запроса. */
  logger?: Logger | undefined;
}

export interface SearchService {
  /**
   * Ищет по активным листам (`title`, `raw_text`, `formatted_text`), главам
   * (`title`, `text`) и книгам (`title`) владельца без учёта регистра и, при
   * доступном семантическом слое, добавляет совпадения «по смыслу».
   * Пустой/пробельный запрос возвращает пустые группы без обращения к БД.
   * В каждой группе не больше `SEARCH_GROUP_LIMIT` результатов в порядке
   * `SEARCH_ORDER_BY`/`SEARCH_ORDER_DIRECTION` (прямые первыми).
   */
  search(ownerId: string, rawQuery: string | undefined): Promise<SearchResult>;
}

function firstSnippetText(
  texts: readonly (string | null | undefined)[],
  query: string,
): string {
  const nonEmpty = texts.filter(
    (text): text is string => typeof text === "string" && text.trim() !== "",
  );
  return (
    nonEmpty.find((text) => containsSearchQuery(text, query)) ??
    nonEmpty[0] ??
    ""
  );
}

function isActiveSheet(sheet: DictationText): boolean {
  return sheet.deletedAt === null && sheet.confirmedAt === null;
}

export function createSearchService(deps: SearchServiceDeps): SearchService {
  const { books, chapters, texts, semantic, logger } = deps;

  return {
    async search(ownerId, rawQuery) {
      const query = normalizeSearchQuery(rawQuery);
      if (query === "") {
        return {
          query,
          groups: { sheets: [], chapters: [], books: [] },
        };
      }

      const bookCache = new Map<string, Promise<Book | null>>();
      const chapterCache = new Map<string, Promise<Chapter | null>>();
      const loadBook = (bookId: string): Promise<Book | null> => {
        let pending = bookCache.get(bookId);
        if (pending === undefined) {
          pending = books.findById(ownerId, bookId);
          bookCache.set(bookId, pending);
        }
        return pending;
      };
      const loadChapter = (chapterId: string): Promise<Chapter | null> => {
        let pending = chapterCache.get(chapterId);
        if (pending === undefined) {
          pending = chapters.findById(ownerId, chapterId);
          chapterCache.set(chapterId, pending);
        }
        return pending;
      };

      async function buildSheetItem(
        text: DictationText,
        semanticFlag: boolean,
      ): Promise<SearchSheetItem> {
        let chapter: Chapter | null = null;
        if (text.targetChapterId !== null) {
          chapter = await loadChapter(text.targetChapterId);
        }
        const bookId = chapter?.bookId ?? text.targetBookId;
        const book = bookId === null ? null : await loadBook(bookId);
        const source = firstSnippetText(
          [text.formattedText, text.rawText, text.title],
          query,
        );
        return {
          kind: "sheet",
          id: text.id,
          title: text.title,
          snippet: buildSearchSnippet(source, query),
          semantic: semanticFlag,
          meta: {
            createdAt: text.createdAt.toISOString(),
            updatedAt: text.updatedAt.toISOString(),
            bookId: book?.id ?? null,
            bookTitle: book?.title ?? null,
            chapterId: chapter?.id ?? null,
            chapterTitle: chapter?.title ?? null,
          },
        };
      }

      async function buildChapterItem(
        chapter: Chapter,
        semanticFlag: boolean,
      ): Promise<SearchChapterItem | null> {
        const book = await loadBook(chapter.bookId);
        if (book === null) {
          return null;
        }
        const source = firstSnippetText([chapter.text, chapter.title], query);
        return {
          kind: "chapter",
          id: chapter.id,
          title: chapter.title,
          snippet: buildSearchSnippet(source, query),
          semantic: semanticFlag,
          meta: {
            bookId: book.id,
            bookTitle: book.title,
            updatedAt: chapter.updatedAt.toISOString(),
          },
        };
      }

      async function buildBookItem(
        book: Book,
        semanticFlag: boolean,
      ): Promise<SearchBookItem> {
        const bookChapters = await chapters.listByBook(ownerId, book.id);
        return {
          kind: "book",
          id: book.id,
          title: book.title,
          snippet: buildSearchSnippet(book.title, query),
          semantic: semanticFlag,
          meta: {
            chaptersCount: bookChapters.length,
            wordsCount: countTotalWords(
              bookChapters.map((chapter) => ({
                wordCount: countWords(chapter.text),
              })),
            ),
          },
        };
      }

      const [sheetRows, chapterRows, bookRows] = await Promise.all([
        texts.searchActiveForSearch(ownerId, query, SEARCH_GROUP_LIMIT),
        chapters.searchByText(ownerId, query, SEARCH_GROUP_LIMIT),
        books.searchByTitle(ownerId, query, SEARCH_GROUP_LIMIT),
      ]);

      const sheetItems = await Promise.all(
        sheetRows.map((text) => buildSheetItem(text, false)),
      );

      const chapterItems = (
        await Promise.all(
          chapterRows.map((chapter) => buildChapterItem(chapter, false)),
        )
      ).filter((item): item is SearchChapterItem => item !== null);

      const bookItems = await Promise.all(
        bookRows.map((book) => buildBookItem(book, false)),
      );

      const groups: { sheets: SearchSheetItem[]; chapters: SearchChapterItem[]; books: SearchBookItem[] } = {
        sheets: sheetItems,
        chapters: chapterItems,
        books: bookItems,
      };

    /**
     * Собирает семантические совпадения без прямых дублей: сначала отбрасывает
     * уже найденные прямым поиском id, затем берёт top-N по каждому типу и
     * дочитывает сущности владельца (удалённые, подтверждённые и незакрытые
     * части записи пропускаются).
     */
    async function buildSemanticAdditions(
      matches: readonly SemanticSearchMatch[],
      groups: {
        sheets: readonly SearchSheetItem[];
        chapters: readonly SearchChapterItem[];
        books: readonly SearchBookItem[];
      },
      query: string,
    ): Promise<{
      sheets: SearchSheetItem[];
      chapters: SearchChapterItem[];
      books: SearchBookItem[];
    }> {
      const directSheetIds = new Set(groups.sheets.map((item) => item.id));
      const directChapterIds = new Set(groups.chapters.map((item) => item.id));
      const directBookIds = new Set(groups.books.map((item) => item.id));

      const sheetMatches = matches
        .filter(
          (match) =>
            match.entityType === "sheet" && !directSheetIds.has(match.entityId),
        )
        .slice(0, SEMANTIC_SEARCH_TOP_N);
      const chapterMatches = matches
        .filter(
          (match) =>
            match.entityType === "chapter" && !directChapterIds.has(match.entityId),
        )
        .slice(0, SEMANTIC_SEARCH_TOP_N);
      const bookMatches = matches
        .filter(
          (match) =>
            match.entityType === "book" && !directBookIds.has(match.entityId),
        )
        .slice(0, SEMANTIC_SEARCH_TOP_N);

      const sheetItems: SearchSheetItem[] = [];
      for (const match of sheetMatches) {
        const sheet = await texts.findById(ownerId, match.entityId);
        if (
          sheet === null ||
          !isActiveSheet(sheet) ||
          (await texts.isOpenRecordingPart(ownerId, match.entityId))
        ) {
          continue;
        }
        sheetItems.push(await buildSheetItem(sheet, true));
      }
      const chapterItems: SearchChapterItem[] = [];
      for (const match of chapterMatches) {
        const chapter = await chapters.findById(ownerId, match.entityId);
        if (chapter === null) {
          continue;
        }
        const item = await buildChapterItem(chapter, true);
        if (item !== null) {
          chapterItems.push(item);
        }
      }
      const bookItems: SearchBookItem[] = [];
      for (const match of bookMatches) {
        const book = await books.findById(ownerId, match.entityId);
        if (book === null) {
          continue;
        }
        bookItems.push(await buildBookItem(book, true));
      }
      return { sheets: sheetItems, chapters: chapterItems, books: bookItems };
    }

      if (semantic !== undefined) {
        try {
          const matches = await findSemanticMatches(semantic, ownerId, query);
          const additions = await buildSemanticAdditions(
            matches,
            groups,
            query,
          );
          for (const item of additions.sheets) {
            if (groups.sheets.length >= SEARCH_GROUP_LIMIT) {
              break;
            }
            groups.sheets.push(item);
          }
          for (const item of additions.chapters) {
            if (groups.chapters.length >= SEARCH_GROUP_LIMIT) {
              break;
            }
            groups.chapters.push(item);
          }
          for (const item of additions.books) {
            if (groups.books.length >= SEARCH_GROUP_LIMIT) {
              break;
            }
            groups.books.push(item);
          }
        } catch (error) {
          logger?.warn("семантический поиск: возвращён прямой результат", {
            status: "degraded",
            reason: semanticFailureReason(error),
          });
        }
      }

      return { query, groups };
    },
  };

}

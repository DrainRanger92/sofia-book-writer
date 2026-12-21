import { splitParagraphs } from "../domain/edit-plan.js";
import { NotFoundError, ValidationError } from "../domain/errors.js";
import { normalizeTitle } from "../domain/title.js";
import type {
  AddChapterInput,
  AddChapterResult,
  Book,
  BookStructure,
  Chapter,
  ChapterSummary,
  MoveDirection,
} from "../domain/types.js";
import { countTotalWords, countWords } from "../domain/word-count.js";
import {
  ChapterPositionTakenError,
  type BookRepository,
  type ChapterRepository,
} from "../ports/repositories.js";
import type { SqlExecutor, TransactionRunner } from "../ports/transaction.js";

/** Сколько раз добавление главы повторяется, если позицию занял соседний insert. */
const ADD_CHAPTER_MAX_ATTEMPTS = 5;

export interface ChapterServiceDeps {
  books: BookRepository;
  chapters: ChapterRepository;
  /**
   * Транзакция «глава + активная глава»: `addChapter` пишет обе строки одним
   * `SqlExecutor`, поэтому сбой второй записи не оставляет главу без активной.
   */
  transactions: TransactionRunner;
  /** Часы для `updated_at` ручной правки; по умолчанию системное время. */
  now?: () => Date;
}

/**
 * Контекст экрана «Глава» (T-005): сама глава с полным текстом, её книга и
 * активная глава этой книги. Отдельный метод не тянет текст всей книги, как
 * `getStructure`, поэтому длинная рукопись читается без лишних данных.
 */
export interface ChapterContext {
  chapter: Chapter;
  book: Book;
  /** Активная глава книги из `book_settings`; `null` — выбор не сделан. */
  activeChapterId: string | null;
}

/** Вход ручной правки текста главы или одного абзаца (без ИИ). */
export type ChapterTextEditInput =
  | {
      expectedText: string;
      expectedUpdatedAt: Date;
      scope: "chapter";
      text: string;
    }
  | {
      expectedText: string;
      expectedUpdatedAt: Date;
      scope: "paragraph";
      paragraphIndex: number;
      paragraphText: string;
    };

/**
 * Исход ручной правки: обновлённая глава с книгой и активной главой книги,
 * `changed` — текст или время уже другие (CAS/`409`), `invalid-paragraph` —
 * такого абзаца в главе нет, `not-found` — глава чужая или исчезла.
 */
export type ChapterTextEditResult =
  | {
      kind: "updated";
      chapter: Chapter;
      book: Book;
      activeChapterId: string | null;
    }
  | { kind: "changed" }
  | { kind: "invalid-paragraph" }
  | { kind: "not-found" };

/**
 * Исход переноса главы в другую книгу (T-006): либо перенос выполнен и
 * возвращаются актуальные структуры обеих книг, перенесённая глава и активная
 * книга автора, либо глава уже в целевой книге (`400 validation_error`).
 */
export type ChapterMoveToBookResult =
  | {
      kind: "moved";
      sourceBook: BookStructure;
      targetBook: BookStructure;
      chapter: Chapter;
      activeBookId: string | null;
    }
  | { kind: "same-book" };

export interface ChapterService {
  /**
   * Добавляет главу в книгу (по умолчанию — в активную) и делает её активной.
   * Если активной книги нет, возвращает `{ kind: "no-active-book" }` для UI,
   * а не исключение.
   */
  addChapter(ownerId: string, input: AddChapterInput): Promise<AddChapterResult>;
  renameChapter(ownerId: string, chapterId: string, title: string): Promise<Chapter>;
  /**
   * Дописывает фрагмент диктовки в конец главы владельца (через пустую строку).
   * Склейка идёт от актуального текста: при конкурентной правке репозиторий
   * перечитывает главу (CAS-повтор), поэтому подтверждённая правка не
   * затирается. `NotFoundError` — глава чужая или исчезла: текст не меняется.
   * `ChapterBusyError` — текст главы меняется непрерывно и фрагмент не удалось
   * дописать: глава не тронута, вызывающий код сохраняет фрагмент отдельно.
   */
  appendToChapter(
    ownerId: string,
    chapterId: string,
    addition: string,
    executor?: SqlExecutor,
  ): Promise<Chapter>;
  /**
   * Заменяет текст главы, только если он всё ещё равен `expectedText`. Так
   * применяется и отменяется подтверждённая правка: более новый текст (диктовка
   * или другая правка) не перезаписывается. `null` — текст уже другой.
   */
  replaceTextIfCurrent(
    ownerId: string,
    chapterId: string,
    expectedText: string,
    nextText: string,
    executor: SqlExecutor,
  ): Promise<Chapter | null>;
  /**
   * Блокирует активную главу автора на время транзакции. `null` — активной
   * главы нет: подтверждать или отменять правку не к чему.
   */
  lockActiveChapter(ownerId: string, executor: SqlExecutor): Promise<Chapter | null>;
  /**
   * Переставляет главу на позицию выше/ниже и нормализует позиции. На границе
   * списка это no-op: возвращается текущий порядок без исключения.
   */
  moveChapter(
    ownerId: string,
    chapterId: string,
    direction: MoveDirection,
  ): Promise<ChapterSummary[]>;
  /**
   * Переносит главу владельца в конец целевой книги и непрерывно
   * перенумеровывает позиции обеих книг `0…N-1`. Проверяет владельца главы и
   * целевой книги (`NotFoundError` — чужая/несуществующая), перенос в ту же
   * книгу возвращает `{ kind: "same-book" }`. Активные настройки согласуются:
   * если глава была активной главой активной книги автора, активной становится
   * целевая книга с перенесённой главой; иначе активные книга/главы не
   * меняются, кроме сброса активной главы исходной книги на первую оставшуюся
   * или `null`. `updated_at` перенесённой главы сдвигается вперёд.
   */
  moveChapterToBook(
    ownerId: string,
    chapterId: string,
    targetBookId: string,
  ): Promise<ChapterMoveToBookResult>;
  /** Выбирает активную главу и сохраняет её в `book_settings`. */
  setActiveChapter(ownerId: string, chapterId: string): Promise<Chapter>;
  /** Активная глава; `null` — нет активной книги или выбранной главы. */
  getActiveChapter(ownerId: string): Promise<Chapter | null>;
  /**
   * Глава владельца по id — нужна выбору цели в экспорте (T-013), где глава
   * задаётся явно, а не через активную книгу. `NotFoundError` — чужая или
   * исчезла.
   */
  getChapter(ownerId: string, chapterId: string): Promise<Chapter>;
  /**
   * Экран «Глава» (T-005): глава с полным текстом, её книга и активная глава
   * книги. `NotFoundError` — глава чужая или исчезла: книга не раскрывается.
   */
  getChapterContext(ownerId: string, chapterId: string): Promise<ChapterContext>;
  /**
   * Структура книги: главы в порядке `position`, слова по каждой и итог.
   * `bookId` не задан — берётся активная книга; `null` — активной книги нет.
   */
  getStructure(ownerId: string, bookId?: string | null): Promise<BookStructure | null>;
  /**
   * Ручная правка текста главы или одного абзаца (`splitParagraphs`) без ИИ.
   * Проверяет владельца и актуальность по `expectedText`/`expectedUpdatedAt`:
   * расхождение даёт `changed` (`409 chapter_changed`) и ничего не меняет.
   * Пустой `paragraphText` удаляет абзац (единственный — делает главу пустой),
   * `scope: "chapter"` заменяет текст целиком, включая пустую строку.
   */
  editChapterText(
    ownerId: string,
    chapterId: string,
    input: ChapterTextEditInput,
  ): Promise<ChapterTextEditResult>;
  /** Удаляет главу; активная глава книги сбрасывается каскадом схемы. */
  deleteChapter(ownerId: string, chapterId: string): Promise<void>;
}

function toSummary(chapter: Chapter): ChapterSummary {
  return {
    id: chapter.id,
    title: chapter.title,
    position: chapter.position,
    wordCount: countWords(chapter.text),
  };
}

/** Структура книги для ответа переноса: объёмы считаются по актуальным главам. */
function toStructure(
  book: Book,
  activeChapterId: string | null,
  chapterList: Chapter[],
): BookStructure {
  const summaries = chapterList.map(toSummary);
  return {
    book,
    activeChapterId,
    chapters: summaries,
    totalWords: countTotalWords(summaries),
  };
}

/**
 * Сценарии глав. Как и книги, главы ограничены владельцем: любая операция по
 * UUID сначала ищет главу с `ownerId`, и только потом меняет данные. Активная
 * глава хранится в `book_settings`; объём считается по каноническому
 * `chapters.text`.
 *
 * `addChapter` — одна транзакция: глава и активная глава пишутся через один
 * `SqlExecutor`. Позиция считается репозиторием под блокировкой строки книги,
 * поэтому параллельные добавления не дублируют позицию. Если позицию всё же
 * занял соседний insert (`pg-mem` не держит `for update`), операция повторяется
 * в новой транзакции и пересчитывает позицию: автор не видит ошибку базы, а
 * дубля не появляется.
 */
export function createChapterService({
  books,
  chapters,
  transactions,
  now = () => new Date(),
}: ChapterServiceDeps): ChapterService {
  async function findBook(
    ownerId: string,
    bookId: string,
    executor?: SqlExecutor,
  ): Promise<Book> {
    const book = await books.findById(ownerId, bookId, executor);
    if (book === null) {
      throw new NotFoundError("book", bookId);
    }
    return book;
  }

  async function findChapter(ownerId: string, chapterId: string): Promise<Chapter> {
    const chapter = await chapters.findById(ownerId, chapterId);
    if (chapter === null) {
      throw new NotFoundError("chapter", chapterId);
    }
    return chapter;
  }

  async function getActiveBook(ownerId: string): Promise<Book | null> {
    const activeBookId = await books.getActiveBookId(ownerId);
    if (activeBookId === null) {
      return null;
    }
    // Активная книга могла исчезнуть: для UI это пустое состояние.
    return books.findById(ownerId, activeBookId);
  }

  return {
    async addChapter(ownerId, input) {
      const title = normalizeTitle(input.title, "chapter");
      // Книга (активная или указанная) проверяется до транзакции: чужой id не
      // открывает соединение и не создаёт главу.
      const resolvedBookId = input.bookId ?? null;
      let bookId: string;
      if (resolvedBookId === null) {
        const activeBookId = await books.getActiveBookId(ownerId);
        if (activeBookId === null) {
          return { kind: "no-active-book" };
        }
        bookId = (await findBook(ownerId, activeBookId)).id;
      } else {
        bookId = (await findBook(ownerId, resolvedBookId)).id;
      }

      for (let attempt = 1; ; attempt += 1) {
        try {
          return await transactions.transaction(async (executor) => {
            const chapter = await chapters.create(ownerId, bookId, { title }, executor);
            if (chapter === null) {
              throw new NotFoundError("book", bookId);
            }
            // Та же транзакция: глава и активная глава пишутся одним соединением.
            const selected = await chapters.setActiveChapterId(
              ownerId,
              bookId,
              chapter.id,
              executor,
            );
            if (!selected) {
              throw new Error("не удалось сохранить активную главу");
            }
            return { kind: "created" as const, chapter };
          });
        } catch (error) {
          // Повторяем только занятую позицию: остальные ошибки (чужая книга,
          // сбой записи активной главы) откатывают транзакцию и уходят автору.
          if (
            attempt >= ADD_CHAPTER_MAX_ATTEMPTS ||
            !(error instanceof ChapterPositionTakenError)
          ) {
            throw error;
          }
        }
      }
    },

    async renameChapter(ownerId, chapterId, title) {
      const renamed = await chapters.rename(
        ownerId,
        chapterId,
        normalizeTitle(title, "chapter"),
      );
      if (renamed === null) {
        throw new NotFoundError("chapter", chapterId);
      }
      return renamed;
    },

    async appendToChapter(ownerId, chapterId, addition, executor) {
      const updated = await chapters.appendText(
        ownerId,
        chapterId,
        addition,
        executor,
      );
      if (updated === null) {
        throw new NotFoundError("chapter", chapterId);
      }
      return updated;
    },

    async replaceTextIfCurrent(ownerId, chapterId, expectedText, nextText, executor) {
      return chapters.replaceTextIfCurrent(ownerId, chapterId, expectedText, nextText, executor);
    },

    async lockActiveChapter(ownerId, executor) {
      return chapters.lockActiveChapter(ownerId, executor);
    },

    async moveChapter(ownerId, chapterId, direction) {
      return transactions.transaction(async (executor) => {
        const chapter = await chapters.findById(ownerId, chapterId, executor);
        if (chapter === null) {
          throw new NotFoundError("chapter", chapterId);
        }
        // Блокировка книги до чтения порядка: конкурентное добавление или
        // перестановка дождутся её и не оставят дубль позиции или пропуск.
        if (!(await chapters.lockBook(ownerId, chapter.bookId, executor))) {
          throw new NotFoundError("book", chapter.bookId);
        }
        const current = await chapters.listByBook(ownerId, chapter.bookId, executor);
        const index = current.findIndex((item) => item.id === chapter.id);
        if (index < 0) {
          throw new NotFoundError("chapter", chapterId);
        }
        const target = direction === "up" ? index - 1 : index + 1;
        if (target < 0 || target >= current.length) {
          // Граница списка — no-op: текущий порядок без исключения.
          return current.map(toSummary);
        }

        const order = current.map((item) => item.id);
        const neighbour = order[target];
        const moved = order[index];
        if (neighbour === undefined || moved === undefined) {
          throw new Error("не удалось вычислить новый порядок глав");
        }
        order[index] = neighbour;
        order[target] = moved;

        // Репозиторий валидирует набор id ещё раз под блокировкой. В этой
        // транзакции он совпадает с прочитанным, поэтому ветка — защита
        // контракта `reorder`, а не ожидаемый сценарий. Блокировка книги уже
        // взята выше, поэтому повторный `for update` в `reorder` не нужен.
        const reordered = await chapters.reorder(ownerId, chapter.bookId, order, executor, {
          bookLocked: true,
        });
        if (reordered === null) {
          throw new ValidationError("порядок глав изменился, обновите список");
        }
        return reordered.map(toSummary);
      });
    },

    async moveChapterToBook(ownerId, chapterId, targetBookId) {
      return transactions.transaction(async (executor) => {
        // Владелец главы и целевой книги проверяется до любых изменений: чужой
        // или несуществующий id не раскрывает данных и не блокирует книги.
        const chapter = await chapters.findById(ownerId, chapterId, executor);
        if (chapter === null) {
          throw new NotFoundError("chapter", chapterId);
        }
        await findBook(ownerId, targetBookId, executor);
        if (chapter.bookId === targetBookId) {
          return { kind: "same-book" as const };
        }
        const sourceBookId = chapter.bookId;

        // Блокировки берутся в детерминированном порядке: два встречных переноса
        // не взаимоблокируются, а позиции обеих книг меняются сериализованно.
        const lockOrder = [sourceBookId, targetBookId].sort();
        for (const bookId of lockOrder) {
          if (!(await chapters.lockBook(ownerId, bookId, executor))) {
            throw new NotFoundError("book", bookId);
          }
        }
        // Перечитываем главу под блокировками: пока ждали, её могли перенести
        // или удалить, и старый `sourceBookId` уже не соответствует данным.
        const currentChapter = await chapters.findById(ownerId, chapterId, executor);
        if (currentChapter === null || currentChapter.bookId !== sourceBookId) {
          throw new NotFoundError("chapter", chapterId);
        }
        const sourceBook = await findBook(ownerId, sourceBookId, executor);
        const targetBook = await findBook(ownerId, targetBookId, executor);

        const activeBookIdBefore = await books.getActiveBookId(ownerId, executor);
        const activeSourceChapterId = await chapters.getActiveChapterId(
          ownerId,
          sourceBook.id,
          executor,
        );
        const activeTargetChapterId = await chapters.getActiveChapterId(
          ownerId,
          targetBook.id,
          executor,
        );

        // `updated_at` перенесённой главы строго новее прежнего: структура
        // главы изменилась (другая книга и позиция), даже в ту же миллисекунду.
        const updatedAt = new Date(
          Math.max(now().getTime(), currentChapter.updatedAt.getTime() + 1),
        );
        const moved = await chapters.moveToBook(
          ownerId,
          chapterId,
          targetBook.id,
          updatedAt,
          executor,
        );
        if (moved === null) {
          throw new NotFoundError("chapter", chapterId);
        }

        // Обе книги перенумеровываются непрерывно `0…N-1` одной транзакцией:
        // целевая — с перенесённой главой в конце, исходная — без неё.
        const targetChapters = await chapters.listByBook(ownerId, targetBook.id, executor);
        const targetReordered = await chapters.reorder(
          ownerId,
          targetBook.id,
          targetChapters.map((item) => item.id),
          executor,
          { bookLocked: true },
        );
        if (targetReordered === null) {
          throw new Error("не удалось перенумеровать целевую книгу");
        }
        const sourceChapters = await chapters.listByBook(ownerId, sourceBook.id, executor);
        const sourceReordered = await chapters.reorder(
          ownerId,
          sourceBook.id,
          sourceChapters.map((item) => item.id),
          executor,
          { bookLocked: true },
        );
        if (sourceReordered === null) {
          throw new Error("не удалось перенумеровать исходную книгу");
        }
        const movedAfter = targetReordered.find((item) => item.id === chapterId);
        if (movedAfter === undefined) {
          throw new Error("перенесённая глава не найдена в целевой книге");
        }

        // Активные настройки: перенос активной главы активной книги переводит
        // выбор автора на целевую книгу и перенесённую главу. В остальных
        // случаях активные книга/главы не меняются; исходная книга сбрасывает
        // активную главу, если та указывала на перенесённую, на первую
        // оставшуюся или `null`.
        let activeBookId = activeBookIdBefore;
        let sourceActiveChapterId = activeSourceChapterId;
        let targetActiveChapterId = activeTargetChapterId;
        const firstRemainingId = sourceReordered[0]?.id ?? null;
        if (activeSourceChapterId === chapterId) {
          if (activeBookIdBefore === sourceBook.id) {
            const selectedBook = await books.setActiveBookId(
              ownerId,
              targetBook.id,
              executor,
            );
            if (!selectedBook) {
              throw new NotFoundError("book", targetBook.id);
            }
            const selectedTarget = await chapters.setActiveChapterId(
              ownerId,
              targetBook.id,
              chapterId,
              executor,
            );
            if (!selectedTarget) {
              throw new NotFoundError("chapter", chapterId);
            }
            activeBookId = targetBook.id;
            targetActiveChapterId = chapterId;
          }
          const resetSource = await chapters.setActiveChapterId(
            ownerId,
            sourceBook.id,
            firstRemainingId,
            executor,
          );
          if (!resetSource) {
            throw new Error("не удалось сбросить активную главу исходной книги");
          }
          sourceActiveChapterId = firstRemainingId;
        }

        return {
          kind: "moved" as const,
          sourceBook: toStructure(sourceBook, sourceActiveChapterId, sourceReordered),
          targetBook: toStructure(targetBook, targetActiveChapterId, targetReordered),
          chapter: movedAfter,
          activeBookId,
        };
      });
    },

    async setActiveChapter(ownerId, chapterId) {
      const chapter = await findChapter(ownerId, chapterId);
      const selected = await chapters.setActiveChapterId(ownerId, chapter.bookId, chapter.id);
      if (!selected) {
        throw new NotFoundError("chapter", chapterId);
      }
      return chapter;
    },

    async getActiveChapter(ownerId) {
      const book = await getActiveBook(ownerId);
      if (book === null) {
        return null;
      }
      const activeChapterId = await chapters.getActiveChapterId(ownerId, book.id);
      if (activeChapterId === null) {
        return null;
      }
      const chapter = await chapters.findById(ownerId, activeChapterId);
      // Настройка могла устареть: глава из другой книги не считается активной.
      if (chapter === null || chapter.bookId !== book.id) {
        return null;
      }
      return chapter;
    },

    async getChapter(ownerId, chapterId) {
      return findChapter(ownerId, chapterId);
    },

    async getChapterContext(ownerId, chapterId) {
      // Сначала глава с `ownerId`: не читаем книгу, пока не доказано владение.
      const chapter = await findChapter(ownerId, chapterId);
      const book = await findBook(ownerId, chapter.bookId);
      const activeChapterId = await chapters.getActiveChapterId(ownerId, book.id);
      return { chapter, book, activeChapterId };
    },

    async getStructure(ownerId, bookId = null) {
      const book =
        bookId === null ? await getActiveBook(ownerId) : await findBook(ownerId, bookId);
      if (book === null) {
        return null;
      }

      const [chaptersOfBook, activeChapterId] = await Promise.all([
        chapters.listByBook(ownerId, book.id),
        chapters.getActiveChapterId(ownerId, book.id),
      ]);
      const summaries = chaptersOfBook.map(toSummary);
      return {
        book,
        activeChapterId,
        chapters: summaries,
        totalWords: countTotalWords(summaries),
      };
    },

    async editChapterText(ownerId, chapterId, input) {
      const chapter = await chapters.findById(ownerId, chapterId);
      if (chapter === null) {
        return { kind: "not-found" };
      }
      // Сначала актуальность: устаревшая правка не должна трогать текст, даже
      // если её индекс абзаца уже не соответствует новой структуре главы.
      if (
        chapter.text !== input.expectedText ||
        chapter.updatedAt.getTime() !== input.expectedUpdatedAt.getTime()
      ) {
        return { kind: "changed" };
      }

      let nextText: string;
      if (input.scope === "chapter") {
        nextText = input.text;
      } else {
        const paragraphs = splitParagraphs(chapter.text);
        if (
          !Number.isInteger(input.paragraphIndex) ||
          input.paragraphIndex < 0 ||
          input.paragraphIndex >= paragraphs.length
        ) {
          return { kind: "invalid-paragraph" };
        }
        const replacement = input.paragraphText.trim();
        if (replacement === "") {
          paragraphs.splice(input.paragraphIndex, 1);
        } else {
          paragraphs[input.paragraphIndex] = replacement;
        }
        nextText = paragraphs.join("\n\n");
      }

      // `updated_at` строго новее прежнего, даже если правка пришла в ту же
      // миллисекунду: следующий CAS по времени увидит изменение.
      const updatedAt = new Date(
        Math.max(now().getTime(), chapter.updatedAt.getTime() + 1),
      );
      const updated = await chapters.updateTextIfCurrent(
        ownerId,
        chapterId,
        chapter.text,
        chapter.updatedAt,
        nextText,
        updatedAt,
      );
      if (updated === null) {
        // Пока шла запись, главу изменили или удалили: CAS не применился.
        const current = await chapters.findById(ownerId, chapterId);
        return current === null ? { kind: "not-found" } : { kind: "changed" };
      }
      const book = await findBook(ownerId, updated.bookId);
      const activeChapterId = await chapters.getActiveChapterId(ownerId, book.id);
      return { kind: "updated", chapter: updated, book, activeChapterId };
    },

    async deleteChapter(ownerId, chapterId) {
      // Удаление и перенумерация оставшихся глав — одна транзакция: порядок
      // `0…N-1` не теряет непрерывность даже при сбое посередине.
      await transactions.transaction(async (executor) => {
        const deleted = await chapters.delete(ownerId, chapterId, executor);
        if (!deleted) {
          throw new NotFoundError("chapter", chapterId);
        }
      });
    },
  };
}

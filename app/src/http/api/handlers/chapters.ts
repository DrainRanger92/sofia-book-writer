/**
 * Обработчики глав TMA (specs/003-tma/plan.md §4.2, T-004, T-005):
 * `GET|POST /api/books/:bookId/chapters`,
 * `GET|PATCH|DELETE /api/chapters/:chapterId`,
 * `POST /api/chapters/:chapterId/move|activate`.
 *
 * Бизнес-логики здесь нет: владелец приходит из проверенной подписи `initData`
 * (`context.author()`), операции выполняет `ChapterService`, поэтому HTTP-слой и
 * бот работают с одними и теми же главами, непрерывными позициями `0…N-1` и
 * одной активной главой в `book_settings`. Обработчик валидирует вход схемами
 * `src/api/contracts.ts` и собирает DTO по ним, не раскрывая `ownerId`.
 *
 * Чужой и несуществующий id неотличимы: сервис ищет объект с `ownerId`, а
 * не-UUID отклоняется до SQL. Оба случая дают одинаковый `404 not_found` без
 * названий, текста и id. Каждая успешная операция возвращает структуру книги с
 * пересчитанным объёмом, поэтому UI обновляется одним ответом.
 *
 * `DELETE /api/chapters/:chapterId` отвечает `204` без тела и не требует
 * `Idempotency-Key`: перенумерация оставшихся глав и сброс активной главы
 * выполняются сервисом и схемой в одной транзакции, а повтор даёт тот же `404`.
 */
import {
  CHAPTER_TEXT_CHANGED_MESSAGE,
  CHAPTER_TEXT_PARAGRAPH_MISSING_MESSAGE,
  MOVE_TO_BOOK_SAME_BOOK_MESSAGE,
  chapterIdParamSchema,
  chapterTextEditRequestSchema,
  chapterTitleRequestSchema,
  moveChapterRequestSchema,
  moveChapterToBookRequestSchema,
  type ChapterActivatedResponse,
  type ChapterCreatedResponse,
  type ChapterStructure,
  type ChapterStructureResponse,
  type ChapterTextEditResponse,
  type ChapterTextResponse,
  type MoveChapterToBookResponse,
} from "../../../api/contracts.js";
import type { BookService } from "../../../services/books.js";
import type { ChapterService } from "../../../services/chapters.js";
import {
  toApiBook,
  toApiChapterStructure,
  toApiChapterSummary,
  toApiChapterText,
} from "../dto.js";
import {
  ApiError,
  NOT_FOUND_MESSAGE,
  TMA_UNAVAILABLE_MESSAGE,
} from "../errors.js";
import type { ApiRequestContext, ApiResponse, ApiRoute } from "../router.js";
import { parseApiInput } from "../validation.js";

export interface ChapterHandlersDeps {
  /** Сервис глав; без базы данных его нет — маршруты отвечают 503. */
  chapters: ChapterService | undefined;
  /** Книги автора: нужны для признака `isActive` в структуре. */
  books: BookService | undefined;
}

interface ChapterServices {
  chapters: ChapterService;
  books: BookService;
}

/**
 * Модуль глав в таблице маршрутов. `GET` и `POST` делят путь книги, поэтому
 * роутер сам ответит `405` с `Allow` на неподдерживаемый метод.
 */
export function createChapterRoutes({
  chapters,
  books,
}: ChapterHandlersDeps): ApiRoute[] {
  /** Без базы данных глав нет: это недоступность TMA, а не пустая книга. */
  function requireServices(): ChapterServices {
    if (chapters === undefined || books === undefined) {
      throw new ApiError(503, "tma_unavailable", TMA_UNAVAILABLE_MESSAGE);
    }
    return { chapters, books };
  }

  return [
    {
      method: "GET",
      pattern: "/api/books/:bookId/chapters",
      handler: (context) => getBookStructure(requireServices(), context),
    },
    {
      method: "POST",
      pattern: "/api/books/:bookId/chapters",
      handler: (context) => createChapter(requireServices(), context),
    },
    {
      method: "GET",
      pattern: "/api/chapters/:chapterId",
      handler: (context) => getChapterText(requireServices(), context),
    },
    {
      method: "PATCH",
      pattern: "/api/chapters/:chapterId",
      handler: (context) => renameChapter(requireServices(), context),
    },
    {
      method: "DELETE",
      pattern: "/api/chapters/:chapterId",
      handler: (context) => deleteChapter(requireServices(), context),
    },
    {
      method: "PATCH",
      pattern: "/api/chapters/:chapterId/text",
      handler: (context) => editChapterText(requireServices(), context),
    },
    {
      method: "POST",
      pattern: "/api/chapters/:chapterId/move",
      handler: (context) => moveChapter(requireServices(), context),
    },
    {
      method: "POST",
      pattern: "/api/chapters/:chapterId/move-to-book",
      handler: (context) => moveChapterToBook(requireServices(), context),
    },
    {
      method: "POST",
      pattern: "/api/chapters/:chapterId/activate",
      handler: (context) => activateChapter(requireServices(), context),
    },
  ];
}

/** `GET /api/books/:bookId/chapters`: пустая книга — валидное состояние. */
async function getBookStructure(
  services: ChapterServices,
  context: ApiRequestContext,
): Promise<{ status: number; body: ChapterStructure }> {
  const bookId = requirePathId(context.params["bookId"]);
  const author = await context.author();
  const structure = await loadStructure(services, author.id, bookId);
  return { status: 200, body: structure };
}

/**
 * `POST /api/books/:bookId/chapters`: глава встаёт в конец книги и сразу
 * становится активной. Вызывается только под `Idempotency-Key`: повтор
 * получает сохранённый ответ и второй главы не создаёт.
 */
async function createChapter(
  services: ChapterServices,
  context: ApiRequestContext,
): Promise<{ status: number; body: ChapterCreatedResponse }> {
  const bookId = requirePathId(context.params["bookId"]);
  const input = parseApiInput(
    chapterTitleRequestSchema,
    await context.jsonBody(),
  );
  const author = await context.author();
  const result = await services.chapters.addChapter(author.id, {
    title: input.title,
    bookId,
  });
  // Книга задана явно, поэтому «нет активной книги» здесь невозможно; чужой
  // или отсутствующий id сервис уже превратил в `NotFoundError`.
  if (result.kind !== "created") {
    throw new ApiError(404, "not_found", NOT_FOUND_MESSAGE);
  }
  const structure = await loadStructure(services, author.id, bookId);
  return {
    status: 201,
    body: { structure, chapter: toApiChapterSummary(result.chapter) },
  };
}

/** `PATCH /api/chapters/:chapterId`: переименование; позиция не меняется. */
async function renameChapter(
  services: ChapterServices,
  context: ApiRequestContext,
): Promise<{ status: number; body: ChapterStructureResponse }> {
  const chapterId = requirePathId(context.params["chapterId"]);
  const input = parseApiInput(
    chapterTitleRequestSchema,
    await context.jsonBody(),
  );
  const author = await context.author();
  const chapter = await services.chapters.renameChapter(
    author.id,
    chapterId,
    input.title,
  );
  const structure = await loadStructure(services, author.id, chapter.bookId);
  return { status: 200, body: { structure } };
}

/**
 * `POST /api/chapters/:chapterId/move`: «выше»/«ниже» на границе списка — no-op
 * (тот же порядок, без ошибки), потому что нормализация позиций и так даёт
 * непрерывные `0…N-1`.
 */
async function moveChapter(
  services: ChapterServices,
  context: ApiRequestContext,
): Promise<{ status: number; body: ChapterStructureResponse }> {
  const chapterId = requirePathId(context.params["chapterId"]);
  const input = parseApiInput(
    moveChapterRequestSchema,
    await context.jsonBody(),
  );
  const author = await context.author();
  // Глава читается до перестановки: её книга нужна для структуры в ответе.
  const chapter = await services.chapters.getChapter(author.id, chapterId);
  await services.chapters.moveChapter(author.id, chapterId, input.direction);
  const structure = await loadStructure(services, author.id, chapter.bookId);
  return { status: 200, body: { structure } };
}

/**
 * `POST /api/chapters/:chapterId/move-to-book` (specs/011-sofia-desk, T-006):
 * переносит главу владельца в конец целевой книги и перенумеровывает обе книги.
 * Тело — `{ targetBookId }`; `Idempotency-Key` обязателен и обрабатывается
 * роутером, поэтому повтор возвращает сохранённый ответ без второго переноса.
 * Чужая/несуществующая глава или книга — прежний `404`, перенос в ту же книгу —
 * `400 validation_error` с русским текстом. В ответе — структуры обеих книг,
 * перенесённая глава и активная книга автора, без `ownerId`.
 */
async function moveChapterToBook(
  services: ChapterServices,
  context: ApiRequestContext,
): Promise<{ status: number; body: MoveChapterToBookResponse }> {
  const chapterId = requirePathId(context.params["chapterId"]);
  const input = parseApiInput(
    moveChapterToBookRequestSchema,
    await context.jsonBody(),
  );
  const author = await context.author();
  const result = await services.chapters.moveChapterToBook(
    author.id,
    chapterId,
    input.targetBookId,
  );
  if (result.kind === "same-book") {
    throw new ApiError(400, "validation_error", MOVE_TO_BOOK_SAME_BOOK_MESSAGE);
  }
  return {
    status: 200,
    body: {
      sourceBook: toApiChapterStructure(result.sourceBook, result.activeBookId),
      targetBook: toApiChapterStructure(result.targetBook, result.activeBookId),
      chapter: toApiChapterSummary(result.chapter),
      activeBookId: result.activeBookId,
    },
  };
}

/** `POST /api/chapters/:chapterId/activate`: выбор пишется в `book_settings`. */
async function activateChapter(
  services: ChapterServices,
  context: ApiRequestContext,
): Promise<{ status: number; body: ChapterActivatedResponse }> {
  const chapterId = requirePathId(context.params["chapterId"]);
  const author = await context.author();
  const chapter = await services.chapters.setActiveChapter(author.id, chapterId);
  const structure = await loadStructure(services, author.id, chapter.bookId);
  return {
    status: 200,
    body: { structure, activeChapterId: chapter.id },
  };
}

/**
 * `DELETE /api/chapters/:chapterId`: удаляет главу владельца и отвечает `204`
 * без тела. Перенумерация оставшихся глав `0…N-1`, сброс активной главы книги и
 * обнуление `target_chapter_id` в `dictation_texts` выполняются в транзакции
 * сервиса и схемой; сами записи и черновики остаются активными. `Idempotency-Key`
 * не требуется: повторное удаление, чужой и невалидный id дают тот же `404`.
 */
async function deleteChapter(
  services: ChapterServices,
  context: ApiRequestContext,
): Promise<ApiResponse> {
  const chapterId = requirePathId(context.params["chapterId"]);
  const author = await context.author();
  await services.chapters.deleteChapter(author.id, chapterId);
  return { status: 204, body: null };
}

/**
 * `GET /api/chapters/:chapterId` (T-005): экран «Глава» читает полный текст
 * выбранной главы, её книгу и активную главу книги. Текст отдаётся целиком, без
 * обрезки и лимита длины.
 *
 * Чужая, несуществующая и не-UUID глава дают одинаковый `404 not_found`: сервис
 * ищет главу только с `ownerId`, поэтому по ответу нельзя узнать о чужих данных.
 * Аудио, правки и служебные поля БД в ответ не входят — только DTO контракта.
 */
async function getChapterText(
  services: ChapterServices,
  context: ApiRequestContext,
): Promise<{ status: number; body: ChapterTextResponse }> {
  const chapterId = requirePathId(context.params["chapterId"]);
  const author = await context.author();
  // Глава читается первой: чужой id не должен приводить к чтению чужой книги.
  const { chapter, book, activeChapterId } = await services.chapters.getChapterContext(
    author.id,
    chapterId,
  );
  const activeBook = await services.books.getActiveBook(author.id);
  return {
    status: 200,
    body: {
      book: toApiBook(book, activeBook?.id ?? null),
      chapter: toApiChapterText(chapter),
      activeChapterId,
    },
  };
}

/**
 * `PATCH /api/chapters/:chapterId/text` (specs/011-sofia-desk, T-004): ручная
 * правка главы целиком или одного абзаца без ИИ. Тело проверяется по `zod`-
 * схеме контракта; актуальность (`expectedText`/`expectedUpdatedAt`) и владелец
 * проверяются в сервисе. Чужая/несуществующая глава — прежний `404`, конфликт
 * версии — `409 chapter_changed` с русским текстом, абзац вне главы и прочие
 * ошибки схемы — `400 validation_error`. `Idempotency-Key` обязателен и
 * обрабатывается роутером: повтор получает сохранённый ответ без второй записи.
 */
async function editChapterText(
  services: ChapterServices,
  context: ApiRequestContext,
): Promise<{ status: number; body: ChapterTextEditResponse }> {
  const chapterId = requirePathId(context.params["chapterId"]);
  const input = parseApiInput(
    chapterTextEditRequestSchema,
    await context.jsonBody(),
  );
  const author = await context.author();
  const expectedUpdatedAt = new Date(input.expectedUpdatedAt);
  const result = await services.chapters.editChapterText(author.id, chapterId, {
    expectedText: input.expectedText,
    expectedUpdatedAt,
    ...(input.scope === "chapter"
      ? { scope: "chapter" as const, text: input.text }
      : {
          scope: "paragraph" as const,
          paragraphIndex: input.paragraphIndex,
          paragraphText: input.paragraphText,
        }),
  });
  switch (result.kind) {
    case "not-found":
      throw new ApiError(404, "not_found", NOT_FOUND_MESSAGE);
    case "changed":
      throw new ApiError(409, "chapter_changed", CHAPTER_TEXT_CHANGED_MESSAGE);
    case "invalid-paragraph":
      throw new ApiError(
        400,
        "validation_error",
        CHAPTER_TEXT_PARAGRAPH_MISSING_MESSAGE,
      );
    case "updated": {
      const activeBook = await services.books.getActiveBook(author.id);
      return {
        status: 200,
        body: {
          book: toApiBook(result.book, activeBook?.id ?? null),
          chapter: toApiChapterText(result.chapter),
          activeChapterId: result.activeChapterId,
        },
      };
    }
  }
}

/**
 * Актуальная структура книги в DTO контракта. `ChapterService.getStructure`
 * считает объём по тексту глав, `BookService` даёт признак активной книги;
 * оба чтения идут параллельно, лишних запросов на UI-обновление нет.
 */
async function loadStructure(
  services: ChapterServices,
  ownerId: string,
  bookId: string,
): Promise<ChapterStructure> {
  const [structure, activeBook] = await Promise.all([
    services.chapters.getStructure(ownerId, bookId),
    services.books.getActiveBook(ownerId),
  ]);
  if (structure === null) {
    // Активной книги нет или книга чужая/неизвестная: ответ один и тот же.
    throw new ApiError(404, "not_found", NOT_FOUND_MESSAGE);
  }
  return toApiChapterStructure(structure, activeBook?.id ?? null);
}

/**
 * `:bookId`/`:chapterId` приходят от клиента: не-UUID не должен доходить до SQL
 * (иначе `invalid input syntax for type uuid` стал бы 500). Ответ тот же, что у
 * чужого объекта, — «не найдено» без подсказки о формате id.
 */
function requirePathId(raw: string | undefined): string {
  const parsed = chapterIdParamSchema.safeParse(raw);
  if (!parsed.success) {
    throw new ApiError(404, "not_found", NOT_FOUND_MESSAGE);
  }
  return parsed.data;
}

/**
 * HTTP-обработчики прикрепления листа и отката операций «Стола»
 * (specs/011-sofia-desk, T-007): `POST /api/attachments` и
 * `POST /api/operations/:operationId/undo`.
 *
 * Бизнес-логики здесь нет: владелец приходит из проверенной подписи `initData`,
 * атомарное прикрепление и CAS-откат выполняет `AttachmentService`. Оба
 * маршрута входят в `IDEMPOTENT_ROUTES`: повтор с тем же ключом получает
 * сохранённый ответ и не создаёт вторую операцию/абзацы. Ошибки — русские:
 * `404 not_found` для чужих/несуществующих листа, цели и операции,
 * `409 chapter_busy`/`sheet_confirmed`/`format_not_ready` и
 * `409 undo_conflict`/`undo_expired`/`already_undone` при откате. В ответах и
 * логах нет `ownerId` и текста листа/главы.
 */
import {
  ATTACHMENT_SHEET_CONFIRMED_MESSAGE,
  CHAPTER_TO_SHEET_EMPTY_MESSAGE,
  DICTATION_FORMAT_NOT_READY_MESSAGE,
  UNDO_OPERATION_ALREADY_UNDONE_MESSAGE,
  UNDO_OPERATION_CONFLICT_MESSAGE,
  UNDO_OPERATION_EXPIRED_MESSAGE,
  attachmentRequestSchema,
  chapterIdParamSchema,
  chapterToSheetRequestSchema,
  operationIdParamSchema,
  type AttachSheetResponse,
  type AttachmentTarget,
  type ChapterToSheetResponse,
  type UndoOperationResponse,
} from "../../../api/contracts.js";
import {
  DictationTextNotFoundError,
  EmptyDictationTextError,
  FormatNotReadyError,
  type DictationText,
} from "../../../domain/dictation-texts.js";
import { NotFoundError } from "../../../domain/errors.js";
import type { BookService } from "../../../services/books.js";
import type { ChapterService } from "../../../services/chapters.js";
import type { SessionService } from "../../../services/session.js";
import {
  AlreadyUndoneError,
  ChapterEmptyError,
  ContentOperationNotFoundError,
  SheetAlreadyConfirmedError,
  UndoConflictError,
  UndoExpiredError,
  type AttachmentService,
  type AttachmentTargetInput,
} from "../../../services/attachments.js";
import {
  toApiBook,
  toApiChapterStructure,
  toApiChapterText,
  toApiDictationTextDetail,
} from "../dto.js";
import {
  ApiError,
  EMPTY_RESULT_MESSAGE,
  NOT_FOUND_MESSAGE,
  TMA_UNAVAILABLE_MESSAGE,
} from "../errors.js";
import type { ApiRequestContext, ApiResponse, ApiRoute } from "../router.js";
import { parseApiInput } from "../validation.js";

export interface AttachmentHandlersDeps {
  attachments: AttachmentService | undefined;
  books: BookService | undefined;
  chapters: ChapterService | undefined;
  /** Сессия TMA: в ответе возврата главы листом необязательный `session`. */
  session?: SessionService | undefined;
}

interface HandlerServices {
  attachments: AttachmentService;
  books: BookService;
  chapters: ChapterService;
  session: SessionService | undefined;
}

export function createAttachmentRoutes({
  attachments,
  books,
  chapters,
  session,
}: AttachmentHandlersDeps): ApiRoute[] {
  function requireServices(): HandlerServices {
    if (attachments === undefined || books === undefined || chapters === undefined) {
      throw new ApiError(503, "tma_unavailable", TMA_UNAVAILABLE_MESSAGE);
    }
    return { attachments, books, chapters, session };
  }

  return [
    {
      method: "POST",
      pattern: "/api/attachments",
      handler: (context) => attachSheet(requireServices(), context),
    },
    {
      method: "POST",
      pattern: "/api/chapters/:chapterId/to-sheet",
      handler: (context) => chapterToSheet(requireServices(), context),
    },
    {
      method: "POST",
      pattern: "/api/operations/:operationId/undo",
      handler: (context) => undoOperation(requireServices(), context),
    },
  ];
}

/**
 * Сужает цель из контракта до входного типа сервиса: необязательные названия
 * передаются только при наличии (exactOptionalPropertyTypes).
 */
function toTargetInput(target: AttachmentTarget): AttachmentTargetInput {
  if (target.kind === "chapter") {
    return { kind: "chapter", chapterId: target.chapterId };
  }
  if (target.kind === "newChapter") {
    return {
      kind: "newChapter",
      bookId: target.bookId,
      ...(target.title === undefined ? {} : { title: target.title }),
    };
  }
  return {
    kind: "newBook",
    ...(target.bookTitle === undefined ? {} : { bookTitle: target.bookTitle }),
    ...(target.chapterTitle === undefined
      ? {}
      : { chapterTitle: target.chapterTitle }),
  };
}

/** Разрешает цель листа в DTO с названиями книги/главы (как в списке листов). */
async function resolveTextTarget(
  ownerId: string,
  chapters: ChapterService,
  text: DictationText,
): Promise<{
  bookId: string;
  bookTitle: string;
  chapterId: string;
  chapterTitle: string;
} | null> {
  const chapterId = text.targetChapterId;
  if (chapterId === null) {
    return null;
  }
  try {
    const context = await chapters.getChapterContext(ownerId, chapterId);
    return {
      bookId: context.book.id,
      bookTitle: context.book.title,
      chapterId: context.chapter.id,
      chapterTitle: context.chapter.title,
    };
  } catch (error) {
    if (error instanceof NotFoundError) {
      return null;
    }
    throw error;
  }
}

/**
 * `POST /api/chapters/:chapterId/to-sheet` (specs/011-sofia-desk, T-008):
 * возврат главы листом с опциональным удалением главы. Владелец — из
 * `initData`; `Idempotency-Key` обязателен и обрабатывается роутером. Пустая
 * глава — `409 chapter_empty`, чужая/несуществующая/невалидный id — `404`.
 * В ответе нет `ownerId`, а необязательный `session` даёт актуальные активные
 * книгу и главу автора после удаления.
 */
async function chapterToSheet(
  services: HandlerServices,
  context: ApiRequestContext,
): Promise<{ status: number; body: ChapterToSheetResponse }> {
  const parsedId = chapterIdParamSchema.safeParse(context.params["chapterId"]);
  if (!parsedId.success) {
    throw new ApiError(404, "not_found", NOT_FOUND_MESSAGE);
  }
  const input = parseApiInput(
    chapterToSheetRequestSchema,
    await context.jsonBody(),
  );
  const author = await context.author();
  let result;
  try {
    result = await services.attachments.toSheet(author.id, parsedId.data, {
      removeChapter: input.removeChapter,
    });
  } catch (error) {
    if (error instanceof ChapterEmptyError) {
      throw new ApiError(409, "chapter_empty", CHAPTER_TO_SHEET_EMPTY_MESSAGE);
    }
    throw error;
  }
  const [activeBook, structure, session] = await Promise.all([
    services.books.getActiveBook(author.id),
    services.chapters.getStructure(author.id, result.book.id),
    services.session === undefined
      ? Promise.resolve(undefined)
      : services.session.getSession(context.identity),
  ]);
  if (structure === null) {
    throw new ApiError(404, "not_found", NOT_FOUND_MESSAGE);
  }
  const body: ChapterToSheetResponse = {
    operationId: result.operationId,
    text: toApiDictationTextDetail(result.sheet, null),
    chapterDeleted: result.chapterDeleted,
    chapterStructure: toApiChapterStructure(structure, activeBook?.id ?? null),
    ...(session === undefined ? {} : { session }),
  };
  return { status: 200, body };
}

/** `POST /api/attachments`: лист прикрепляется атомарно одной операцией. */
async function attachSheet(
  services: HandlerServices,
  context: ApiRequestContext,
): Promise<ApiResponse> {
  const input = parseApiInput(
    attachmentRequestSchema,
    await context.jsonBody(),
  );
  const author = await context.author();
  let result;
  try {
    result = await services.attachments.attach(author.id, {
      textId: input.textId,
      variant: input.variant,
      target: toTargetInput(input.target),
    });
  } catch (error) {
    throw mapAttachError(error);
  }
  const [activeBook, target] = await Promise.all([
    services.books.getActiveBook(author.id),
    resolveTextTarget(author.id, services.chapters, result.text),
  ]);
  const body: AttachSheetResponse = {
    operationId: result.operationId,
    chapter: toApiChapterText(result.chapter),
    book: toApiBook(result.book, activeBook?.id ?? null),
    text: toApiDictationTextDetail(result.text, target),
    created: result.created,
  };
  return { status: 200, body };
}

/** `POST /api/operations/:operationId/undo`: откат операции владельца по CAS. */
async function undoOperation(
  services: HandlerServices,
  context: ApiRequestContext,
): Promise<ApiResponse> {
  const parsedId = operationIdParamSchema.safeParse(context.params["operationId"]);
  if (!parsedId.success) {
    throw new ApiError(404, "not_found", NOT_FOUND_MESSAGE);
  }
  const author = await context.author();
  let result;
  try {
    result = await services.attachments.undo(author.id, parsedId.data);
  } catch (error) {
    throw mapUndoError(error);
  }
  const activeBook = await services.books.getActiveBook(author.id);
  const [target, structure] = await Promise.all([
    result.text === null
      ? Promise.resolve(null)
      : resolveTextTarget(author.id, services.chapters, result.text),
    result.book === null
      ? Promise.resolve(null)
      : services.chapters.getStructure(author.id, result.book.id),
  ]);
  const body: UndoOperationResponse = {
    operationId: result.operationId,
    kind: result.kind,
    chapter: result.chapter === null ? null : toApiChapterText(result.chapter),
    book:
      result.book === null
        ? null
        : toApiBook(result.book, activeBook?.id ?? null),
    structure:
      structure === null
        ? null
        : toApiChapterStructure(structure, activeBook?.id ?? null),
    text:
      result.text === null
        ? null
        : toApiDictationTextDetail(result.text, target),
  };
  return { status: 200, body };
}

function mapAttachError(error: unknown): unknown {
  if (error instanceof FormatNotReadyError) {
    return new ApiError(
      409,
      "format_not_ready",
      DICTATION_FORMAT_NOT_READY_MESSAGE,
    );
  }
  if (error instanceof DictationTextNotFoundError) {
    return new ApiError(404, "not_found", NOT_FOUND_MESSAGE);
  }
  if (error instanceof EmptyDictationTextError) {
    return new ApiError(422, "empty_result", EMPTY_RESULT_MESSAGE);
  }
  if (error instanceof SheetAlreadyConfirmedError) {
    return new ApiError(
      409,
      "sheet_confirmed",
      ATTACHMENT_SHEET_CONFIRMED_MESSAGE,
    );
  }
  return error;
}

function mapUndoError(error: unknown): unknown {
  if (error instanceof ContentOperationNotFoundError) {
    return new ApiError(404, "not_found", NOT_FOUND_MESSAGE);
  }
  if (error instanceof AlreadyUndoneError) {
    return new ApiError(
      409,
      "already_undone",
      UNDO_OPERATION_ALREADY_UNDONE_MESSAGE,
    );
  }
  if (error instanceof UndoExpiredError) {
    return new ApiError(409, "undo_expired", UNDO_OPERATION_EXPIRED_MESSAGE);
  }
  if (error instanceof UndoConflictError) {
    return new ApiError(409, "undo_conflict", UNDO_OPERATION_CONFLICT_MESSAGE);
  }
  return error;
}

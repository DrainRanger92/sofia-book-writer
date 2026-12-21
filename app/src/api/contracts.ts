/**
 * Контракты JSON API TMA (specs/003-tma/plan.md §3–§4): `zod`-схемы запросов и
 * ответов, общие для HTTP-слоя и UI.
 *
 * Файл — единственный источник DTO книг и глав: сервер валидирует вход схемами
 * и собирает по ним ответы, а UI берёт отсюда только типы (`import type`),
 * поэтому бандл не тянет серверный код. Русские тексты ошибок лежат здесь же,
 * чтобы клиент и сервер показывали одинаковые сообщения.
 *
 * Каждая проверка схемы обязана иметь русское сообщение: HTTP-слой отдаёт
 * первое сообщение `zod` как текст ошибки `400`, а не технический код.
 */
import { z } from "zod";
import { MAX_VOICE_DURATION_SEC } from "../domain/audio.js";
import {
  DICTATION_TITLE_MAX_LENGTH,
  DICTATION_TITLE_TOO_LONG_MESSAGE,
} from "../domain/dictation-texts.js";
import {
  editPreviewFragmentSchema,
  type EditPreviewFragment,
} from "../domain/edit-preview.js";
import {
  EXPORT_FORMATS,
  EXPORT_SCOPES,
  type ExportFormat,
  type ExportScope,
} from "../domain/export.js";
import { SEARCH_QUERY_MAX_LENGTH } from "../domain/search.js";
import { TITLE_MAX_LENGTH } from "../domain/title.js";

/** Предел названия книги/главы — тот же, что у схемы БД (`char_length(btrim(...))`). */
export const BOOK_TITLE_MAX_LENGTH = TITLE_MAX_LENGTH;

/** Предел длительности загрузки TMA: те же 3600 с, что и у голосового бота. */
export const MAX_AUDIO_UPLOAD_DURATION_SEC = MAX_VOICE_DURATION_SEC;

export const BOOK_TITLE_REQUIRED_MESSAGE = "Введите название книги.";
export const BOOK_TITLE_TOO_LONG_MESSAGE = `Название книги длиннее ${BOOK_TITLE_MAX_LENGTH} символов.`;
export const INVALID_REQUEST_MESSAGE = "Некорректный запрос.";

/**
 * `{ title }` создания книги: 1…200 символов после `trim`. Перевод строки не
 * запрещён отдельной проверкой — сервис схлопывает пробелы, поэтому название с
 * переносом становится одной строкой, а не ломает список книг.
 */
export const bookTitleSchema = z
  .string({ error: BOOK_TITLE_REQUIRED_MESSAGE })
  .trim()
  .min(1, BOOK_TITLE_REQUIRED_MESSAGE)
  .refine(
    (title) => [...title].length <= BOOK_TITLE_MAX_LENGTH,
    BOOK_TITLE_TOO_LONG_MESSAGE,
  );

export const createBookRequestSchema = z.object(
  { title: bookTitleSchema },
  { error: INVALID_REQUEST_MESSAGE },
);

export type CreateBookRequest = z.output<typeof createBookRequestSchema>;

/**
 * `{ title }` переименования книги: та же проверка названия, что у создания
 * (1…200 символов после `trim`; перевод строки схлопывает сервис).
 */
export const renameBookRequestSchema = createBookRequestSchema;

export type RenameBookRequest = z.output<typeof renameBookRequestSchema>;

/** Параметр пути `:bookId`; невалидный UUID обрабатывается как «не найдено». */
export const bookIdParamSchema = z.string().uuid();

/** Книга в ответе API: признак активной считается по `author_settings`. */
export const apiBookSchema = z.object({
  id: z.string().uuid(),
  title: z.string().min(1),
  /** `true` — книга активна у этого автора прямо сейчас. */
  isActive: z.boolean(),
  /** Момент создания в ISO 8601 (UTC); нужен UI для порядка в списке. */
  createdAt: z.string(),
});

export type ApiBook = z.output<typeof apiBookSchema>;

/** `GET /api/books`: книги только владельца и id активной книги. */
export const booksResponseSchema = z.object({
  books: z.array(apiBookSchema),
  activeBookId: z.string().uuid().nullable(),
});

export type BooksResponse = z.output<typeof booksResponseSchema>;

/**
 * Ответ создания и переключения: созданная/выбранная книга и активная книга.
 * Сервис всегда делает созданную книгу активной, поэтому `activeBookId`
 * совпадает с `book.id`; поле остаётся явным, чтобы UI обновлял кэш одним
 * присваиванием.
 */
export const bookResponseSchema = z.object({
  book: apiBookSchema,
  activeBookId: z.string().uuid(),
});

export type BookResponse = z.output<typeof bookResponseSchema>;

/**
 * `PATCH /api/books/:bookId`: переименованная книга с фактическим `isActive`
 * (признак берётся из `author_settings` и не меняется переименованием).
 */
export const renameBookResponseSchema = z.object({
  book: apiBookSchema,
});

export type RenameBookResponse = z.output<typeof renameBookResponseSchema>;

/**
 * Контракты глав (T-004): название, структура книги, создание/переименование,
 * перестановка и выбор активной главы.
 *
 * В отличие от названия книги, название главы обязано быть одной строкой:
 * перевод строки в заголовке раздела рукописи создаёт поддельную структуру в
 * экспорте, поэтому проверка отвергает его до сервиса и до записи в базу.
 */
export const CHAPTER_TITLE_REQUIRED_MESSAGE = "Введите название главы.";
export const CHAPTER_TITLE_SINGLE_LINE_MESSAGE =
  "Название главы должно быть в одну строку.";
export const CHAPTER_TITLE_TOO_LONG_MESSAGE = `Название главы длиннее ${BOOK_TITLE_MAX_LENGTH} символов.`;
export const MOVE_DIRECTION_MESSAGE =
  "Направление перестановки — up или down.";

/**
 * Название главы: одна строка 1…200 символов. Перевод строки проверяется на
 * исходном значении (до `trim`), чтобы «Глава\nвторая» не стала валидной после
 * обрезки.
 */
export const chapterTitleSchema = z
  .string({ error: CHAPTER_TITLE_REQUIRED_MESSAGE })
  .refine(
    (title) => !/[\r\n]/u.test(title),
    CHAPTER_TITLE_SINGLE_LINE_MESSAGE,
  )
  .trim()
  .min(1, CHAPTER_TITLE_REQUIRED_MESSAGE)
  .refine(
    (title) => [...title].length <= BOOK_TITLE_MAX_LENGTH,
    CHAPTER_TITLE_TOO_LONG_MESSAGE,
  );

/** `{ title }` создания и переименования главы; схема одна у `POST` и `PATCH`. */
export const chapterTitleRequestSchema = z.object(
  { title: chapterTitleSchema },
  { error: INVALID_REQUEST_MESSAGE },
);

export type ChapterTitleRequest = z.output<typeof chapterTitleRequestSchema>;

/** Параметр пути `:chapterId`; невалидный UUID обрабатывается как «не найдено». */
export const chapterIdParamSchema = z.string().uuid();

/** `POST /api/chapters/:chapterId/move`: направление перестановки. */
export const moveChapterRequestSchema = z.object(
  {
    direction: z.enum(["up", "down"], { error: MOVE_DIRECTION_MESSAGE }),
  },
  { error: INVALID_REQUEST_MESSAGE },
);

export type MoveChapterRequest = z.output<typeof moveChapterRequestSchema>;

/**
 * Перенос главы в другую книгу (specs/011-sofia-desk, T-006):
 * `POST /api/chapters/:chapterId/move-to-book` с `{ targetBookId }` и
 * обязательным `Idempotency-Key`.
 *
 * Владелец главы и целевой книги проверяется сервисом: чужая или
 * несуществующая книга/глава даёт прежний `404 not_found`. Перенос в ту же
 * книгу — `400 validation_error` с русским текстом. Успех возвращает структуры
 * исходной и целевой книг с позициями `0…N-1`, объёмами и активными id,
 * перенесённую главу и активную книгу автора; `ownerId` в ответе нет.
 */
export const MOVE_TO_BOOK_TARGET_MESSAGE = "Выберите книгу для переноса.";
export const MOVE_TO_BOOK_TARGET_INVALID_MESSAGE =
  "Некорректный идентификатор книги.";
export const MOVE_TO_BOOK_SAME_BOOK_MESSAGE = "Глава уже в этой книге.";

export const moveChapterToBookRequestSchema = z.object(
  {
    targetBookId: z
      .string({ error: MOVE_TO_BOOK_TARGET_MESSAGE })
      .uuid(MOVE_TO_BOOK_TARGET_INVALID_MESSAGE),
  },
  { error: INVALID_REQUEST_MESSAGE },
);

export type MoveChapterToBookRequest = z.output<
  typeof moveChapterToBookRequestSchema
>;

/** Глава в структуре: без текста, с позицией и объёмом в словах. */
export const apiChapterSummarySchema = z.object({
  id: z.string().uuid(),
  title: z.string().min(1),
  /** Позиция 0…N-1: порядок глав в книге непрерывен. */
  position: z.number().int().nonnegative(),
  wordCount: z.number().int().nonnegative(),
});

export type ApiChapterSummary = z.output<typeof apiChapterSummarySchema>;

/**
 * Структура книги: главы по `position`, объём каждой и итог по книге.
 * `book.isActive` — выбрана ли эта книга у автора; `activeChapterId` — активная
 * глава именно этой книги (в `book_settings`), `null` — главу ещё не выбирали.
 */
export const chapterStructureSchema = z.object({
  book: apiBookSchema,
  activeChapterId: z.string().uuid().nullable(),
  chapters: z.array(apiChapterSummarySchema),
  totalWords: z.number().int().nonnegative(),
});

export type ChapterStructure = z.output<typeof chapterStructureSchema>;

/** `POST /api/books/:bookId/chapters`: созданная глава и обновлённая структура. */
export const chapterCreatedResponseSchema = z.object({
  structure: chapterStructureSchema,
  chapter: apiChapterSummarySchema,
});

export type ChapterCreatedResponse = z.output<
  typeof chapterCreatedResponseSchema
>;

/** Ответ переименования и перестановки: только актуальная структура. */
export const chapterStructureResponseSchema = z.object({
  structure: chapterStructureSchema,
});

export type ChapterStructureResponse = z.output<
  typeof chapterStructureResponseSchema
>;

/** `POST /api/chapters/:chapterId/activate`: выбор и структура с новым выбором. */
export const chapterActivatedResponseSchema = z.object({
  structure: chapterStructureSchema,
  activeChapterId: z.string().uuid(),
});

export type ChapterActivatedResponse = z.output<
  typeof chapterActivatedResponseSchema
>;

/**
 * `POST /api/chapters/:chapterId/move-to-book`: структуры исходной и целевой
 * книг после перенумерации, перенесённая глава (позиция в целевой книге и
 * объём) и активная книга автора после согласования активных настроек.
 */
export const moveChapterToBookResponseSchema = z.object({
  sourceBook: chapterStructureSchema,
  targetBook: chapterStructureSchema,
  chapter: apiChapterSummarySchema,
  activeBookId: z.string().uuid().nullable(),
});

export type MoveChapterToBookResponse = z.output<
  typeof moveChapterToBookResponseSchema
>;

/**
 * Глава с полным текстом для экрана «Глава» (T-005).
 *
 * В отличие от `apiChapterSummarySchema` здесь есть весь канонический текст
 * главы (`chapters.text`), а не фрагмент: экран только читает рукопись, поэтому
 * обрезка, `…` и лимит длины не применяются. Пустая глава — `text: ""` и
 * `wordCount: 0`, а не отсутствие поля.
 *
 * `updatedAt` — момент последнего изменения содержимого в ISO 8601 (UTC):
 * нужен ручной правке для CAS (`PATCH /api/chapters/:chapterId/text`), чтобы
 * не перезаписать более новый текст. Служебных полей БД (`bookId`, `createdAt`,
 * `ownerId`) в DTO по-прежнему нет.
 */
export const apiChapterTextSchema = z.object({
  id: z.string().uuid(),
  title: z.string().min(1),
  /** Позиция 0…N-1 в книге: экран показывает место главы. */
  position: z.number().int().nonnegative(),
  /** Полный текст главы без обрезки; переводы строк сохранены. */
  text: z.string(),
  wordCount: z.number().int().nonnegative(),
  /** Время последнего изменения содержимого в ISO 8601 (UTC). */
  updatedAt: z.string(),
});

export type ApiChapterText = z.output<typeof apiChapterTextSchema>;

/**
 * `GET /api/chapters/:chapterId`: книга главы, сама глава с текстом и активная
 * глава этой книги (`book_settings`); `activeChapterId: null` — выбор не сделан.
 *
 * `book.isActive` показывает, активна ли книга у автора: по явному id глава
 * читается и в неактивной книге. Аудио, правки и id владельца в ответ не входят.
 */
export const chapterTextResponseSchema = z.object({
  book: apiBookSchema,
  chapter: apiChapterTextSchema,
  activeChapterId: z.string().uuid().nullable(),
});

export type ChapterTextResponse = z.output<typeof chapterTextResponseSchema>;

/**
 * Ручная правка главы и абзаца (specs/011-sofia-desk, T-004):
 * `PATCH /api/chapters/:chapterId/text` без ИИ.
 *
 * Тело проверяется по `scope`: либо глава целиком (`text` — любая строка,
 * пустая допустима), либо один абзац с 0-based номером по `splitParagraphs`
 * (`paragraphText`; пустая/пробельная строка удаляет абзац). Актуальность
 * проверяет сервер по `expectedText` и `expectedUpdatedAt`: расхождение даёт
 * `409 chapter_changed` с русским текстом и ничего не меняет. Поле
 * `expectedUpdatedAt` приходит из DTO главы (`updatedAt`) строкой ISO 8601.
 */
export const CHAPTER_TEXT_SCOPE_MESSAGE =
  "Укажите, что изменить: главу или абзац.";
export const CHAPTER_TEXT_EXPECTED_TEXT_MESSAGE =
  "Не передан ожидаемый текст главы.";
export const CHAPTER_TEXT_EXPECTED_UPDATED_AT_MESSAGE =
  "Не передано время последнего изменения главы.";
export const CHAPTER_TEXT_INVALID_UPDATED_AT_MESSAGE =
  "Время последнего изменения главы должно быть в формате ISO 8601.";
export const CHAPTER_TEXT_BODY_MESSAGE = "Текст главы должен быть строкой.";
export const CHAPTER_TEXT_PARAGRAPH_INDEX_MESSAGE =
  "Номер абзаца для правки — целое число от 0.";
export const CHAPTER_TEXT_PARAGRAPH_TEXT_MESSAGE =
  "Текст абзаца должен быть строкой.";
export const CHAPTER_TEXT_CHANGED_MESSAGE =
  "Глава изменилась. Обновите её и повторите правку.";
export const CHAPTER_TEXT_PARAGRAPH_MISSING_MESSAGE =
  "Такого абзаца в главе нет. Обновите главу и повторите правку.";

const expectedUpdatedAtSchema = z
  .string({ error: CHAPTER_TEXT_EXPECTED_UPDATED_AT_MESSAGE })
  .refine(
    (value) => z.iso.datetime({ offset: true }).safeParse(value).success,
    CHAPTER_TEXT_INVALID_UPDATED_AT_MESSAGE,
  );

const chapterTextEditCommon = {
  expectedText: z.string({ error: CHAPTER_TEXT_EXPECTED_TEXT_MESSAGE }),
  expectedUpdatedAt: expectedUpdatedAtSchema,
};

export const chapterTextEditRequestSchema = z.discriminatedUnion(
  "scope",
  [
    z.object(
      {
        ...chapterTextEditCommon,
        scope: z.literal("chapter", { error: CHAPTER_TEXT_SCOPE_MESSAGE }),
        text: z.string({ error: CHAPTER_TEXT_BODY_MESSAGE }),
      },
      { error: INVALID_REQUEST_MESSAGE },
    ),
    z.object(
      {
        ...chapterTextEditCommon,
        scope: z.literal("paragraph", { error: CHAPTER_TEXT_SCOPE_MESSAGE }),
        paragraphIndex: z
          .number({ error: CHAPTER_TEXT_PARAGRAPH_INDEX_MESSAGE })
          .int(CHAPTER_TEXT_PARAGRAPH_INDEX_MESSAGE)
          .min(0, CHAPTER_TEXT_PARAGRAPH_INDEX_MESSAGE),
        paragraphText: z.string({ error: CHAPTER_TEXT_PARAGRAPH_TEXT_MESSAGE }),
      },
      { error: INVALID_REQUEST_MESSAGE },
    ),
  ],
  { error: CHAPTER_TEXT_SCOPE_MESSAGE },
);

export type ChapterTextEditRequest = z.output<
  typeof chapterTextEditRequestSchema
>;

/** Ответ ручной правки совпадает с `GET` главы: книга, глава и активная глава. */
export const chapterTextEditResponseSchema = chapterTextResponseSchema;

export type ChapterTextEditResponse = ChapterTextResponse;

/**
 * Диктовка TMA (T-010): голос телом запроса и текст.
 *
 * Голосовой запрос — сырое аудио, поэтому вместо JSON-схемы проверяются
 * заголовки: `Content-Type` (только `audio/webm`, `audio/mp4`, `audio/ogg`,
 * параметры `codecs` отбрасываются) и `X-Audio-Duration-Sec` (1…3600, из
 * таймера MediaRecorder). Пустое тело — отказ, а не пустая диктовка.
 *
 * Успешный ответ общий для голоса и текста: обновлённая глава с полным текстом
 * и объёмом, число добавленных слов и статус. Если активной главы нет, текст
 * сохраняется в `pending_dictations`, `chapter` равен `null`, а `pending`
 * сообщает TTL — его применяет `POST /api/dictation/pending/apply`.
 */
export const AUDIO_DURATION_HEADER = "x-audio-duration-sec";

export const DICTATION_TEXT_REQUIRED_MESSAGE = "Введите текст.";
export const AUDIO_DURATION_MESSAGE = `Длительность записи — от 1 до ${MAX_AUDIO_UPLOAD_DURATION_SEC} секунд.`;
export const AUDIO_MIME_MESSAGE =
  "Поддерживаются записи audio/webm, audio/mp4 и audio/ogg.";
export const AUDIO_EMPTY_MESSAGE = "Запись пустая. Попробуйте ещё раз.";
export const PENDING_CHAPTER_MESSAGE = "Выберите главу.";

/** Длительность голосовой загрузки: целые секунды 1…3600 из заголовка. */
export const audioDurationHeaderSchema = z.coerce
  .number({ error: AUDIO_DURATION_MESSAGE })
  .int(AUDIO_DURATION_MESSAGE)
  .min(1, AUDIO_DURATION_MESSAGE)
  .max(MAX_AUDIO_UPLOAD_DURATION_SEC, AUDIO_DURATION_MESSAGE);

/** `{ text }` текстовой диктовки: пустой текст — `400 validation_error`. */
export const dictationTextRequestSchema = z.object(
  {
    text: z
      .string({ error: DICTATION_TEXT_REQUIRED_MESSAGE })
      .trim()
      .min(1, DICTATION_TEXT_REQUIRED_MESSAGE),
  },
  { error: INVALID_REQUEST_MESSAGE },
);

export type DictationTextRequest = z.output<typeof dictationTextRequestSchema>;

/** Итог успешной диктовки: текст в главе или в `pending_dictations`. */
export const dictationOutcomeSchema = z.enum(["ok", "pending"]);

export type DictationOutcome = z.output<typeof dictationOutcomeSchema>;

/** Русское предупреждение о сохранении текста без форматирования (квота LLM). */
export const DICTATION_QUOTA_NOTICE =
  "Дневная квота форматирования исчерпана — текст сохранён без форматирования.";

/** Отложенный текст в ответе: когда истекает TTL и сколько в нём слов. */
export const pendingDictationInfoSchema = z.object({
  expiresAt: z.string(),
  words: z.number().int().nonnegative(),
});

export type PendingDictationInfo = z.output<typeof pendingDictationInfoSchema>;

/**
 * Ответ `POST /api/dictation/text`: `chapter` — обновлённая глава при
 * `status: "ok"`, `pending` — сохранённый текст при `status: "pending"`.
 * Голос TMA (`POST /api/dictation/audio`) отвечает только ASR-текстом —
 * см. `dictationAudioResponseSchema`.
 *
 * Деградация форматирования (T-035): при исчерпанной дневной квоте LLM ответ
 * остаётся `200`, но несёт `formatted: false` и русское `notice` — текст уже
 * сохранён в главе или в `pending` без форматирования. Обычный успех —
 * `formatted: true`, `notice: null`; ошибки ASR/LLM по-прежнему `502`.
 */
export const dictationResponseSchema = z.object({
  status: dictationOutcomeSchema,
  addedWords: z.number().int().nonnegative(),
  chapter: apiChapterTextSchema.nullable(),
  pending: pendingDictationInfoSchema.nullable(),
  formatted: z.boolean(),
  notice: z.string().nullable(),
});

export type DictationResponse = z.output<typeof dictationResponseSchema>;

/** `GET /api/dictation/pending`: есть ли у автора отложенный текст. */
export const pendingDictationStateSchema = z.object({
  kind: z.enum(["none", "active", "expired"]),
  /** Когда текст перестанет применяться; `null` — текста нет. */
  expiresAt: z.string().nullable(),
});

export type PendingDictationState = z.output<typeof pendingDictationStateSchema>;

/** `POST /api/dictation/pending/apply`: глава, к которой применяется текст. */
export const pendingApplyRequestSchema = z.object(
  { chapterId: z.string({ error: PENDING_CHAPTER_MESSAGE }).uuid(PENDING_CHAPTER_MESSAGE) },
  { error: INVALID_REQUEST_MESSAGE },
);

export type PendingApplyRequest = z.output<typeof pendingApplyRequestSchema>;

/**
 * Ответ применения отложенного текста: `applied` возвращает обновлённую главу,
 * `expired` — просроченный TTL (глава не менялась), `none` — применять нечего
 * (уже применено или текста не было).
 */
export const pendingApplyResponseSchema = z.object({
  kind: z.enum(["applied", "expired", "none"]),
  chapter: apiChapterTextSchema.nullable(),
  addedWords: z.number().int().nonnegative(),
  expiresAt: z.string().nullable(),
});

export type PendingApplyResponse = z.output<typeof pendingApplyResponseSchema>;

/**
 * Правки TMA (T-011): инструкция голосом или текстом и предпросмотр.
 *
 * `POST /api/edits/text|audio` строит план для активной главы, сохраняет его как
 * `proposed` и возвращает только `summary` и затронутый фрагмент — полный текст
 * главы (и `chapters.text`) до подтверждения не меняется и наружу не отдаётся.
 * `GET /api/edits/:editId` возвращает тот же предпросмотр после перезагрузки
 * страницы: фрагмент детерминированно считается по сохранённому плану.
 */
export const EDIT_INSTRUCTION_REQUIRED_MESSAGE = "Опишите, что изменить в главе.";
export const EDIT_INSTRUCTION_MAX_LENGTH = 2000;
export const EDIT_INSTRUCTION_TOO_LONG_MESSAGE = `Инструкция правки длиннее ${EDIT_INSTRUCTION_MAX_LENGTH} символов.`;

/**
 * Область правки абзаца (009/T-005): 0-based индекс абзаца главы.
 *
 * Текстовый запрос передаёт `paragraphIndex` в теле, голосовой — заголовком
 * `X-Edit-Paragraph-Index` (проверяется до чтения тела). Значение — целое ≥ 0;
 * схема даёт `400 validation_error` с русским текстом, а отсутствие абзаца в
 * главе проверяет сервис по `splitParagraphs(chapter.text)`.
 */
export const EDIT_PARAGRAPH_INDEX_HEADER = "x-edit-paragraph-index";
export const EDIT_PARAGRAPH_INDEX_MESSAGE =
  "Номер абзаца для правки — целое число от 0.";
export const EDIT_PARAGRAPH_NOT_FOUND_MESSAGE =
  "Такого абзаца в главе нет. Обновите главу и выберите абзац заново.";
export const EDIT_SCOPE_VIOLATION_MESSAGE =
  "Правка абзаца не может изменить другие абзацы или структуру главы. Глава не изменена.";

/** Заголовок голосовой правки: строка с целым числом ≥ 0. */
export const editParagraphIndexHeaderSchema = z
  .string({ error: EDIT_PARAGRAPH_INDEX_MESSAGE })
  .regex(/^[0-9]+$/u, EDIT_PARAGRAPH_INDEX_MESSAGE)
  .transform((value) => Number(value))
  .refine(
    (value) => Number.isSafeInteger(value),
    EDIT_PARAGRAPH_INDEX_MESSAGE,
  );

/** `{ instruction, paragraphIndex? }` правки: одна строка или абзац, пустая — `400`. */
export const editInstructionRequestSchema = z.object(
  {
    instruction: z
      .string({ error: EDIT_INSTRUCTION_REQUIRED_MESSAGE })
      .trim()
      .min(1, EDIT_INSTRUCTION_REQUIRED_MESSAGE)
      .refine(
        (instruction) => [...instruction].length <= EDIT_INSTRUCTION_MAX_LENGTH,
        EDIT_INSTRUCTION_TOO_LONG_MESSAGE,
      ),
    paragraphIndex: z
      .number({ error: EDIT_PARAGRAPH_INDEX_MESSAGE })
      .int(EDIT_PARAGRAPH_INDEX_MESSAGE)
      .min(0, EDIT_PARAGRAPH_INDEX_MESSAGE)
      .optional(),
  },
  { error: INVALID_REQUEST_MESSAGE },
);

export type EditInstructionRequest = z.output<typeof editInstructionRequestSchema>;

/** Параметр пути `:editId`; невалидный UUID обрабатывается как «не найдено». */
export const editIdParamSchema = z.string().uuid();

/** Затронутый абзац правки: `before` и `after` — его текст до и после плана. */
export { editPreviewFragmentSchema };
export type { EditPreviewFragment };

/**
 * Ответ `POST /api/edits/text|audio` и `GET /api/edits/:editId`: идентификатор
 * правки, название главы, краткое описание плана и один затронутый абзац.
 */
export const editPreviewResponseSchema = z.object({
  editId: z.string().uuid(),
  chapterTitle: z.string().min(1),
  summary: z.string().min(1),
  fragment: editPreviewFragmentSchema,
});

export type EditPreviewResponse = z.output<typeof editPreviewResponseSchema>;

/**
 * Решение по правке TMA (T-012): применение, отказ и отмена последней правки.
 *
 * Применение и отмена идут одной транзакцией с блокировкой главы, поэтому в
 * ответе — только обновлённая глава владельца с полным текстом и объёмом; других
 * абзацев рукописи, плана и инструкции в нём нет. Отказ текст не меняет и
 * возвращает один статус. Повтор решения и устаревший план — `409`
 * (`edit_already_decided`, `edit_stale`), чужая правка — `404 not_found`.
 */
export const editApplyResponseSchema = z.object({
  kind: z.literal("applied"),
  /** Глава сразу после применения: актуальный текст и пересчитанный объём. */
  chapter: apiChapterTextSchema,
});

export type EditApplyResponse = z.output<typeof editApplyResponseSchema>;

/** `POST /api/edits/:editId/reject`: решение принято, текст главы не менялся. */
export const editRejectResponseSchema = z.object({
  kind: z.literal("rejected"),
});

export type EditRejectResponse = z.output<typeof editRejectResponseSchema>;

/** `POST /api/edits/undo`: восстановленная глава и объём её прежнего текста. */
export const editUndoResponseSchema = z.object({
  kind: z.literal("undone"),
  chapter: apiChapterTextSchema,
  /** Сколько слов вернулось в главу (объём `before_text`). */
  restoredWords: z.number().int().nonnegative(),
});

export type EditUndoResponse = z.output<typeof editUndoResponseSchema>;

/**
 * Экспорт TMA (T-013): `POST /api/export` отправляет файл в личный чат автора.
 *
 * TMA выбирает только цель и формат: `scope: "book"|"chapter"|"sheet"`,
 * `targetId` и `format: "markdown"|"docx"`. Владелец берётся из проверенной
 * подписи, поэтому `ownerId` в теле нет. Успех возвращает имя файла и формат,
 * но не содержимое: файл приходит в чат бота, и мини-приложение его не
 * скачивает. Пустая книга — отдельный результат с готовым сообщением для UI,
 * без пустого файла.
 */
export const EXPORT_SCOPE_MESSAGE =
  "Выберите, что экспортировать: книгу, главу или лист.";
export const EXPORT_TARGET_MESSAGE = "Выберите книгу, главу или лист.";
export const EXPORT_FORMAT_MESSAGE = "Выберите формат: Markdown или DOCX.";

/** Что экспортируем: всю книгу, одну главу или один лист. */
export const exportScopeSchema = z.enum(EXPORT_SCOPES, {
  error: EXPORT_SCOPE_MESSAGE,
});

/** Тип цели совпадает с доменным `ExportScope`, а не дублирует литералы. */
export type ApiExportScope = ExportScope;

/**
 * Формат файла; значения берутся из доменного `EXPORT_FORMATS`, поэтому новый
 * формат нельзя добавить в API, не добавив рендерер в реестр.
 */
export const exportFormatSchema = z.enum(EXPORT_FORMATS, {
  error: EXPORT_FORMAT_MESSAGE,
});

export type ApiExportFormat = ExportFormat;

/**
 * Идентификатор цели экспорта. Не-UUID проверяется обработчиком и даёт тот же
 * `404 not_found`, что чужая книга/глава: клиент не узнаёт, существует ли id и
 * верного ли он формата.
 */
export const exportTargetIdSchema = z.string().uuid();

/** Тело `POST /api/export`: цель и формат, без владельца и служебных полей. */
export const exportRequestSchema = z.object(
  {
    scope: exportScopeSchema,
    targetId: z
      .string({ error: EXPORT_TARGET_MESSAGE })
      .min(1, EXPORT_TARGET_MESSAGE),
    format: exportFormatSchema,
  },
  { error: INVALID_REQUEST_MESSAGE },
);

export type ExportRequest = z.output<typeof exportRequestSchema>;

/** Файл отправлен в чат бота: только имя и формат, без байтов и MIME. */
export const exportSentResponseSchema = z.object({
  kind: z.literal("sent"),
  filename: z.string().min(1),
  format: exportFormatSchema,
});

export type ExportSentResponse = z.output<typeof exportSentResponseSchema>;

/** Пустая книга: готовое сообщение для TMA, файл и сообщение в чат не создаются. */
export const exportEmptyBookResponseSchema = z.object({
  kind: z.literal("empty-book"),
  message: z.string().min(1),
});

export type ExportEmptyBookResponse = z.output<
  typeof exportEmptyBookResponseSchema
>;

/** Ответ `POST /api/export`: отправлено или пустая книга. */
export const exportResponseSchema = z.discriminatedUnion("kind", [
  exportSentResponseSchema,
  exportEmptyBookResponseSchema,
]);

export type ExportResponse = z.output<typeof exportResponseSchema>;

/**
 * Не подтверждённые голосовые тексты и черновики (specs/007-dictation-drafts/
 * plan.md §6.2).
 *
 * Список отдаёт только превью (первые 200 символов), состояние, этап
 * форматирования и цель; полный `rawText`/`formattedText` доступен лишь в
 * деталях владельца. Владелец в схемах отсутствует: он берётся из проверенной
 * подписи `initData` на HTTP-границе, а не из тела или query.
 */
export const DICTATION_TEXT_PREVIEW_LENGTH = 200;
export const DICTATION_TEXT_ID_MESSAGE = "Некорректный идентификатор текста.";
export const DICTATION_TEXT_CHAPTER_ID_MESSAGE =
  "Некорректный идентификатор главы.";
export const DICTATION_TEXT_VARIANT_MESSAGE =
  "Выберите вариант текста: исходный или отформатированный.";
export const DICTATION_FORMAT_NOT_READY_MESSAGE =
  "Отформатированный текст ещё не готов.";

/**
 * Название черновика (specs/009-tma-prototype-redesign, 009/T-002).
 *
 * Предел и русское сообщение о превышении — доменные: `rename` нормализует
 * название после `trim` (пустое → `null`) и проверяет 0…200 code points.
 * Схема запроса отвечает только за форму `{ title: string | null }`, а длина
 * проверяется сервисом, чтобы превышение дало код `title_too_long`.
 */
export { DICTATION_TITLE_MAX_LENGTH, DICTATION_TITLE_TOO_LONG_MESSAGE };

export const DICTATION_TITLE_TYPE_MESSAGE =
  "Название черновика должно быть строкой или пустым.";
export const DICTATION_SEARCH_QUERY_TOO_LONG_MESSAGE =
  "Строка поиска не длиннее 200 символов.";
export const DICTATION_SEARCH_QUERY_TYPE_MESSAGE =
  "Строка поиска должна быть строкой.";

/** `PATCH /api/dictation/texts/:textId`: `{ title: string | null }`, поле обязательно. */
export const dictationTextTitleRequestSchema = z.object(
  {
    title: z
      .string({ error: DICTATION_TITLE_TYPE_MESSAGE })
      .nullable(),
  },
  { error: INVALID_REQUEST_MESSAGE },
);

export type DictationTextTitleRequest = z.output<
  typeof dictationTextTitleRequestSchema
>;

/**
 * Query `GET /api/dictation/texts`: `q` необязателен, обрезается по краям и
 * может быть пустым (тогда отдаётся весь активный список). Длиннее 200 code
 * points после `trim` — `400 validation_error` с русским сообщением.
 */
export const dictationTextsListQuerySchema = z.object(
  {
    q: z
      .string({ error: DICTATION_SEARCH_QUERY_TYPE_MESSAGE })
      .trim()
      .refine(
        (query) => [...query].length <= DICTATION_TITLE_MAX_LENGTH,
        DICTATION_SEARCH_QUERY_TOO_LONG_MESSAGE,
      )
      .optional(),
  },
  { error: INVALID_REQUEST_MESSAGE },
);

export type DictationTextsListQuery = z.output<
  typeof dictationTextsListQuerySchema
>;

/** Состояние записи: не подтверждённый текст или черновик. */
export const dictationTextStateSchema = z.enum(["unconfirmed", "draft"]);

export type ApiDictationTextState = z.output<typeof dictationTextStateSchema>;

/** Этап фонового форматирования записи. */
export const dictationFormatStatusSchema = z.enum([
  "idle",
  "queued",
  "running",
  "ready",
  "failed",
]);

export type ApiDictationFormatStatus = z.output<
  typeof dictationFormatStatusSchema
>;

/** Вариант текста, который автор подтверждает к записи в главу. */
export const dictationTextVariantSchema = z.enum(["raw", "formatted"], {
  error: DICTATION_TEXT_VARIANT_MESSAGE,
});

export type ApiDictationTextVariant = z.output<
  typeof dictationTextVariantSchema
>;

/** Параметр пути `:textId`: невалидный UUID — `400 validation_error`. */
export const dictationTextIdParamSchema = z
  .string({ error: DICTATION_TEXT_ID_MESSAGE })
  .uuid(DICTATION_TEXT_ID_MESSAGE);

/**
 * Целевая книга и глава записи (на момент диктовки). `null` — цели нет или
 * глава/книга удалена: подтверждение без явной главы сохранит текст черновиком.
 */
export const dictationTextTargetSchema = z.object({
  bookId: z.string().uuid(),
  bookTitle: z.string().min(1),
  chapterId: z.string().uuid(),
  chapterTitle: z.string().min(1),
});

export type DictationTextTarget = z.output<typeof dictationTextTargetSchema>;

/** Элемент списка: превью вместо полного текста, без `ownerId` и служебных полей. */
export const dictationTextListItemSchema = z.object({
  id: z.string().uuid(),
  /** Название черновика после нормализации; `null` — название не задано. */
  title: z.string().nullable(),
  state: dictationTextStateSchema,
  formatStatus: dictationFormatStatusSchema,
  preview: z.string(),
  hasFormatted: z.boolean(),
  target: dictationTextTargetSchema.nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export type DictationTextListItem = z.output<typeof dictationTextListItemSchema>;

/** Детали записи владельца: полный сырой и, если готов, отформатированный текст. */
export const dictationTextDetailSchema = z.object({
  id: z.string().uuid(),
  /** Название черновика после нормализации; `null` — название не задано. */
  title: z.string().nullable(),
  state: dictationTextStateSchema,
  formatStatus: dictationFormatStatusSchema,
  rawText: z.string(),
  formattedText: z.string().nullable(),
  target: dictationTextTargetSchema.nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export type DictationTextDetail = z.output<typeof dictationTextDetailSchema>;

/**
 * Ответ `POST /api/dictation/audio` (specs/007-dictation-drafts/plan.md §6.1):
 * только результат ASR. Сервер сохранил распознанный текст как не подтверждённый
 * в `dictation_texts` и вернул его детали; LLM не вызывался, глава, фрагменты и
 * `pending_dictations` не изменились.
 */
export const dictationAudioResponseSchema = z.object({
  status: z.literal("recognized"),
  text: dictationTextDetailSchema,
});

export type DictationAudioResponse = z.output<typeof dictationAudioResponseSchema>;

/** `GET /api/dictation/texts`: активные записи владельца, новые первыми. */
export const dictationTextsListResponseSchema = z.object({
  items: z.array(dictationTextListItemSchema),
});

export type DictationTextsListResponse = z.output<
  typeof dictationTextsListResponseSchema
>;

/** `GET /api/dictation/texts/:textId` и ответы действий с одним текстом. */
export const dictationTextDetailResponseSchema = z.object({
  text: dictationTextDetailSchema,
});

export type DictationTextDetailResponse = z.output<
  typeof dictationTextDetailResponseSchema
>;

/**
 * Ручная правка текста листа (specs/011-sofia-desk, T-005):
 * `PATCH /api/dictation/texts/:textId/text` без ИИ.
 *
 * Тело `{ variant, text, expectedText, expectedUpdatedAt }`: `variant` выбирает
 * вариант «Как сказал» (`raw`) или «Отформатировал» (`formatted`). Пустой и
 * пробельный `text` отвергает сервис с `400 sheet_empty`; `formatted` возможен
 * только при готовом непустом `formatted_text` (иначе `400 formatted_not_ready`).
 * Актуальность проверяется по `expectedText` выбранного варианта и
 * `expectedUpdatedAt` (ISO 8601): расхождение даёт `409 sheet_changed` и ничего
 * не меняет. Ответ — `200 { text }` по существующему DTO деталей с новым
 * `updatedAt`.
 */
export const DICTATION_TEXT_EXPECTED_TEXT_MESSAGE =
  "Не передан ожидаемый текст листа.";
export const DICTATION_TEXT_EXPECTED_UPDATED_AT_MESSAGE =
  "Не передано время последнего изменения листа.";
export const DICTATION_TEXT_INVALID_UPDATED_AT_MESSAGE =
  "Время последнего изменения листа должно быть в формате ISO 8601.";
export const DICTATION_TEXT_BODY_MESSAGE = "Текст листа должен быть строкой.";
export const DICTATION_TEXT_EMPTY_MESSAGE = "Лист не может быть пустым";
export const DICTATION_TEXT_CHANGED_MESSAGE =
  "Лист изменился. Обновите его и повторите правку.";

const dictationTextEditExpectedUpdatedAtSchema = z
  .string({ error: DICTATION_TEXT_EXPECTED_UPDATED_AT_MESSAGE })
  .refine(
    (value) => z.iso.datetime({ offset: true }).safeParse(value).success,
    DICTATION_TEXT_INVALID_UPDATED_AT_MESSAGE,
  );

export const dictationTextEditRequestSchema = z.object(
  {
    variant: dictationTextVariantSchema,
    text: z.string({ error: DICTATION_TEXT_BODY_MESSAGE }),
    expectedText: z.string({ error: DICTATION_TEXT_EXPECTED_TEXT_MESSAGE }),
    expectedUpdatedAt: dictationTextEditExpectedUpdatedAtSchema,
  },
  { error: INVALID_REQUEST_MESSAGE },
);

export type DictationTextEditRequest = z.output<
  typeof dictationTextEditRequestSchema
>;

/** Ответ ручной правки листа: детали записи владельца по существующему DTO. */
export const dictationTextEditResponseSchema = dictationTextDetailResponseSchema;

export type DictationTextEditResponse = DictationTextDetailResponse;

/**
 * `POST /api/dictation/texts/:textId/format`: тела нет, запрос пустой.
 * Повтор после `failed`/`ready` снова ставит задачу, `queued`/`running`
 * возвращается без второй задачи.
 */
export const dictationTextFormatRequestSchema = z.object(
  {},
  { error: INVALID_REQUEST_MESSAGE },
);

export type DictationTextFormatRequest = z.output<
  typeof dictationTextFormatRequestSchema
>;

/** Ответ постановки форматирования: `202 { text }`. */
export const dictationTextFormatResponseSchema = dictationTextDetailResponseSchema;

export type DictationTextFormatResponse = DictationTextDetailResponse;

/** `POST /api/dictation/texts/:textId/draft`: `200 { text }` с `state = draft`. */
export const dictationTextDraftResponseSchema = dictationTextDetailResponseSchema;

export type DictationTextDraftResponse = DictationTextDetailResponse;

/** `POST /api/dictation/texts/:textId/confirm`: вариант и необязательная глава. */
export const dictationTextConfirmRequestSchema = z.object(
  {
    variant: dictationTextVariantSchema,
    chapterId: z
      .string({ error: DICTATION_TEXT_CHAPTER_ID_MESSAGE })
      .uuid(DICTATION_TEXT_CHAPTER_ID_MESSAGE)
      .optional(),
  },
  { error: INVALID_REQUEST_MESSAGE },
);

export type DictationTextConfirmRequest = z.output<
  typeof dictationTextConfirmRequestSchema
>;

/** Подтверждение дописало выбранный вариант в главу владельца. */
export const dictationTextConfirmAppendedResponseSchema = z.object({
  kind: z.literal("appended"),
  textId: z.string().uuid(),
  chapter: apiChapterTextSchema,
  addedWords: z.number().int().nonnegative(),
});

export type DictationTextConfirmAppendedResponse = z.output<
  typeof dictationTextConfirmAppendedResponseSchema
>;

/** Целевой главы нет или она удалена: текст сохранён черновиком. */
export const dictationTextConfirmDraftSavedResponseSchema = z.object({
  kind: z.literal("draft_saved"),
  textId: z.string().uuid(),
  text: dictationTextDetailSchema,
  message: z.string().min(1),
});

export type DictationTextConfirmDraftSavedResponse = z.output<
  typeof dictationTextConfirmDraftSavedResponseSchema
>;

/** Ответ подтверждения: `appended` или `draft_saved`. */
export const dictationTextConfirmResponseSchema = z.discriminatedUnion("kind", [
  dictationTextConfirmAppendedResponseSchema,
  dictationTextConfirmDraftSavedResponseSchema,
]);

export type DictationTextConfirmResponse = z.output<
  typeof dictationTextConfirmResponseSchema
>;

/** Машинные коды ошибок новых маршрутов (текст — русский, без деталей). */
export const dictationTextErrorCodeSchema = z.enum([
  "validation_error",
  "not_found",
  "format_not_ready",
  "formatted_not_ready",
  "sheet_empty",
  "sheet_changed",
  "chapter_busy",
  "empty_result",
  "tma_unavailable",
]);

export type DictationTextErrorCode = z.output<
  typeof dictationTextErrorCodeSchema
>;

/** Единый конверт ошибки API для маршрутов текстов и черновиков. */
export const dictationTextErrorResponseSchema = z.object({
  error: z.object({
    code: dictationTextErrorCodeSchema,
    message: z.string().min(1),
  }),
});

export type DictationTextErrorResponse = z.output<
  typeof dictationTextErrorResponseSchema
>;


/**
 * Прикрепление листа и откат операции «Стола» (specs/011-sofia-desk, T-007).
 *
 * `POST /api/attachments` принимает `{ textId, variant, target }` и требует
 * `Idempotency-Key`. Цель — существующая глава (`chapter`), новая глава в
 * конце книги (`newChapter`) или новая книга с первой главой (`newBook`);
 * явно переданные названия имеют приоритет над названием листа и номером по
 * умолчанию. Абзацы листа (`splitParagraphs`, пустая строка — разделитель)
 * дописываются в конец главы одной транзакцией, лист становится подтверждённым
 * и исчезает из активной ленты, а снимок операции пишется в
 * `content_operations` со сроком отката 24 часа.
 */
export const ATTACHMENT_TARGET_KIND_MESSAGE = "Выберите, куда прикрепить лист.";
export const ATTACHMENT_CHAPTER_ID_MESSAGE = "Некорректный идентификатор главы.";
export const ATTACHMENT_BOOK_ID_MESSAGE = "Некорректный идентификатор книги.";
export const ATTACHMENT_SHEET_CONFIRMED_MESSAGE = "Лист уже подтверждён.";
export const UNDO_OPERATION_CONFLICT_MESSAGE =
  "После операции были изменения. Отмена невозможна.";
export const UNDO_OPERATION_EXPIRED_MESSAGE =
  "Срок отмены операции истёк (24 часа).";
export const UNDO_OPERATION_ALREADY_UNDONE_MESSAGE = "Операция уже отменена.";

const attachmentChapterTargetSchema = z.object(
  {
    kind: z.literal("chapter", { error: ATTACHMENT_TARGET_KIND_MESSAGE }),
    chapterId: z
      .string({ error: ATTACHMENT_CHAPTER_ID_MESSAGE })
      .uuid(ATTACHMENT_CHAPTER_ID_MESSAGE),
  },
  { error: INVALID_REQUEST_MESSAGE },
);

const attachmentNewChapterTargetSchema = z.object(
  {
    kind: z.literal("newChapter", { error: ATTACHMENT_TARGET_KIND_MESSAGE }),
    bookId: z
      .string({ error: ATTACHMENT_BOOK_ID_MESSAGE })
      .uuid(ATTACHMENT_BOOK_ID_MESSAGE),
    title: chapterTitleSchema.optional(),
  },
  { error: INVALID_REQUEST_MESSAGE },
);

const attachmentNewBookTargetSchema = z.object(
  {
    kind: z.literal("newBook", { error: ATTACHMENT_TARGET_KIND_MESSAGE }),
    bookTitle: bookTitleSchema.optional(),
    chapterTitle: chapterTitleSchema.optional(),
  },
  { error: INVALID_REQUEST_MESSAGE },
);

export const attachmentTargetSchema = z.discriminatedUnion(
  "kind",
  [
    attachmentChapterTargetSchema,
    attachmentNewChapterTargetSchema,
    attachmentNewBookTargetSchema,
  ],
  { error: ATTACHMENT_TARGET_KIND_MESSAGE },
);

export type AttachmentTarget = z.output<typeof attachmentTargetSchema>;

export const attachmentRequestSchema = z.object(
  {
    textId: z
      .string({ error: DICTATION_TEXT_ID_MESSAGE })
      .uuid(DICTATION_TEXT_ID_MESSAGE),
    variant: dictationTextVariantSchema,
    target: attachmentTargetSchema,
  },
  { error: INVALID_REQUEST_MESSAGE },
);

export type AttachmentRequest = z.output<typeof attachmentRequestSchema>;

/** Какие сущности создала операция прикрепления (для обновления навигации UI). */
export const attachSheetCreatedSchema = z.object({
  book: z.boolean(),
  chapter: z.boolean(),
});

export type AttachSheetCreated = z.output<typeof attachSheetCreatedSchema>;

/** Ответ `POST /api/attachments`: операция, глава, книга, лист и флаги создания. */
export const attachSheetResponseSchema = z.object({
  operationId: z.string().uuid(),
  chapter: apiChapterTextSchema,
  book: apiBookSchema.optional(),
  text: dictationTextDetailSchema,
  created: attachSheetCreatedSchema,
});

export type AttachSheetResponse = z.output<typeof attachSheetResponseSchema>;

/** Параметр пути `:operationId`; невалидный UUID обрабатывается как `404`. */
export const operationIdParamSchema = z.string().uuid();

/** Вид обратимой операции журнала `content_operations`. */
export const contentOperationKindSchema = z.enum(["attach", "chapter_to_sheet"]);

export type ContentOperationKind = z.output<typeof contentOperationKindSchema>;

/**
 * Ответ `POST /api/operations/:operationId/undo`: операция отменена, данные
 * возвращены к состоянию до неё. `chapter`/`book`/`structure` равны `null`,
 * если созданная операцией сущность удалена откатом, а `text` — возвращённый
 * в активную ленту лист (или `null`, если лист удалён операцией).
 */
export const undoOperationResponseSchema = z.object({
  operationId: z.string().uuid(),
  kind: contentOperationKindSchema,
  chapter: apiChapterTextSchema.nullable(),
  book: apiBookSchema.nullable(),
  structure: chapterStructureSchema.nullable(),
  text: dictationTextDetailSchema.nullable(),
});

export type UndoOperationResponse = z.output<typeof undoOperationResponseSchema>;

/**
 * Возврат главы листом (specs/011-sofia-desk, T-008):
 * `POST /api/chapters/:chapterId/to-sheet`.
 *
 * Тело `{ removeChapter }` требует `Idempotency-Key`: сервер создаёт лист
 * владельца из текста главы (`title` — название главы, `raw_text` и
 * `formatted_text` — текст главы, `state='draft'`, `format_status='ready'`, без
 * ИИ), а при `removeChapter: true` удаляет главу и перенумеровывает оставшиеся
 * `0…N−1`. Пустая/пробельная глава не превращается в пустой лист
 * (`409 chapter_empty`). Ответ содержит операцию для отката, созданный лист,
 * признак удаления главы, структуру книги и (при наличии сервиса сессии)
 * текущую сессию автора — без `ownerId`.
 */
export const CHAPTER_TO_SHEET_REMOVE_MESSAGE =
  "Укажите, удалять ли главу после возврата в листы.";
export const CHAPTER_TO_SHEET_EMPTY_MESSAGE =
  "Глава пуста. Лист не создан.";

export const chapterToSheetRequestSchema = z.object(
  {
    removeChapter: z.boolean({ error: CHAPTER_TO_SHEET_REMOVE_MESSAGE }),
  },
  { error: INVALID_REQUEST_MESSAGE },
);

export type ChapterToSheetRequest = z.output<
  typeof chapterToSheetRequestSchema
>;

/** Публичная сессия автора в ответе возврата главы листом (как `GET /api/session`). */
export const chapterToSheetSessionSchema = z.object({
  author: z.object({
    firstName: z.string().nullable(),
    username: z.string().nullable(),
  }),
  activeBook: z
    .object({
      id: z.string().uuid(),
      title: z.string().min(1),
    })
    .nullable(),
  activeChapter: z
    .object({
      id: z.string().uuid(),
      title: z.string().min(1),
      position: z.number().int().nonnegative(),
    })
    .nullable(),
});

export type ChapterToSheetSession = z.output<
  typeof chapterToSheetSessionSchema
>;

export const chapterToSheetResponseSchema = z.object({
  operationId: z.string().uuid(),
  text: dictationTextDetailSchema,
  chapterDeleted: z.boolean(),
  chapterStructure: chapterStructureSchema,
  session: chapterToSheetSessionSchema.optional(),
});

export type ChapterToSheetResponse = z.output<
  typeof chapterToSheetResponseSchema
>;

/**
 * Прямой поиск «Стола» (specs/011-sofia-desk, T-010): `GET /api/search?q=…`.
 *
 * `q` — строка до 200 code points после `trim`; пустой/пробельный запрос не
 * ошибка и возвращает пустые группы. Запрос длиннее лимита — `400
 * validation_error` с русским сообщением. Владелец берётся только из
 * проверенной подписи `initData`, `ownerId` в ответе и запросе отсутствует.
 * `SearchItem` содержит `kind`, `id`, `title`, `snippet` (до 2 строк/~200
 * символов), `semantic` (`false` у прямого поиска) и `meta` по типу: у листа —
 * дата/время и целевые книга/глава, у главы — книга и время изменения, у
 * книги — число глав и объём в словах. Служебные поля БД не выходят наружу.
 */
export { SEARCH_QUERY_MAX_LENGTH };

export const SEARCH_QUERY_TYPE_MESSAGE = "Строка поиска должна быть строкой.";
export const SEARCH_QUERY_TOO_LONG_MESSAGE = `Строка поиска не длиннее ${SEARCH_QUERY_MAX_LENGTH} символов.`;

/**
 * Query `GET /api/search`: `q` необязателен, обрезается по краям, пустой
 * допустим (возвращает пустые группы). Длиннее 200 code points после `trim` —
 * `400 validation_error` с русским сообщением.
 */
export const searchQuerySchema = z.object(
  {
    q: z
      .string({ error: SEARCH_QUERY_TYPE_MESSAGE })
      .trim()
      .refine(
        (query) => [...query].length <= SEARCH_QUERY_MAX_LENGTH,
        SEARCH_QUERY_TOO_LONG_MESSAGE,
      )
      .optional(),
  },
  { error: INVALID_REQUEST_MESSAGE },
);

export type SearchQuery = z.output<typeof searchQuerySchema>;

/** Мета листа в выдаче поиска: дата/время и доступные владельцу книга/глава. */
export const searchSheetMetaSchema = z.object({
  createdAt: z.string(),
  updatedAt: z.string(),
  bookId: z.string().uuid().nullable(),
  bookTitle: z.string().min(1).nullable(),
  chapterId: z.string().uuid().nullable(),
  chapterTitle: z.string().min(1).nullable(),
});

export type SearchSheetMeta = z.output<typeof searchSheetMetaSchema>;

/** Мета главы в выдаче поиска: книга и время последнего изменения. */
export const searchChapterMetaSchema = z.object({
  bookId: z.string().uuid(),
  bookTitle: z.string().min(1),
  updatedAt: z.string(),
});

export type SearchChapterMeta = z.output<typeof searchChapterMetaSchema>;

/** Мета книги в выдаче поиска: число глав и суммарный объём в словах. */
export const searchBookMetaSchema = z.object({
  chaptersCount: z.number().int().nonnegative(),
  wordsCount: z.number().int().nonnegative(),
});

export type SearchBookMeta = z.output<typeof searchBookMetaSchema>;

/** Лист в выдаче поиска: название может отсутствовать (фолбэк — в UI). */
export const searchSheetItemSchema = z.object({
  kind: z.literal("sheet"),
  id: z.string().uuid(),
  title: z.string().nullable(),
  snippet: z.string(),
  semantic: z.boolean(),
  meta: searchSheetMetaSchema,
});

export type SearchSheetItem = z.output<typeof searchSheetItemSchema>;

/** Глава в выдаче поиска. */
export const searchChapterItemSchema = z.object({
  kind: z.literal("chapter"),
  id: z.string().uuid(),
  title: z.string().min(1),
  snippet: z.string(),
  semantic: z.boolean(),
  meta: searchChapterMetaSchema,
});

export type SearchChapterItem = z.output<typeof searchChapterItemSchema>;

/** Книга в выдаче поиска. */
export const searchBookItemSchema = z.object({
  kind: z.literal("book"),
  id: z.string().uuid(),
  title: z.string().min(1),
  snippet: z.string(),
  semantic: z.boolean(),
  meta: searchBookMetaSchema,
});

export type SearchBookItem = z.output<typeof searchBookItemSchema>;

/** Любой элемент выдачи поиска: вид задаёт форму `meta`. */
export const searchItemSchema = z.discriminatedUnion("kind", [
  searchSheetItemSchema,
  searchChapterItemSchema,
  searchBookItemSchema,
]);

export type SearchItem = z.output<typeof searchItemSchema>;

/** Группы выдачи поиска в фиксированном порядке. */
export const searchGroupsSchema = z.object({
  sheets: z.array(searchSheetItemSchema),
  chapters: z.array(searchChapterItemSchema),
  books: z.array(searchBookItemSchema),
});

export type SearchGroups = z.output<typeof searchGroupsSchema>;

/** Ответ `GET /api/search`: нормализованный запрос и три группы результатов. */
export const searchResponseSchema = z.object({
  query: z.string(),
  groups: searchGroupsSchema,
});

export type SearchResponse = z.output<typeof searchResponseSchema>;

/**
 * Чанковая запись и живая расшифровка (specs/011-sofia-desk, T-012).
 *
 * Сессия записи создаёт части-листы в `dictation_texts` (`state='draft'`,
 * `format_status='idle'`) и самостоятельные чанки-аудио. Заголовки загрузки
 * проверяются до чтения тела: `X-Recording-Part` (1…96),
 * `X-Chunk-Index` (≥ 0), `X-Chunk-Duration-Sec` (1…120). Тело — сырое аудио
 * (webm/mp4/ogg), как у существующей диктовки.
 */
export const RECORDING_PART_HEADER = "x-recording-part";
export const RECORDING_CHUNK_INDEX_HEADER = "x-chunk-index";
export const RECORDING_CHUNK_DURATION_HEADER = "x-chunk-duration-sec";

export const RECORDING_MAX_PART_INDEX = 96;
export const RECORDING_CHUNK_MIN_DURATION_SEC = 1;
export const RECORDING_CHUNK_MAX_DURATION_SEC = 120;

export const RECORDING_PART_MESSAGE = `Номер части записи — целое число от 1 до ${RECORDING_MAX_PART_INDEX}.`;
export const RECORDING_CHUNK_INDEX_MESSAGE =
  "Номер чанка должен быть целым числом от 0.";
export const RECORDING_CHUNK_DURATION_MESSAGE = `Длительность чанка — от ${RECORDING_CHUNK_MIN_DURATION_SEC} до ${RECORDING_CHUNK_MAX_DURATION_SEC} секунд.`;
export const RECORDING_ID_MESSAGE = "Некорректный идентификатор записи.";
export const RECORDING_TRANSCRIPTION_FAILED_MESSAGE =
  "Не удалось расшифровать аудио.";
export const RECORDING_PART_TOO_LONG_MESSAGE =
  "Часть записи не может быть длиннее 3600 секунд.";
export const RECORDING_PART_DURATION_MESSAGE =
  "Длительность части должна быть целым числом секунд.";
export const RECORDING_NOT_FOUND_MESSAGE = "Запись не найдена.";
export const NOTE_TEXT_REQUIRED_MESSAGE = "Напишите текст";

const decimalHeaderSchema = (message: string) =>
  z
    .string({ error: message })
    .trim()
    .regex(/^[0-9]+$/u, message)
    .transform((value) => Number(value))
    .refine((value) => Number.isSafeInteger(value), message);

export const recordingPartHeaderSchema = decimalHeaderSchema(
  RECORDING_PART_MESSAGE,
).refine(
  (value) => value >= 1 && value <= RECORDING_MAX_PART_INDEX,
  RECORDING_PART_MESSAGE,
);

export const recordingChunkIndexHeaderSchema =
  decimalHeaderSchema(RECORDING_CHUNK_INDEX_MESSAGE);

export const recordingChunkDurationHeaderSchema = decimalHeaderSchema(
  RECORDING_CHUNK_DURATION_MESSAGE,
).refine(
  (value) =>
    value >= RECORDING_CHUNK_MIN_DURATION_SEC &&
    value <= RECORDING_CHUNK_MAX_DURATION_SEC,
  RECORDING_CHUNK_DURATION_MESSAGE,
);

/** Параметр пути `:id` записи; невалидный UUID даёт тот же `404`. */
export const recordingIdParamSchema = z
  .string({ error: RECORDING_ID_MESSAGE })
  .uuid(RECORDING_ID_MESSAGE);

/** Параметр пути `:partIndex` (1…96). */
export const recordingPartIndexParamSchema = z
  .string({ error: RECORDING_PART_MESSAGE })
  .regex(/^[0-9]+$/u, RECORDING_PART_MESSAGE)
  .transform((value) => Number(value))
  .refine(
    (value) =>
      Number.isSafeInteger(value) &&
      value >= 1 &&
      value <= RECORDING_MAX_PART_INDEX,
    RECORDING_PART_MESSAGE,
  );

/** Параметр пути `:chunkIndex` (целое ≥ 0). */
export const recordingChunkIndexParamSchema = z
  .string({ error: RECORDING_CHUNK_INDEX_MESSAGE })
  .regex(/^[0-9]+$/u, RECORDING_CHUNK_INDEX_MESSAGE)
  .transform((value) => Number(value))
  .refine(
    (value) => Number.isSafeInteger(value) && value >= 0,
    RECORDING_CHUNK_INDEX_MESSAGE,
  );

export const recordingChunkStatusSchema = z.enum([
  "uploaded",
  "recognized",
  "failed",
]);

export type ApiRecordingChunkStatus = z.output<
  typeof recordingChunkStatusSchema
>;

export const recordingChunkSchema = z.object({
  id: z.string().uuid(),
  partIndex: z.number().int().min(1).max(RECORDING_MAX_PART_INDEX),
  chunkIndex: z.number().int().nonnegative(),
  durationSec: z.number().int().min(1).max(RECORDING_CHUNK_MAX_DURATION_SEC),
  status: recordingChunkStatusSchema,
  transcript: z.string().nullable(),
  errorCode: z.string().nullable(),
});

export type ApiRecordingChunk = z.output<typeof recordingChunkSchema>;

export const recordingPartSchema = z.object({
  partIndex: z.number().int().min(1).max(RECORDING_MAX_PART_INDEX),
  textId: z.string().uuid(),
  title: z.string().nullable(),
  rawText: z.string(),
  durationSec: z.number().int().nonnegative(),
  closed: z.boolean(),
  chunks: z.array(recordingChunkSchema).optional(),
});

export type ApiRecordingPart = z.output<typeof recordingPartSchema>;

export const recordingSessionStatusSchema = z.enum([
  "recording",
  "finished",
  "expired",
]);

export type ApiRecordingStatus = z.output<
  typeof recordingSessionStatusSchema
>;

export const recordingSchema = z.object({
  id: z.string().uuid(),
  status: recordingSessionStatusSchema,
  partIndex: z.number().int().min(1).max(RECORDING_MAX_PART_INDEX),
  parts: z.array(recordingPartSchema),
  chunks: z.array(recordingChunkSchema).optional(),
});

export type ApiRecording = z.output<typeof recordingSchema>;

/** `POST /api/dictation/recordings`: новая сессия владельца. */
export const recordingResponseSchema = z.object({
  recording: recordingSchema,
});

export type RecordingResponse = z.output<typeof recordingResponseSchema>;

/** `POST .../chunks` и `.../retry`: чанк, часть и обновлённый лист. */
export const recordingChunkResponseSchema = z.object({
  chunk: recordingChunkSchema,
  part: recordingPartSchema,
  text: dictationTextDetailSchema,
});

export type RecordingChunkResponse = z.output<
  typeof recordingChunkResponseSchema
>;

/**
 * `POST .../parts/:partIndex/finish`: необязательная суммарная длительность
 * части (1…3600 с). Пустое тело допустимо: длительность считается по чанкам.
 */
export const recordingPartFinishRequestSchema = z.object(
  {
    durationSec: z
      .number({ error: RECORDING_PART_DURATION_MESSAGE })
      .int(RECORDING_PART_DURATION_MESSAGE)
      .min(1, RECORDING_PART_DURATION_MESSAGE)
      .optional(),
  },
  { error: INVALID_REQUEST_MESSAGE },
);

export type RecordingPartFinishRequest = z.output<
  typeof recordingPartFinishRequestSchema
>;

export const recordingPartFinishResponseSchema = z.object({
  part: recordingPartSchema,
  text: dictationTextDetailSchema,
  recording: recordingSchema,
});

export type RecordingPartFinishResponse = z.output<
  typeof recordingPartFinishResponseSchema
>;

export const recordingFinishResponseSchema = recordingResponseSchema;
export type RecordingFinishResponse = RecordingResponse;

/** `POST /api/dictation/notes`: текстовый лист без ИИ. */
export const noteRequestSchema = z.object(
  {
    text: z
      .string({ error: NOTE_TEXT_REQUIRED_MESSAGE })
      .refine(
        (value) => value.trim() !== "",
        NOTE_TEXT_REQUIRED_MESSAGE,
      ),
  },
  { error: NOTE_TEXT_REQUIRED_MESSAGE },
);

export type NoteRequest = z.output<typeof noteRequestSchema>;

export const noteResponseSchema = z.object({
  text: dictationTextDetailSchema,
});

export type NoteResponse = z.output<typeof noteResponseSchema>;

/** Машинные коды ошибок маршрутов записи и заметок. */
export const recordingErrorCodeSchema = z.enum([
  "validation_error",
  "not_found",
  "transcription_failed",
  "part_too_long",
  "audio_unavailable",
  "payload_too_large",
  "request_timeout",
  "tma_unavailable",
  "internal_error",
]);

export type RecordingErrorCode = z.output<typeof recordingErrorCodeSchema>;

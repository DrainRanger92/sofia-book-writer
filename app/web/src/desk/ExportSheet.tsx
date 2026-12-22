/**
 * Нижняя шторка «Отправить в чат» «Стола» (specs/011-sofia-desk/spec.md
 * FR-13, design-system.md §6.11, T-026).
 *
 * По макету: сегмент «Что отправить» с «Вся книга»/«Эта глава» (для листа
 * скрыт — цель сам лист), «Формат» с «Markdown»/«DOCX», строка
 * «Будет отправлен: <имя файла>» и кнопка «Отправить файл». Имя файла
 * считается общим с сервером правилом `lib/export-filename.ts` (включая
 * fallback `sheet` для листа), поэтому предпросмотр совпадает с фактическим
 * `filename` квитанции для той же цели, формата и даты UTC.
 *
 * `POST /api/export` получает `scope` (`book|chapter|sheet`), `targetId`,
 * `format` и обязательный `Idempotency-Key`: ключ живёт на попытку и не
 * меняется при повторе после ошибки, а смена цели/области/формата начинает
 * новую попытку. Кнопка и переключатели блокируются на время запроса; успех
 * показывает тост «Отправлено в чат: <имя файла>» и закрывает только эту
 * шторку, пустая книга показывает существующее сообщение сервера, ошибки
 * `400`/`404`/`409`/`502`/`503` и сети — русский текст с «Повторить» (кроме
 * `404` — «Не найдено.» без повтора), не теряя выбор.
 *
 * Цель берётся из оверлея (`export:book:<id>`, `export:book:<id>:chapter:<id>`,
 * `export:sheet:<id>`) или предвыбора query `bookId`/`chapterId`/`sheetId`
 * (`/export?…`): недоступная цель даёт существующую русскую ошибку и не
 * сбрасывает выбор. Разметка — только React-узлы, без небезопасной вставки HTML.
 */
import {
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useQuery } from "@tanstack/react-query";
import {
  useInRouterContext,
  useLocation,
} from "react-router-dom";
import type {
  BooksResponse,
  ChapterStructure,
  DictationTextDetail,
} from "@contracts";
import {
  useBooksApi,
  useChaptersApi,
  useDictationTextsApi,
  useExportApi,
} from "../api/context";
import {
  EXPORT_FORMAT_OPTIONS,
  type ExportFormat,
  type ExportScope,
} from "../api/export";
import { dictationTextQueryKey } from "../api/dictation-texts";
import { queryKeys } from "../api/query";
import { EmptyState, ErrorState, Loading } from "../components/States";
import { SegmentedTabs } from "../components/Tabs";
import { describeError, isNotFound } from "../lib/errors";
import {
  exportFileName,
  type ExportFileExtension,
} from "../lib/export-filename";
import { isUuid, newIdempotencyKey } from "../lib/uuid";
import { useDeskOverlays } from "./DeskOverlayStack";
import {
  SHEET_OVERLAY_LOAD_ERROR,
  SHEET_OVERLAY_LOADING,
  SHEET_OVERLAY_NOT_FOUND,
  SHEET_OVERLAY_NOT_FOUND_MESSAGE,
} from "./SheetOverlay";

export const EXPORT_SHEET_SCOPE_LABEL = "Что отправить";
export const EXPORT_SHEET_SCOPE_BOOK = "Вся книга";
export const EXPORT_SHEET_SCOPE_CHAPTER = "Эта глава";
export const EXPORT_SHEET_FORMAT_LABEL = "Формат";
export const EXPORT_SHEET_PREVIEW_PREFIX = "Будет отправлен: ";
export const EXPORT_SHEET_PREVIEW_EMPTY = "выберите цель";
export const EXPORT_SHEET_SUBMIT_LABEL = "Отправить файл";
export const EXPORT_SHEET_EMPTY_TITLE = "Экспортировать нечего";
export const EXPORT_SHEET_FAILED_TITLE = "Не удалось отправить файл";
export const EXPORT_SHEET_FAILED_MESSAGE =
  "Не удалось отправить файл. Попробуйте ещё раз.";
export const EXPORT_SHEET_NOT_FOUND_TITLE = "Не найдено.";
export const EXPORT_SHEET_NOT_FOUND_MESSAGE =
  "Книга или глава не найдена среди ваших. Выберите другую цель.";
export const EXPORT_SHEET_SHEET_NOT_FOUND_MESSAGE =
  "Лист не найден среди ваших листов.";
export const EXPORT_SHEET_PRESELECT_MESSAGE =
  "Не найдено. Книга или глава из ссылки недоступна — выберите цель вручную.";
export const EXPORT_SHEET_BOOKS_LOADING = "Загрузка книг…";
export const EXPORT_SHEET_CHAPTERS_LOADING = "Загрузка глав…";
export const EXPORT_SHEET_BOOKS_LOAD_ERROR =
  "Не удалось загрузить книги. Попробуйте ещё раз.";
export const EXPORT_SHEET_CHAPTERS_LOAD_ERROR =
  "Не удалось загрузить главы книги. Попробуйте ещё раз.";
export const EXPORT_SHEET_NO_BOOKS_TITLE = "Нет книг для экспорта";
export const EXPORT_SHEET_NO_BOOKS_DESCRIPTION =
  "Создайте книгу и добавьте главы — затем вернитесь на этот экран.";
export const EXPORT_SHEET_PICK_BOOK_MESSAGE = "Выберите книгу.";
export const EXPORT_SHEET_PICK_CHAPTER_MESSAGE = "Выберите главу.";

/** id оверлея экспорта без явной цели: применяется предвыбор из query. */
export const EXPORT_QUERY_OVERLAY_ID = "export" as const;

/** Префикс оверлея листа: `export:sheet:<sheetId>`. */
export const EXPORT_SHEET_OVERLAY_PREFIX = "export:sheet:" as const;

/** Расширение файла в предпросмотре: совпадает с рендерерами сервера. */
const FORMAT_EXTENSION: Readonly<Record<ExportFormat, ExportFileExtension>> = {
  markdown: "md",
  docx: "docx",
};

/** Разобранная цель шторки экспорта. */
export type ExportSheetOverlayTarget =
  | { readonly kind: "book"; readonly bookId: string }
  | {
      readonly kind: "chapter";
      readonly bookId: string;
      readonly chapterId: string;
    }
  | { readonly kind: "sheet"; readonly sheetId: string }
  | { readonly kind: "query" };

/** Предвыбор из query-параметров маршрута `/export?…`. */
export interface ExportSheetPreselect {
  readonly bookId: string | null;
  readonly chapterId: string | null;
  readonly sheetId: string | null;
}

/** id оверлея экспорта всей книги: `export:book:<bookId>`. */
export function exportBookOverlayId(bookId: string): string {
  return `export:book:${bookId}`;
}

/** id оверлея экспорта листа: `export:sheet:<sheetId>`. */
export function exportSheetOverlayId(sheetId: string): string {
  return `${EXPORT_SHEET_OVERLAY_PREFIX}${sheetId}`;
}

/**
 * Разбирает id оверлея экспорта: книга (`export:book:<id>`), глава
 * (`export:book:<id>:chapter:<id>`, формат `exportChapterOverlayId`), лист
 * (`export:sheet:<id>`) или общий `export` — цель из query. Невалидный id —
 * `null`.
 */
export function parseExportOverlayTarget(
  overlayId: string,
): ExportSheetOverlayTarget | null {
  if (overlayId === EXPORT_QUERY_OVERLAY_ID) {
    return { kind: "query" };
  }
  if (overlayId.startsWith(EXPORT_SHEET_OVERLAY_PREFIX)) {
    const sheetId = overlayId.slice(EXPORT_SHEET_OVERLAY_PREFIX.length);
    return sheetId === "" || sheetId.includes(":")
      ? null
      : { kind: "sheet", sheetId };
  }
  const chapterMatch = /^export:book:([^:]+):chapter:([^:]+)$/u.exec(overlayId);
  if (chapterMatch) {
    const bookId = chapterMatch[1] ?? "";
    const chapterId = chapterMatch[2] ?? "";
    return bookId === "" || chapterId === ""
      ? null
      : { kind: "chapter", bookId, chapterId };
  }
  const bookMatch = /^export:book:([^:]+)$/u.exec(overlayId);
  if (bookMatch) {
    const bookId = bookMatch[1] ?? "";
    return bookId === "" ? null : { kind: "book", bookId };
  }
  return null;
}

/** Валидные UUID из query: невалидный id не попадает в предвыбор и запросы. */
export function readExportPreselect(search: string): ExportSheetPreselect {
  const params = new URLSearchParams(search);
  const uuid = (name: string): string | null => {
    const value = params.get(name) ?? undefined;
    return isUuid(value) ? value : null;
  };
  return {
    bookId: uuid("bookId"),
    chapterId: uuid("chapterId"),
    sheetId: uuid("sheetId"),
  };
}

/** Текст строки предпросмотра: имя файла или существующая подсказка. */
export function exportSheetPreviewText(filename: string | null): string {
  return `${EXPORT_SHEET_PREVIEW_PREFIX}${filename ?? EXPORT_SHEET_PREVIEW_EMPTY}`;
}

/** Тост успешной отправки: «Отправлено в чат: <имя файла>». */
export function exportSentToastText(filename: string): string {
  return `Отправлено в чат: ${filename}`;
}

export interface ExportSheetProps {
  /** id слоя в `DeskOverlayStack`: определяет явную цель (книга/глава/лист). */
  readonly overlayId?: string | undefined;
  /** Явные цели (используются тестами и будущими вызовами зон drag/actions). */
  readonly bookId?: string | null | undefined;
  readonly chapterId?: string | null | undefined;
  readonly sheetId?: string | null | undefined;
  /** Тост «Отправлено в чат: …» (общий слот «Стола»). */
  readonly onToast?: ((text: string) => void) | undefined;
}

interface ResolvedTargetInput {
  readonly sheetId: string | null;
  readonly bookId: string | null;
  readonly chapterId: string | null;
  /** Глава из query без книги: цель недоступна, но выбор не теряется. */
  readonly orphanChapter: boolean;
  readonly targetKey: string;
}

function cleanId(value: string | null | undefined): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
}

/**
 * Явная цель оверлея важнее query; `export` без цели и отсутствие пропсов
 * читают предвыбор `bookId`/`chapterId`/`sheetId` из query.
 */
function resolveTargetInput(
  props: ExportSheetProps,
  query: ExportSheetPreselect,
): ResolvedTargetInput {
  const parsedOverlay =
    props.overlayId !== undefined
      ? parseExportOverlayTarget(props.overlayId)
      : null;
  const overlayTarget =
    parsedOverlay !== null && parsedOverlay.kind !== "query"
      ? parsedOverlay
      : null;

  const sheetId =
    cleanId(props.sheetId) ??
    (overlayTarget?.kind === "sheet" ? overlayTarget.sheetId : null);
  if (sheetId !== null) {
    return {
      sheetId,
      bookId: null,
      chapterId: null,
      orphanChapter: false,
      targetKey: `sheet:${sheetId}`,
    };
  }

  const bookId =
    cleanId(props.bookId) ??
    (overlayTarget !== null && overlayTarget.kind !== "sheet"
      ? overlayTarget.bookId
      : null);
  const chapterId =
    cleanId(props.chapterId) ??
    (overlayTarget?.kind === "chapter" ? overlayTarget.chapterId : null);

  if (bookId !== null) {
    return {
      sheetId: null,
      bookId,
      chapterId,
      orphanChapter: false,
      targetKey:
        chapterId === null
          ? `book:${bookId}`
          : `chapter:${bookId}:${chapterId}`,
    };
  }

  if (query.sheetId !== null) {
    return {
      sheetId: query.sheetId,
      bookId: null,
      chapterId: null,
      orphanChapter: false,
      targetKey: `query-sheet:${query.sheetId}`,
    };
  }
  if (query.bookId !== null) {
    return {
      sheetId: null,
      bookId: query.bookId,
      chapterId: query.chapterId,
      orphanChapter: false,
      targetKey:
        query.chapterId === null
          ? `query-book:${query.bookId}`
          : `query-chapter:${query.bookId}:${query.chapterId}`,
    };
  }
  if (query.chapterId !== null || chapterId !== null) {
    return {
      sheetId: null,
      bookId: null,
      chapterId: query.chapterId ?? chapterId,
      orphanChapter: true,
      targetKey: `orphan-chapter:${query.chapterId ?? chapterId ?? ""}`,
    };
  }
  return {
    sheetId: null,
    bookId: null,
    chapterId: null,
    orphanChapter: false,
    targetKey: "default",
  };
}

/**
 * Безопасное чтение query: внутри Router берётся его location (MemoryRouter
 * в тестах и боевой роутер), вне Router — `window.location.search`, чтобы
 * компонент можно было рендерить в изолированном стеке оверлеев.
 */
export function ExportSheet(props: ExportSheetProps): ReactNode {
  const inRouter = useInRouterContext();
  if (inRouter) {
    return <RouterExportSheet {...props} />;
  }
  const search = typeof window === "undefined" ? "" : window.location.search;
  return <ExportSheetView {...props} search={search} />;
}

function RouterExportSheet(props: ExportSheetProps): ReactNode {
  const location = useLocation();
  return <ExportSheetView {...props} search={location.search} />;
}

interface ExportFailureState {
  readonly targetKey: string;
  readonly attemptKey: string;
  readonly notFound: boolean;
  readonly message: string;
}

interface ExportEmptyState {
  readonly targetKey: string;
  readonly attemptKey: string;
  readonly message: string;
}

interface ExportValidationState {
  readonly targetKey: string;
  readonly attemptKey: string;
  readonly message: string;
}

interface ExportSheetViewProps extends ExportSheetProps {
  readonly search: string;
}

function ExportSheetView({
  overlayId,
  bookId: bookIdProp,
  chapterId: chapterIdProp,
  sheetId: sheetIdProp,
  onToast,
  search,
}: ExportSheetViewProps): ReactNode {
  const booksApi = useBooksApi();
  const chaptersApi = useChaptersApi();
  const dictationTextsApi = useDictationTextsApi();
  const exportApi = useExportApi();
  const overlays = useDeskOverlays();

  const query = readExportPreselect(search);
  const target = resolveTargetInput(
    {
      overlayId,
      bookId: bookIdProp,
      chapterId: chapterIdProp,
      sheetId: sheetIdProp,
      onToast,
    },
    query,
  );
  const isSheet = target.sheetId !== null;
  const validSheetId =
    target.sheetId !== null && isUuid(target.sheetId) ? target.sheetId : null;

  const [pickedScopeState, setPickedScopeState] = useState<{
    readonly targetKey: string;
    readonly scope: "book" | "chapter";
  } | null>(null);
  const [formatState, setFormatState] = useState<{
    readonly targetKey: string;
    readonly format: ExportFormat;
  }>({ targetKey: target.targetKey, format: "markdown" });
  const [pending, setPending] = useState(false);
  const [failureState, setFailureState] =
    useState<ExportFailureState | null>(null);
  const [emptyState, setEmptyState] = useState<ExportEmptyState | null>(null);
  const [validationState, setValidationState] =
    useState<ExportValidationState | null>(null);
  const keyRef = useRef<{ attemptKey: string; key: string } | null>(null);
  const submittingRef = useRef(false);
  const mountedRef = useRef(true);
  const lastTargetKeyRef = useRef(target.targetKey);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Смена явной цели/предвыбора начинает новую попытку: старые ошибки,
  // квитанция и ключ идемпотентности больше не относятся к выбору.
  useEffect(() => {
    if (lastTargetKeyRef.current === target.targetKey) {
      return;
    }
    lastTargetKeyRef.current = target.targetKey;
    keyRef.current = null;
    setPickedScopeState(null);
    setFormatState({ targetKey: target.targetKey, format: "markdown" });
    setFailureState(null);
    setEmptyState(null);
    setValidationState(null);
  }, [target.targetKey]);

  const booksQuery = useQuery({
    queryKey: queryKeys.books,
    enabled: !isSheet,
    queryFn: ({ signal }) => booksApi.list({ signal }),
  });
  const booksData: BooksResponse | undefined = booksQuery.data;
  const books = booksData?.books ?? [];
  const requestedBookId = target.bookId;
  const requestedBook =
    requestedBookId === null
      ? null
      : (books.find((book) => book.id === requestedBookId) ?? null);
  const activeBook =
    booksData?.activeBookId == null
      ? null
      : (books.find((book) => book.id === booksData.activeBookId) ?? null);
  const fallbackBook = activeBook ?? books[0] ?? null;
  const selectedBook = requestedBook ?? fallbackBook;
  const selectedBookId = selectedBook?.id ?? null;

  const preselectBookMissing =
    booksQuery.isSuccess &&
    (requestedBookId !== null
      ? requestedBook === null
      : target.orphanChapter);

  const structureQuery = useQuery({
    queryKey: queryKeys.structure(selectedBookId ?? ""),
    enabled: !isSheet && selectedBookId !== null,
    queryFn: ({ signal }) => {
      if (selectedBookId === null) {
        return Promise.reject(new Error("bookId is required"));
      }
      return chaptersApi.structure(selectedBookId, { signal });
    },
  });
  const structure: ChapterStructure | undefined = structureQuery.data;
  const chapters =
    structure === undefined
      ? []
      : [...structure.chapters].sort(
          (left, right) => left.position - right.position,
        );
  const requestedChapter =
    requestedBook !== null &&
    target.chapterId !== null &&
    selectedBook?.id === requestedBook.id
      ? (chapters.find((chapter) => chapter.id === target.chapterId) ?? null)
      : null;
  const preselectChapterMissing =
    booksQuery.isSuccess &&
    !preselectBookMissing &&
    requestedBook !== null &&
    selectedBook?.id === requestedBook.id &&
    target.chapterId !== null &&
    structureQuery.isSuccess &&
    requestedChapter === null;
  const activeChapter =
    structure?.activeChapterId == null
      ? null
      : (chapters.find(
          (chapter) => chapter.id === structure.activeChapterId,
        ) ?? null);
  const preferredChapter = activeChapter ?? chapters[0] ?? null;
  const chapterForScope = requestedChapter ?? preferredChapter;
  const chapterScopeAvailable = chapterForScope !== null;

  const sheetDetailQuery = useQuery({
    queryKey: dictationTextQueryKey(validSheetId ?? "invalid"),
    enabled: isSheet && validSheetId !== null,
    queryFn: ({ signal }) => {
      if (validSheetId === null) {
        return Promise.reject(new Error("sheetId is required"));
      }
      return dictationTextsApi.detail(validSheetId, { signal });
    },
  });
  const sheetDetail: DictationTextDetail | null =
    sheetDetailQuery.data?.text ?? null;

  const effectivePickedScope =
    pickedScopeState !== null &&
    pickedScopeState.targetKey === target.targetKey
      ? pickedScopeState.scope
      : null;
  const baseScope: "book" | "chapter" =
    requestedChapter !== null ? "chapter" : "book";
  const scope: "book" | "chapter" =
    effectivePickedScope !== null &&
    (effectivePickedScope === "book" || chapterScopeAvailable)
      ? effectivePickedScope
      : baseScope === "chapter" && chapterScopeAvailable
        ? "chapter"
        : "book";
  const selectedChapter = scope === "chapter" ? chapterForScope : null;

  const format: ExportFormat =
    formatState.targetKey === target.targetKey
      ? formatState.format
      : "markdown";

  const exportScope: ExportScope = isSheet ? "sheet" : scope;
  const targetId: string | null = isSheet
    ? validSheetId
    : scope === "book"
      ? selectedBookId
      : (selectedChapter?.id ?? null);
  const attemptKey = `${exportScope}:${targetId ?? ""}:${format}`;

  const ready = isSheet
    ? validSheetId !== null &&
      sheetDetailQuery.isSuccess &&
      sheetDetail !== null &&
      targetId !== null
    : booksQuery.isSuccess &&
      selectedBookId !== null &&
      structureQuery.isSuccess &&
      targetId !== null;

  let previewTitle: string | null;
  if (isSheet) {
    previewTitle =
      sheetDetail !== null ? (sheetDetail.title ?? "") : null;
  } else if (scope === "book") {
    previewTitle = selectedBook?.title ?? null;
  } else {
    previewTitle = selectedChapter?.title ?? null;
  }
  const previewFileName =
    previewTitle !== null
      ? exportFileName(
          previewTitle,
          new Date(),
          exportScope,
          FORMAT_EXTENSION[format],
        )
      : null;
  const previewText = exportSheetPreviewText(previewFileName);

  const failure =
    failureState !== null &&
    failureState.targetKey === target.targetKey &&
    failureState.attemptKey === attemptKey
      ? failureState
      : null;
  const emptyResult =
    emptyState !== null &&
    emptyState.targetKey === target.targetKey &&
    emptyState.attemptKey === attemptKey
      ? emptyState
      : null;
  const validation =
    validationState !== null &&
    validationState.targetKey === target.targetKey &&
    validationState.attemptKey === attemptKey
      ? validationState.message
      : null;

  const clearAttemptView = (): void => {
    keyRef.current = null;
    setFailureState(null);
    setEmptyState(null);
    setValidationState(null);
  };

  const selectScope = (next: "book" | "chapter"): void => {
    if (pending) {
      return;
    }
    if (next === "chapter" && !chapterScopeAvailable) {
      return;
    }
    clearAttemptView();
    setPickedScopeState({ targetKey: target.targetKey, scope: next });
  };

  const selectFormat = (next: ExportFormat): void => {
    if (pending) {
      return;
    }
    clearAttemptView();
    setFormatState({ targetKey: target.targetKey, format: next });
  };

  const submit = async (): Promise<void> => {
    if (submittingRef.current || pending) {
      return;
    }
    if (!ready || targetId === null) {
      setValidationState({
        targetKey: target.targetKey,
        attemptKey,
        message: isSheet
          ? EXPORT_SHEET_SHEET_NOT_FOUND_MESSAGE
          : scope === "chapter"
            ? EXPORT_SHEET_PICK_CHAPTER_MESSAGE
            : EXPORT_SHEET_PICK_BOOK_MESSAGE,
      });
      return;
    }
    submittingRef.current = true;
    setPending(true);
    setFailureState(null);
    setEmptyState(null);
    setValidationState(null);
    const currentKey =
      keyRef.current?.attemptKey === attemptKey
        ? keyRef.current.key
        : newIdempotencyKey();
    keyRef.current = { attemptKey, key: currentKey };
    try {
      const response = await exportApi.send(
        { scope: exportScope, targetId, format },
        currentKey,
      );
      if (!mountedRef.current) {
        return;
      }
      setPending(false);
      if (response.kind === "empty-book") {
        setEmptyState({
          targetKey: target.targetKey,
          attemptKey,
          message: response.message,
        });
        return;
      }
      onToast?.(exportSentToastText(response.filename));
      overlays.closeTop();
    } catch (error: unknown) {
      if (!mountedRef.current) {
        return;
      }
      setPending(false);
      if (isNotFound(error)) {
        setFailureState({
          targetKey: target.targetKey,
          attemptKey,
          notFound: true,
          message: isSheet
            ? EXPORT_SHEET_SHEET_NOT_FOUND_MESSAGE
            : EXPORT_SHEET_NOT_FOUND_MESSAGE,
        });
      } else {
        setFailureState({
          targetKey: target.targetKey,
          attemptKey,
          notFound: false,
          message: describeError(error, EXPORT_SHEET_FAILED_MESSAGE),
        });
      }
    } finally {
      submittingRef.current = false;
      if (mountedRef.current) {
        setPending(false);
      }
    }
  };

  const form = (
    <>
      {isSheet ? null : (
        <section className="export-sheet__section">
          <p className="desk-section-label export-sheet__label">
            {EXPORT_SHEET_SCOPE_LABEL}
          </p>
          <SegmentedTabs
            items={[
              {
                id: "book",
                label: EXPORT_SHEET_SCOPE_BOOK,
                disabled: pending,
              },
              {
                id: "chapter",
                label: EXPORT_SHEET_SCOPE_CHAPTER,
                disabled: pending || !chapterScopeAvailable,
              },
            ]}
            value={scope}
            onChange={(id) => {
              if (id === "book" || id === "chapter") {
                selectScope(id);
              }
            }}
            ariaLabel={EXPORT_SHEET_SCOPE_LABEL}
            className="export-sheet__segment"
          />
        </section>
      )}
      <section className="export-sheet__section">
        <p className="desk-section-label export-sheet__label">
          {EXPORT_SHEET_FORMAT_LABEL}
        </p>
        <SegmentedTabs
          items={EXPORT_FORMAT_OPTIONS.map((option) => ({
            id: option.value,
            label: option.label,
            disabled: pending,
          }))}
          value={format}
          onChange={(id) => {
            if (id === "markdown" || id === "docx") {
              selectFormat(id);
            }
          }}
          ariaLabel={EXPORT_SHEET_FORMAT_LABEL}
          className="export-sheet__segment"
        />
      </section>
      <p className="export-sheet__preview" aria-live="polite">
        {previewText}
      </p>
      <button
        type="button"
        className="desk-button desk-button--sheet export-sheet__send"
        disabled={pending || !ready}
        aria-busy={pending ? "true" : undefined}
        onClick={() => {
          void submit();
        }}
      >
        {EXPORT_SHEET_SUBMIT_LABEL}
      </button>
      {validation !== null ? (
        <p className="field__error" role="alert">
          {validation}
        </p>
      ) : null}
      {emptyResult !== null ? (
        <div className="export-sheet__receipt" role="status">
          <p className="export-sheet__receipt-title">
            {EXPORT_SHEET_EMPTY_TITLE}
          </p>
          <p className="export-sheet__receipt-text">{emptyResult.message}</p>
        </div>
      ) : null}
      {failure !== null ? (
        failure.notFound ? (
          <ErrorState
            title={EXPORT_SHEET_NOT_FOUND_TITLE}
            message={failure.message}
          />
        ) : (
          <ErrorState
            title={EXPORT_SHEET_FAILED_TITLE}
            message={failure.message}
            onRetry={() => {
              void submit();
            }}
          />
        )
      ) : null}
    </>
  );

  let content: ReactNode = null;
  if (isSheet) {
    if (validSheetId === null) {
      content = (
        <ErrorState
          title={SHEET_OVERLAY_NOT_FOUND}
          message={EXPORT_SHEET_SHEET_NOT_FOUND_MESSAGE}
        />
      );
    } else if (sheetDetailQuery.isPending) {
      content = <Loading label={SHEET_OVERLAY_LOADING} />;
    } else if (sheetDetailQuery.isError) {
      content = isNotFound(sheetDetailQuery.error) ? (
        <ErrorState
          title={SHEET_OVERLAY_NOT_FOUND}
          message={SHEET_OVERLAY_NOT_FOUND_MESSAGE}
        />
      ) : (
        <ErrorState
          message={describeError(
            sheetDetailQuery.error,
            SHEET_OVERLAY_LOAD_ERROR,
          )}
          onRetry={() => {
            void sheetDetailQuery.refetch();
          }}
        />
      );
    } else if (sheetDetail !== null) {
      content = form;
    }
  } else if (booksQuery.isPending) {
    content = <Loading label={EXPORT_SHEET_BOOKS_LOADING} />;
  } else if (booksQuery.isError) {
    content = (
      <ErrorState
        message={describeError(
          booksQuery.error,
          EXPORT_SHEET_BOOKS_LOAD_ERROR,
        )}
        onRetry={() => {
          void booksQuery.refetch();
        }}
      />
    );
  } else if (books.length === 0) {
    content = (
      <EmptyState
        title={EXPORT_SHEET_NO_BOOKS_TITLE}
        description={EXPORT_SHEET_NO_BOOKS_DESCRIPTION}
      />
    );
  } else if (selectedBookId === null) {
    content = (
      <EmptyState
        title={EXPORT_SHEET_NO_BOOKS_TITLE}
        description={EXPORT_SHEET_NO_BOOKS_DESCRIPTION}
      />
    );
  } else if (structureQuery.isPending) {
    content = <Loading label={EXPORT_SHEET_CHAPTERS_LOADING} />;
  } else if (structureQuery.isError) {
    content = isNotFound(structureQuery.error) ? (
      <ErrorState
        title={EXPORT_SHEET_NOT_FOUND_TITLE}
        message={EXPORT_SHEET_NOT_FOUND_MESSAGE}
      />
    ) : (
      <ErrorState
        message={describeError(
          structureQuery.error,
          EXPORT_SHEET_CHAPTERS_LOAD_ERROR,
        )}
        onRetry={() => {
          void structureQuery.refetch();
        }}
      />
    );
  } else if (structureQuery.isSuccess) {
    content = form;
  }

  const preselectError =
    !isSheet &&
    booksQuery.isSuccess &&
    (preselectBookMissing || preselectChapterMissing)
      ? EXPORT_SHEET_PRESELECT_MESSAGE
      : null;

  return (
    <div
      className="export-sheet"
      aria-busy={pending ? "true" : undefined}
    >
      {preselectError !== null ? (
        <p className="export-sheet__preselect" role="alert">
          {preselectError}
        </p>
      ) : null}
      {content}
    </div>
  );
}

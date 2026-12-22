import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useInRouterContext, useLocation } from "react-router-dom";
import type {
  DictationTextDetailResponse,
  DictationTextsListResponse,
} from "@contracts";
import { useDictationTextsApi, useSessionApi } from "../api/context";
import {
  dictationTextQueryKey,
  dictationTextsListQueryKey,
  dictationTextsQueryKey,
} from "../api/dictation-texts";
import { queryKeys } from "../api/query";
import { ConfirmBar, type ConfirmBarTone } from "../components/ConfirmBar";
import { Icon } from "../components/Icon";
import { OfflineBanner } from "../components/OfflineBanner";
import { ErrorState, Loading } from "../components/States";
import {
  ToastHost,
  type ToastMessage,
} from "../components/ToastHost";
import { describeError } from "../lib/errors";
import { useLampMode } from "../theme/context";
import {
  ActionSheet,
  type DeskActionTarget,
} from "./ActionSheet";
import {
  ATTACH_PICKER_TITLE,
  AttachPicker,
} from "./AttachPicker";
import { useAttachFlow, type AttachFlow } from "./attachFlow";
import {
  AI_EDIT_OVERLAY_PREFIX,
  ChapterOverlay,
  EXPORT_OVERLAY_TITLE,
  parseAiEditOverlayTarget,
  parseChapterOverlayId,
  CHAPTER_OVERLAY_PREFIX,
} from "./ChapterOverlay";
import { AiEditOverlay } from "./AiEditOverlay";
import { DeskBooks } from "./DeskBooks";
import {
  EXPORT_QUERY_OVERLAY_ID,
  ExportSheet,
  exportSheetOverlayId,
  parseExportOverlayTarget,
  readExportPreselect,
} from "./ExportSheet";
import {
  DeskOverlayStack,
  useDeskOverlays,
  type DeskOverlayEntry,
} from "./DeskOverlayStack";
import {
  RecordSheet,
  type RecordSheetFinishResult,
  type RecordSheetProps,
} from "./RecordSheet";
import {
  MANUAL_CHAPTER_OVERLAY_PREFIX,
  ManualChapterEdit,
  parseManualChapterOverlayId,
} from "./ManualChapterEdit";
import { ManualSheetEdit } from "./ManualSheetEdit";
import { DESK_SEARCH_PATH } from "./paths";
import { putFinishedSheets } from "./sheetCache";
import {
  resolveSheetVariant,
  type SheetTextVariant,
} from "./sheetFormat";
import {
  readSearchQueryParam,
  SEARCH_OVERLAY_ID,
  SearchOverlay,
} from "./SearchOverlay";
import { SheetOverlay } from "./SheetOverlay";
import { SheetsRibbon } from "./SheetsRibbon";
import {
  DeskDragProvider,
  useDeskDragController,
  useDeskDragging,
} from "./drag/DeskDragContext";
import { useChapterDropActions } from "./chapterDropActions";
import { useSheetDropActions } from "./sheetDropActions";
import type { OpenAttachPickerInput } from "./sheetDropActions";

export { DESK_TRAY_EMPTY, DESK_TRAY_LABEL } from "./SheetsRibbon";

export { DESK_CLOUD_LABEL } from "./BookCloud";

/**
 * Каркас экрана «Стол» (specs/011-sofia-desk/plan.md §2.3, §3.1, T-017).
 *
 * Постоянные зоны: облачко книги с подписью «книги и главы ▾», круглая лупа
 * и лампа 46×46 (лампа левее лупы), лента «Листы» с кнопкой и шевроном,
 * микрофон 86×86, подсказка `#midhint`, слоты офлайн-плашки, тоста и панели
 * подтверждения. Системной строки статуса макета нет — остаётся системная
 * область Telegram/safe-area.
 *
 * Данные берутся только через существующие `SessionApi` и `DictationTextsApi`
 * (без сети в тестах): сессия даёт название активной книги, список текстов —
 * признак «стол с записями» для подсказки и счётчик «Листов». Состояния
 * загрузки/пустоты/ошибки рисуют существующие `Loading`/`EmptyState`/
 * `ErrorState` на токенах «Рукописи». Лупа открывает оверлей поиска
 * (`SearchOverlay`), микрофон — шторку записи через `DeskOverlayStack`.
 */
export interface DeskConfirmState {
  readonly message: string;
  readonly confirmLabel?: string | undefined;
  readonly cancelLabel?: string | undefined;
  readonly tone?: ConfirmBarTone | undefined;
  readonly pending?: boolean | undefined;
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
}

export interface DeskScreenProps {
  /** Русский заголовок и подпись для панели подтверждения (T-022/T-027). */
  readonly confirm?: DeskConfirmState | null | undefined;
  /** Признак перетаскивания (готовый пропс для T-029): скрывает лупу/лампу. */
  readonly dragging?: boolean | undefined;
  /** Начальное раскрытие списка книг (переходные тесты/состояния). */
  readonly initialBooksOpen?: boolean | undefined;
  /** Начальное раскрытие ленты «Листы». */
  readonly initialSheetsOpen?: boolean | undefined;
  /** Офлайн-плашка (T-032): слот под системной областью. */
  readonly offline?: boolean | undefined;
  /** Текущий тост (T-015/T-032); таймер и очистку ведёт `ToastHost`. */
  readonly toast?: ToastMessage | null | undefined;
  readonly onToastDismiss?: ((id: string) => void) | undefined;
  /** Инъекция портов шторки записи (тесты/e2e): тот же `RecordSheet`. */
  readonly recordSheetProps?:
    | Omit<RecordSheetProps, "onFinished">
    | undefined;
}

/** Дословные подсказки пустого стола (design-system.md §2). */
export const DESK_HINTS_EMPTY = [
  "Здесь пока пусто.",
  "Нажмите микрофон — каждая запись станет листом в «Листах».",
  "Книгу можно собрать потом: перетащите лист на «＋ Книга».",
] as const;

/** Дословные подсказки стола с записями (design-system.md §2). */
export const DESK_HINTS_WITH_RECORDS = [
  "Нажмите на «Листы» — лента раскроется по датам.",
  "Потяните лист на главу — текст вставится. На книгу — станет главой.",
  "Потяните главу на «Листы» — вернётся листом.",
] as const;

export const DESK_RECORD_TITLE = "Новая запись";
export const DESK_SEARCH_TITLE = "Поиск";
export const DESK_LOAD_ERROR = "Не удалось загрузить стол";

/** Дословные тосты «Готово» (design-system.md §6.3, T-021). */
export const DESK_RECORD_FIRST_SHEET_TOAST =
  "Первый лист готов — он в «Листах». Потяните его на «＋ Книга», если хотите собрать книгу";
export const DESK_RECORD_NEXT_SHEET_TOAST =
  "Лист в «Листах» — потяните на главу или оставьте как есть";

/**
 * Тело шторки записи внутри стека оверлеев: после «Готово» сообщает о
 * созданных листах и закрывает верхний слой. Верх («✕» и «Новая запись»)
 * рисует `DeskOverlayStack`.
 */
function DeskRecordOverlay({
  onFinished,
  sheetProps,
}: {
  readonly onFinished: (result: RecordSheetFinishResult) => void;
  readonly sheetProps?: Omit<RecordSheetProps, "onFinished"> | undefined;
}): ReactNode {
  const overlays = useDeskOverlays();
  return (
    <RecordSheet
      {...sheetProps}
      onFinished={(result) => {
        onFinished(result);
        overlays.closeTop();
      }}
    />
  );
}

interface AttachMeta {
  readonly textId: string;
  readonly variant: SheetTextVariant;
  readonly onlyBookId?: string | undefined;
  readonly firstBook?: boolean | undefined;
}

/**
 * Оверлей листа внутри стека: кнопка «Прикрепить к книге или главе…»
 * открывает шторку выбора главы поверх листа с текущим вариантом текста
 * (`formatted`/`raw` по отображению). Компонент нужен, чтобы `useDeskOverlays`
 * и `useQueryClient` были доступны внутри провайдера стека.
 */
function SheetOverlayEntry({
  entry,
  textId,
  selectedVariant,
  onVariantChange,
  attachMetaRef,
}: {
  readonly entry: DeskOverlayEntry;
  readonly textId: string;
  readonly selectedVariant: SheetTextVariant | undefined;
  readonly onVariantChange: (variant: SheetTextVariant) => void;
  readonly attachMetaRef: { current: Map<string, AttachMeta> };
}): ReactNode {
  const overlays = useDeskOverlays();
  const queryClient = useQueryClient();
  const requestedVariantRef = useRef<SheetTextVariant | undefined>(
    selectedVariant,
  );

  const openPicker = (sheetId: string): void => {
    const overlayId = `attach:${sheetId}`;
    if (overlays.isOpen(overlayId)) {
      return;
    }
    const detail = queryClient.getQueryData<DictationTextDetailResponse>(
      dictationTextQueryKey(sheetId),
    )?.text;
    const requested = requestedVariantRef.current;
    const variant = detail
      ? resolveSheetVariant(detail, requested)
      : (requested ?? "raw");
    attachMetaRef.current.set(overlayId, { textId: sheetId, variant });
    overlays.open(overlayId, {
      title: ATTACH_PICKER_TITLE,
      closeKind: "close",
    });
  };

  const openExport = (sheetId: string): void => {
    const overlayId = exportSheetOverlayId(sheetId);
    if (overlays.isOpen(overlayId)) {
      return;
    }
    // Возврат фокуса после экспорта — на кнопку «Отправить в чат» в листе,
    // если она была активна (в браузере клик фокусирует кнопку).
    const active = document.activeElement;
    if (active instanceof HTMLElement && active !== document.body) {
      overlays.open(overlayId, {
        title: EXPORT_OVERLAY_TITLE,
        closeKind: "close",
        returnFocus: active,
      });
      return;
    }
    overlays.open(overlayId, {
      title: EXPORT_OVERLAY_TITLE,
      closeKind: "close",
    });
  };

  return (
    <SheetOverlay
      textId={textId}
      fallbackTitle={entry.title}
      selectedVariant={selectedVariant}
      onVariantChange={(variant) => {
        requestedVariantRef.current = variant;
        onVariantChange(variant);
      }}
      onAttach={openPicker}
      onShare={openExport}
    />
  );
}

function DeskLampButton(): ReactNode {
  const { mode, toggle } = useLampMode();
  const isEvening = mode === "evening";
  return (
    <button
      type="button"
      className="desk-tool desk-tool--lamp"
      aria-label="Переключить свет лампы"
      aria-pressed={isEvening}
      onClick={toggle}
    >
      <Icon name="lamp" />
    </button>
  );
}

export interface BookFocusRequest {
  readonly bookId: string;
  readonly nonce: number;
}

interface DeskScreenContentProps extends DeskScreenProps {
  readonly querySearch: string;
  readonly pathname: string;
  readonly booksOpen: boolean;
  readonly onBooksOpenChange: (
    value: boolean | ((previous: boolean) => boolean),
  ) => void;
  readonly bookFocusRequest: BookFocusRequest | null;
  readonly sheetsOpen: boolean;
  readonly onSheetsToggle: () => void;
  readonly onSearchSeed: (query: string) => void;
  readonly pushToast: (toast: Omit<ToastMessage, "id">) => void;
}

interface DeskScreenMainProps extends DeskScreenContentProps {
  /** Подтверждение удаления листа после drop в корзину (T-030). */
  readonly sheetDeleteConfirm?: ReactNode;
  /** Подтверждение удаления главы после drop в корзину (T-031). */
  readonly chapterDeleteConfirm?: ReactNode;
}

function DeskScreenMain({
  confirm,
  dragging = false,
  booksOpen,
  onBooksOpenChange,
  bookFocusRequest,
  offline = false,
  querySearch,
  pathname,
  sheetsOpen,
  onSheetsToggle,
  onSearchSeed,
  pushToast,
  toast,
  onToastDismiss,
  sheetDeleteConfirm = null,
  chapterDeleteConfirm = null,
}: DeskScreenMainProps): ReactNode {
  const sessionApi = useSessionApi();
  const dictationTextsApi = useDictationTextsApi();
  const overlays = useDeskOverlays();
  const dragActive = useDeskDragging();
  const dragController = useDeskDragController();
  const isDragging = dragging || dragActive;
  const [actionTarget, setActionTarget] = useState<DeskActionTarget | null>(
    null,
  );
  const actionTriggerRef = useRef<HTMLElement | null>(null);
  const handledExportQueryRef = useRef<string | null>(null);
  const handledSearchLinkRef = useRef<string | null>(null);

  // Закрытие/открытие оверлея поверх «Стола» всегда очищает активный drag:
  // исходник восстанавливается, ghost и зоны исчезают, фокус не ломается.
  useEffect(() => {
    if (overlays.top !== null) {
      dragController?.cancelDrag();
    }
  }, [overlays.top, dragController]);

  const openSearch = useCallback(
    (trigger: HTMLElement | null): void => {
      onSearchSeed("");
      overlays.open(SEARCH_OVERLAY_ID, {
        title: DESK_SEARCH_TITLE,
        closeKind: "back",
        returnFocus: trigger,
      });
    },
    [onSearchSeed, overlays],
  );

  // Глубокая ссылка `/search?q=…` открывает оверлей поиска с начальным
  // запросом. Повторно не открывается после закрытия, пока маршрут не
  // сменится: ключ — строка query текущего перехода.
  useEffect(() => {
    if (pathname !== DESK_SEARCH_PATH) {
      handledSearchLinkRef.current = null;
      return;
    }
    if (handledSearchLinkRef.current === querySearch) {
      return;
    }
    handledSearchLinkRef.current = querySearch;
    onSearchSeed(readSearchQueryParam(querySearch));
    if (overlays.isOpen(SEARCH_OVERLAY_ID)) {
      return;
    }
    overlays.open(SEARCH_OVERLAY_ID, {
      title: DESK_SEARCH_TITLE,
      closeKind: "back",
    });
  }, [pathname, querySearch, onSearchSeed, overlays]);

  const openActionSheet = useCallback(
    (target: DeskActionTarget, trigger: HTMLElement | null): void => {
      if (trigger !== null && trigger.isConnected) {
        trigger.focus();
      }
      actionTriggerRef.current = trigger;
      setActionTarget(target);
    },
    [],
  );

  const closeActionSheet = useCallback((): void => {
    setActionTarget(null);
  }, []);

  // Предвыбор `/export?bookId=…&chapterId=…&sheetId=…`: переходный «Стол»
  // открывает шторку «Отправить в чат» с целью из query (T-026); закрытие
  // шторки не переоткрывает её, потому что строка query запоминается.
  useEffect(() => {
    if (handledExportQueryRef.current === querySearch) {
      return;
    }
    handledExportQueryRef.current = querySearch;
    const preselect = readExportPreselect(querySearch);
    if (
      preselect.bookId === null &&
      preselect.chapterId === null &&
      preselect.sheetId === null
    ) {
      return;
    }
    if (overlays.isOpen(EXPORT_QUERY_OVERLAY_ID)) {
      return;
    }
    overlays.open(EXPORT_QUERY_OVERLAY_ID, {
      title: EXPORT_OVERLAY_TITLE,
      closeKind: "close",
    });
  }, [overlays, querySearch]);

  const sessionQuery = useQuery({
    queryKey: queryKeys.session,
    queryFn: ({ signal }) => sessionApi.info({ signal }),
  });
  const sheetsQuery = useQuery({
    queryKey: dictationTextsListQueryKey(""),
    queryFn: ({ signal }) => dictationTextsApi.list({ signal }),
  });

  const items = sheetsQuery.isSuccess ? sheetsQuery.data.items : [];
  const hasItems = items.length > 0;
  const isPending = sessionQuery.isPending || sheetsQuery.isPending;
  const error = sessionQuery.isError
    ? sessionQuery.error
    : sheetsQuery.isError
      ? sheetsQuery.error
      : null;

  const retry = (): void => {
    void sessionQuery.refetch();
    void sheetsQuery.refetch();
  };

  const toolsHidden = booksOpen || isDragging;
  const midhintHidden = booksOpen || sheetsOpen;
  const screenClasses = [
    "desk",
    "desk-screen",
    offline ? "desk-screen--offline" : "",
    isDragging ? "desk-screen--dragging" : "",
  ]
    .filter((value) => value !== "")
    .join(" ");

  let midhintContent: ReactNode;
  if (error) {
    midhintContent = (
      <ErrorState
        title={DESK_LOAD_ERROR}
        message={describeError(error, DESK_LOAD_ERROR)}
        onRetry={retry}
      />
    );
  } else if (isPending) {
    midhintContent = <Loading label="Загрузка стола…" />;
  } else {
    const hints = hasItems ? DESK_HINTS_WITH_RECORDS : DESK_HINTS_EMPTY;
    midhintContent = hints.map((text, index) => (
      <p
        key={text}
        className={index === 0 && !hasItems ? "desk-midhint__lead" : undefined}
      >
        {text}
      </p>
    ));
  }

  return (
    <main
      className={screenClasses}
      aria-labelledby="desk-title"
      data-desk-state={isPending ? "loading" : error ? "error" : "ready"}
      data-dragging={isDragging ? "true" : undefined}
    >
      <h1 className="visually-hidden" id="desk-title">
        Стол
      </h1>

      <div className="desk-screen__top">
        <div className="desk-bookzone">
          <DeskBooks
            booksOpen={booksOpen}
            focusBookRequest={bookFocusRequest}
            sessionActiveBook={sessionQuery.data?.activeBook ?? null}
            onToggleBooks={() => {
              onBooksOpenChange((open) => !open);
            }}
            onOpenBooks={() => {
              onBooksOpenChange(true);
            }}
            onCloseBooks={() => {
              onBooksOpenChange(false);
            }}

            onOpenBookActions={(book, trigger) => {
              openActionSheet(
                { kind: "book", bookId: book.id, title: book.title },
                trigger,
              );
            }}
            onOpenChapterActions={(book, chapter, trigger) => {
              openActionSheet(
                {
                  kind: "chapter",
                  bookId: book.id,
                  chapterId: chapter.id,
                  title: chapter.title,
                },
                trigger,
              );
            }}
          />
        </div>

        <div className="desk-screen__tools" hidden={toolsHidden}>
          <DeskLampButton />
          <button
            type="button"
            className="desk-tool desk-tool--search"
            aria-label="Поиск"
            onClick={(event) => {
              openSearch(event.currentTarget);
            }}
          >
            <Icon name="search" />
          </button>
        </div>
      </div>

      <div id="midhint" className="desk-midhint" hidden={midhintHidden}>
        {midhintContent}
      </div>

      <div className="desk-screen__bottom">
        <SheetsRibbon
          open={sheetsOpen}
          onToggle={onSheetsToggle}
          onOpenActions={(item, trigger) => {
            openActionSheet(
              { kind: "sheet", textId: item.id, title: item.title },
              trigger,
            );
          }}
        />

        <button
          type="button"
          className="desk-mic"
          aria-label="Диктовать"
          onClick={(event) => {
            overlays.open("record", {
              title: DESK_RECORD_TITLE,
              closeKind: "close",
              returnFocus: event.currentTarget,
            });
          }}
        >
          <Icon name="mic" />
        </button>
      </div>

      <div className="desk-slot" data-slot="offline" id="offlineBar">
        <OfflineBanner visible={offline} />
      </div>
      <div className="desk-slot" data-slot="toast" id="toast" />
      {typeof document !== "undefined"
        ? createPortal(
            <ToastHost toast={toast} onDismiss={onToastDismiss} />,
            document.body,
          )
        : null}
      <div className="desk-slot" data-slot="confirm" id="confirm">
        {confirm ? (
          <ConfirmBar
            message={confirm.message}
            confirmLabel={confirm.confirmLabel}
            cancelLabel={confirm.cancelLabel}
            tone={confirm.tone}
            pending={confirm.pending}
            onConfirm={confirm.onConfirm}
            onCancel={confirm.onCancel}
          />
        ) : null}
        {sheetDeleteConfirm}
        {chapterDeleteConfirm}
      </div>

      {actionTarget !== null ? (
        <ActionSheet
          open
          target={actionTarget}
          onClose={closeActionSheet}
          returnFocusRef={actionTriggerRef}
          onToast={pushToast}
        />
      ) : null}
    </main>
  );
}

interface DeskScreenContentWrapperProps extends DeskScreenContentProps {
  readonly attachFlow: AttachFlow;
  readonly attachMetaRef: RefObject<Map<string, AttachMeta>>;
}

function DeskScreenContent({
  pushToast,
  attachFlow,
  attachMetaRef,
  ...rest
}: DeskScreenContentWrapperProps): ReactNode {
  const overlays = useDeskOverlays();
  const openAttachPicker = useCallback(
    (input: OpenAttachPickerInput): void => {
      const overlayId = `attach:${input.textId}`;
      if (overlays.isOpen(overlayId)) {
        return;
      }
      attachMetaRef.current.set(overlayId, {
        textId: input.textId,
        variant: input.variant,
        firstBook: input.firstBookOnly || undefined,
      });
      overlays.open(overlayId, {
        title: ATTACH_PICKER_TITLE,
        closeKind: "close",
        ...(input.returnFocus ? { returnFocus: input.returnFocus } : {}),
      });
    },
    [attachMetaRef, overlays],
  );
  const sheetDrop = useSheetDropActions({
    pushToast,
    attachFlow,
    openAttachPicker,
  });
  const chapterDrop = useChapterDropActions({ pushToast });
  const handleDrop = useCallback(
    (result: Parameters<typeof sheetDrop.handleDrop>[0]): void => {
      if (result.item.kind === "chapter") {
        chapterDrop.handleDrop(result);
        return;
      }
      sheetDrop.handleDrop(result);
    },
    [chapterDrop, sheetDrop],
  );
  return (
    <DeskDragProvider onDrop={handleDrop}>
      <DeskScreenMain
        {...rest}
        pushToast={pushToast}
        sheetDeleteConfirm={sheetDrop.deleteConfirm}
        chapterDeleteConfirm={chapterDrop.deleteConfirm}
      />
    </DeskDragProvider>
  );
}

export function DeskScreen(props: DeskScreenProps): ReactNode {
  const inRouter = useInRouterContext();
  if (inRouter) {
    return <RouterDeskScreen {...props} />;
  }
  const search = typeof window === "undefined" ? "" : window.location.search;
  const pathname =
    typeof window === "undefined" ? "" : window.location.pathname;
  return (
    <DeskScreenImpl {...props} querySearch={search} pathname={pathname} />
  );
}

function RouterDeskScreen(props: DeskScreenProps): ReactNode {
  const location = useLocation();
  return (
    <DeskScreenImpl
      {...props}
      querySearch={location.search}
      pathname={location.pathname}
    />
  );
}

interface DeskScreenImplProps extends DeskScreenProps {
  readonly querySearch: string;
  readonly pathname: string;
}

function DeskScreenImpl({
  querySearch,
  pathname,
  ...props
}: DeskScreenImplProps): ReactNode {
  const queryClient = useQueryClient();
  const [booksOpen, setBooksOpen] = useState(props.initialBooksOpen ?? false);
  const [bookFocusRequest, setBookFocusRequest] =
    useState<BookFocusRequest | null>(null);
  const bookFocusSeqRef = useRef(0);
  const [sheetsOpen, setSheetsOpen] = useState(
    props.initialSheetsOpen ?? false,
  );
  const [internalToast, setInternalToast] = useState<ToastMessage | null>(null);
  const sheetVariantsRef = useRef<Record<string, SheetTextVariant>>({});
  const attachMetaRef = useRef(new Map<string, AttachMeta>());
  const toastSeqRef = useRef(0);
  const searchInitialQueryRef = useRef(readSearchQueryParam(querySearch));

  const setSearchSeed = useCallback((query: string): void => {
    searchInitialQueryRef.current = query;
  }, []);

  const openBookFromSearch = useCallback((bookId: string): void => {
    setBooksOpen(true);
    bookFocusSeqRef.current += 1;
    setBookFocusRequest({ bookId, nonce: bookFocusSeqRef.current });
  }, []);

  const pushToast = useCallback((toast: Omit<ToastMessage, "id">): void => {
    toastSeqRef.current += 1;
    setInternalToast({
      id: `desk-toast-${String(toastSeqRef.current)}`,
      ...toast,
    });
  }, []);

  const showToast = useCallback(
    (text: string): void => {
      pushToast({ text });
    },
    [pushToast],
  );

  const attachFlow = useAttachFlow(pushToast);
  const { completeAttach } = attachFlow;

  const handleRecordFinished = useCallback(
    (result: RecordSheetFinishResult): void => {
      const cached = queryClient.getQueryData<DictationTextsListResponse>(
        dictationTextsListQueryKey(""),
      );
      const isFirst = (cached?.items.length ?? 0) === 0;
      putFinishedSheets(queryClient, result.sheets);
      void queryClient.invalidateQueries({
        queryKey: dictationTextsQueryKey,
      });
      setSheetsOpen(true);
      showToast(
        isFirst
          ? DESK_RECORD_FIRST_SHEET_TOAST
          : DESK_RECORD_NEXT_SHEET_TOAST,
      );
    },
    [queryClient, showToast],
  );

  const renderOverlay = useCallback(
    (entry: DeskOverlayEntry): ReactNode => {
      if (entry.id.startsWith("sheet:")) {
        const textId = entry.id.slice("sheet:".length);
        return (
          <SheetOverlayEntry
            entry={entry}
            textId={textId}
            selectedVariant={sheetVariantsRef.current[textId]}
            onVariantChange={(variant) => {
              sheetVariantsRef.current[textId] = variant;
            }}
            attachMetaRef={attachMetaRef}
          />
        );
      }
      if (entry.id.startsWith("attach:")) {
        const meta = attachMetaRef.current.get(entry.id);
        if (meta === undefined) {
          return null;
        }
        const { textId, variant } = meta;
        return (
          <AttachPicker
            textId={textId}
            variant={variant}
            onlyBookId={meta.onlyBookId}
            onlyFirstBook={meta.firstBook}
            overlayId={entry.id}
            onAttached={(result, target) => {
              completeAttach(result, { textId, target });
            }}
          />
        );
      }
      if (entry.id.startsWith("manual-sheet:")) {
        const textId = entry.id.slice("manual-sheet:".length);
        return (
          <ManualSheetEdit
            textId={textId}
            overlayId={entry.id}
            variant={sheetVariantsRef.current[textId]}
            onToast={showToast}
          />
        );
      }
      if (entry.id.startsWith(CHAPTER_OVERLAY_PREFIX)) {
        const chapterId = parseChapterOverlayId(entry.id);
        if (chapterId === null) {
          return null;
        }
        return (
          <ChapterOverlay chapterId={chapterId} overlayId={entry.id} />
        );
      }
      if (entry.id.startsWith(MANUAL_CHAPTER_OVERLAY_PREFIX)) {
        const parsed = parseManualChapterOverlayId(entry.id);
        if (parsed === null) {
          return null;
        }
        return (
          <ManualChapterEdit
            chapterId={parsed.chapterId}
            overlayId={entry.id}
            paragraphIndex={parsed.paragraphIndex}
            onToast={showToast}
          />
        );
      }
      if (entry.id.startsWith(AI_EDIT_OVERLAY_PREFIX)) {
        const target = parseAiEditOverlayTarget(entry.id);
        if (target === null) {
          return null;
        }
        return (
          <AiEditOverlay
            chapterId={target.chapterId}
            overlayId={entry.id}
            paragraphIndex={target.paragraphIndex}
            pushToast={pushToast}
          />
        );
      }
      if (
        entry.id === EXPORT_QUERY_OVERLAY_ID ||
        entry.id.startsWith("export:")
      ) {
        const target = parseExportOverlayTarget(entry.id);
        if (target === null) {
          return null;
        }
        return <ExportSheet overlayId={entry.id} onToast={showToast} />;
      }
      switch (entry.id) {
        case SEARCH_OVERLAY_ID:
          return (
            <SearchOverlay
              initialQuery={searchInitialQueryRef.current}
              onOpenBook={openBookFromSearch}
            />
          );
        case "record":
          return (
            <DeskRecordOverlay
              onFinished={handleRecordFinished}
              sheetProps={props.recordSheetProps}
            />
          );
        default:
          return (
            <div
              className="desk-overlay__body"
              data-overlay-content={entry.id}
            />
          );
      }
    },
    [
      completeAttach,
      handleRecordFinished,
      openBookFromSearch,
      props.recordSheetProps,
      pushToast,
      showToast,
    ],
  );

  const handleToastDismiss = useCallback(
    (id: string): void => {
      if (props.toast?.id === id) {
        props.onToastDismiss?.(id);
      }
      setInternalToast((current) => (current?.id === id ? null : current));
    },
    [props.onToastDismiss, props.toast],
  );

  return (
    <DeskOverlayStack renderOverlay={renderOverlay}>
      <DeskScreenContent
        {...props}
        attachFlow={attachFlow}
        attachMetaRef={attachMetaRef}
        booksOpen={booksOpen}
        onBooksOpenChange={setBooksOpen}
        bookFocusRequest={bookFocusRequest}
        pushToast={pushToast}
        querySearch={querySearch}
        pathname={pathname}
        sheetsOpen={sheetsOpen}
        onSheetsToggle={() => {
          setSheetsOpen((open) => !open);
        }}
        onSearchSeed={setSearchSeed}
        toast={props.toast ?? internalToast}
        onToastDismiss={handleToastDismiss}
      />
    </DeskOverlayStack>
  );
}

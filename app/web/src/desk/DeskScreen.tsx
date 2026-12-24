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
import {
  useInRouterContext,
  useLocation,
  useNavigate,
} from "react-router-dom";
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
  ATTACH_PICKER_TITLE,
  AttachPicker,
} from "./AttachPicker";
import { useAttachFlow, type AttachFlow } from "./attachFlow";
import {
  AI_EDIT_OVERLAY_PREFIX,
  AI_EDIT_OVERLAY_TITLE,
  ChapterOverlay,
  EXPORT_OVERLAY_TITLE,
  aiEditOverlayId,
  chapterOverlayId,
  parseAiEditOverlayTarget,
  parseChapterOverlayId,
  CHAPTER_OVERLAY_PREFIX,
} from "./ChapterOverlay";
import {
  AiEditOverlay,
  parseAiEditPreviewOverlayId,
  aiEditPreviewOverlayId,
} from "./AiEditOverlay";
import { DeskBooks } from "./DeskBooks";
import {
  EXPORT_QUERY_OVERLAY_ID,
  ExportSheet,
  exportSheetOverlayId,
  parseExportOverlayTarget,
} from "./ExportSheet";
import {
  DeskOverlayStack,
  useDeskOverlays,
  type DeskOverlayEntry,
  type DeskRouteOverlay,
} from "./DeskOverlayStack";
import {
  RecordSheet,
  type RecordSheetFinishResult,
  type RecordSheetProps,
} from "./RecordSheet";
import {
  MANUAL_CHAPTER_OVERLAY_PREFIX,
  MANUAL_CHAPTER_PARAGRAPH_TITLE,
  MANUAL_CHAPTER_TITLE,
  ManualChapterEdit,
  manualChapterOverlayId,
  parseManualChapterOverlayId,
} from "./ManualChapterEdit";
import { MANUAL_SHEET_TITLE, ManualSheetEdit } from "./ManualSheetEdit";
import { PATHS } from "../paths";
import { readEditChapter } from "../lib/edit-chapter";
import {
  parseDeskRoute,
  parseExportQuerySelection,
  parseSearchQuery,
} from "./routeState";
import {
  clearStartParamUrl,
  parseStartParam,
  type DeskStartAction,
} from "./startParam";
import { putFinishedSheets } from "./sheetCache";
import {
  resolveSheetVariant,
  type SheetTextVariant,
} from "./sheetFormat";
import { SEARCH_OVERLAY_ID, SearchOverlay } from "./SearchOverlay";
import { SheetOverlay } from "./SheetOverlay";
import { DESK_SHEET_FALLBACK_TITLE, SheetsRibbon } from "./SheetsRibbon";
import {
  DeskDragProvider,
  useDeskDragController,
  useDeskDragging,
} from "./drag/DeskDragContext";
import { useBookDropActions } from "./bookDropActions";
import { useChapterDropActions } from "./chapterDropActions";
import {
  DESK_LOCAL_SAVED_TOAST,
  DeskOfflineProvider,
  useDeskOffline,
  type DeskOfflineEnvironment,
} from "./offline";
import { DeskOutboxConflictBar } from "./OutboxConflictBar";
import { useSheetDropActions } from "./sheetDropActions";
import type { OpenAttachPickerInput } from "./sheetDropActions";
import type { VoiceRecorder } from "../media/recorder";
import type { MicrophoneSession } from "../media/microphoneSession";
import type { AudioUploader } from "../api/upload";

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
  /** Инъекция офлайн-очереди (тесты/оболочка): хранилище, сеть, буфер. */
  readonly offlineEnvironment?: DeskOfflineEnvironment | undefined;
  /** Текущий тост (T-015/T-032); таймер и очистку ведёт `ToastHost`. */
  readonly toast?: ToastMessage | null | undefined;
  readonly onToastDismiss?: ((id: string) => void) | undefined;
  /** Инъекция портов шторки записи (тесты/e2e): тот же `RecordSheet`. */
  readonly recordSheetProps?:
    | Omit<RecordSheetProps, "onFinished">
    | undefined;
  /** Инъекция порта записи для ИИ-правки (e2e): тот же `AiEditOverlay`. */
  readonly aiEditRecorder?: VoiceRecorder | undefined;
  /** Инъекция загрузчика голосовой инструкции ИИ-правки (e2e). */
  readonly aiEditUploader?: AudioUploader | undefined;
  /** Общий на сеанс микрофон для шторки записи и ИИ-правки (тесты/e2e). */
  readonly microphone?: MicrophoneSession | undefined;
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
  /** Однократно открыть форму «Новая книга» (стартовый параметр `newbook`). */
  readonly initialNewBook: boolean;
  readonly sheetsOpen: boolean;
  readonly onSheetsToggle: () => void;
  readonly onSearchSeed: (query: string) => void;
  readonly pushToast: (toast: Omit<ToastMessage, "id">) => void;
}

interface DeskScreenMainProps extends DeskScreenContentProps {
  /** Подтверждение удаления книги после drop в корзину. */
  readonly bookDeleteConfirm?: ReactNode;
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
  initialNewBook,
  offline = false,
  sheetsOpen,
  onSheetsToggle,
  onSearchSeed,
  toast,
  onToastDismiss,
  bookDeleteConfirm = null,
  sheetDeleteConfirm = null,
  chapterDeleteConfirm = null,
}: DeskScreenMainProps): ReactNode {
  const offlineController = useDeskOffline();
  const offlineVisible = offline || (offlineController?.isOffline ?? false);
  const sessionApi = useSessionApi();
  const dictationTextsApi = useDictationTextsApi();
  const overlays = useDeskOverlays();
  const dragActive = useDeskDragging();
  const dragController = useDeskDragController();
  const isDragging = dragging || dragActive;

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
    offlineVisible ? "desk-screen--offline" : "",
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
            initialNewBook={initialNewBook}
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
        <SheetsRibbon open={sheetsOpen} onToggle={onSheetsToggle} />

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
        <OfflineBanner visible={offlineVisible} />
      </div>
      <DeskOutboxConflictBar />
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
        {bookDeleteConfirm}
        {sheetDeleteConfirm}
        {chapterDeleteConfirm}
      </div>
    </main>
  );
}

/**
 * Синхронизация стека оверлеев с URL «Стола»: глубокие ссылки открывают
 * соответствующий оверлей (и его родителя), не добавляя записей в историю.
 */
function DeskRouteOverlaySync({
  pathname,
  querySearch,
  onNavigate,
  onSearchSeed,
}: {
  readonly pathname: string;
  readonly querySearch: string;
  readonly onNavigate: (path: string) => void;
  readonly onSearchSeed: (query: string) => void;
}): ReactNode {
  const { syncRouteStack } = useDeskOverlays();
  // Стек оверлеев из URL: глубокие ссылки открывают соответствующее состояние
  // без лишних редиректов, `syncRouteStack` не пишет новую запись истории.
  useEffect(() => {
    const route = parseDeskRoute(pathname, querySearch);
    const goHome = (): void => {
      onNavigate(PATHS.home);
    };
    const chapterLayer = (
      chapterId: string,
      onClose: () => void,
    ): DeskRouteOverlay => ({
      id: chapterOverlayId(chapterId),
      title: "Глава",
      closeKind: "back",
      onClose,
    });
    const layers: DeskRouteOverlay[] = [];
    switch (route.kind) {
      case "home":
      case "toc":
      case "drafts":
        break;
      case "dictation":
        layers.push({
          id: "record",
          title: DESK_RECORD_TITLE,
          closeKind: "close",
          onClose: goHome,
        });
        break;
      case "chapter":
        layers.push(chapterLayer(route.chapterId, goHome));
        break;
      case "chapterText": {
        const chapterId = route.chapterId;
        const parent = PATHS.chapter(chapterId);
        layers.push(chapterLayer(chapterId, goHome));
        layers.push({
          id: manualChapterOverlayId(chapterId, route.paragraphIndex),
          title:
            route.paragraphIndex === undefined
              ? MANUAL_CHAPTER_TITLE
              : MANUAL_CHAPTER_PARAGRAPH_TITLE,
          closeKind: "back",
          onClose: () => {
            onNavigate(parent);
          },
        });
        break;
      }
      case "chapterEdit": {
        const chapterId = route.chapterId;
        const parent = PATHS.chapter(chapterId);
        layers.push(chapterLayer(chapterId, goHome));
        layers.push({
          id: aiEditOverlayId(chapterId, route.paragraphIndex),
          title: AI_EDIT_OVERLAY_TITLE,
          closeKind: "back",
          onClose: () => {
            onNavigate(parent);
          },
        });
        break;
      }
      case "editPreview": {
        const chapterId = readEditChapter(route.editId);
        if (chapterId !== null) {
          // Закрытие главы после «Применить» должно вести на «Стол»:
          // предпросмотр уже переводит на `/chapters/:id`, а слой главы
          // остаётся под ним. Ссылка на тот же `/chapters/:id` оставляла бы
          // URL глубокой ссылкой при закрытии оверлея.
          layers.push(chapterLayer(chapterId, goHome));
        }
        layers.push({
          id: aiEditPreviewOverlayId(route.editId),
          title: AI_EDIT_OVERLAY_TITLE,
          closeKind: "back",
          onClose:
            chapterId === null
              ? goHome
              : () => {
                  onNavigate(PATHS.chapter(chapterId));
                },
        });
        break;
      }
      case "sheet":
        layers.push({
          id: `sheet:${route.textId}`,
          title: DESK_SHEET_FALLBACK_TITLE,
          closeKind: "back",
          onClose: goHome,
        });
        break;
      case "sheetEdit": {
        const textId = route.textId;
        layers.push({
          id: `sheet:${textId}`,
          title: DESK_SHEET_FALLBACK_TITLE,
          closeKind: "back",
          onClose: goHome,
        });
        layers.push({
          id: `manual-sheet:${textId}`,
          title: MANUAL_SHEET_TITLE,
          closeKind: "back",
          onClose: () => {
            onNavigate(PATHS.sheet(textId));
          },
        });
        break;
      }
      case "export":
        break;
      case "search":
        onSearchSeed(parseSearchQuery(querySearch));
        break;
    }
    if (route.kind === "export") {
      layers.push({
        id: EXPORT_QUERY_OVERLAY_ID,
        title: EXPORT_OVERLAY_TITLE,
        closeKind: "close",
        onClose: goHome,
      });
    } else if (parseExportQuerySelection(querySearch).hasAny) {
      layers.push({
        id: EXPORT_QUERY_OVERLAY_ID,
        title: EXPORT_OVERLAY_TITLE,
        closeKind: "close",
        onClose: goHome,
      });
    }
    if (route.kind === "search") {
      layers.push({
        id: SEARCH_OVERLAY_ID,
        title: DESK_SEARCH_TITLE,
        closeKind: "back",
        onClose: goHome,
      });
    }
    syncRouteStack(layers);
  }, [pathname, querySearch, onNavigate, onSearchSeed, syncRouteStack]);

  return null;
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
  const bookDrop = useBookDropActions({ pushToast });
  const handleDrop = useCallback(
    (result: Parameters<typeof sheetDrop.handleDrop>[0]): void => {
      if (result.item.kind === "book") {
        bookDrop.handleDrop(result);
        return;
      }
      if (result.item.kind === "chapter") {
        chapterDrop.handleDrop(result);
        return;
      }
      sheetDrop.handleDrop(result);
    },
    [bookDrop, chapterDrop, sheetDrop],
  );
  return (
    <DeskDragProvider onDrop={handleDrop}>
      <DeskScreenMain
        {...rest}
        pushToast={pushToast}
        bookDeleteConfirm={bookDrop.deleteConfirm}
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
  const hash = typeof window === "undefined" ? "" : window.location.hash;
  const fallbackNavigate = (path: string): void => {
    if (typeof window === "undefined") {
      return;
    }
    try {
      window.history.replaceState(window.history.state, "", path);
    } catch {
      // История недоступна — экран остаётся в текущем состоянии.
    }
  };
  return (
    <DeskScreenImpl
      {...props}
      querySearch={search}
      queryHash={hash}
      pathname={pathname}
      onNavigate={fallbackNavigate}
    />
  );
}

function RouterDeskScreen(props: DeskScreenProps): ReactNode {
  const location = useLocation();
  const navigate = useNavigate();
  const onNavigate = useCallback(
    (path: string): void => {
      navigate(path, { replace: true });
    },
    [navigate],
  );
  return (
    <DeskScreenImpl
      {...props}
      querySearch={location.search}
      queryHash={location.hash}
      pathname={location.pathname}
      onNavigate={onNavigate}
    />
  );
}

interface DeskScreenImplProps extends DeskScreenProps {
  readonly querySearch: string;
  readonly queryHash: string;
  readonly pathname: string;
  readonly onNavigate: (path: string) => void;
}

function DeskScreenImpl({
  querySearch,
  queryHash,
  pathname,
  onNavigate,
  ...props
}: DeskScreenImplProps): ReactNode {
  const [internalToast, setInternalToast] = useState<ToastMessage | null>(null);
  const toastSeqRef = useRef(0);
  const pushToast = useCallback((toast: Omit<ToastMessage, "id">): void => {
    toastSeqRef.current += 1;
    setInternalToast({
      id: `desk-toast-${String(toastSeqRef.current)}`,
      ...toast,
    });
  }, []);
  const handleToastDismiss = useCallback(
    (id: string): void => {
      if (props.toast?.id === id) {
        props.onToastDismiss?.(id);
      }
      setInternalToast((current) => (current?.id === id ? null : current));
    },
    [props.onToastDismiss, props.toast],
  );

  // Провайдер офлайн-очереди оборачивает всё тело «Стола»: иначе хуки
  // `useAttachFlow`/`useDeskOffline` ниже видят `null`, и drag-прикрепление
  // при обрыве сети уходит напрямую в API вместо очереди (T-032).
  return (
    <DeskOfflineProvider
      environment={props.offlineEnvironment}
      onToast={pushToast}
    >
      <DeskScreenBody
        {...props}
        querySearch={querySearch}
        queryHash={queryHash}
        pathname={pathname}
        onNavigate={onNavigate}
        pushToast={pushToast}
        toast={props.toast ?? internalToast}
        onToastDismiss={handleToastDismiss}
      />
    </DeskOfflineProvider>
  );
}

interface DeskScreenBodyProps
  extends Omit<DeskScreenImplProps, "toast" | "onToastDismiss"> {
  readonly pushToast: (toast: Omit<ToastMessage, "id">) => void;
  readonly toast: ToastMessage | null;
  readonly onToastDismiss: (id: string) => void;
}

function DeskScreenBody({
  querySearch,
  queryHash,
  pathname,
  onNavigate,
  pushToast,
  toast,
  onToastDismiss,
  ...props
}: DeskScreenBodyProps): ReactNode {
  const queryClient = useQueryClient();
  const initialRoute = parseDeskRoute(pathname, querySearch);
  // Стартовый параметр TMA читается один раз при монтировании «Стола»:
  // повторный ре-рендер или закрытие формы не должны применять действие снова.
  const [startAction] = useState<DeskStartAction | null>(() =>
    parseStartParam(querySearch),
  );
  const startParamClearedRef = useRef(false);
  const [booksOpen, setBooksOpen] = useState(
    props.initialBooksOpen ??
      (initialRoute.kind === "toc" || startAction === "mybooks"),
  );
  const [bookFocusRequest, setBookFocusRequest] =
    useState<BookFocusRequest | null>(null);
  const bookFocusSeqRef = useRef(0);
  const [sheetsOpen, setSheetsOpen] = useState<boolean>(
    props.initialSheetsOpen ?? initialRoute.kind === "drafts",
  );
  const sheetVariantsRef = useRef<Record<string, SheetTextVariant>>({});
  const attachMetaRef = useRef(new Map<string, AttachMeta>());
  const [searchInitialQuery, setSearchInitialQuery] = useState(() =>
    parseSearchQuery(querySearch),
  );
  const previousRouteKindRef = useRef(initialRoute.kind);

  // Применённый стартовый параметр сразу убирается из URL через
  // `history.replaceState`: путь, остальные query и хеш сохраняются, а
  // перезагрузка без параметра открывает обычный «Стол». Неизвестный или
  // отсутствующий параметр не трогает историю.
  useEffect(() => {
    if (startAction === null || startParamClearedRef.current) {
      return;
    }
    startParamClearedRef.current = true;
    if (typeof window === "undefined") {
      return;
    }
    const nextUrl = clearStartParamUrl(pathname, querySearch, queryHash);
    try {
      window.history.replaceState(window.history.state, "", nextUrl);
    } catch {
      // История недоступна — действие уже применено, URL остаётся прежним.
    }
  }, [pathname, queryHash, querySearch, startAction]);

  const setSearchSeed = useCallback((query: string): void => {
    setSearchInitialQuery(query);
  }, []);

  // Базовые зоны «Стола» по маршруту: `/toc` раскрывает список книг,
  // `/drafts` — ленту «Листы», возврат браузером к `/` закрывает их. Возврат
  // после завершения записи (`/dictation` → `/`) сохраняет ленту, открытую
  // действием «Готово».
  useEffect(() => {
    const route = parseDeskRoute(pathname, querySearch);
    const previous = previousRouteKindRef.current;
    previousRouteKindRef.current = route.kind;
    if (route.kind === "toc") {
      setBooksOpen(true);
      setSheetsOpen(false);
    } else if (route.kind === "drafts") {
      setSheetsOpen(true);
      setBooksOpen(false);
    } else if (
      route.kind === "home" &&
      (previous === "toc" || previous === "drafts")
    ) {
      setBooksOpen(false);
      setSheetsOpen(false);
    }
  }, [pathname, querySearch]);


  const openBookFromSearch = useCallback((bookId: string): void => {
    setBooksOpen(true);
    bookFocusSeqRef.current += 1;
    setBookFocusRequest({ bookId, nonce: bookFocusSeqRef.current });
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
      if (result.queued === true) {
        if (result.offlineAnnounced !== true) {
          showToast(DESK_LOCAL_SAVED_TOAST);
        }
        return;
      }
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
            onQueued={() => {
              showToast(DESK_LOCAL_SAVED_TOAST);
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
            recorder={props.aiEditRecorder}
            microphone={props.microphone}
            uploader={props.aiEditUploader}
            pushToast={pushToast}
            onNavigate={onNavigate}
          />
        );
      }
      const previewEditId = parseAiEditPreviewOverlayId(entry.id);
      if (previewEditId !== null) {
        return (
          <AiEditOverlay
            editId={previewEditId}
            overlayId={entry.id}
            pushToast={pushToast}
            onNavigate={onNavigate}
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
              key={searchInitialQuery}
              initialQuery={searchInitialQuery}
              onOpenBook={openBookFromSearch}
            />
          );
        case "record":
          return (
            <DeskRecordOverlay
              onFinished={handleRecordFinished}
              sheetProps={
                props.microphone === undefined
                  ? props.recordSheetProps
                  : {
                      ...props.recordSheetProps,
                      microphone: props.microphone,
                    }
              }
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
      props.aiEditRecorder,
      props.aiEditUploader,
      props.microphone,
      props.recordSheetProps,
      onNavigate,
      pushToast,
      searchInitialQuery,
      showToast,
    ],
  );

  return (
    <DeskOverlayStack renderOverlay={renderOverlay}>
      <DeskRouteOverlaySync
        pathname={pathname}
        querySearch={querySearch}
        onNavigate={onNavigate}
        onSearchSeed={setSearchSeed}
      />
      <DeskScreenContent
        {...props}
        attachFlow={attachFlow}
        attachMetaRef={attachMetaRef}
        booksOpen={booksOpen}
        onBooksOpenChange={setBooksOpen}
        bookFocusRequest={bookFocusRequest}
        initialNewBook={startAction === "newbook"}
        pushToast={pushToast}
        querySearch={querySearch}
        pathname={pathname}
        sheetsOpen={sheetsOpen}
        onSheetsToggle={() => {
          setSheetsOpen((open) => !open);
        }}
        onSearchSeed={setSearchSeed}
        toast={toast}
        onToastDismiss={onToastDismiss}
      />
    </DeskOverlayStack>
  );
}

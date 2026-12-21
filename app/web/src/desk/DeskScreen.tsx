import { useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { useDictationTextsApi, useSessionApi } from "../api/context";
import { dictationTextsListQueryKey } from "../api/dictation-texts";
import { queryKeys } from "../api/query";
import { ConfirmBar, type ConfirmBarTone } from "../components/ConfirmBar";
import { Icon } from "../components/Icon";
import { OfflineBanner } from "../components/OfflineBanner";
import { EmptyState, ErrorState, Loading } from "../components/States";
import { ToastHost, type ToastMessage } from "../components/ToastHost";
import { describeError } from "../lib/errors";
import { useLampMode } from "../theme/context";
import {
  DeskOverlayStack,
  useDeskOverlays,
  type DeskOverlayEntry,
} from "./DeskOverlayStack";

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
 * `ErrorState` на токенах «Рукописи». Лупа открывает будущий оверлей поиска,
 * микрофон — будущую шторку записи через `DeskOverlayStack`.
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

export const DESK_CLOUD_LABEL = "книги и главы ▾";
export const DESK_TRAY_LABEL = "Листы";
export const DESK_TRAY_EMPTY = "Листов нет — нажмите микрофон.";
export const DESK_RECORD_TITLE = "Новая запись";
export const DESK_SEARCH_TITLE = "Поиск";
export const DESK_LOAD_ERROR = "Не удалось загрузить стол";

/**
 * Заголовки будущих оверлеев. Содержимое поиска/записи появится в T-020 и
 * T-028; каркас уже открывает и закрывает слой со всеми правилами стека.
 */
function renderDeskOverlay(entry: DeskOverlayEntry): ReactNode {
  switch (entry.id) {
    case "search":
      return (
        <div
          className="desk-overlay__body"
          data-overlay-content="search"
          aria-label={DESK_SEARCH_TITLE}
        />
      );
    case "record":
      return (
        <div
          className="desk-overlay__body"
          data-overlay-content="record"
          aria-label={DESK_RECORD_TITLE}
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

function DeskScreenContent({
  confirm,
  dragging = false,
  initialBooksOpen = false,
  initialSheetsOpen = false,
  offline = false,
  toast,
  onToastDismiss,
}: DeskScreenProps): ReactNode {
  const sessionApi = useSessionApi();
  const dictationTextsApi = useDictationTextsApi();
  const overlays = useDeskOverlays();
  const [booksOpen, setBooksOpen] = useState(initialBooksOpen);
  const [sheetsOpen, setSheetsOpen] = useState(initialSheetsOpen);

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

  const activeBook = sessionQuery.data?.activeBook ?? null;
  const cloudTitle = activeBook?.title ?? "Книга";
  const toolsHidden = booksOpen || dragging;
  const midhintHidden = booksOpen || sheetsOpen;
  const sheetCount = sheetsQuery.isSuccess ? items.length : 0;

  const screenClasses = [
    "desk",
    "desk-screen",
    offline ? "desk-screen--offline" : "",
    dragging ? "desk-screen--dragging" : "",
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

  let bookListContent: ReactNode;
  if (sessionQuery.isError) {
    bookListContent = (
      <ErrorState
        title={DESK_LOAD_ERROR}
        message={describeError(sessionQuery.error, DESK_LOAD_ERROR)}
        onRetry={() => {
          void sessionQuery.refetch();
        }}
      />
    );
  } else if (sessionQuery.isPending) {
    bookListContent = <Loading label="Загрузка книг…" />;
  } else if (!activeBook) {
    bookListContent = (
      <EmptyState title="Книг пока нет" description="＋ создать книгу" />
    );
  } else {
    bookListContent = (
      <p className="desk-booklist__active">{activeBook.title}</p>
    );
  }

  let sheetsContent: ReactNode;
  if (sheetsQuery.isError) {
    sheetsContent = (
      <ErrorState
        message={describeError(sheetsQuery.error, DESK_LOAD_ERROR)}
        onRetry={() => {
          void sheetsQuery.refetch();
        }}
      />
    );
  } else if (sheetsQuery.isPending) {
    sheetsContent = <Loading label="Загрузка листов…" />;
  } else if (items.length === 0) {
    sheetsContent = <EmptyState title={DESK_TRAY_EMPTY} />;
  } else {
    sheetsContent = (
      <ul className="desk-sheets-preview" aria-label={DESK_TRAY_LABEL}>
        {items.map((item) => (
          <li key={item.id} className="desk-sheets-preview__item">
            <span className="desk-sheets-preview__title">
              {item.title ?? "Новая запись"}
            </span>
          </li>
        ))}
      </ul>
    );
  }

  return (
    <main
      className={screenClasses}
      aria-labelledby="desk-title"
      data-desk-state={isPending ? "loading" : error ? "error" : "ready"}
      data-dragging={dragging ? "true" : undefined}
    >
      <h1 className="visually-hidden" id="desk-title">
        Стол
      </h1>

      <div className="desk-screen__top">
        <div className="desk-bookzone">
          <button
            type="button"
            className={
              activeBook ? "desk-cloud" : "desk-cloud desk-cloud--empty"
            }
            aria-label="Книги и главы"
            aria-expanded={booksOpen}
            aria-controls="booklist"
            data-drop="cloud"
            onClick={() => {
              setBooksOpen((open) => !open);
            }}
          >
            <span className="desk-cloud__papers" aria-hidden="true">
              <span className="desk-cloud__paper desk-cloud__paper--back" />
              <span className="desk-cloud__paper desk-cloud__paper--mid" />
            </span>
            <span className="desk-cloud__face desk-cloud__paper desk-cloud__paper--front">
              <span className="desk-cloud__title">{cloudTitle}</span>
              {!activeBook ? (
                <span className="desk-cloud__meta">
                  необязательно — если захотите собрать книгу
                </span>
              ) : null}
            </span>
            <span className="desk-cloud__more">{DESK_CLOUD_LABEL}</span>
          </button>
          <div
            id="booklist"
            className="desk-booklist"
            hidden={!booksOpen}
            aria-label="Книги и главы"
          >
            <div className="desk-booklist__head">
              <span className="desk-booklist__title">Книги и главы</span>
              <button
                type="button"
                className="desk-booklist__collapse"
                onClick={() => {
                  setBooksOpen(false);
                }}
              >
                свернуть ▴
              </button>
            </div>
            {bookListContent}
          </div>
        </div>

        <div className="desk-screen__tools" hidden={toolsHidden}>
          <DeskLampButton />
          <button
            type="button"
            className="desk-tool desk-tool--search"
            aria-label="Поиск"
            onClick={(event) => {
              overlays.open("search", {
                title: DESK_SEARCH_TITLE,
                closeKind: "back",
                returnFocus: event.currentTarget,
              });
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
        <div
          id="tray"
          className={sheetsOpen ? "desk-tray desk-tray--open" : "desk-tray"}
          data-drop="drafts"
        >
          <div
            id="sheets"
            className="desk-tray__panel"
            hidden={!sheetsOpen}
            aria-label={DESK_TRAY_LABEL}
          >
            {sheetsContent}
          </div>
          <button
            type="button"
            className="desk-tray__button"
            aria-expanded={sheetsOpen}
            aria-controls="sheets"
            onClick={() => {
              setSheetsOpen((open) => !open);
            }}
          >
            <span className="desk-tray__label">{DESK_TRAY_LABEL}</span>
            {sheetCount > 0 ? (
              <span className="desk-tray__count">{sheetCount}</span>
            ) : null}
            <span className="desk-tray__chev" aria-hidden="true">
              ▴
            </span>
          </button>
        </div>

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

      <div className="desk-slot" data-slot="offline">
        <OfflineBanner visible={offline} />
      </div>
      <div className="desk-slot" data-slot="toast">
        <ToastHost toast={toast} onDismiss={onToastDismiss} />
      </div>
      <div className="desk-slot" data-slot="confirm">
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
      </div>
    </main>
  );
}

export function DeskScreen(props: DeskScreenProps): ReactNode {
  return (
    <DeskOverlayStack renderOverlay={renderDeskOverlay}>
      <DeskScreenContent {...props} />
    </DeskOverlayStack>
  );
}

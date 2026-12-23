/**
 * Лента «Листы» внизу слева «Стола» (specs/011-sofia-desk/spec.md FR-4,
 * design-system.md §2, §6.2, T-019).
 *
 * Кнопка «Листы» со счётчиком (скрыт при 0) и шевроном `▴` раскрывает вверх
 * панель шириной 268 px и высотой до 372 px. Список читается существующим
 * `GET /api/dictation/texts` через общий кэш `["dictation-texts", ""]`: экран
 * «Стола» использует тот же ключ для подсказки, поэтому данные не дублируются.
 * Серверная фильтрация/валидация не повторяются — только сортировка по
 * времени и группировка по локальным датам («Сегодня», «Вчера», «12 марта»);
 * заголовки групп sticky к верху ленты.
 *
 * Карточка: название (`title || "Без названия"`), две строки сырого текста
 * (`-webkit-line-clamp: 2`), мета — «форматируется…» для `queued`/`running`,
 * «не удалось расшифровать · Повторить» для `failed`, иначе время `HH:MM`.
 * Рядом с названием — карандаш «Переименовать лист «…»» (`type="button"`,
 * тач-цель ≥44×44 px, сосед кнопки открытия, не вложен в неё): название
 * заменяется инлайн-полем на месте без кнопки «Сохранить», сохранение —
 * `blur`/`Enter`/`compositionend` через `PATCH /api/dictation/texts/:textId`
 * с `{ title: string | null }`; пустое/пробельное — `null`, неизменённое не
 * отправляется, `Escape` отменяет, ошибка сохраняет ввод и показывает русскую
 * ошибку с повтором. В шапке открытого листа (`SheetOverlay`) карандаша нет.
 * Тап по карточке открывает будущий оверлей листа через стек «Стола»
 * (`DeskOverlayStack`), а «Повторить» вызывает существующий
 * `POST /api/dictation/texts/:textId/format` с `Idempotency-Key`, обновляет
 * кэш и не трогает распознанный текст/аудио (сервер хранит их до TTL).
 * Пока в списке есть `queued`/`running`, лента опрашивает
 * `GET /api/dictation/texts` без перезагрузки; инвалидация кэша обновляет
 * статусы сразу. Текст выводится только React-узлами, без небезопасной
 * вставки разметки. Карточки используют `useDeskDrag`: на тач-устройствах
 * drag начинается после короткого удержания 200 мс и смещения >8 px, а
 * быстрый свайп по ленте остаётся прокруткой.
 */
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { DictationTextListItem } from "@contracts";
import { useDictationTextsApi } from "../api/context";
import {
  dictationTextsListQueryKey,
} from "../api/dictation-texts";
import { Icon } from "../components";
import { EmptyState, ErrorState, Loading } from "../components/States";
import { describeError } from "../lib/errors";
import { newIdempotencyKey } from "../lib/uuid";
import { validateSheetTitle } from "../lib/validation";
import { useDeskDrag } from "./drag/useDeskDrag";
import { useDeskOverlays } from "./DeskOverlayStack";
import {
  SHEET_RENAME_FAILED_MESSAGE,
  SHEET_RENAME_INPUT_LABEL,
  InlineRenameField,
  sheetRenameLabel,
  useInlineRename,
} from "./InlineRename";
import {
  applySheetUpdate,
  invalidateSheetQueries,
  invalidateSheets,
} from "./sheetCache";

export const DESK_TRAY_LABEL = "Листы";
export const DESK_TRAY_EMPTY = "Листов нет — нажмите микрофон.";
export const DESK_SHEET_FALLBACK_TITLE = "Без названия";
export const DESK_SHEET_FORMATTING = "форматируется…";
export const DESK_SHEET_FAILED_TEXT = "не удалось расшифровать";
export const DESK_SHEET_RETRY_LABEL = "Повторить";
export { sheetRenameLabel } from "./InlineRename";
export const DESK_SHEETS_LOADING = "Загрузка листов…";
export const DESK_SHEETS_LOAD_ERROR =
  "Не удалось загрузить листы. Попробуйте ещё раз.";
export const DESK_SHEETS_RETRY_FAILED_MESSAGE =
  "Не удалось повторить. Попробуйте ещё раз.";
export const DESK_SHEETS_POLL_INTERVAL_MS = 1_000;

const DATE_GROUP_FORMATTER = new Intl.DateTimeFormat("ru-RU", {
  day: "numeric",
  month: "long",
});

/** Название карточки с прежним UI-фолбэком для `null`/пустой строки. */
export function sheetTitle(
  item: Pick<DictationTextListItem, "title">,
): string {
  const title = item.title?.trim() ?? "";
  return title === "" ? DESK_SHEET_FALLBACK_TITLE : title;
}

/** Локальное время листа `HH:MM`; невалидная дата даёт пустую строку. */
export function formatSheetTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return "";
  }
  const hours = String(date.getHours()).padStart(2, "0");
  const minutes = String(date.getMinutes()).padStart(2, "0");
  return `${hours}:${minutes}`;
}

/** Заголовок группы по локальному дню: «Сегодня», «Вчера», «12 марта». */
export function sheetDateGroupLabel(
  iso: string,
  now: Date = new Date(),
): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return "Без даты";
  }
  const todayStart = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate(),
  ).getTime();
  const dateStart = new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate(),
  ).getTime();
  if (dateStart === todayStart) {
    return "Сегодня";
  }
  const yesterdayStart = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate() - 1,
  ).getTime();
  if (dateStart === yesterdayStart) {
    return "Вчера";
  }
  return DATE_GROUP_FORMATTER.format(date);
}

function createdAtMs(item: DictationTextListItem): number | null {
  const ms = Date.parse(item.createdAt);
  return Number.isNaN(ms) ? null : ms;
}

/** Новые листы первыми; записи без валидного времени остаются в конце. */
export function sortSheets(
  items: readonly DictationTextListItem[],
): DictationTextListItem[] {
  return [...items].sort((left, right) => {
    const leftMs = createdAtMs(left);
    const rightMs = createdAtMs(right);
    if (leftMs === null && rightMs === null) {
      return 0;
    }
    if (leftMs === null) {
      return 1;
    }
    if (rightMs === null) {
      return -1;
    }
    return rightMs - leftMs;
  });
}

export interface SheetGroup {
  readonly label: string;
  readonly items: readonly DictationTextListItem[];
}

/** Группы по датам в порядке убывания времени (как в макете §6.2). */
export function groupSheetsByDate(
  items: readonly DictationTextListItem[],
  now: Date = new Date(),
): SheetGroup[] {
  const groups: { label: string; items: DictationTextListItem[] }[] = [];
  for (const item of sortSheets(items)) {
    const label = sheetDateGroupLabel(item.createdAt, now);
    const last = groups[groups.length - 1];
    if (last !== undefined && last.label === label) {
      last.items.push(item);
    } else {
      groups.push({ label, items: [item] });
    }
  }
  return groups;
}

function hasActiveFormatting(
  items: readonly DictationTextListItem[],
): boolean {
  return items.some(
    (item) => item.formatStatus === "queued" || item.formatStatus === "running",
  );
}

interface SheetCardProps {
  readonly item: DictationTextListItem;
  readonly onOpen: (
    item: DictationTextListItem,
    trigger: HTMLButtonElement,
  ) => void;
}

function SheetCard({ item, onOpen }: SheetCardProps): ReactNode {
  const api = useDictationTextsApi();
  const queryClient = useQueryClient();
  const [retrying, setRetrying] = useState(false);
  const [retryError, setRetryError] = useState<string | null>(null);
  const pendingRef = useRef(false);
  const mountedRef = useRef(true);
  const attemptRef = useRef<{ status: string; key: string } | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const openButtonRef = useRef<HTMLButtonElement | null>(null);
  const title = sheetTitle(item);
  const currentTitle = item.title ?? "";
  const rename = useInlineRename({
    title: currentTitle,
    validate: validateSheetTitle,
    onSave: async (value) => {
      const response = await api.rename(
        item.id,
        value === "" ? null : value,
      );
      applySheetUpdate(queryClient, response.text);
      invalidateSheetQueries(queryClient);
    },
    fallbackError: SHEET_RENAME_FAILED_MESSAGE,
    returnFocusRef: openButtonRef,
  });
  const { triggerProps } = useDeskDrag({
    kind: "sheet",
    id: item.id,
    title,
    primaryAction: () => {
      const trigger = openButtonRef.current;
      if (trigger) {
        onOpen(item, trigger);
      }
    },
  });
  const formatting =
    item.formatStatus === "queued" || item.formatStatus === "running";
  const failed = item.formatStatus === "failed";

  const retry = async (): Promise<void> => {
    if (pendingRef.current) {
      return;
    }
    pendingRef.current = true;
    if (mountedRef.current) {
      setRetrying(true);
      setRetryError(null);
    }
    if (attemptRef.current?.status !== item.formatStatus) {
      attemptRef.current = {
        status: item.formatStatus,
        key: newIdempotencyKey(),
      };
    }
    const key = attemptRef.current.key;
    try {
      const response = await api.format(item.id, key);
      attemptRef.current = null;
      applySheetUpdate(queryClient, response.text);
      invalidateSheets(queryClient);
    } catch (failure) {
      if (mountedRef.current) {
        setRetryError(
          describeError(failure, DESK_SHEETS_RETRY_FAILED_MESSAGE),
        );
      }
    } finally {
      pendingRef.current = false;
      if (mountedRef.current) {
        setRetrying(false);
      }
    }
  };

  return (
    <li className="desk-sheets__item">
      <article
        className={
          failed
            ? "desk-sheets__card desk-sheets__card--failed"
            : "desk-sheets__card"
        }
        data-sheet-id={item.id}
        onClick={(event) => {
          if (rename.editing) {
            return;
          }
          if (
            event.target instanceof Element &&
            event.target.closest(
              ".desk-sheets__retry, .desk-sheets__rename, .desk-inline-rename",
            ) !== null
          ) {
            return;
          }
          const trigger = event.currentTarget.querySelector<HTMLButtonElement>(
            ".desk-sheets__open",
          );
          if (trigger !== null) {
            onOpen(item, trigger);
          }
        }}
      >
        {rename.editing ? (
          <div className="desk-sheets__open desk-sheets__open--editing">
            <InlineRenameField
              rename={rename}
              label={SHEET_RENAME_INPUT_LABEL}
              className="desk-sheets__rename-field"
            />
            <span className="desk-sheets__text">{item.preview}</span>
          </div>
        ) : (
          <button
            type="button"
            ref={openButtonRef}
            className="desk-sheets__open long-press-target"
            aria-label={`Открыть лист «${title}»`}
            data-drag="sheet"
            data-id={item.id}
            {...triggerProps}
            onClick={(event) => {
              event.stopPropagation();
              onOpen(item, event.currentTarget);
            }}
          >
            <span className="desk-sheets__title">{title}</span>
            <span className="desk-sheets__text">{item.preview}</span>
            {failed ? null : (
              <span className="desk-sheets__meta">
                {formatting
                  ? DESK_SHEET_FORMATTING
                  : formatSheetTime(item.createdAt)}
              </span>
            )}
          </button>
        )}
        {!rename.editing ? (
          <button
            type="button"
            className="desk-rename-button desk-sheets__rename"
            aria-label={sheetRenameLabel(title)}
            onPointerDown={(event) => {
              event.stopPropagation();
            }}
            onClick={(event) => {
              event.stopPropagation();
              rename.start();
            }}
          >
            <Icon name="edit" />
          </button>
        ) : null}
        {failed ? (
          <div className="desk-sheets__meta desk-sheets__meta--error">
            <span className="desk-sheets__error-text">
              {DESK_SHEET_FAILED_TEXT} ·
            </span>{" "}
            <button
              type="button"
              className="desk-sheets__retry"
              disabled={retrying}
              aria-busy={retrying ? "true" : undefined}
              onClick={(event) => {
                event.stopPropagation();
                void retry();
              }}
            >
              {DESK_SHEET_RETRY_LABEL}
            </button>
          </div>
        ) : null}
        {retryError !== null ? (
          <p className="desk-sheets__retry-error" role="alert">
            {retryError}
          </p>
        ) : null}
      </article>
    </li>
  );
}

export interface SheetsRibbonProps {
  /** Раскрыта ли панель ленты (управляет `DeskScreen`). */
  readonly open: boolean;
  /** Тап по кнопке «Листы»: раскрыть/свернуть панель. */
  readonly onToggle: () => void;
}

/**
 * Лента листов: кнопка со счётчиком/шевроном и панель с группами дат.
 * Все состояния (загрузка/пусто/ошибка с повтором/список) используют
 * существующие компоненты «Рукописи» на токенах.
 */
export function SheetsRibbon({
  open,
  onToggle,
}: SheetsRibbonProps): ReactNode {
  const api = useDictationTextsApi();
  const overlays = useDeskOverlays();
  const listQuery = useQuery({
    queryKey: dictationTextsListQueryKey(""),
    queryFn: ({ signal }) => api.list({ signal }),
    staleTime: 0,
    refetchInterval: (state) => {
      if (state.state.status === "error") {
        return false;
      }
      const items = state.state.data?.items;
      return items !== undefined && hasActiveFormatting(items)
        ? DESK_SHEETS_POLL_INTERVAL_MS
        : false;
    },
  });

  const items = listQuery.data?.items;
  const count = items?.length ?? 0;
  const groups = useMemo(() => groupSheetsByDate(items ?? []), [items]);

  const openSheet = (
    item: DictationTextListItem,
    trigger: HTMLButtonElement,
  ): void => {
    overlays.open(`sheet:${item.id}`, {
      title: sheetTitle(item),
      closeKind: "back",
      returnFocus: trigger,
    });
  };

  let content: ReactNode;
  if (listQuery.isPending) {
    content = (
      <div className="desk-sheets__state">
        <Loading label={DESK_SHEETS_LOADING} />
      </div>
    );
  } else if (listQuery.isError) {
    content = (
      <div className="desk-sheets__state">
        <ErrorState
          message={describeError(listQuery.error, DESK_SHEETS_LOAD_ERROR)}
          onRetry={() => {
            void listQuery.refetch();
          }}
        />
      </div>
    );
  } else if (count === 0) {
    content = (
      <div className="desk-sheets__state">
        <EmptyState title={DESK_TRAY_EMPTY} />
      </div>
    );
  } else {
    content = (
      <div className="desk-sheets">
        {groups.map((group, index) => (
          <section
            key={`${group.label}-${String(index)}`}
            className="desk-sheets__group"
          >
            <h3 className="desk-sheets__group-title">{group.label}</h3>
            <ul className="desk-sheets__list" aria-label={group.label}>
              {group.items.map((item) => (
                <SheetCard key={item.id} item={item} onOpen={openSheet} />
              ))}
            </ul>
          </section>
        ))}
      </div>
    );
  }

  return (
    <div
      id="tray"
      className={open ? "desk-tray desk-tray--open" : "desk-tray"}
      data-drop="drafts"
    >
      <div
        id="sheets"
        className="desk-tray__panel"
        data-desk-scroll="sheets"
        hidden={!open}
        aria-label={DESK_TRAY_LABEL}
      >
        {content}
      </div>
      <button
        type="button"
        className="desk-tray__button"
        aria-expanded={open}
        aria-controls="sheets"
        onClick={onToggle}
      >
        <span className="desk-tray__label">{DESK_TRAY_LABEL}</span>
        {count > 0 ? (
          <span className="desk-tray__count">{count}</span>
        ) : null}
        <span className="desk-tray__chev" aria-hidden="true">
          ▴
        </span>
      </button>
    </div>
  );
}

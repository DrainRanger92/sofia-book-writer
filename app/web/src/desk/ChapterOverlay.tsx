/**
 * Оверлей главы «Стола» (specs/011-sofia-desk/spec.md FR-8,
 * design-system.md §6.6, §6.7, T-024).
 *
 * Верх «‹», название главы и иконка «поделиться» даёт `DeskOverlayStack`
 * (кнопка «поделиться» — его `setHeaderAction`); подзаголовок
 * `<N слов> · <название книги>`; тело — абзацы как `<p>` с тапом/Enter/Space,
 * открывающими правку этого абзаца. Пустая глава показывает текст «Глава пока
 * пустая. Нажмите «Править текст», чтобы написать.». Внизу — primary «Править
 * текст» (весь текст) и ghost «ИИ-правка».
 *
 * Данные читаются существующим `GET /api/chapters/:chapterId`; состояния
 * загрузки/404/ошибки показывают существующие `Loading`/`ErrorState` на
 * токенах. «Поделиться» открывает будущую шторку экспорта (T-026) с текущей
 * книгой/главой, «ИИ-правка» — будущий оверлей ИИ-правки (T-025); пока
 * данные не загружены или произошла ошибка, кнопка «поделиться» недоступна и
 * ничего не теряется. Ручная правка открывает `ManualChapterEdit` поверх
 * главы; успех обновляет кэши и возвращает в главу. Разметка — только
 * React-узлы, без небезопасной вставки HTML.
 */
import {
  useEffect,
  useRef,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from "react";
import { useQuery } from "@tanstack/react-query";
import { useChaptersApi } from "../api/context";
import { queryKeys } from "../api/query";
import { Icon } from "../components/Icon";
import { ErrorState, Loading } from "../components/States";
import { describeError, isNotFound } from "../lib/errors";
import { splitParagraphs } from "../lib/paragraphs";
import { wordsLabel } from "../lib/words";
import { useDeskOverlays } from "./DeskOverlayStack";
import {
  MANUAL_CHAPTER_PARAGRAPH_TITLE,
  MANUAL_CHAPTER_TITLE,
  manualChapterOverlayId,
} from "./ManualChapterEdit";

export const CHAPTER_OVERLAY_PREFIX = "chapter:" as const;
export const AI_EDIT_OVERLAY_PREFIX = "ai-edit:" as const;
export const EXPORT_OVERLAY_PREFIX = "export:book:" as const;

export const CHAPTER_OVERLAY_EMPTY =
  "Глава пока пустая. Нажмите «Править текст», чтобы написать.";
export const CHAPTER_OVERLAY_EDIT_TEXT = "Править текст";
export const CHAPTER_OVERLAY_AI_EDIT = "ИИ-правка";
export const CHAPTER_OVERLAY_SHARE_ARIA = "Отправить в чат";
export const CHAPTER_OVERLAY_LOADING = "Загрузка главы…";
export const CHAPTER_OVERLAY_LOAD_ERROR =
  "Не удалось загрузить главу. Попробуйте ещё раз.";
export const CHAPTER_OVERLAY_NOT_FOUND = "Не найдено.";
export const CHAPTER_OVERLAY_NOT_FOUND_MESSAGE =
  "Глава не найдена среди ваших глав.";
export const AI_EDIT_OVERLAY_TITLE = "ИИ-правка";
export const EXPORT_OVERLAY_TITLE = "Отправить в чат";

/** id слоя главы: `chapter:<chapterId>`. */
export function chapterOverlayId(chapterId: string): string {
  return `${CHAPTER_OVERLAY_PREFIX}${chapterId}`;
}

/** Разбирает id слоя главы; чужой префикс/пустой id — `null`. */
export function parseChapterOverlayId(overlayId: string): string | null {
  if (!overlayId.startsWith(CHAPTER_OVERLAY_PREFIX)) {
    return null;
  }
  const chapterId = overlayId.slice(CHAPTER_OVERLAY_PREFIX.length);
  return chapterId === "" ? null : chapterId;
}

/**
 * id оверлея ИИ-правки (T-025): `ai-edit:<chapterId>` для всей главы или
 * `ai-edit:<chapterId>:<N>` для выбранного 0-основанного абзаца.
 */
export function aiEditOverlayId(
  chapterId: string,
  paragraphIndex?: number,
): string {
  return paragraphIndex === undefined
    ? `${AI_EDIT_OVERLAY_PREFIX}${chapterId}`
    : `${AI_EDIT_OVERLAY_PREFIX}${chapterId}:${paragraphIndex}`;
}

export interface AiEditOverlayTarget {
  readonly chapterId: string;
  readonly paragraphIndex?: number | undefined;
}

/** Разбирает id оверлея ИИ-правки вместе с областью абзаца; невалидный — `null`. */
export function parseAiEditOverlayTarget(
  overlayId: string,
): AiEditOverlayTarget | null {
  if (!overlayId.startsWith(AI_EDIT_OVERLAY_PREFIX)) {
    return null;
  }
  const rest = overlayId.slice(AI_EDIT_OVERLAY_PREFIX.length);
  const parts = rest.split(":");
  const chapterId = parts[0] ?? "";
  if (chapterId === "" || parts.length > 2) {
    return null;
  }
  const rawIndex = parts[1];
  if (rawIndex === undefined) {
    return { chapterId };
  }
  if (!/^\d+$/u.test(rawIndex)) {
    return null;
  }
  const paragraphIndex = Number(rawIndex);
  if (!Number.isSafeInteger(paragraphIndex)) {
    return null;
  }
  return { chapterId, paragraphIndex };
}

/** Разбирает id оверлея ИИ-правки; невалидный — `null`. */
export function parseAiEditOverlayId(overlayId: string): string | null {
  return parseAiEditOverlayTarget(overlayId)?.chapterId ?? null;
}

/** id будущей шторки экспорта (T-026) с текущей книгой и главой. */
export function exportChapterOverlayId(
  bookId: string,
  chapterId: string,
): string {
  return `${EXPORT_OVERLAY_PREFIX}${bookId}:chapter:${chapterId}`;
}

export interface ExportOverlayTarget {
  readonly bookId: string;
  readonly chapterId: string;
}

/** Разбирает id шторки экспорта главы/книги; невалидный — `null`. */
export function parseExportOverlayId(
  overlayId: string,
): ExportOverlayTarget | null {
  if (!overlayId.startsWith(EXPORT_OVERLAY_PREFIX)) {
    return null;
  }
  const rest = overlayId.slice(EXPORT_OVERLAY_PREFIX.length);
  const match = /^([^:]+):chapter:([^:]+)$/u.exec(rest);
  if (!match) {
    return null;
  }
  const bookId = match[1] ?? "";
  const chapterId = match[2] ?? "";
  return bookId === "" || chapterId === "" ? null : { bookId, chapterId };
}

export interface ChapterOverlayProps {
  readonly chapterId: string;
  /** id слоя в `DeskOverlayStack` (для кнопки «поделиться» в шапке). */
  readonly overlayId: string;
  /** Тост «Сохранено» (общий слот «Стола»). */
  readonly onToast?: ((text: string) => void) | undefined;
}

interface ShareTarget {
  readonly bookId: string;
  readonly bookTitle: string;
  readonly chapterId: string;
  readonly chapterTitle: string;
}

export function ChapterOverlay({
  chapterId,
  overlayId,
  onToast,
}: ChapterOverlayProps): ReactNode {
  const api = useChaptersApi();
  const overlays = useDeskOverlays();
  const shareTargetRef = useRef<ShareTarget | null>(null);

  const detailQuery = useQuery({
    queryKey: queryKeys.chapter(chapterId),
    queryFn: ({ signal }) => api.text(chapterId, { signal }),
    staleTime: 0,
  });
  const detail = detailQuery.data ?? null;
  const hasDetail = detail !== null;

  useEffect(() => {
    shareTargetRef.current =
      detail === null
        ? null
        : {
            bookId: detail.book.id,
            bookTitle: detail.book.title,
            chapterId: detail.chapter.id,
            chapterTitle: detail.chapter.title,
          };
  }, [detail]);

  // Кнопка «поделиться» живёт в правом краю шапки `DeskOverlayStack`: так «‹»,
  // название главы и иконка остаются частью верхней строки оверлея.
  useEffect(() => {
    overlays.setHeaderAction(
      overlayId,
      <button
        type="button"
        className="desk-overlay__close chapter-overlay__share"
        aria-label={CHAPTER_OVERLAY_SHARE_ARIA}
        disabled={!hasDetail}
        onClick={(event) => {
          const target = shareTargetRef.current;
          if (target === null) {
            return;
          }
          overlays.open(exportChapterOverlayId(target.bookId, target.chapterId), {
            title: EXPORT_OVERLAY_TITLE,
            closeKind: "close",
            returnFocus: event.currentTarget,
          });
        }}
      >
        <Icon name="share" />
      </button>,
    );
    return () => {
      overlays.setHeaderAction(overlayId, null);
    };
  }, [overlays, overlayId, hasDetail]);

  const openManual = (
    paragraphIndex: number | undefined,
    trigger: HTMLElement | null,
  ): void => {
    if (detail === null) {
      return;
    }
    overlays.open(manualChapterOverlayId(chapterId, paragraphIndex), {
      title:
        paragraphIndex === undefined
          ? MANUAL_CHAPTER_TITLE
          : MANUAL_CHAPTER_PARAGRAPH_TITLE,
      closeKind: "back",
      returnFocus: trigger,
    });
  };

  const openAiEdit = (event: MouseEvent<HTMLButtonElement>): void => {
    if (detail === null) {
      return;
    }
    overlays.open(aiEditOverlayId(chapterId), {
      title: AI_EDIT_OVERLAY_TITLE,
      closeKind: "back",
      returnFocus: event.currentTarget,
    });
  };

  const handleParagraphKeyDown = (
    event: KeyboardEvent<HTMLParagraphElement>,
    paragraphIndex: number,
  ): void => {
    if (event.key !== "Enter" && event.key !== " ") {
      return;
    }
    event.preventDefault();
    openManual(paragraphIndex, event.currentTarget);
  };

  if (detailQuery.isError && detail === null) {
    if (isNotFound(detailQuery.error)) {
      return (
        <ErrorState
          title={CHAPTER_OVERLAY_NOT_FOUND}
          message={CHAPTER_OVERLAY_NOT_FOUND_MESSAGE}
        />
      );
    }
    return (
      <ErrorState
        message={describeError(detailQuery.error, CHAPTER_OVERLAY_LOAD_ERROR)}
        onRetry={() => {
          void detailQuery.refetch();
        }}
      />
    );
  }

  if (detail === null) {
    return <Loading label={CHAPTER_OVERLAY_LOADING} />;
  }

  const paragraphs = splitParagraphs(detail.chapter.text);
  const subtitle = `${wordsLabel(detail.chapter.wordCount)} · ${detail.book.title}`;

  return (
    <div className="chapter-overlay">
      <p className="chapter-overlay__sub">{subtitle}</p>
      <div className="chapter-overlay__body">
        {paragraphs.length > 0 ? (
          paragraphs.map((paragraph, index) => (
            <p
              key={index}
              className="chapter-overlay__paragraph"
              role="button"
              tabIndex={0}
              data-paragraph-index={index}
              onClick={(event) => {
                openManual(index, event.currentTarget);
              }}
              onKeyDown={(event) => {
                handleParagraphKeyDown(event, index);
              }}
            >
              {paragraph}
            </p>
          ))
        ) : (
          <p className="chapter-overlay__empty">{CHAPTER_OVERLAY_EMPTY}</p>
        )}
      </div>
      <div className="chapter-overlay__actions">
        <button
          type="button"
          className="desk-button desk-button--sheet chapter-overlay__edit"
          onClick={(event) => {
            openManual(undefined, event.currentTarget);
          }}
        >
          {CHAPTER_OVERLAY_EDIT_TEXT}
        </button>
        <button
          type="button"
          className="desk-button desk-button--ghost chapter-overlay__ai"
          onClick={openAiEdit}
        >
          {CHAPTER_OVERLAY_AI_EDIT}
        </button>
      </div>
    </div>
  );
}

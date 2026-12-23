import { useRef, type ReactNode } from "react";
import type {
  ApiBook,
  ApiChapterSummary,
  ChapterStructure,
} from "@contracts";
import { ErrorState, Icon, Loading } from "../components";
import { validateChapterTitle } from "../lib/validation";
import { chaptersLabel, wordsLabel } from "../lib/words";
import {
  DESK_DRAG_LONG_PRESS_MS,
  DESK_DRAG_THRESHOLD_PX,
} from "./drag/dragGeometry";
import { useDeskDrag } from "./drag/useDeskDrag";
import {
  CHAPTER_RENAME_FAILED_MESSAGE,
  CHAPTER_RENAME_INPUT_LABEL,
  InlineRenameField,
  chapterRenameLabel,
  useInlineRename,
} from "./InlineRename";

/**
 * Список книг и глав «Стола» (`#booklist`, specs/011-sofia-desk/spec.md FR-3,
 * T-018).
 *
 * Презентационный компонент без API: sticky-заголовок «Книги и главы» и
 * «свернуть ▴», карточки книг с метой «<N глав> · <M слов>» или «пока без
 * глав», шевроном `▾` и раскрывающимися плоскими строками глав (отдельная
 * кнопка-ручка `drag_indicator` «Переставить главу «…»» вне кнопки-тела,
 * «1. Название», «<N слов>», шеврон `›`), «＋ Новая глава» внизу открытой
 * книги и «＋ Новая книга» под всеми книгами. Ручка переставляет порядок
 * только в своей книге; тело строки остаётся drag-источником переноса.
 *
 * Короткий тап/клик/Enter/Space по книге раскрывает или сворачивает её, по
 * главе — открывает главу (активацию и переход выполняет контейнер). Меню и
 * шторок действий нет: все действия выполняются перетаскиванием. На
 * тач-устройствах `useDeskDrag`/`useLongPress` начинает drag после короткого
 * удержания 200 мс и смещения >8 px, оставляя быстрый свайп прокруткой списка.
 */
export const DESK_BOOKLIST_TITLE = "Книги и главы";
export const DESK_BOOKLIST_COLLAPSE = "свернуть ▴";
export const DESK_BOOKLIST_LOADING = "Загрузка книг…";
export const DESK_BOOK_CHAPTERS_LOADING = "Загрузка глав…";
export const DESK_BOOK_EMPTY_META = "пока без глав";
export const DESK_BOOK_ADD_CHAPTER = "＋ Новая глава";
export const DESK_BOOK_ADD_BOOK = "＋ Новая книга";
export const DESK_BOOK_NOT_FOUND_MESSAGE = "Книга не найдена среди ваших книг.";
export { chapterRenameLabel } from "./InlineRename";

/** Доступное имя кнопки-ручки порядка главы: «Переставить главу «…»». */
export function chapterReorderHandleLabel(title: string): string {
  return `Переставить главу «${title}»`;
}

/** Исторический порог удержания списка книг/глав (меню по нему не открывается). */
export const DESK_LONG_PRESS_MS = DESK_DRAG_LONG_PRESS_MS;
/** Смещение указателя, после которого жест считается drag (порог 8 px). */
export const DESK_LONG_PRESS_MOVE_PX = DESK_DRAG_THRESHOLD_PX;

/** Мета книги: «<N глав> · <M слов>», а для книги без глав — «пока без глав». */
export function deskBookMetaLabel(
  chaptersCount: number,
  totalWords: number,
): string {
  if (chaptersCount === 0) {
    return DESK_BOOK_EMPTY_META;
  }
  return `${chaptersLabel(chaptersCount)} · ${wordsLabel(totalWords)}`;
}

export interface BookListBook {
  readonly book: ApiBook;
  /** Раскрыта ли карточка книги (показывает строки глав). */
  readonly open: boolean;
  readonly structure?: ChapterStructure | undefined;
  readonly structureLoading: boolean;
  readonly structureError?: string | undefined;
  readonly structureNotFound: boolean;
  readonly onRetryStructure: () => void;
}

export interface BookListProps {
  readonly books: readonly BookListBook[];
  readonly booksLoading: boolean;
  readonly booksError?: string | undefined;
  readonly onRetryBooks: () => void;
  readonly onCollapse: () => void;
  readonly disabled: boolean;
  readonly onToggleBook: (bookId: string) => void;
  readonly onOpenChapter: (book: ApiBook, chapter: ApiChapterSummary) => void;
  readonly onAddChapter: (book: ApiBook) => void;
  readonly onAddBook: () => void;
  /** Переименование главы в строке раскрытой книги (выполняет контейнер). */
  readonly onRenameChapter?:
    | ((bookId: string, chapterId: string, title: string) => Promise<void>)
    | undefined;
}

export function BookList({
  books,
  booksLoading,
  booksError,
  onRetryBooks,
  onCollapse,
  disabled,
  onToggleBook,
  onOpenChapter,
  onAddChapter,
  onAddBook,
  onRenameChapter,
}: BookListProps): ReactNode {
  return (
    <>
      <div className="desk-booklist__head">
        <span className="desk-booklist__title">{DESK_BOOKLIST_TITLE}</span>
        <button
          type="button"
          className="desk-booklist__collapse"
          onClick={onCollapse}
        >
          {DESK_BOOKLIST_COLLAPSE}
        </button>
      </div>

      {booksError !== undefined ? (
        <ErrorState message={booksError} onRetry={onRetryBooks} />
      ) : booksLoading ? (
        <Loading label={DESK_BOOKLIST_LOADING} />
      ) : (
        <>
          <ul className="desk-booklist__books">
            {books.map((entry) => (
              <BookCard
                key={entry.book.id}
                entry={entry}
                disabled={disabled}
                onToggleBook={onToggleBook}
                onOpenChapter={onOpenChapter}
                onAddChapter={onAddChapter}
                onRenameChapter={onRenameChapter}
              />
            ))}
          </ul>
          <button
            type="button"
            className="desk-booklist__add desk-booklist__add-book"
            data-drop="newbook"
            disabled={disabled}
            onClick={onAddBook}
          >
            {DESK_BOOK_ADD_BOOK}
          </button>
        </>
      )}
    </>
  );
}

interface BookCardProps {
  readonly entry: BookListBook;
  readonly disabled: boolean;
  readonly onToggleBook: (bookId: string) => void;
  readonly onOpenChapter: (book: ApiBook, chapter: ApiChapterSummary) => void;
  readonly onAddChapter: (book: ApiBook) => void;
  readonly onRenameChapter?:
    | ((bookId: string, chapterId: string, title: string) => Promise<void>)
    | undefined;
}

function BookCard({
  entry,
  disabled,
  onToggleBook,
  onOpenChapter,
  onAddChapter,
  onRenameChapter,
}: BookCardProps): ReactNode {
  const { book, open, structure } = entry;
  const { triggerProps } = useDeskDrag({
    kind: "book",
    id: book.id,
    title: book.title,
    primaryAction: () => {
      onToggleBook(book.id);
    },
    disabled,
  });
  const chapters = structure
    ? [...structure.chapters].sort(
        (left, right) => left.position - right.position,
      )
    : [];
  const meta =
    structure === undefined
      ? null
      : deskBookMetaLabel(chapters.length, structure.totalWords);
  const chevronClass = open
    ? "desk-book__chev desk-book__chev--open"
    : "desk-book__chev";
  const chaptersId = `desk-book-chapters-${book.id}`;

  let chapterContent: ReactNode;
  if (entry.structureNotFound) {
    chapterContent = (
      <ErrorState
        title="Не найдено."
        message={DESK_BOOK_NOT_FOUND_MESSAGE}
      />
    );
  } else if (entry.structureError !== undefined) {
    chapterContent = (
      <ErrorState
        message={entry.structureError}
        onRetry={entry.onRetryStructure}
      />
    );
  } else if (entry.structureLoading || structure === undefined) {
    chapterContent = <Loading label={DESK_BOOK_CHAPTERS_LOADING} />;
  } else {
    chapterContent = (
      <>
        {chapters.length > 0 ? (
          <ol className="desk-booklist__chapters">
            {chapters.map((chapter) => (
              <ChapterRow
                key={chapter.id}
                book={book}
                chapter={chapter}
                disabled={disabled}
                onOpenChapter={onOpenChapter}
                onRenameChapter={onRenameChapter}
              />
            ))}
          </ol>
        ) : null}
        <button
          type="button"
          className="desk-booklist__add"
          disabled={disabled}
          onClick={() => {
            onAddChapter(book);
          }}
        >
          {DESK_BOOK_ADD_CHAPTER}
        </button>
      </>
    );
  }

  return (
    <li className="desk-book" data-book-id={book.id}>
      <button
        type="button"
        className="desk-book__head long-press-target"
        aria-expanded={open}
        aria-controls={chaptersId}
        disabled={disabled}
        data-drag="book"
        data-id={book.id}
        data-drop="book"
        {...triggerProps}
        onClick={() => {
          onToggleBook(book.id);
        }}
      >
        <span className="desk-book__info">
          <span className="desk-book__title">{book.title}</span>
          {meta !== null ? (
            <span className="desk-book__meta">{meta}</span>
          ) : null}
        </span>
        <span className={chevronClass} aria-hidden="true">
          ▾
        </span>
      </button>

      {open ? (
        <div className="desk-book__chapters" id={chaptersId}>
          {chapterContent}
        </div>
      ) : null}
    </li>
  );
}

interface ChapterRowProps {
  readonly book: ApiBook;
  readonly chapter: ApiChapterSummary;
  readonly disabled: boolean;
  readonly onOpenChapter: (book: ApiBook, chapter: ApiChapterSummary) => void;
  readonly onRenameChapter?:
    | ((bookId: string, chapterId: string, title: string) => Promise<void>)
    | undefined;
}

function ChapterRow({
  book,
  chapter,
  disabled,
  onOpenChapter,
  onRenameChapter,
}: ChapterRowProps): ReactNode {
  const chapterButtonRef = useRef<HTMLButtonElement | null>(null);
  const rename = useInlineRename({
    title: chapter.title,
    validate: validateChapterTitle,
    onSave: (value) =>
      onRenameChapter !== undefined
        ? onRenameChapter(book.id, chapter.id, value)
        : Promise.resolve(),
    fallbackError: CHAPTER_RENAME_FAILED_MESSAGE,
    returnFocusRef: chapterButtonRef,
  });
  const { triggerProps } = useDeskDrag({
    kind: "chapter",
    id: chapter.id,
    title: chapter.title,
    primaryAction: () => {
      onOpenChapter(book, chapter);
    },
    disabled,
  });
  const { triggerProps: handleTriggerProps } = useDeskDrag({
    kind: "chapter",
    id: chapter.id,
    title: chapter.title,
    handle: true,
    bookId: book.id,
    disabled,
  });

  return (
    <li className="desk-booklist__chapter-row" data-chapter-row={chapter.id}>
      <button
        type="button"
        className="desk-book__grip-button long-press-target"
        aria-label={chapterReorderHandleLabel(chapter.title)}
        data-drag-handle="chapter"
        disabled={disabled}
        {...handleTriggerProps}
      >
        <Icon name="drag_indicator" className="desk-book__grip" />
      </button>
      {rename.editing ? (
        <div className="desk-book__chapter desk-book__chapter--editing">
          <span className="desk-book__chapter-num">
            {`${chapter.position + 1}.`}
          </span>
          <InlineRenameField
            rename={rename}
            label={CHAPTER_RENAME_INPUT_LABEL}
            className="desk-book__chapter-rename-field"
          />
        </div>
      ) : (
        <button
          ref={chapterButtonRef}
          type="button"
          className="desk-book__chapter long-press-target"
          aria-label={`${chapter.position + 1}. ${chapter.title}`}
          data-chapter-id={chapter.id}
          data-drag="chapter"
          data-id={chapter.id}
          data-drop="chapter"
          disabled={disabled}
          {...triggerProps}
          onClick={() => {
            onOpenChapter(book, chapter);
          }}
        >
          <span className="desk-book__chapter-name">
            <span className="desk-book__chapter-num">
              {`${chapter.position + 1}.`}
            </span>{" "}
            <span className="desk-book__chapter-title">{chapter.title}</span>
          </span>
          <span className="desk-book__chapter-words">
            {wordsLabel(chapter.wordCount)}
          </span>
          <span className="desk-book__chapter-chev" aria-hidden="true">
            ›
          </span>
        </button>
      )}
      {!rename.editing ? (
        <button
          type="button"
          className="desk-rename-button desk-book__chapter-rename"
          aria-label={chapterRenameLabel(chapter.title)}
          disabled={disabled}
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
    </li>
  );
}

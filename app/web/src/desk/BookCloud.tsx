import { useRef, type ReactNode } from "react";
import { Icon } from "../components";
import { validateBookTitle } from "../lib/validation";
import { useDeskDrag } from "./drag/useDeskDrag";
import {
  BOOK_RENAME_FAILED_MESSAGE,
  BOOK_RENAME_INPUT_LABEL,
  InlineRenameField,
  bookRenameLabel,
  useInlineRename,
} from "./InlineRename";

/**
 * Облачко книги «Стола» (specs/011-sofia-desk/spec.md FR-2, FR-3, T-018;
 * specs/013-sofia-desk-simplify/plan.md §2.4, T-004).
 *
 * Презентационный компонент без API: при наличии книг рисует стопку из трёх
 * бумажек (верхняя — название активной книги и мета «<N глав> · <M слов>»),
 * подпись «книги и главы ▾» и служит кнопкой раскрытия/закрытия списка
 * `#booklist`. Рядом с облаком (соседней кнопкой, не внутри кнопки-триггера)
 * — карандаш «Переименовать книгу «…»»: по нажатию название заменяется
 * инлайн-полем на месте, сохранение — `blur`/`Enter`/`compositionend`,
 * `Escape` отменяет. Без книг — пунктирное облачко «Книга» с подписью
 * «необязательно — если захотите собрать книгу», «＋ создать книгу» и зоной
 * будущего броска `newbook`; нажатие открывает форму создания книги.
 */
export const DESK_CLOUD_LABEL = "книги и главы ▾";
export const DESK_CLOUD_EMPTY_TITLE = "Книга";
export const DESK_CLOUD_EMPTY_META =
  "необязательно — если захотите собрать книгу";
export const DESK_CLOUD_CREATE_LABEL = "＋ создать книгу";
export const DESK_CLOUD_ARIA_LABEL = "Книги и главы";
export const DESK_CLOUD_CREATE_ARIA_LABEL = "Создать книгу";
export { bookRenameLabel } from "./InlineRename";

export interface BookCloudProps {
  /** Есть ли у автора книги: от этого зависит стопка или пустое облачко. */
  readonly hasBooks: boolean;
  /** Название активной книги (верхняя бумажка). */
  readonly activeBookTitle?: string | null | undefined;
  /** Мета активной книги «<N глав> · <M слов>»; пока структура не пришла — нет. */
  readonly activeMeta?: string | null | undefined;
  /** Раскрыт ли список книг (`aria-expanded`). */
  readonly open: boolean;
  /** Тап по облачку с книгами: раскрыть/свернуть список. */
  readonly onToggle: () => void;
  /** Тап по пустому облачку: открыть форму создания первой книги. */
  readonly onCreateBook: () => void;
  /** Активная книга для перетаскивания (`null`/пусто — drag недоступен). */
  readonly dragBookId?: string | null | undefined;
  readonly dragBookTitle?: string | null | undefined;
  /** Сохранение нового названия активной книги (выполняет контейнер). */
  readonly onRenameBook?: ((title: string) => Promise<void>) | undefined;
}

export function BookCloud({
  hasBooks,
  activeBookTitle,
  activeMeta,
  open,
  onToggle,
  onCreateBook,
  dragBookId = null,
  dragBookTitle = null,
  onRenameBook,
}: BookCloudProps): ReactNode {
  const bookId = hasBooks ? (dragBookId?.trim() ?? "") : "";
  const canDrag = bookId !== "";
  const title = activeBookTitle ?? DESK_CLOUD_EMPTY_TITLE;
  const titleButtonRef = useRef<HTMLButtonElement | null>(null);
  const rename = useInlineRename({
    title,
    validate: validateBookTitle,
    onSave: (value) =>
      onRenameBook !== undefined ? onRenameBook(value) : Promise.resolve(),
    fallbackError: BOOK_RENAME_FAILED_MESSAGE,
    returnFocusRef: titleButtonRef,
  });
  const { triggerProps } = useDeskDrag({
    kind: "book",
    id: bookId,
    title: dragBookTitle?.trim() || undefined,
    primaryAction: hasBooks ? onToggle : onCreateBook,
    disabled: !canDrag,
  });

  if (!hasBooks) {
    return (
      <button
        type="button"
        className="desk-cloud desk-cloud--empty"
        aria-label={DESK_CLOUD_CREATE_ARIA_LABEL}
        data-drop="newbook"
        onClick={onCreateBook}
      >
        <span className="desk-cloud__face desk-cloud__paper desk-cloud__paper--front">
          <span className="desk-cloud__title">{DESK_CLOUD_EMPTY_TITLE}</span>
          <span className="desk-cloud__meta">{DESK_CLOUD_EMPTY_META}</span>
        </span>
        <span className="desk-cloud__more">{DESK_CLOUD_CREATE_LABEL}</span>
      </button>
    );
  }

  const canRename = activeBookTitle !== null && activeBookTitle !== undefined;

  if (rename.editing) {
    return (
      <div className="desk-cloud-wrap">
        <div className="desk-cloud desk-cloud--editing" data-drop="cloud">
          <span className="desk-cloud__papers" aria-hidden="true">
            <span className="desk-cloud__paper desk-cloud__paper--back" />
            <span className="desk-cloud__paper desk-cloud__paper--mid" />
          </span>
          <span className="desk-cloud__face">
            <InlineRenameField
              rename={rename}
              label={BOOK_RENAME_INPUT_LABEL}
              className="desk-cloud__rename-field"
            />
            {activeMeta ? (
              <span className="desk-cloud__meta">{activeMeta}</span>
            ) : null}
          </span>
          <span className="desk-cloud__more">{DESK_CLOUD_LABEL}</span>
        </div>
      </div>
    );
  }

  return (
    <div className="desk-cloud-wrap">
      <button
        ref={titleButtonRef}
        type="button"
        className={
          canRename
            ? "desk-cloud desk-cloud--rename long-press-target"
            : "desk-cloud long-press-target"
        }
        aria-label={DESK_CLOUD_ARIA_LABEL}
        aria-expanded={open}
        aria-controls="booklist"
        data-drop="cloud"
        data-drag={canDrag ? "book" : undefined}
        data-id={canDrag ? bookId : undefined}
        {...triggerProps}
        onClick={onToggle}
      >
        <span className="desk-cloud__papers" aria-hidden="true">
          <span className="desk-cloud__paper desk-cloud__paper--back" />
          <span className="desk-cloud__paper desk-cloud__paper--mid" />
        </span>
        <span className="desk-cloud__face desk-cloud__paper desk-cloud__paper--front">
          <span className="desk-cloud__title">{title}</span>
          {activeMeta ? (
            <span className="desk-cloud__meta">{activeMeta}</span>
          ) : null}
        </span>
        <span className="desk-cloud__more">{DESK_CLOUD_LABEL}</span>
      </button>
      {canRename ? (
        <button
          type="button"
          className="desk-rename-button desk-cloud__rename"
          aria-label={bookRenameLabel(title)}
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
    </div>
  );
}

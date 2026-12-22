import type { ReactNode } from "react";

/**
 * Облачко книги «Стола» (specs/011-sofia-desk/spec.md FR-2, FR-3, T-018).
 *
 * Презентационный компонент без API: при наличии книг рисует стопку из трёх
 * бумажек (верхняя — название активной книги и мета «<N глав> · <M слов>»),
 * подпись «книги и главы ▾» и служит кнопкой раскрытия/закрытия списка
 * `#booklist`. Без книг — пунктирное облачко «Книга» с подписью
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
}

export function BookCloud({
  hasBooks,
  activeBookTitle,
  activeMeta,
  open,
  onToggle,
  onCreateBook,
}: BookCloudProps): ReactNode {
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

  return (
    <button
      type="button"
      className="desk-cloud"
      aria-label={DESK_CLOUD_ARIA_LABEL}
      aria-expanded={open}
      aria-controls="booklist"
      data-drop="cloud"
      onClick={onToggle}
    >
      <span className="desk-cloud__papers" aria-hidden="true">
        <span className="desk-cloud__paper desk-cloud__paper--back" />
        <span className="desk-cloud__paper desk-cloud__paper--mid" />
      </span>
      <span className="desk-cloud__face desk-cloud__paper desk-cloud__paper--front">
        <span className="desk-cloud__title">
          {activeBookTitle ?? DESK_CLOUD_EMPTY_TITLE}
        </span>
        {activeMeta ? (
          <span className="desk-cloud__meta">{activeMeta}</span>
        ) : null}
      </span>
      <span className="desk-cloud__more">{DESK_CLOUD_LABEL}</span>
    </button>
  );
}

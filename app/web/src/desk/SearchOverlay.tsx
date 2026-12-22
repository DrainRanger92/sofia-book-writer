/**
 * Оверлей «Поиск» «Стола» (specs/011-sofia-desk/spec.md FR-12,
 * plan.md §2.9, design-system.md §6.10, T-028).
 *
 * Верх «‹» и «Поиск» рисует `DeskOverlayStack` (`closeKind: "back"`); здесь —
 * поле «Искать по листам, главам и книгам…», чипы примеров, подсказка о
 * семантическом поиске (скрывается при вводе), состояния загрузки/ошибки с
 * повтором и группы «Листы»/«Главы»/«Книги». Запросы идут только в
 * `GET /api/search?q=…` с debounce и отменой устаревших ответов; пустой или
 * пробельный запрос не отправляется, а показывает подсказку. Выдача сервера
 * выводится как есть: без клиентской фильтрации, пересортировки и склейки.
 *
 * Карточка показывает название, тег «по смыслу» только при `semantic: true`
 * (при деградации до прямого поиска тега нет и ошибки пользователю нет),
 * двухстрочный сниппет и мету по типу. Тап открывает лист или главу заменой
 * слоя поиска и закрывает поиск; книга закрывает поиск и раскрывается в
 * списке книг на «Столе». Тексты выводятся только React-узлами; `ownerId`,
 * идентификаторы и сырой текст рукописи сверх серверного сниппета не
 * выводятся и не логируются.
 */
import {
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useQuery } from "@tanstack/react-query";
import type {
  SearchBookItem,
  SearchBookMeta,
  SearchChapterItem,
  SearchGroups,
  SearchSheetItem,
  SearchSheetMeta,
} from "@contracts";
import { useSearchApi } from "../api/context";
import { searchQueryKey } from "../api/search";
import { Icon } from "../components/Icon";
import { ErrorState, Loading } from "../components/States";
import { describeError } from "../lib/errors";
import { chaptersLabel, wordsLabel } from "../lib/words";
import { chapterOverlayId } from "./ChapterOverlay";
import { useDeskOverlays } from "./DeskOverlayStack";
import { sheetDateTimeSubtitle } from "./sheetFormat";
import { sheetTitle } from "./SheetsRibbon";

/** id слоя поиска в `DeskOverlayStack`. */
export const SEARCH_OVERLAY_ID = "search";

/** Задержка серверного поиска после ввода; не больше 300 мс. */
export const SEARCH_DEBOUNCE_MS = 250;

export const SEARCH_PLACEHOLDER = "Искать по листам, главам и книгам…";
export const SEARCH_FIELD_LABEL = "Поиск по листам, главам и книгам";
export const SEARCH_HINT =
  "Ищет и по смыслу: «поезд» найдёт лист про сцену на вокзале.";
export const SEARCH_CHIPS = [
  "поезд",
  "устал",
  "веранда",
  "набережная",
] as const;
export const SEARCH_EMPTY =
  "Ничего не нашлось. Попробуйте другое слово.";
export const SEARCH_LOADING = "Ищем…";
export const SEARCH_ERROR_TITLE = "Не удалось выполнить поиск";
export const SEARCH_ERROR_FALLBACK =
  "Не удалось выполнить поиск. Попробуйте ещё раз.";
export const SEARCH_SEMANTIC_TAG = "по смыслу";
export const SEARCH_GROUP_TITLES = {
  sheets: "Листы",
  chapters: "Главы",
  books: "Книги",
} as const;

/** Достаёт q из query-строки; отсутствие параметра — пустой запрос. */
export function readSearchQueryParam(search: string): string {
  return new URLSearchParams(search).get("q") ?? "";
}

/** Мета листа: локальные дата/время (или пусто для невалидной даты). */
export function searchSheetMetaLabel(
  meta: Pick<SearchSheetMeta, "createdAt">,
): string {
  return sheetDateTimeSubtitle(meta.createdAt);
}

/** Мета главы: книга, к которой она относится. */
export function searchChapterMetaLabel(
  item: Pick<SearchChapterItem, "meta">,
): string {
  return item.meta.bookTitle;
}

/** Мета книги: `<N глав> · <M слов>`. */
export function searchBookMetaLabel(
  meta: Pick<SearchBookMeta, "chaptersCount" | "wordsCount">,
): string {
  return `${chaptersLabel(meta.chaptersCount)} · ${wordsLabel(meta.wordsCount)}`;
}

export interface SearchOverlayProps {
  /** Начальный запрос глубокой ссылки `/search?q=…`. */
  readonly initialQuery?: string | undefined;
  /** Раскрыть книгу в списке на «Столе» (тап по результату-книге). */
  readonly onOpenBook?: ((bookId: string) => void) | undefined;
}

interface ResultCardProps {
  readonly title: string;
  readonly semantic: boolean;
  readonly snippet: string | undefined;
  readonly meta: string;
  readonly onSelect: () => void;
}

function ResultCard({
  title,
  semantic,
  snippet,
  meta,
  onSelect,
}: ResultCardProps): ReactNode {
  return (
    <button type="button" className="desk-search__card" onClick={onSelect}>
      <span className="desk-search__title-row">
        <span className="desk-search__title">{title}</span>
        {semantic ? (
          <span className="desk-search__tag">{SEARCH_SEMANTIC_TAG}</span>
        ) : null}
      </span>
      {snippet !== undefined && snippet.trim() !== "" ? (
        <span className="desk-search__snippet">{snippet}</span>
      ) : null}
      {meta !== "" ? <span className="desk-search__meta">{meta}</span> : null}
    </button>
  );
}

interface SearchResultsProps {
  readonly groups: SearchGroups;
  readonly onOpenSheet: (item: SearchSheetItem) => void;
  readonly onOpenChapter: (item: SearchChapterItem) => void;
  readonly onOpenBook: (item: SearchBookItem) => void;
}

function SearchResults({
  groups,
  onOpenSheet,
  onOpenChapter,
  onOpenBook,
}: SearchResultsProps): ReactNode {
  const { sheets, chapters, books } = groups;
  if (sheets.length === 0 && chapters.length === 0 && books.length === 0) {
    return (
      <p className="desk-search__empty" role="status">
        {SEARCH_EMPTY}
      </p>
    );
  }
  return (
    <>
      {sheets.length > 0 ? (
        <section className="desk-search__group" aria-label={SEARCH_GROUP_TITLES.sheets}>
          <h3 className="desk-search__group-title">
            {SEARCH_GROUP_TITLES.sheets}
          </h3>
          <ul className="desk-search__list">
            {sheets.map((item) => (
              <li key={item.id} className="desk-search__item">
                <ResultCard
                  title={sheetTitle(item)}
                  semantic={item.semantic}
                  snippet={item.snippet}
                  meta={searchSheetMetaLabel(item.meta)}
                  onSelect={() => {
                    onOpenSheet(item);
                  }}
                />
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {chapters.length > 0 ? (
        <section className="desk-search__group" aria-label={SEARCH_GROUP_TITLES.chapters}>
          <h3 className="desk-search__group-title">
            {SEARCH_GROUP_TITLES.chapters}
          </h3>
          <ul className="desk-search__list">
            {chapters.map((item) => (
              <li key={item.id} className="desk-search__item">
                <ResultCard
                  title={item.title}
                  semantic={item.semantic}
                  snippet={item.snippet}
                  meta={searchChapterMetaLabel(item)}
                  onSelect={() => {
                    onOpenChapter(item);
                  }}
                />
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {books.length > 0 ? (
        <section className="desk-search__group" aria-label={SEARCH_GROUP_TITLES.books}>
          <h3 className="desk-search__group-title">
            {SEARCH_GROUP_TITLES.books}
          </h3>
          <ul className="desk-search__list">
            {books.map((item) => (
              <li key={item.id} className="desk-search__item">
                <ResultCard
                  title={item.title}
                  semantic={item.semantic}
                  snippet={undefined}
                  meta={searchBookMetaLabel(item.meta)}
                  onSelect={() => {
                    onOpenBook(item);
                  }}
                />
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </>
  );
}

export function SearchOverlay({
  initialQuery = "",
  onOpenBook,
}: SearchOverlayProps): ReactNode {
  const searchApi = useSearchApi();
  const overlays = useDeskOverlays();
  const inputId = useId();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [input, setInput] = useState(initialQuery);
  const [debouncedInput, setDebouncedInput] = useState(initialQuery);

  useEffect(() => {
    if (input.trim() === debouncedInput.trim()) {
      return;
    }
    const handle = setTimeout(() => {
      setDebouncedInput(input);
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      clearTimeout(handle);
    };
  }, [input, debouncedInput]);

  const typed = input.trim();
  const query = typed === "" ? "" : debouncedInput.trim();

  // TanStack Query снимает наблюдателя со старого ключа и при смене запроса,
  // и при закрытии оверлея: `queryFn` уже потребил `AbortSignal`, поэтому
  // устаревший запрос отменяется, а его ответ не попадает в текущую выдачу.
  const searchQuery = useQuery({
    queryKey: searchQueryKey(query),
    queryFn: ({ signal }) => searchApi.search(query, { signal }),
    enabled: query !== "",
    staleTime: 0,
  });

  const selectChip = (chip: string): void => {
    setInput(chip);
    setDebouncedInput(chip);
    inputRef.current?.focus();
  };

  const openSheet = (item: SearchSheetItem): void => {
    overlays.replace(`sheet:${item.id}`, {
      title: sheetTitle(item),
      closeKind: "back",
    });
  };

  const openChapter = (item: SearchChapterItem): void => {
    overlays.replace(chapterOverlayId(item.id), {
      title: item.title,
      closeKind: "back",
    });
  };

  const openBook = (item: SearchBookItem): void => {
    overlays.closeTop();
    onOpenBook?.(item.id);
  };

  let resultsContent: ReactNode = null;
  if (query !== "") {
    if (searchQuery.isPending) {
      resultsContent = <Loading label={SEARCH_LOADING} />;
    } else if (searchQuery.isError) {
      resultsContent = (
        <ErrorState
          title={SEARCH_ERROR_TITLE}
          message={describeError(searchQuery.error, SEARCH_ERROR_FALLBACK)}
          onRetry={() => {
            void searchQuery.refetch();
          }}
        />
      );
    } else if (searchQuery.isSuccess) {
      resultsContent = (
        <SearchResults
          groups={searchQuery.data.groups}
          onOpenSheet={openSheet}
          onOpenChapter={openChapter}
          onOpenBook={openBook}
        />
      );
    }
  }

  return (
    <div className="desk-search" data-overlay-content={SEARCH_OVERLAY_ID}>
      <div className="search-field desk-search__field">
        <label className="visually-hidden" htmlFor={inputId}>
          {SEARCH_FIELD_LABEL}
        </label>
        <div className="search-field__control">
          <Icon name="search" className="search-field__icon theme-desk-ink-2" />
          <input
            id={inputId}
            ref={inputRef}
            type="search"
            className="search-field__input lamp-shadow-card"
            placeholder={SEARCH_PLACEHOLDER}
            value={input}
            autoComplete="off"
            data-autofocus="true"
            onChange={(event) => {
              setInput(event.target.value);
            }}
          />
        </div>
      </div>

      <div className="desk-search__chips" role="group" aria-label="Примеры запросов">
        {SEARCH_CHIPS.map((chip) => (
          <button
            key={chip}
            type="button"
            className="desk-search__chip"
            onClick={() => {
              selectChip(chip);
            }}
          >
            {chip}
          </button>
        ))}
      </div>

      {typed === "" ? (
        <p className="desk-search__hint">{SEARCH_HINT}</p>
      ) : null}

      <div className="desk-search__results" aria-live="polite">
        {resultsContent}
      </div>
    </div>
  );
}

/**
 * Пути приложения (specs/003-tma/plan.md §5.1,
 * specs/009-tma-prototype-redesign/plan.md §7.3,
 * specs/011-sofia-desk/plan.md §2.4).
 *
 * Отдельный модуль без React и экранов: и `routes.tsx`, и «Стол» берут пути
 * отсюда, поэтому ссылки не создают циклический импорт.
 */
export const PATHS = {
  /** Основной экран «Стол» без оверлея. */
  home: "/",
  /** «Стол» с открытым списком книг и глав. */
  toc: "/toc",
  /**
   * Прежние имена путей оставлены как ссылки на «Оглавление»: экран списка
   * книг и глав теперь живёт на `/toc`, а `/books` и `/books/:bookId/chapters`
   * редиректят туда.
   */
  books: "/toc",
  chapters: (_bookId: string) => "/toc",
  /** «Стол» с оверлеем главы. */
  chapter: (chapterId: string) => `/chapters/${chapterId}`,
  /** «Стол» с оверлеем главы и ручной правкой всего текста. */
  chapterText: (chapterId: string) => `/chapters/${chapterId}/text`,
  /** Ручная правка абзаца: 0-основанный индекс, как у сервера. */
  text: (chapterId: string) => `/chapters/${chapterId}/text`,
  textParagraph: (chapterId: string, paragraphIndex: number) =>
    `/chapters/${chapterId}/text?paragraph=${paragraphIndex}`,
  /** «Стол» с оверлеем листа (новый канонический путь, спека 011). */
  sheet: (textId: string) => `/sheets/${textId}`,
  /** «Стол» с оверлеем листа и ручной правкой листа. */
  sheetEdit: (textId: string) => `/sheets/${textId}/edit`,
  /** «Стол» + шторка записи голосом/текстом. */
  dictation: "/dictation",
  /** Прежний глубокий путь диктовки: редиректит на `/dictation`. */
  dictate: (chapterId: string) => `/chapters/${chapterId}/dictate`,
  /** Прежний смысл ссылки: ИИ-правка главы (область абзаца — `?paragraph=N`). */
  edit: (chapterId: string) => `/chapters/${chapterId}/edit`,
  /** Правка выбранного абзаца: 0-основанный индекс, как у сервера (T-010). */
  editParagraph: (chapterId: string, paragraphIndex: number) =>
    `/chapters/${chapterId}/edit?paragraph=${paragraphIndex}`,
  /** Возобновление сохранённой ИИ-правки по её id. */
  editPreview: (editId: string) => `/edits/${editId}`,
  /** Шторка «Отправить в чат» (предвыбор — query `bookId`/`chapterId`/`sheetId`). */
  export: "/export",
  /** «Стол» с раскрытой лентой «Листы». */
  drafts: "/drafts",
  /** Оверлей поиска (запрос — `?q=`). */
  search: "/search",
} as const;

/**
 * Прежние адреса экранов «Книги» и «Главы» (спека 003): маршруты оставлены для
 * совместимости и редиректят на `/toc`.
 */
export const LEGACY_PATHS = {
  books: "/books",
  chapters: (bookId: string) => `/books/${bookId}/chapters`,
} as const;

/**
 * Ссылка на шторку экспорта с предвыбором книги и главы (T-016):
 * `/export?bookId=…&chapterId=…`. Предвыбор сразу выбирает книгу, главу и
 * вариант «глава»; без параметров шторка берёт активную книгу или ждёт выбора.
 */
export function exportFromChapter(bookId: string, chapterId: string): string {
  const params = new URLSearchParams({ bookId, chapterId });
  return `${PATHS.export}?${params.toString()}`;
}

/** Ссылка на экспорт листа: `/export?sheetId=…`. */
export function exportFromSheet(sheetId: string): string {
  const params = new URLSearchParams({ sheetId });
  return `${PATHS.export}?${params.toString()}`;
}

/** Ссылка на поиск с запросом: `/search?q=…`. */
export function searchPath(query: string): string {
  const params = new URLSearchParams({ q: query });
  return `${PATHS.search}?${params.toString()}`;
}

/** Родительский экран для невалидного id — «Стол». */
export const FALLBACK_PATH = PATHS.home;

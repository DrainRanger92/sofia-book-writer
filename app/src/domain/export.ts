/**
 * Экспорт книги, главы и листа: формат, цель и результат — один доменный
 * контракт для HTTP API (T-013, 011/T-009) и реестра рендереров (T-012).
 *
 * Здесь нет ни Telegram, ни файловой системы, ни HTTP: только значения, которые
 * делят слои. Список форматов — источник схемы API, поэтому новый формат нельзя
 * добавить в контракт, не добавив рендерер (реестр типизирован `ExportFormat`),
 * и наоборот.
 */

/** Форматы файла MVP: список и порядок используются схемами API и реестром. */
export const EXPORT_FORMATS = ["markdown", "docx"] as const;

/** Формат файла экспорта. */
export type ExportFormat = (typeof EXPORT_FORMATS)[number];

/** Что экспортируем: всю книгу, одну главу или один лист. */
export const EXPORT_SCOPES = ["book", "chapter", "sheet"] as const;

/** Цель экспорта: книга, глава или лист. */
export type ExportScope = (typeof EXPORT_SCOPES)[number];

/** Заголовок листа без названия; тот же текст получает документ листа. */
export const SHEET_DEFAULT_TITLE = "Лист";

/** Поля листа, которые нужны экспорту: название, сырой и готовый текст. */
export interface ExportSheetContent {
  title: string | null;
  rawText: string;
  formattedText: string | null;
}

/**
 * Заголовок листа: `title ?? "Лист"`. Пустое название не приходит из домена
 * (`normalizeDictationTitle` даёт `null`), но и для него остаётся «Лист».
 */
export function exportSheetTitle(
  sheet: Pick<ExportSheetContent, "title">,
): string {
  if (sheet.title === null || sheet.title.trim() === "") {
    return SHEET_DEFAULT_TITLE;
  }
  return sheet.title;
}

/**
 * Текст листа для экспорта: `formatted_text`, если он непустой, иначе
 * `raw_text`. Пробельный `formatted_text` считается пустым — тогда документ
 * получает исходный текст, а не пустой раздел.
 */
export function exportSheetText(
  sheet: Pick<ExportSheetContent, "formattedText" | "rawText">,
): string {
  const formatted = sheet.formattedText;
  return formatted !== null && formatted.trim() !== "" ? formatted : sheet.rawText;
}

/**
 * Проверка формата из недоверенного источника (тело HTTP-запроса). Список
 * берётся из `EXPORT_FORMATS`, поэтому новый формат автоматически проходит
 * проверку и требует записи в реестре рендереров.
 */
export function isExportFormat(value: string): value is ExportFormat {
  return (EXPORT_FORMATS as readonly string[]).includes(value);
}

/** Файл собран и отправлен: байты и MIME остаются внутри сервиса. */
export interface ExportSentResult {
  kind: "sent";
  format: ExportFormat;
  filename: string;
  mimeType: string;
  /** Готовое содержимое файла: нужно тестам и будущему e2e (T-016). */
  data: Uint8Array;
}

/**
 * В книге нет глав, поэтому файл не создавался. Сообщение — часть результата,
 * но сервис не отправляет его сам: его показывает TMA (экран «Экспорт»), иначе
 * автор получил бы дубль.
 */
export interface ExportEmptyBookResult {
  kind: "empty-book";
  bookTitle: string;
  message: string;
}

/** Результат экспорта: файл отправлен либо книга пуста. */
export type ExportResult = ExportSentResult | ExportEmptyBookResult;

/**
 * Результат без содержимого файла: его видит HTTP-слой. Байты рукописи не
 * должны проходить через обработчик запроса даже транзитом, поэтому TMA получает
 * только имя файла, формат и сообщение пустой книги.
 */
export type ExportSummary =
  | Omit<ExportSentResult, "data">
  | ExportEmptyBookResult;

/** Отбрасывает байты файла перед передачей результата в HTTP-слой. */
export function summarizeExport(result: ExportResult): ExportSummary {
  if (result.kind === "empty-book") {
    return {
      kind: "empty-book",
      bookTitle: result.bookTitle,
      message: result.message,
    };
  }
  return {
    kind: "sent",
    format: result.format,
    filename: result.filename,
    mimeType: result.mimeType,
  };
}

/**
 * Сообщение для пустой книги. Текст не должен приходить в HTTP-контракт из
 * адаптера Telegram: команд конкретного канала в нём нет — только следующий шаг
 * автора.
 */
export function exportEmptyBookText(bookTitle: string): string {
  const title = bookTitle.trim().replace(/\s+/gu, " ");
  return `В книге «${title}» пока нет глав — экспортировать нечего. Добавьте главу и повторите экспорт.`;
}

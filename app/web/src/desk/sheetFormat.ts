/**
 * Чистые правила показа листа «Стола» (specs/011-sofia-desk/spec.md FR-4,
 * design-system.md §6.4, §6.7, T-022).
 *
 * Здесь только форматирование подзаголовков, выбор варианта
 * «Отформатировал»/«Как сказал» и вычисление видимого текста — без React,
 * API и сети. Даты и время берутся из локального пояса теми же правилами,
 * что у ленты «Листы» (`sheetDateGroupLabel`/`formatSheetTime`), поэтому
 * формат `<дата> · <время>` совпадает в ленте, оверлее и ручной правке.
 */
import type { DictationTextDetail } from "@contracts";
import { formatSheetTime, sheetDateGroupLabel } from "./SheetsRibbon";

/** Вариант текста листа: сырой («Как сказал») или форматированный. */
export type SheetTextVariant = "raw" | "formatted";

/** Подзаголовок оверлея: `<дата> · <время>`; невалидная дата — пусто. */
export function sheetDateTimeSubtitle(
  createdAt: string,
  now: Date = new Date(),
): string {
  const date = new Date(createdAt);
  if (Number.isNaN(date.getTime())) {
    return "";
  }
  return `${sheetDateGroupLabel(createdAt, now)} · ${formatSheetTime(createdAt)}`;
}

/** Подзаголовок ручной правки: `<название/Лист> · <дата> · <время>`. */
export function manualSheetSubtitle(
  title: string | null,
  createdAt: string,
  now: Date = new Date(),
): string {
  const name = title?.trim() ? title.trim() : "Лист";
  const dateTime = sheetDateTimeSubtitle(createdAt, now);
  return dateTime === "" ? name : `${name} · ${dateTime}`;
}

type DetailVariantFields = Pick<
  DictationTextDetail,
  "formatStatus" | "formattedText"
>;

/** Готов ли форматированный вариант к показу и правке. */
export function isFormattedSheetReady(detail: DetailVariantFields): boolean {
  return (
    detail.formatStatus !== "failed" &&
    detail.formattedText !== null &&
    detail.formattedText.trim() !== ""
  );
}

/**
 * Итоговый вариант для показа: при `format_status=failed` всегда сырой текст
 * (сегмент скрыт), иначе — выбранный пользователем, а без выбора —
 * «Отформатировал», если он готов, иначе «Как сказал».
 */
export function resolveSheetVariant(
  detail: DetailVariantFields,
  requested?: SheetTextVariant | null | undefined,
): SheetTextVariant {
  if (detail.formatStatus === "failed") {
    return "raw";
  }
  if (requested === "raw") {
    return "raw";
  }
  if (requested === "formatted") {
    return isFormattedSheetReady(detail) ? "formatted" : "raw";
  }
  return isFormattedSheetReady(detail) ? "formatted" : "raw";
}

/** Видимый текст выбранного варианта (без обрезки и без подмены разметки). */
export function sheetVariantText(
  detail: Pick<DictationTextDetail, "rawText" | "formattedText">,
  variant: SheetTextVariant,
): string {
  if (variant === "formatted") {
    return detail.formattedText ?? detail.rawText;
  }
  return detail.rawText;
}

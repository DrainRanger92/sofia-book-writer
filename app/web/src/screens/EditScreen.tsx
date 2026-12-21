/**
 * Историческое имя экрана правки (specs/003-tma, T-015).
 *
 * С T-011 спеки 009 и T-012 спеки 010 «Правка главы» — шторка
 * `components/EditSheet` поверх `ChapterScreen` по маршрутам
 * `/chapters/:chapterId/edit` и `/edits/:editId`. Модуль оставлен тонким
 * реэкспортом актуального экрана для совместимости ссылок и документации, без
 * дублирующей разметки и логики.
 */
export { ChapterScreen as EditScreen } from "./ChapterScreen";

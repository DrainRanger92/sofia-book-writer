/**
 * Объём главы и книги в словах (specs/003-tma/plan.md §5.3).
 *
 * Объём считает сервер (`domain/word-count.ts`), UI только показывает число
 * словами: «1 слово», «2 слова», «5 слов». Правило склонения повторяет
 * серверный `wordsLabel` из `src/adapters/telegram/texts.ts`: экран не тянет
 * серверный код в клиентский бандл, поэтому helper продублирован осознанно и
 * проверяется тестом.
 */

function normalizeCount(count: number): number {
  return Number.isFinite(count) ? Math.max(0, Math.trunc(count)) : 0;
}

function pluralLabel(
  count: number,
  one: string,
  few: string,
  many: string,
): string {
  const safe = normalizeCount(count);
  const mod100 = safe % 100;
  const mod10 = safe % 10;
  if (mod100 >= 11 && mod100 <= 14) {
    return `${safe} ${many}`;
  }
  if (mod10 === 1) {
    return `${safe} ${one}`;
  }
  if (mod10 >= 2 && mod10 <= 4) {
    return `${safe} ${few}`;
  }
  return `${safe} ${many}`;
}

/** Русская форма слова «слово» для числа: 1 слово, 2 слова, 5 слов. */
export function wordsLabel(count: number): string {
  return pluralLabel(count, "слово", "слова", "слов");
}

/** Русская форма слова «книга» для счётчика «Оглавления»: 1 книга, 2 книги, 5 книг. */
export function booksLabel(count: number): string {
  return pluralLabel(count, "книга", "книги", "книг");
}

/** Русская форма слова «глава» для меты книги: 1 глава, 2 главы, 5 глав. */
export function chaptersLabel(count: number): string {
  return pluralLabel(count, "глава", "главы", "глав");
}

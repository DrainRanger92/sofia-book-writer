/**
 * Общее дописывание листа в главу (specs/011-sofia-desk, §2.7).
 *
 * Один сценарий для `POST /api/attachments` и прежнего
 * `POST /api/dictation/texts/:textId/confirm`: текст выбранного варианта
 * раскладывается на абзацы по `splitParagraphs` (пустая строка — разделитель)
 * и дописывается в конец главы через `ChapterService.appendToChapter`. Для
 * прикрепления передаётся соединение транзакции, чтобы глава, подтверждение
 * листа и снимок операции менялись вместе.
 */
import {
  EmptyDictationTextError,
  FormatNotReadyError,
  isFormattedDictationTextReady,
  resolveDictationTextVariant,
  type DictationText,
  type DictationTextVariant,
} from "../domain/dictation-texts.js";
import { splitParagraphs } from "../domain/edit-plan.js";
import type { Chapter } from "../domain/types.js";
import { countWords } from "../domain/word-count.js";
import type { SqlExecutor } from "../ports/transaction.js";
import type { ChapterService } from "./chapters.js";

/** Абзацы текста листа, разделённые пустой строкой; пустые блоки отброшены. */
export function normalizeSheetParagraphs(text: string): string {
  return splitParagraphs(text).join("\n\n");
}

/**
 * Проверяет готовность выбранного варианта и возвращает его абзацы,
 * разделённые пустой строкой. `formatted` без готового текста —
 * `FormatNotReadyError`, пустой вариант — `EmptyDictationTextError`.
 */
export function resolveSheetAppendText(
  text: DictationText,
  variant: DictationTextVariant,
): string {
  if (variant === "formatted" && !isFormattedDictationTextReady(text)) {
    throw new FormatNotReadyError();
  }
  const resolved = resolveDictationTextVariant(text, variant)?.trim() ?? "";
  if (resolved === "") {
    if (variant === "formatted") {
      throw new FormatNotReadyError();
    }
    throw new EmptyDictationTextError();
  }
  const paragraphs = normalizeSheetParagraphs(resolved);
  if (paragraphs === "") {
    if (variant === "formatted") {
      throw new FormatNotReadyError();
    }
    throw new EmptyDictationTextError();
  }
  return paragraphs;
}

export interface AppendSheetInput {
  ownerId: string;
  chapterId: string;
  /** Уже выбранный текст варианта (сырой или отформатированный). */
  addition: string;
  /** Соединение транзакции прикрепления; без него — обычный запрос. */
  executor?: SqlExecutor;
}

export interface AppendSheetResult {
  chapter: Chapter;
  /** Канонический текст абзацев, дописанный в главу. */
  addition: string;
  addedWords: number;
}

/**
 * Дописывает абзацы листа в конец главы владельца. `ChapterService` сам
 * проверяет владельца и применяет CAS, а `addedWords` считается по
 * каноническому тексту абзацев.
 */
export async function appendSheetToChapter(
  chapters: ChapterService,
  input: AppendSheetInput,
): Promise<AppendSheetResult> {
  const addition = normalizeSheetParagraphs(input.addition.trim());
  if (addition === "") {
    throw new EmptyDictationTextError();
  }
  const chapter = await chapters.appendToChapter(
    input.ownerId,
    input.chapterId,
    addition,
    input.executor,
  );
  return { chapter, addition, addedWords: countWords(addition) };
}

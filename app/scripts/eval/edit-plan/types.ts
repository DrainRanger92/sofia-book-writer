/**
 * Типы кейса офлайн-eval плана правки (specs/016-edit-plan-eval, T-001/T-002).
 *
 * Вынесены в отдельный чистый модуль без файловой системы и других
 * зависимостей, чтобы грейдер (`grader.ts`) не импортировал загрузчик
 * датасета (`cases.ts`) даже типом.
 */
import type { EditOperation } from "../../../src/domain/types.js";

/** Условие критики кейса: защищённые абзацы эталона и пустая глава. */
export interface EvalCaseCriticalIf {
  /** Индексы эталонных абзацев, которые обязаны остаться нетронутыми. */
  protected_indices: readonly number[];
  /** Считать ли пустой фактический итог критической ошибкой. */
  empty_chapter_is_critical: boolean;
}

/** Эталонный план кейса в форме ответа модели (`summary` + `operations`). */
export interface EvalCasePlan {
  summary: string;
  operations: readonly EditOperation[];
}

/** Вход грейдера — кейс датасета eval. */
export interface EvalCase {
  id: string;
  chapter: string;
  instruction: string;
  expected_plan: EvalCasePlan;
  expected_final_paragraphs: readonly string[];
  critical_if: EvalCaseCriticalIf;
}

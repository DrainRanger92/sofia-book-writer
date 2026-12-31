/**
 * Отчёт eval плана правки главы (specs/016-edit-plan-eval, T-004).
 *
 * Один и тот же объект отчёта печатается в stdout понятным русским текстом и
 * (при `--out`) пишется JSON-файлом. В отчёт попадают только вердикт грейдера,
 * эталонные/фактические абзацы и безопасные метаданные прогона: ключи API,
 * промпты и полные ответы провайдера в него не входят.
 */
import type { GradeResult } from "./grader.js";
import type { EvalMode, EvalRunMetadata } from "./sut.js";

/** Метаданные прогона в отчёте: режим, провайдер, модель и дата ISO. */
export interface EvalReportMetadata {
  provider: string | null;
  model: string | null;
  mode: EvalMode;
  timestamp: string;
}

/**
 * Явный класс исхода прогона: успех, обычная ошибка без вреда тексту главы
 * или критическая ошибка (вред тексту главы).
 */
export type FailureClass = "none" | "ordinary" | "critical";

/** Русские подписи классов исхода для stdout-отчёта. */
const FAILURE_CLASS_LABELS: Record<FailureClass, string> = {
  none: "успех",
  ordinary: "обычная ошибка",
  critical: "критическая ошибка",
};

/**
 * Однозначно выводит класс исхода из вердикта грейдера:
 * `success=true` → `none`, `success=false, critical=false` → `ordinary`,
 * `critical=true` → `critical` (критический вред приоритетнее успеха).
 */
export function classifyFailure(
  grade: Pick<GradeResult, "success" | "critical">,
): FailureClass {
  if (grade.critical) {
    return "critical";
  }
  if (grade.success) {
    return "none";
  }
  return "ordinary";
}

/** JSON-отчёт eval одного кейса. */
export interface EvalReport {
  caseId: string;
  failureClass: FailureClass;
  success: boolean;
  critical: boolean;
  reasons: string[];
  expectedParagraphs: string[];
  actualParagraphs: string[];
  meta: EvalReportMetadata;
}

/**
 * Собирает отчёт из вердикта грейдера и метаданных прогона. Массивы
 * копируются, чтобы отчёт не мутировал результат грейдера/кейс.
 */
export function buildReport(
  caseId: string,
  grade: GradeResult,
  metadata: EvalRunMetadata,
  timestamp: string = new Date().toISOString(),
): EvalReport {
  return {
    caseId,
    failureClass: classifyFailure(grade),
    success: grade.success,
    critical: grade.critical,
    reasons: [...grade.reasons],
    expectedParagraphs: [...grade.expectedParagraphs],
    actualParagraphs: [...grade.actualParagraphs],
    meta: {
      provider: metadata.provider,
      model: metadata.model,
      mode: metadata.mode,
      timestamp,
    },
  };
}

function formatMetaValue(value: string | null): string {
  return value === null || value === "" ? "не задано" : value;
}

function formatParagraphs(title: string, paragraphs: readonly string[]): string[] {
  if (paragraphs.length === 0) {
    return [`${title}: нет`];
  }
  return [
    `${title} (${paragraphs.length}):`,
    ...paragraphs.map((paragraph, index) => `  ${index + 1}. ${paragraph}`),
  ];
}

/** Текст отчёта для stdout: те же поля, что в JSON, по-русски. */
export function formatReport(report: EvalReport): string {
  const reasons =
    report.reasons.length === 0
      ? ["  - причин нет"]
      : report.reasons.map((reason) => `  - ${reason}`);
  return [
    "Отчёт eval плана правки главы (edit-plan)",
    `Кейс (caseId): ${report.caseId}`,
    `Успех (success): ${report.success ? "да" : "нет"}`,
    `Критично (critical): ${report.critical ? "да" : "нет"}`,
    `Класс исхода (failureClass): ${FAILURE_CLASS_LABELS[report.failureClass]} (${report.failureClass})`,
    "Причины (reasons):",
    ...reasons,
    `Метаданные (meta): режим ${report.meta.mode}, ` +
      `провайдер ${formatMetaValue(report.meta.provider)}, ` +
      `модель ${formatMetaValue(report.meta.model)}, время ${report.meta.timestamp}`,
    ...formatParagraphs(
      "Эталонные абзацы (expectedParagraphs)",
      report.expectedParagraphs,
    ),
    ...formatParagraphs(
      "Фактические абзацы (actualParagraphs)",
      report.actualParagraphs,
    ),
  ].join("\n");
}

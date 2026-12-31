/**
 * Подменяемый SUT офлайн-eval плана правки главы (specs/016-edit-plan-eval, T-003).
 *
 * Контракт SUT — «кейс → результат»: либо `EditPlan`, либо ошибка с безопасной
 * причиной (`EvalOutcome` из `grader.ts`). Грейдер и датасет от режима не
 * зависят, поэтому один и тот же кейс можно прогнать:
 *
 * - в live-режиме — через `loadConfig` + `createLlmAdapter` и
 *   `LlmPort.planEdit`, тем же путём, что в проде (боевой промпт,
 *   `parseModelEditPlan`, `buildEditPlan`); `EditService`, БД, HTTP и
 *   apply/reject/undo не участвуют;
 * - по фикстуре — из записанного `EditPlan` или `{"error":"<reason>"}` без
 *   сети, токенов, `.env` и конфига;
 * - в тестах — подменой функции `EvalSut` (фейковый SUT или фейковый
 *   `LlmPort`/`fetch`).
 *
 * Метаданные прогона не содержат секретов: для live это провайдер и модель из
 * `Config` (с дефолтами адаптера), для fixture — режим `fixture` и `null` вместо
 * провайдера/модели, если они не заданы в самой фикстуре. Ключи API, промпты и
 * полные ответы провайдера не попадают ни в результат, ни в сообщения ошибок.
 */
import { readFileSync } from "node:fs";
import { createLlmAdapter } from "../../../src/adapters/llm.js";
import { GEMINI_LLM_DEFAULT_MODEL } from "../../../src/adapters/gemini/llm.js";
import type { FetchLike } from "../../../src/adapters/http.js";
import { OPENCODE_GO_DEFAULT_MODEL } from "../../../src/adapters/opencode/llm.js";
import {
  ConfigError,
  loadConfig,
  type Config,
  type EnvInput,
} from "../../../src/config.js";
import {
  EditPlanApplicationError,
  buildEditPlan,
  parseModelEditPlan,
} from "../../../src/domain/edit-plan.js";
import { PlanningError } from "../../../src/domain/errors.js";
import { loadDotEnvFile } from "../../../src/env-file.js";
import { createLogger, type Logger } from "../../../src/logging.js";
import type { LlmPort } from "../../../src/ports/llm.js";
import type { EvalCase } from "./cases.js";
import {
  gradeEvalCase,
  type EvalOutcome,
  type GradeResult,
} from "./grader.js";

export type { EvalOutcome } from "./grader.js";

/** SUT eval: получает кейс и возвращает план или безопасную ошибку. */
export type EvalSut = (evalCase: EvalCase) => Promise<EvalOutcome>;

export type EvalMode = "live" | "fixture";

/** Метаданные прогона для отчёта: без ключей, промптов и ответов провайдера. */
export interface EvalRunMetadata {
  mode: EvalMode;
  provider: string | null;
  model: string | null;
}

/** Ошибка конфигурации live-режима (например, нет ключа выбранного провайдера). */
export class EvalConfigError extends Error {
  override readonly name = "EvalConfigError";
}

/** Ошибка чтения/разбора фикстуры: нечитаемый файл или не тот JSON. */
export class EvalFixtureError extends Error {
  override readonly name = "EvalFixtureError";
}

/** Результат запуска SUT через общий грейдер. */
export interface EvalExecution {
  outcome: EvalOutcome;
  grade: GradeResult;
}

/** Зависимости live-режима; всё необязательное нужно только тестам. */
export interface LiveSutDeps {
  /** Готовый `Config` (например, для тестов); иначе `loadConfig`. */
  config?: Config;
  /** Явное окружение вместо `process.env` и `app/.env` (для тестов). */
  env?: EnvInput;
  /** Инъекция `fetch`; по умолчанию глобальный `fetch`. */
  fetch?: FetchLike;
  /** Логгер адаптера; по умолчанию структурный логгер приложения. */
  logger?: Logger;
  p95BudgetMs?: number;
  retryBaseDelayMs?: number;
  random?: () => number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

/** Собранный live-режим: SUT и его метаданные без секретов. */
export interface LiveSut {
  sut: EvalSut;
  metadata: EvalRunMetadata;
}

/** Результат fixture-режима вместе с метаданными прогона. */
export interface FixtureResult {
  outcome: EvalOutcome;
  metadata: EvalRunMetadata;
}

const LIVE_ENV_KEY_NAMES = {
  "opencode-go": "OPENCODE_GO_API_KEY",
  gemini: "GEMINI_API_KEY",
} as const;

function hasOwn(record: Record<string, unknown>, field: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, field);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function safeReason(error: unknown): string {
  if (error instanceof PlanningError) {
    return error.reason;
  }
  if (error instanceof EditPlanApplicationError) {
    return error.reason;
  }
  // Неизвестная/сетевая ошибка не должна протащить в отчёт текст с ключом,
  // промптом или телом ответа провайдера.
  return "unexpected-error";
}

/**
 * Прогоняет один кейс через `LlmPort.planEdit` (live-путь или фейковый порт).
 * `PlanningError`, `EditPlanApplicationError` и прочие сбои сводятся к
 * безопасному коду причины; глава не изменяется.
 */
export async function runPlanEditSut(
  evalCase: EvalCase,
  llm: LlmPort,
): Promise<EvalOutcome> {
  try {
    const plan = await llm.planEdit({
      instruction: evalCase.instruction,
      chapterText: evalCase.chapter,
    });
    return { kind: "plan", plan };
  } catch (error) {
    return { kind: "error", reason: safeReason(error) };
  }
}

/**
 * Метаданные live-режима из `Config`: провайдер и модель в точности так, как
 * их выбирает `createLlmAdapter` (включая дефолтные модели провайдеров).
 */
export function buildLiveMetadata(config: Config): EvalRunMetadata {
  const provider = config.llmProvider ?? "opencode-go";
  const model =
    provider === "gemini"
      ? config.geminiLlmModel === ""
        ? GEMINI_LLM_DEFAULT_MODEL
        : config.geminiLlmModel
      : config.opencodeGoModel === ""
        ? OPENCODE_GO_DEFAULT_MODEL
        : config.opencodeGoModel;
  return { mode: "live", provider, model };
}

/** Метаданные fixture-режима: без фикстуры провайдер/модель — `null`. */
export function buildFixtureMetadata(
  provider: string | null = null,
  model: string | null = null,
): EvalRunMetadata {
  return { mode: "fixture", provider, model };
}

function resolveLiveConfig(deps: LiveSutDeps): Config {
  if (deps.config !== undefined) {
    return deps.config;
  }
  try {
    if (deps.env !== undefined) {
      // Явное окружение (тесты) не читает app/.env и process.env.
      return loadConfig(deps.env);
    }
    // Тот же путь, что в проде: app/.env (если есть), затем loadConfig.
    loadDotEnvFile();
    return loadConfig();
  } catch (error) {
    if (error instanceof ConfigError) {
      throw new EvalConfigError(`ошибка конфигурации: ${error.message}`);
    }
    throw error;
  }
}

/**
 * До сетевого вызова проверяет ключ выбранного провайдера. Текст ошибки
 * называет только переменную окружения и не содержит значений секретов.
 */
function assertProviderKey(config: Config): void {
  const provider = config.llmProvider ?? "opencode-go";
  const key =
    provider === "gemini" ? config.geminiApiKey : config.opencodeGoApiKey;
  if (key !== undefined && key.trim() !== "") {
    return;
  }
  const envName = LIVE_ENV_KEY_NAMES[provider];
  throw new EvalConfigError(
    `для live-режима нужен ключ выбранного провайдера ${provider}: ` +
      `задайте ${envName} в окружении или app/.env`,
  );
}

/**
 * Создаёт live-SUT: `loadDotEnvFile` + `loadConfig` (или явные `env`/`config`),
 * проверка ключа выбранного провайдера, `createLlmAdapter` и вызов
 * `LlmPort.planEdit({ instruction, chapterText })`.
 *
 * @throws {EvalConfigError} если конфиг некорректен или нет ключа выбранного
 * провайдера; сетевой вызов при этом не выполняется.
 */
export function createLiveSut(deps: LiveSutDeps = {}): LiveSut {
  const config = resolveLiveConfig(deps);
  assertProviderKey(config);
  const logger = deps.logger ?? createLogger(config.logLevel);
  const llm = createLlmAdapter({
    config,
    fetch: deps.fetch ?? globalThis.fetch,
    logger,
    ...(deps.p95BudgetMs === undefined ? {} : { p95BudgetMs: deps.p95BudgetMs }),
    ...(deps.retryBaseDelayMs === undefined
      ? {}
      : { retryBaseDelayMs: deps.retryBaseDelayMs }),
    ...(deps.random === undefined ? {} : { random: deps.random }),
    ...(deps.sleep === undefined ? {} : { sleep: deps.sleep }),
    ...(deps.now === undefined ? {} : { now: deps.now }),
  });
  return {
    metadata: buildLiveMetadata(config),
    sut: (evalCase) => runPlanEditSut(evalCase, llm),
  };
}

function readFixtureMeta(
  payload: Record<string, unknown>,
  field: "provider" | "model",
): string | null {
  if (!hasOwn(payload, field)) {
    return null;
  }
  const value = payload[field];
  if (typeof value !== "string" || value.trim() === "") {
    throw new EvalFixtureError(
      `поле "${field}" фикстуры должно быть непустой строкой`,
    );
  }
  return value.trim();
}

function parseFixturePayload(payload: unknown, evalCase: EvalCase): FixtureResult {
  if (!isRecord(payload)) {
    throw new EvalFixtureError("фикстура должна быть JSON-объектом");
  }
  const metadata = buildFixtureMetadata(
    readFixtureMeta(payload, "provider"),
    readFixtureMeta(payload, "model"),
  );

  if (hasOwn(payload, "error")) {
    const reason = payload["error"];
    if (typeof reason !== "string" || reason.trim() === "") {
      throw new EvalFixtureError('поле "error" фикстуры должно быть непустой строкой');
    }
    return {
      outcome: { kind: "error", reason: reason.trim() },
      metadata,
    };
  }

  const requiredFields = ["summary", "operations", "previewText"] as const;
  for (const field of requiredFields) {
    if (!hasOwn(payload, field)) {
      throw new EvalFixtureError(
        `в фикстуре отсутствует обязательное поле "${field}"`,
      );
    }
  }
  const previewText = payload["previewText"];
  if (typeof previewText !== "string" || previewText.trim() === "") {
    throw new EvalFixtureError(
      'поле "previewText" фикстуры должно быть непустой строкой',
    );
  }

  // Записанный EditPlan пересобирается через домен: схема проверяется по
  // summary+operations, previewText и baseHash приложения не подменяют расчёт.
  const parsed = parseModelEditPlan(
    JSON.stringify({
      summary: payload["summary"],
      operations: payload["operations"],
    }),
  );
  if (parsed.kind !== "ok") {
    return {
      outcome: { kind: "error", reason: "invalid-schema" },
      metadata,
    };
  }
  try {
    const plan = buildEditPlan({
      summary: parsed.plan.summary,
      operations: parsed.plan.operations,
      chapterText: evalCase.chapter,
    });
    return { outcome: { kind: "plan", plan }, metadata };
  } catch (error) {
    if (error instanceof EditPlanApplicationError) {
      return {
        outcome: {
          kind: "error",
          reason:
            error.reason === "scope-violation" || error.reason === "empty-result"
              ? error.reason
              : "inapplicable-plan",
        },
        metadata,
      };
    }
    throw error;
  }
}

/**
 * Читает фикстуру-результат SUT: `{"error":"<reason>"}` или записанный
 * `EditPlan` (`summary`, `operations`, `previewText`). Нечитаемый файл,
 * невалидный JSON или не тот JSON — `EvalFixtureError` с понятным русским
 * сообщением. Конфиг, `.env`, токены и сеть не используются.
 */
export function readFixtureResult(
  filePath: string,
  evalCase: EvalCase,
): FixtureResult {
  let text: string;
  try {
    text = readFileSync(filePath, "utf8");
  } catch {
    throw new EvalFixtureError("не удалось прочитать файл фикстуры");
  }
  let payload: unknown;
  try {
    payload = JSON.parse(text);
  } catch {
    throw new EvalFixtureError("фикстура содержит некорректный JSON");
  }
  return parseFixturePayload(payload, evalCase);
}

/** SUT fixture-режима по пути к файлу; метаданные — через `readFixtureResult`. */
export function createFixtureSut(filePath: string): EvalSut {
  return async (evalCase) => readFixtureResult(filePath, evalCase).outcome;
}

/** Запускает SUT (любого режима или фейк) и оценивает результат тем же грейдером. */
export async function runEvalCase(
  evalCase: EvalCase,
  sut: EvalSut,
): Promise<EvalExecution> {
  const outcome = await sut(evalCase);
  return { outcome, grade: gradeEvalCase(evalCase, outcome) };
}

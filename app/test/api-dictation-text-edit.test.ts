/**
 * Ручная правка листа (specs/011-sofia-desk, T-005):
 * `PATCH /api/dictation/texts/:textId/text` с CAS/`409`, без ИИ.
 *
 * Тесты идут на настоящем сервере в loopback, `pg-mem`, фейковой `initData` и
 * без сети/токенов: правка `raw`/`formatted`, сохранность второго варианта,
 * `state`/`format_status`/цели, `400 sheet_empty`/`formatted_not_ready`, `409`
 * по тексту и времени без изменения записи и `updatedAt`, идемпотентный повтор,
 * `404` для чужих/удалённых/подтверждённых листов, `400 validation_error` и
 * отсутствие текста листа в логах.
 */
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DICTATION_FORMAT_NOT_READY_MESSAGE,
  DICTATION_TEXT_CHANGED_MESSAGE,
  DICTATION_TEXT_EMPTY_MESSAGE,
  dictationTextDetailResponseSchema,
  dictationTextEditResponseSchema,
  type DictationTextDetailResponse,
  type DictationTextEditResponse,
} from "../src/api/contracts.js";
import type { DictationText } from "../src/domain/dictation-texts.js";
import type { Logger } from "../src/logging.js";
import type { FormattingQueue } from "../src/services/formatting-queue.js";
import {
  createDictationTextService,
  type DictationTextService,
} from "../src/services/dictation-texts.js";
import { TEST_PUBLIC_URL, buildSignedInitData } from "./helpers/init-data.js";
import { startTestServer, type TestServer } from "./helpers/http.js";
import { createCapturingLogger, type CapturingLogger } from "./helpers/messaging.js";
import { createAuthor, createTestApp, type TestApp } from "./helpers/services.js";

const NOW_MS = 1_830_000_000_000;
const NOW_SEC = Math.floor(NOW_MS / 1000);
const ALICE = 880_001;
const BOB = 880_002;
const RAW_TEXT = "Сырой текст листа.";
const FORMATTED_TEXT = "Отформатированный текст листа.";

function authHeaders(telegramId = ALICE): Record<string, string> {
  return {
    "x-telegram-init-data": buildSignedInitData({
      authDate: NOW_SEC,
      userId: telegramId,
      firstName: "София",
      username: "sofia",
    }),
  };
}

function errorOf(body: unknown): {
  code?: unknown;
  message?: unknown;
} {
  if (typeof body !== "object" || body === null) {
    return {};
  }
  const error = (body as Record<string, unknown>)["error"];
  return typeof error === "object" && error !== null
    ? (error as { code?: unknown; message?: unknown })
    : {};
}

interface PatchOptions {
  key?: string | null;
  telegramId?: number;
}

function patchSheet(
  server: TestServer,
  textId: string,
  body: unknown,
  options: PatchOptions = {},
): Promise<Response> {
  const headers: Record<string, string> = {
    ...authHeaders(options.telegramId ?? ALICE),
    origin: TEST_PUBLIC_URL,
    "content-type": "application/json",
  };
  if (options.key !== null) {
    headers["idempotency-key"] = options.key ?? randomUUID();
  }
  return fetch(`${server.baseUrl}/api/dictation/texts/${textId}/text`, {
    method: "PATCH",
    headers,
    body: JSON.stringify(body),
  });
}

async function readEdited(response: Response): Promise<DictationTextEditResponse> {
  expect(response.headers.get("content-type")).toContain("application/json");
  return dictationTextEditResponseSchema.parse(await response.json());
}

interface SheetSnapshot {
  rawText: string;
  formattedText: string | null;
  title: string | null;
  state: string;
  formatStatus: string;
  formatAttempts: number;
  targetBookId: string | null;
  targetChapterId: string | null;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
  confirmedAt: string | null;
}

function snapshotOf(text: DictationText | null): SheetSnapshot {
  if (text === null) {
    throw new Error("лист не найден");
  }
  return {
    rawText: text.rawText,
    formattedText: text.formattedText,
    title: text.title,
    state: text.state,
    formatStatus: text.formatStatus,
    formatAttempts: text.formatAttempts,
    targetBookId: text.targetBookId,
    targetChapterId: text.targetChapterId,
    createdAt: text.createdAt.toISOString(),
    updatedAt: text.updatedAt.toISOString(),
    deletedAt: text.deletedAt === null ? null : text.deletedAt.toISOString(),
    confirmedAt: text.confirmedAt === null ? null : text.confirmedAt.toISOString(),
  };
}

describe("HTTP: ручная правка листа (T-005)", () => {
  let app: TestApp;
  let server: TestServer;
  let aliceId: string;
  let bobId: string;
  let aliceBookId: string;
  let aliceChapterId: string;
  let serviceLogger: CapturingLogger;
  let texts: DictationTextService;
  let queueWake: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    app = await createTestApp();
    const alice = await createAuthor(app, ALICE);
    const bob = await createAuthor(app, BOB);
    aliceId = alice.id;
    bobId = bob.id;
    const book = await app.books.createBook(alice.id, "Роман");
    aliceBookId = book.id;
    const added = await app.chapters.addChapter(alice.id, { title: "Глава 1" });
    if (added.kind !== "created") {
      throw new Error("глава не создана");
    }
    aliceChapterId = added.chapter.id;
    serviceLogger = createCapturingLogger();
    queueWake = vi.fn();
    const queue = {
      start: vi.fn(async () => undefined),
      stop: vi.fn(async () => undefined),
      wake: queueWake,
      processNext: vi.fn(async () => null),
    } as unknown as FormattingQueue;
    texts = createService(serviceLogger);
    server = await startTestServer({
      app,
      now: () => NOW_MS,
      dictationTexts: texts,
      formattingQueue: queue,
    });
  });

  afterEach(async () => {
    await server.close();
    await app.close();
  });

  function createService(logger: Logger): DictationTextService {
    return createDictationTextService({
      texts: app.repositories.dictationTexts,
      chapters: app.chapters,
      logger,
      now: () => new Date(NOW_MS),
    });
  }

  async function createSheet(
    ownerId: string,
    rawText: string,
  ): Promise<DictationText> {
    return texts.createFromAsr(ownerId, rawText);
  }

  async function setFormatted(
    ownerId: string,
    textId: string,
    formattedText: string,
  ): Promise<void> {
    const at = (offset: number): Date => new Date(NOW_MS + offset * 1000);
    await app.repositories.dictationTexts.requestFormat(ownerId, textId, at(1));
    await app.repositories.dictationTexts.claimFormatTask(ownerId, textId, at(2));
    await app.repositories.dictationTexts.finishFormatReady(
      ownerId,
      textId,
      formattedText,
      at(3),
    );
  }

  async function detail(textId: string, telegramId = ALICE): Promise<DictationTextDetailResponse> {
    const response = await fetch(
      `${server.baseUrl}/api/dictation/texts/${textId}`,
      { headers: authHeaders(telegramId) },
    );
    expect(response.status).toBe(200);
    return dictationTextDetailResponseSchema.parse(await response.json());
  }

  async function stored(ownerId: string, textId: string): Promise<DictationText> {
    const text = await app.repositories.dictationTexts.findById(ownerId, textId);
    if (text === null) {
      throw new Error("лист не найден");
    }
    return text;
  }

  it("variant raw обновляет raw_text, не затирает formatted_text и сохраняет state/статус/цель", async () => {
    const created = await createSheet(aliceId, RAW_TEXT);
    await setFormatted(aliceId, created.id, FORMATTED_TEXT);
    await texts.saveDraft(aliceId, created.id);
    const before = await detail(created.id);
    expect(before.text).toMatchObject({
      rawText: RAW_TEXT,
      formattedText: FORMATTED_TEXT,
      state: "draft",
      formatStatus: "ready",
      target: {
        bookId: aliceBookId,
        chapterId: aliceChapterId,
      },
    });
    const beforeSnapshot = snapshotOf(await stored(aliceId, created.id));
    const nextRaw = "Исправленный сырой текст.\n\nВторой абзац.";

    const response = await patchSheet(server, created.id, {
      variant: "raw",
      text: nextRaw,
      expectedText: before.text.rawText,
      expectedUpdatedAt: before.text.updatedAt,
    });
    expect(response.status).toBe(200);
    const body = await readEdited(response);

    expect(body.text).toEqual({
      id: created.id,
      title: null,
      state: "draft",
      formatStatus: "ready",
      rawText: nextRaw,
      formattedText: FORMATTED_TEXT,
      target: before.text.target,
      createdAt: before.text.createdAt,
      updatedAt: expect.stringMatching(
        /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u,
      ),
    });
    expect(new Date(body.text.updatedAt).getTime()).toBeGreaterThan(
      new Date(before.text.updatedAt).getTime(),
    );
    expect(Object.keys(body).sort()).toEqual(["text"]);
    expect(Object.keys(body.text).sort()).toEqual([
      "createdAt",
      "formatStatus",
      "formattedText",
      "id",
      "rawText",
      "state",
      "target",
      "title",
      "updatedAt",
    ]);

    const afterSnapshot = snapshotOf(await stored(aliceId, created.id));
    expect(afterSnapshot).toEqual({
      ...beforeSnapshot,
      rawText: nextRaw,
      updatedAt: body.text.updatedAt,
    });
    expect(afterSnapshot.formattedText).toBe(FORMATTED_TEXT);
    expect(afterSnapshot.formatStatus).toBe("ready");
    expect(afterSnapshot.state).toBe("draft");
    expect(afterSnapshot.targetBookId).toBe(aliceBookId);
    expect(afterSnapshot.targetChapterId).toBe(aliceChapterId);
    expect(queueWake).not.toHaveBeenCalled();
  });

  it("variant formatted обновляет formatted_text, сохраняя raw_text и готовый статус", async () => {
    const created = await createSheet(aliceId, RAW_TEXT);
    await setFormatted(aliceId, created.id, FORMATTED_TEXT);
    const before = await detail(created.id);
    const beforeSnapshot = snapshotOf(await stored(aliceId, created.id));
    const nextFormatted = "Исправленный отформатированный текст.";

    const response = await patchSheet(server, created.id, {
      variant: "formatted",
      text: nextFormatted,
      expectedText: before.text.formattedText,
      expectedUpdatedAt: before.text.updatedAt,
    });
    expect(response.status).toBe(200);
    const body = await readEdited(response);

    expect(body.text.rawText).toBe(RAW_TEXT);
    expect(body.text.formattedText).toBe(nextFormatted);
    expect(body.text.formatStatus).toBe("ready");
    expect(body.text.state).toBe("unconfirmed");
    expect(body.text.target).toEqual(before.text.target);
    expect(new Date(body.text.updatedAt).getTime()).toBeGreaterThan(
      new Date(before.text.updatedAt).getTime(),
    );
    expect(snapshotOf(await stored(aliceId, created.id))).toEqual({
      ...beforeSnapshot,
      formattedText: nextFormatted,
      updatedAt: body.text.updatedAt,
    });
    expect(queueWake).not.toHaveBeenCalled();
  });

  it("пустой и пробельный текст — 400 sheet_empty, неготовый formatted — 400 formatted_not_ready", async () => {
    const created = await createSheet(aliceId, RAW_TEXT);
    const before = await detail(created.id);
    const beforeSnapshot = snapshotOf(await stored(aliceId, created.id));

    for (const text of ["", "   ", "\n\t  \n"]) {
      const response = await patchSheet(server, created.id, {
        variant: "raw",
        text,
        expectedText: before.text.rawText,
        expectedUpdatedAt: before.text.updatedAt,
      });
      expect(response.status, JSON.stringify(text)).toBe(400);
      expect(await response.json()).toEqual({
        error: {
          code: "sheet_empty",
          message: DICTATION_TEXT_EMPTY_MESSAGE,
        },
      });
      expect(DICTATION_TEXT_EMPTY_MESSAGE).toBe("Лист не может быть пустым");
    }

    const notReady = await patchSheet(server, created.id, {
      variant: "formatted",
      text: "Новый отформатированный текст.",
      expectedText: "",
      expectedUpdatedAt: before.text.updatedAt,
    });
    expect(notReady.status).toBe(400);
    expect(await notReady.json()).toEqual({
      error: {
        code: "formatted_not_ready",
        message: DICTATION_FORMAT_NOT_READY_MESSAGE,
      },
    });

    // После запуска форматирования, но без готового formatted_text — тот же 400.
    await app.repositories.dictationTexts.requestFormat(
      aliceId,
      created.id,
      new Date(NOW_MS + 1000),
    );
    const queued = await stored(aliceId, created.id);
    const stillNotReady = await patchSheet(server, created.id, {
      variant: "formatted",
      text: "Ещё один текст.",
      expectedText: "",
      expectedUpdatedAt: queued.updatedAt.toISOString(),
    });
    expect(stillNotReady.status).toBe(400);
    expect(errorOf(await stillNotReady.json())).toEqual({
      code: "formatted_not_ready",
      message: DICTATION_FORMAT_NOT_READY_MESSAGE,
    });

    const afterSnapshot = snapshotOf(await stored(aliceId, created.id));
    expect(afterSnapshot.rawText).toBe(beforeSnapshot.rawText);
    expect(afterSnapshot.formattedText).toBe(beforeSnapshot.formattedText);
    expect(afterSnapshot.state).toBe(beforeSnapshot.state);
    expect(afterSnapshot.updatedAt).toBe(new Date(NOW_MS + 1000).toISOString());
    expect(queueWake).not.toHaveBeenCalled();
  });

  it("несовпадение expectedText или expectedUpdatedAt — 409 sheet_changed без изменений", async () => {
    const created = await createSheet(aliceId, RAW_TEXT);
    await setFormatted(aliceId, created.id, FORMATTED_TEXT);
    const before = await detail(created.id);
    const beforeSnapshot = snapshotOf(await stored(aliceId, created.id));

    const staleText = await patchSheet(server, created.id, {
      variant: "raw",
      text: "Новый текст.",
      expectedText: "Другой сырой текст.",
      expectedUpdatedAt: before.text.updatedAt,
    });
    expect(staleText.status).toBe(409);
    expect(await staleText.json()).toEqual({
      error: {
        code: "sheet_changed",
        message: DICTATION_TEXT_CHANGED_MESSAGE,
      },
    });
    expect(DICTATION_TEXT_CHANGED_MESSAGE).toMatch(/[А-Яа-я]/u);
    expect(snapshotOf(await stored(aliceId, created.id))).toEqual(beforeSnapshot);

    const staleTime = await patchSheet(server, created.id, {
      variant: "formatted",
      text: "Новый отформатированный текст.",
      expectedText: before.text.formattedText ?? "",
      expectedUpdatedAt: new Date(NOW_MS - 60_000).toISOString(),
    });
    expect(staleTime.status).toBe(409);
    expect(await staleTime.json()).toEqual({
      error: {
        code: "sheet_changed",
        message: DICTATION_TEXT_CHANGED_MESSAGE,
      },
    });
    expect(snapshotOf(await stored(aliceId, created.id))).toEqual(beforeSnapshot);

    // Успешная правка меняет версию: старые expected-значения снова дают 409.
    const edited = await patchSheet(server, created.id, {
      variant: "raw",
      text: "Актуальный текст.",
      expectedText: before.text.rawText,
      expectedUpdatedAt: before.text.updatedAt,
    });
    expect(edited.status).toBe(200);
    const editedBody = await readEdited(edited);
    const afterEditSnapshot = snapshotOf(await stored(aliceId, created.id));
    expect(afterEditSnapshot.rawText).toBe("Актуальный текст.");
    expect(afterEditSnapshot.updatedAt).toBe(editedBody.text.updatedAt);

    const staleAfterEdit = await patchSheet(server, created.id, {
      variant: "raw",
      text: "Устаревшая перезапись.",
      expectedText: before.text.rawText,
      expectedUpdatedAt: before.text.updatedAt,
    });
    expect(staleAfterEdit.status).toBe(409);
    expect(errorOf(await staleAfterEdit.json()).code).toBe("sheet_changed");
    expect(snapshotOf(await stored(aliceId, created.id))).toEqual(
      afterEditSnapshot,
    );
  });

  it("Idempotency-Key обязателен, повтор возвращает тот же ответ без повторной записи", async () => {
    const created = await createSheet(aliceId, RAW_TEXT);
    const before = await detail(created.id);
    const initialSnapshot = snapshotOf(await stored(aliceId, created.id));
    const requestBody = {
      variant: "raw",
      text: "Текст после первого сохранения.",
      expectedText: before.text.rawText,
      expectedUpdatedAt: before.text.updatedAt,
    };

    const missing = await patchSheet(server, created.id, requestBody, {
      key: null,
    });
    expect(missing.status).toBe(400);
    expect(errorOf(await missing.json()).code).toBe("validation_error");
    const invalid = await patchSheet(server, created.id, requestBody, {
      key: "not-a-uuid",
    });
    expect(invalid.status).toBe(400);
    expect(errorOf(await invalid.json()).code).toBe("validation_error");
    expect(snapshotOf(await stored(aliceId, created.id))).toEqual(initialSnapshot);

    const key = randomUUID();
    const firstResponse = await patchSheet(server, created.id, requestBody, {
      key,
    });
    expect(firstResponse.status).toBe(200);
    const firstBody = await readEdited(firstResponse);
    const storedAfterFirst = snapshotOf(await stored(aliceId, created.id));
    expect(storedAfterFirst.rawText).toBe(requestBody.text);
    expect(storedAfterFirst.updatedAt).toBe(firstBody.text.updatedAt);

    // Другой ключ с теми же устаревшими expected-значениями — 409, а не запись.
    const staleWithoutKey = await patchSheet(server, created.id, requestBody, {
      key: randomUUID(),
    });
    expect(staleWithoutKey.status).toBe(409);

    const repeated = await patchSheet(server, created.id, requestBody, { key });
    expect(repeated.status).toBe(200);
    expect(await repeated.json()).toEqual(firstBody);
    expect(snapshotOf(await stored(aliceId, created.id))).toEqual(
      storedAfterFirst,
    );
    expect(storedAfterFirst.updatedAt).toBe(firstBody.text.updatedAt);
  });

  it("чужой, удалённый и подтверждённый лист дают прежний 404 без изменений", async () => {
    const bobSheet = await createSheet(bobId, "Секретный текст Боба.");
    const bobBefore = snapshotOf(await stored(bobId, bobSheet.id));
    const aliceSheet = await createSheet(aliceId, RAW_TEXT);
    const aliceBefore = snapshotOf(await stored(aliceId, aliceSheet.id));

    const foreignBody = {
      variant: "raw",
      text: "Перезапись чужого листа.",
      expectedText: bobSheet.rawText,
      expectedUpdatedAt: bobSheet.updatedAt.toISOString(),
    };
    const foreign = await patchSheet(server, bobSheet.id, foreignBody);
    const missing = await patchSheet(server, randomUUID(), foreignBody);
    const malformed = await patchSheet(server, "not-a-uuid", foreignBody);
    for (const [index, response] of [foreign, missing, malformed].entries()) {
      expect(response.status, `случай ${index}`).toBe(404);
      expect(await response.json(), `случай ${index}`).toEqual({
        error: { code: "not_found", message: "Не найдено." },
      });
    }
    expect(snapshotOf(await stored(bobId, bobSheet.id))).toEqual(bobBefore);

    // Удалённый лист: тот же 404, запись не воскресает.
    await texts.remove(aliceId, aliceSheet.id);
    const deletedBefore = snapshotOf(await stored(aliceId, aliceSheet.id));
    const deleted = await patchSheet(server, aliceSheet.id, {
      variant: "raw",
      text: "Текст удалённого листа.",
      expectedText: aliceSheet.rawText,
      expectedUpdatedAt: aliceSheet.updatedAt.toISOString(),
    });
    expect(deleted.status).toBe(404);
    expect(await deleted.json()).toEqual({
      error: { code: "not_found", message: "Не найдено." },
    });
    expect(snapshotOf(await stored(aliceId, aliceSheet.id))).toEqual(
      deletedBefore,
    );

    // Подтверждённый лист: текст уже в главе, ручная правка даёт 404.
    const confirmedSheet = await createSheet(aliceId, "Текст для главы.");
    const outcome = await texts.confirm(aliceId, confirmedSheet.id, {
      variant: "raw",
    });
    expect(outcome.kind).toBe("appended");
    const confirmedBefore = snapshotOf(await stored(aliceId, confirmedSheet.id));
    const confirmed = await patchSheet(server, confirmedSheet.id, {
      variant: "raw",
      text: "Правка после подтверждения.",
      expectedText: "",
      expectedUpdatedAt: confirmedBefore.updatedAt,
    });
    expect(confirmed.status).toBe(404);
    expect(await confirmed.json()).toEqual({
      error: { code: "not_found", message: "Не найдено." },
    });
    expect(snapshotOf(await stored(aliceId, confirmedSheet.id))).toEqual(
      confirmedBefore,
    );
    expect(aliceBefore.rawText).toBe(RAW_TEXT);
  });

  it("невалидное тело — 400 validation_error с русским текстом и без изменений", async () => {
    const created = await createSheet(aliceId, RAW_TEXT);
    const before = await detail(created.id);
    const beforeSnapshot = snapshotOf(await stored(aliceId, created.id));
    const valid = {
      variant: "raw",
      text: "Новый текст.",
      expectedText: before.text.rawText,
      expectedUpdatedAt: before.text.updatedAt,
    };

    const cases: unknown[] = [
      null,
      {},
      { ...valid, variant: "other" },
      { ...valid, text: 42 },
      { ...valid, expectedText: 42 },
      { ...valid, expectedUpdatedAt: "2026-01-01" },
      {
        variant: valid.variant,
        text: valid.text,
        expectedText: valid.expectedText,
      },
    ];
    for (const body of cases) {
      const response = await patchSheet(server, created.id, body);
      expect(response.status, JSON.stringify(body)).toBe(400);
      const parsed = (await response.json()) as Record<string, unknown>;
      const error = errorOf(parsed);
      expect(error.code, JSON.stringify(body)).toBe("validation_error");
      expect(typeof error.message, JSON.stringify(body)).toBe("string");
      expect(error.message as string, JSON.stringify(body)).toMatch(/[А-Яа-яЁё]/u);
    }
    expect(snapshotOf(await stored(aliceId, created.id))).toEqual(beforeSnapshot);
  });

  it("сервис проверяет владельца первым аргументом: чужой вызов не меняет лист", async () => {
    const created = await createSheet(aliceId, RAW_TEXT);
    const beforeSnapshot = snapshotOf(await stored(aliceId, created.id));

    const result = await texts.editText(bobId, created.id, {
      variant: "raw",
      text: "Чужая правка.",
      expectedText: RAW_TEXT,
      expectedUpdatedAt: created.updatedAt,
    });
    expect(result).toEqual({ kind: "not-found" });
    expect(snapshotOf(await stored(aliceId, created.id))).toEqual(beforeSnapshot);
  });

  it("в логах нет текста листа и id, а шаблон маршрута — /text", async () => {
    const created = await createSheet(aliceId, "СЕКРЕТНЫЙ-СТАРЫЙ-ТЕКСТ");
    await setFormatted(aliceId, created.id, "СЕКРЕТНЫЙ-СТАРЫЙ-ФОРМАТ");
    const before = await detail(created.id);

    const response = await patchSheet(server, created.id, {
      variant: "raw",
      text: "СЕКРЕТНЫЙ-НОВЫЙ-ТЕКСТ",
      expectedText: before.text.rawText,
      expectedUpdatedAt: before.text.updatedAt,
    });
    expect(response.status).toBe(200);
    const body = await readEdited(response);
    const responseJson = JSON.stringify(body);
    for (const forbidden of ["ownerId", "authorId", aliceId, String(ALICE)]) {
      expect(responseJson, forbidden).not.toContain(forbidden);
    }
    expect(body.text.rawText).toBe("СЕКРЕТНЫЙ-НОВЫЙ-ТЕКСТ");

    const logs = JSON.stringify([server.logs, serviceLogger.entries]);
    const initData = authHeaders()["x-telegram-init-data"];
    const forbiddenLogs = [
      "СЕКРЕТНЫЙ-СТАРЫЙ-ТЕКСТ",
      "СЕКРЕТНЫЙ-СТАРЫЙ-ФОРМАТ",
      "СЕКРЕТНЫЙ-НОВЫЙ-ТЕКСТ",
    ];
    if (initData !== undefined) {
      forbiddenLogs.push(initData);
    }
    for (const marker of forbiddenLogs) {
      expect(logs, marker).not.toContain(marker);
    }
    const serverLogs = JSON.stringify(server.logs);
    expect(serverLogs).toContain("/api/dictation/texts/:textId/text");
    expect(serverLogs).not.toContain(created.id);
  });
});

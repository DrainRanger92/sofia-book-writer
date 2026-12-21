/**
 * Компонентные тесты шторки «Правка главы» (009/T-011).
 *
 * Сеть не используется: `GET /api/chapters/:id`, активация книги и главы,
 * `POST /api/edits/text`, `GET /api/edits/:editId`, `apply`, `reject` и
 * `undo` отвечает `FakeEditServer`, голосовая инструкция уходит в
 * `FakeEditUploader`, а запись — в `createRecorderHarness`. Шторка открывается
 * поверх настоящего `ChapterScreen` по маршрутам приложения, поэтому
 * проверяются шаги инструкции и предпросмотра, область абзаца, повтор с тем же
 * `Idempotency-Key`, русские ошибки, «Назад»/«Применить», перезагрузка
 * `/edits/:id`, кэши главы/структуры и отсутствие `innerHTML`.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChapterStructure, EditPreviewResponse } from "@contracts";
import { ApiError } from "../api/client";
import { EDITS_AUDIO_PATH, EDITS_TEXT_PATH } from "../api/edits";
import { queryKeys } from "../api/query";
import { rememberEditChapter, readEditChapter } from "../lib/edit-chapter";
import { EDIT_INSTRUCTION_MAX_LENGTH } from "../lib/validation";
import {
  createRecorderHarness,
  type RecorderHarnessOptions,
} from "../test/dictation-fakes";
import { renderEdit } from "../test/edit-render";
import {
  EDIT_BOOK_ID,
  EDIT_CHAPTER_ID,
  EDIT_ID,
  FakeEditServer,
  FakeEditUploader,
  type FakeEditServerOptions,
} from "../test/edit-fakes";
import { apiError, deferred, jsonResponse } from "../test/fakes";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const OTHER_EDIT_ID = "33333333-3333-4333-8333-333333333333";
const NO_EDITS_MESSAGE = "Не найдено.";
const INSTRUCTION_DESCRIPTION =
  "Скажите, что изменить: «сократи первый абзац» или «переставь финал в начало».";
const TEXT_PLACEHOLDER = "Опишите правку текстом…";

function createServer(
  overrides: Partial<FakeEditServerOptions> = {},
): FakeEditServer {
  return new FakeEditServer(overrides);
}

const renderSheet = renderEdit;

function sheetDialog(name = "Правка главы"): HTMLElement {
  return screen.getByRole("dialog", { name });
}

function previewResponse(
  overrides: Partial<EditPreviewResponse> = {},
): EditPreviewResponse {
  return {
    editId: EDIT_ID,
    chapterTitle: "Начало",
    summary: "Сократить первый абзац главы.",
    fragment: {
      paragraphIndex: 0,
      before: "Первый абзац главы.\n\nВторой абзац главы.",
      after: "Первый абзац главы.",
    },
    ...overrides,
  };
}

function fragmentBlocks(): HTMLElement[] {
  return [
    ...document.querySelectorAll<HTMLElement>(".edit-preview__fragment-text"),
  ];
}

async function openTextTab(): Promise<void> {
  const user = userEvent.setup();
  await screen.findByRole("tab", { name: "Текстом" });
  await user.click(screen.getByRole("tab", { name: "Текстом" }));
}

beforeEach(() => {
  sessionStorage.clear();
});

describe("шторка «Правка главы»: шаг инструкции", () => {
  it("показывает «Загрузка главы…», пока глава не прочитана, и открывается поверх главы", async () => {
    const server = createServer();
    const gate = deferred<void>();
    const original = server.fetch;
    server.fetch = async (input, init) => {
      if (
        String(input).endsWith(`/api/chapters/${EDIT_CHAPTER_ID}`) &&
        (init?.method ?? "GET") === "GET"
      ) {
        await gate.promise;
      }
      return original(input, init);
    };
    renderSheet({ server });
    const dialog = screen.getByRole("dialog", { name: "Правка главы" });

    expect(dialog).toBeInTheDocument();
    expect(await within(dialog).findByRole("status")).toHaveTextContent(
      "Загрузка главы…",
    );
    expect(screen.queryByRole("tab", { name: "Текстом" })).toBeNull();

    gate.resolve();
    expect(await screen.findByRole("tab", { name: "Текстом" })).toBeInTheDocument();
    expect(screen.queryByText("Загрузка главы…")).toBeNull();
    // Глава под шторкой остаётся на экране «Глава».
    expect(screen.getByRole("heading", { level: 1, name: "Глава" })).toBeInTheDocument();
  });

  it("оформляет вкладки правки: SegmentedTabs, скрытые панели и сохранение состояния", async () => {
    const user = userEvent.setup();
    const server = createServer();
    renderSheet({ server });

    const dialog = await screen.findByRole("dialog", { name: "Правка главы" });
    expect(dialog).toHaveClass("sheet__panel", "theme-menu");
    expect(dialog.closest(".edit-sheet")).not.toBeNull();
    expect(
      within(dialog).getByRole("heading", { level: 2, name: "Правка главы" }),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByRole("button", { name: "Закрыть" }),
    ).toBeInTheDocument();

    const voiceTab = await screen.findByRole("tab", { name: "Голосом" });
    const textTab = screen.getByRole("tab", { name: "Текстом" });
    expect(voiceTab.closest(".tabs--segmented")).not.toBeNull();
    expect(voiceTab.closest(".lamp-shadow-card")).not.toBeNull();
    expect(voiceTab).toHaveAttribute("aria-selected", "true");
    expect(textTab).toHaveAttribute("aria-selected", "false");

    const voicePanelId = voiceTab.getAttribute("aria-controls");
    const textPanelId = textTab.getAttribute("aria-controls");
    expect(voicePanelId).toBeTruthy();
    expect(textPanelId).toBeTruthy();
    const voicePanel = document.getElementById(voicePanelId ?? "");
    const textPanel = document.getElementById(textPanelId ?? "");
    expect(voicePanel).toHaveClass("tabs__panel", "edit__panel");
    expect(textPanel).toHaveClass("tabs__panel", "edit__panel");
    expect(voicePanel).not.toHaveAttribute("hidden");
    expect(textPanel).toHaveAttribute("hidden");
    expect(
      within(voicePanel as HTMLElement).getByText(INSTRUCTION_DESCRIPTION),
    ).toHaveClass("edit__desc", "theme-paper-ink-2");
    expect(document.querySelector(".waveform")).not.toBeNull();

    // Лишних заголовков, пояснений и дублирующей плашки области нет.
    for (const extra of [
      "Инструкция голосом",
      "Инструкция текстом",
      "Изменения коснутся только выбранного абзаца.",
    ]) {
      expect(screen.queryByText(extra)).toBeNull();
    }
    expect(screen.queryByText(/Глава:/u)).toBeNull();

    // Введённый текст не теряется при переключении вкладок.
    await user.click(textTab);
    expect(textPanel).not.toHaveAttribute("hidden");
    expect(voicePanel).toHaveAttribute("hidden");
    const field = screen.getByRole("textbox", { name: "Что изменить в главе" });
    expect(field).toHaveClass("field__control", "theme-paper-input", "edit__textarea");
    expect(field).toHaveAttribute("placeholder", TEXT_PLACEHOLDER);
    expect(field).toHaveAttribute("maxlength", String(EDIT_INSTRUCTION_MAX_LENGTH));
    expect(screen.queryByText("Что изменить в главе")).toBeNull();
    const planButton = screen.getByRole("button", { name: "Составить план" });
    expect(planButton).toHaveClass("button--primary", "record-lit");
    expect(planButton.querySelector('[data-icon="auto_fix_high"]')).not.toBeNull();
    await user.type(field, "Сократи первый абзац.");
    await user.click(voiceTab);
    expect(voicePanel).not.toHaveAttribute("hidden");
    expect(textPanel).toHaveAttribute("hidden");
    await user.click(textTab);
    expect(field).toHaveValue("Сократи первый абзац.");

    // Ошибка прошлого способа тоже не теряется при переключении.
    server.textResponse = () =>
      apiError(502, "planning_failed", "Не удалось построить правку. Попробуйте ещё раз.");
    await user.click(screen.getByRole("button", { name: "Составить план" }));
    expect(
      await screen.findByText("Не удалось построить правку. Попробуйте ещё раз."),
    ).toBeInTheDocument();
    await user.click(voiceTab);
    await user.click(textTab);
    expect(
      screen.getByText("Не удалось построить правку. Попробуйте ещё раз."),
    ).toBeInTheDocument();
    expect(field).toHaveValue("Сократи первый абзац.");
  });

  it("переключает вкладки правки стрелками, связывая их с панелями", async () => {
    const user = userEvent.setup();
    const server = createServer();
    renderSheet({ server });

    const voiceTab = await screen.findByRole("tab", { name: "Голосом" });
    const textTab = screen.getByRole("tab", { name: "Текстом" });
    expect(voiceTab).toHaveAttribute("aria-controls");
    expect(textTab).toHaveAttribute("aria-controls");
    voiceTab.focus();
    await user.keyboard("{ArrowRight}");
    expect(textTab).toHaveAttribute("aria-selected", "true");
    expect(textTab).toHaveFocus();
    expect(
      document.getElementById(textTab.getAttribute("aria-controls") ?? ""),
    ).not.toHaveAttribute("hidden");
    await user.keyboard("{ArrowLeft}");
    expect(voiceTab).toHaveAttribute("aria-selected", "true");
    expect(voiceTab).toHaveFocus();
  });

  it("пустая инструкция не уходит на сервер и не теряет ввод", async () => {
    const user = userEvent.setup();
    const server = createServer();
    renderSheet({ server });
    await openTextTab();

    await user.click(screen.getByRole("button", { name: "Составить план" }));
    expect(screen.getByText("Опишите, что изменить в главе.")).toBeInTheDocument();
    expect(server.callsTo(EDITS_TEXT_PATH)).toHaveLength(0);

    const field = screen.getByRole("textbox", { name: "Что изменить в главе" });
    await user.type(field, "Сократи абзац.");
    expect(field).toHaveValue("Сократи абзац.");
    expect(screen.getByRole("button", { name: "Составить план" })).toBeEnabled();
  });

  it("свободная текстовая правка: тело без paragraphIndex, оба шага и повтор с тем же ключом", async () => {
    const user = userEvent.setup();
    const server = createServer({ activeChapterId: null });
    server.textGate = deferred<void>();
    renderSheet({ server });
    await openTextTab();

    await waitFor(() => {
      expect(
        server.callsTo(`/api/chapters/${EDIT_CHAPTER_ID}/activate`),
      ).toHaveLength(1);
    });
    expect(server.callsTo(`/api/books/${EDIT_BOOK_ID}/activate`)).toHaveLength(0);

    await user.type(
      screen.getByRole("textbox", { name: "Что изменить в главе" }),
      "Сократи первый абзац.",
    );
    await user.click(screen.getByRole("button", { name: "Составить план" }));

    expect(screen.getByText("Готовлю правку…")).toBeInTheDocument();
    const [request] = server.callsTo(EDITS_TEXT_PATH);
    expect(request?.method).toBe("POST");
    expect(JSON.parse(request?.body ?? "")).toEqual({
      instruction: "Сократи первый абзац.",
    });
    expect(JSON.parse(request?.body ?? "{}")).not.toHaveProperty("paragraphIndex");
    const key = request?.headers.get("Idempotency-Key") ?? "";
    expect(key).toMatch(UUID_PATTERN);

    // Глава до подтверждения не изменена.
    expect(server.chapters[0]?.text).toBe(
      "Первый абзац главы.\n\nВторой абзац главы.",
    );
    server.textGate.resolve();

    expect(
      await screen.findByText("Абзац 1 · Сократить первый абзац главы."),
    ).toBeInTheDocument();
    expect(screen.getByRole("dialog", { name: "Правка главы" })).toBeInTheDocument();
    expect(server.callsTo(`/api/edits/${EDIT_ID}`)).toHaveLength(1);
    expect(server.chapters[0]?.text).toBe(
      "Первый абзац главы.\n\nВторой абзац главы.",
    );
  });

  it("правка абзаца из ?paragraph=N показывает плашку и передаёт paragraphIndex в теле", async () => {
    const user = userEvent.setup();
    const server = createServer();
    renderSheet({
      server,
      path: `/chapters/${EDIT_CHAPTER_ID}/edit?paragraph=1`,
    });

    const dialog = await screen.findByRole("dialog", { name: "Правка абзаца 2" });
    expect(
      within(dialog).getByRole("heading", { level: 2, name: "Правка абзаца 2" }),
    ).toBeInTheDocument();
    // Область обозначена только заголовком: дублирующей плашки и пояснения нет.
    expect(screen.getAllByText("Правка абзаца 2")).toHaveLength(1);
    expect(screen.queryByText("Правка главы")).toBeNull();
    expect(
      screen.queryByText("Изменения коснутся только выбранного абзаца."),
    ).toBeNull();
    await openTextTab();
    await user.type(
      screen.getByRole("textbox", { name: "Что изменить в главе" }),
      "Сократи второй абзац.",
    );
    await user.click(screen.getByRole("button", { name: "Составить план" }));

    await waitFor(() => {
      expect(server.callsTo(EDITS_TEXT_PATH)).toHaveLength(1);
    });
    const [request] = server.callsTo(EDITS_TEXT_PATH);
    expect(JSON.parse(request?.body ?? "")).toEqual({
      instruction: "Сократи второй абзац.",
      paragraphIndex: 1,
    });
  });

  it("невалидный ?paragraph не задаёт область и не отправляет paragraphIndex", async () => {
    const user = userEvent.setup();
    const server = createServer();
    renderSheet({
      server,
      path: `/chapters/${EDIT_CHAPTER_ID}/edit?paragraph=abc`,
    });
    await screen.findByRole("tab", { name: "Текстом" });
    expect(screen.getByRole("dialog", { name: "Правка главы" })).toBeInTheDocument();
    expect(screen.queryByText(/Правка абзаца/u)).toBeNull();
    await openTextTab();
    await user.type(
      screen.getByRole("textbox", { name: "Что изменить в главе" }),
      "Сократи абзац.",
    );
    await user.click(screen.getByRole("button", { name: "Составить план" }));
    await waitFor(() => {
      expect(server.callsTo(EDITS_TEXT_PATH)).toHaveLength(1);
    });
    const [request] = server.callsTo(EDITS_TEXT_PATH);
    expect(JSON.parse(request?.body ?? "{}")).not.toHaveProperty(
      "paragraphIndex",
    );
  });

  it("400 invalid_paragraph показывает русский текст и обновляет главу", async () => {
    const user = userEvent.setup();
    const server = createServer();
    server.textResponse = () =>
      apiError(
        400,
        "invalid_paragraph",
        "Такого абзаца в главе нет. Обновите главу и выберите абзац заново.",
      );
    renderSheet({
      server,
      path: `/chapters/${EDIT_CHAPTER_ID}/edit?paragraph=5`,
    });
    await openTextTab();
    const field = screen.getByRole("textbox", { name: "Что изменить в главе" });
    await user.type(field, "Сократи абзац.");
    const before = server.callsTo(`/api/chapters/${EDIT_CHAPTER_ID}`).length;
    await user.click(screen.getByRole("button", { name: "Составить план" }));

    expect(
      await screen.findByText(
        "Такого абзаца в главе нет. Обновите главу и выберите абзац заново.",
      ),
    ).toBeInTheDocument();
    expect(field).toHaveValue("Сократи абзац.");
    await waitFor(() => {
      expect(
        server.callsTo(`/api/chapters/${EDIT_CHAPTER_ID}`).length,
      ).toBeGreaterThan(before);
    });
  });

  it("показывает русские ошибки 400/422/409/503 и сеть внутри шторки без потери ввода", async () => {
    const cases: ReadonlyArray<{
      status: number;
      code: string;
      message: string;
      network?: boolean;
    }> = [
      {
        status: 422,
        code: "scope_violation",
        message:
          "Правка абзаца не может изменить другие абзацы или структуру главы. Глава не изменена.",
      },
      {
        status: 400,
        code: "validation_error",
        message: "Опишите, что изменить в главе.",
      },
      {
        status: 409,
        code: "no_active_chapter",
        message: "Сначала выберите главу.",
      },
      {
        status: 503,
        code: "service_unavailable",
        message: "Сервис временно недоступен.",
      },
      {
        status: 0,
        code: "network_error",
        message: "Нет соединения с сервером. Проверьте сеть.",
        network: true,
      },
    ];
    const user = userEvent.setup();

    for (const item of cases) {
      cleanup();
      sessionStorage.clear();
      const server = createServer();
      if (item.network === true) {
        const original = server.fetch;
        server.fetch = async (input, init) => {
          if (String(input) === EDITS_TEXT_PATH) {
            throw new TypeError("network down");
          }
          return original(input, init);
        };
      } else {
        server.textResponse = () =>
          apiError(item.status, item.code, item.message);
      }
      renderSheet({ server });
      await openTextTab();
      const field = screen.getByRole("textbox", {
        name: "Что изменить в главе",
      });
      await user.type(field, "Сократи первый абзац.");
      await user.click(screen.getByRole("button", { name: "Составить план" }));

      expect(await screen.findByText(item.message), item.code).toBeInTheDocument();
      expect(field, item.code).toHaveValue("Сократи первый абзац.");
      expect(
        screen.getByRole("button", { name: "Составить план" }),
        item.code,
      ).toBeEnabled();
    }
  });

  it("ошибка планирования сохраняет текст и повторяет отправку с тем же ключом", async () => {
    const user = userEvent.setup();
    const server = createServer();
    server.textResponse = () =>
      apiError(
        502,
        "planning_failed",
        "Не удалось построить правку. Попробуйте ещё раз.",
      );
    renderSheet({ server });
    await openTextTab();
    await user.type(
      screen.getByRole("textbox", { name: "Что изменить в главе" }),
      "Сократи первый абзац.",
    );
    await user.click(screen.getByRole("button", { name: "Составить план" }));

    expect(
      await screen.findByText("Не удалось построить правку. Попробуйте ещё раз."),
    ).toBeInTheDocument();
    const field = screen.getByRole("textbox", { name: "Что изменить в главе" });
    expect(field).toHaveValue("Сократи первый абзац.");

    server.textResponse = null;
    await user.click(screen.getByRole("button", { name: "Повторить" }));

    expect(
      await screen.findByText("Абзац 1 · Сократить первый абзац главы."),
    ).toBeInTheDocument();
    expect(screen.getByRole("dialog", { name: "Правка главы" })).toBeInTheDocument();
    const requests = server.callsTo(EDITS_TEXT_PATH);
    expect(requests).toHaveLength(2);
    expect(requests[0]?.headers.get("Idempotency-Key")).toBe(
      requests[1]?.headers.get("Idempotency-Key"),
    );
  });

  it("409 busy показывает «Дождитесь окончания обработки.»", async () => {
    const user = userEvent.setup();
    const server = createServer();
    server.textResponse = () =>
      apiError(409, "busy", "Запрос уже выполняется. Попробуйте ещё раз.");
    renderSheet({ server });
    await openTextTab();
    await user.type(
      screen.getByRole("textbox", { name: "Что изменить в главе" }),
      "Сократи абзац.",
    );
    await user.click(screen.getByRole("button", { name: "Составить план" }));
    expect(
      await screen.findByText("Дождитесь окончания обработки."),
    ).toBeInTheDocument();
  });

  it("сначала активирует книгу, если глава в неактивной книге", async () => {
    const server = createServer({ activeChapterId: null });
    server.book.isActive = false;
    renderSheet({ server });
    await screen.findByRole("tab", { name: "Текстом" });

    await waitFor(() => {
      expect(
        server.callsTo(`/api/books/${EDIT_BOOK_ID}/activate`),
      ).toHaveLength(1);
      expect(
        server.callsTo(`/api/chapters/${EDIT_CHAPTER_ID}/activate`),
      ).toHaveLength(1);
    });
    const bookCall = server.calls.findIndex(
      (call) => call.url === `/api/books/${EDIT_BOOK_ID}/activate`,
    );
    const chapterCall = server.calls.findIndex(
      (call) => call.url === `/api/chapters/${EDIT_CHAPTER_ID}/activate`,
    );
    expect(bookCall).toBeGreaterThanOrEqual(0);
    expect(bookCall).toBeLessThan(chapterCall);
  });

  it("ошибка активации показывает русский текст и повтор", async () => {
    const user = userEvent.setup();
    const server = createServer();
    const original = server.fetch;
    let failed = false;
    server.fetch = async (input, init) => {
      if (String(input).endsWith("/activate") && !failed) {
        failed = true;
        return jsonResponse(
          { error: { code: "internal_error", message: "Внутренняя ошибка сервиса." } },
          500,
        );
      }
      return original(input, init);
    };
    renderSheet({ server });
    const dialog = await screen.findByRole("dialog", { name: "Правка главы" });
    expect(
      await within(dialog).findByText("Внутренняя ошибка сервиса."),
    ).toBeInTheDocument();

    await user.click(within(dialog).getByRole("button", { name: "Повторить" }));
    expect(
      await within(dialog).findByRole("tab", { name: "Текстом" }),
    ).toBeInTheDocument();
  });

  it("закрытие шторки обрывает текстовую инструкцию и не открывает предпросмотр", async () => {
    const user = userEvent.setup();
    const server = createServer();
    server.textGate = deferred<void>();
    const { router } = renderSheet({ server });
    await openTextTab();
    await user.type(
      screen.getByRole("textbox", { name: "Что изменить в главе" }),
      "Сократи первый абзац.",
    );
    await user.click(screen.getByRole("button", { name: "Составить план" }));
    const [request] = server.callsTo(EDITS_TEXT_PATH);
    expect(request).toBeDefined();

    await act(async () => {
      await router.navigate(`/chapters/${EDIT_CHAPTER_ID}`);
    });
    await waitFor(() => {
      expect(request?.signal?.aborted).toBe(true);
    });
    await act(async () => {
      server.textGate?.resolve();
      await Promise.resolve();
    });
    expect(router.state.location.pathname).toBe(`/chapters/${EDIT_CHAPTER_ID}`);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(server.callsTo(`/api/edits/${EDIT_ID}`)).toHaveLength(0);
  });

  it("чужая глава показывает «Не найдено.» без активации", async () => {
    const server = createServer();
    renderSheet({ server, path: `/chapters/${OTHER_EDIT_ID}/edit` });
    const dialog = await screen.findByRole("dialog", { name: "Правка главы" });
    expect(await within(dialog).findByText(NO_EDITS_MESSAGE)).toBeInTheDocument();
    expect(within(dialog).queryByText("Повторить")).toBeNull();
    expect(server.callsTo(`/api/books/${EDIT_BOOK_ID}/activate`)).toHaveLength(0);
    expect(
      server.callsTo(`/api/chapters/${OTHER_EDIT_ID}/activate`),
    ).toHaveLength(0);
  });
});

describe("шторка «Правка главы»: голосовая инструкция", () => {
  it("записывает инструкцию с таймером и волной, отправляет аудио и открывает предпросмотр", async () => {
    const user = userEvent.setup();
    const server = createServer();
    const harness = createRecorderHarness();
    const uploader = new FakeEditUploader();
    renderSheet({
      server,
      recorder: harness.recorder,
      uploader,
    });

    expect(await screen.findByRole("button", { name: "Начать запись" })).toBeEnabled();
    expect(document.querySelector(".waveform")).not.toBeNull();
    await user.click(screen.getByRole("button", { name: "Начать запись" }));
    const timer = await screen.findByRole("timer", {
      name: "Длительность записи",
    });
    expect(timer).toHaveTextContent("00:00");
    expect(timer).toHaveClass("edit__timer");
    // Переключение вкладок не теряет начатую запись.
    await user.click(screen.getByRole("tab", { name: "Текстом" }));
    await user.click(screen.getByRole("tab", { name: "Голосом" }));
    expect(
      screen.getByRole("button", { name: "Остановить и отправить" }),
    ).toHaveClass("button", "button--primary");
    await user.click(
      screen.getByRole("button", { name: "Остановить и отправить" }),
    );

    expect(await screen.findByText("Готовлю правку…")).toBeInTheDocument();
    const request = uploader.last().request;
    expect(request.path).toBe(EDITS_AUDIO_PATH);
    expect(request.contentType).toMatch(/^audio\//u);
    expect(request.durationSec).toBeGreaterThanOrEqual(1);
    expect(request.idempotencyKey ?? "").toMatch(UUID_PATTERN);
    expect(request.paragraphIndex).toBeUndefined();

    const preview = previewResponse();
    server.registerPreview(preview);
    uploader.succeed(preview);
    expect(
      await screen.findByText("Абзац 1 · Сократить первый абзац главы."),
    ).toBeInTheDocument();
    expect(screen.getByRole("dialog", { name: "Правка главы" })).toBeInTheDocument();
  });

  it("правка абзаца голосом передаёт paragraphIndex в запрос загрузчика", async () => {
    const user = userEvent.setup();
    const server = createServer();
    const harness = createRecorderHarness();
    const uploader = new FakeEditUploader();
    renderSheet({
      server,
      path: `/chapters/${EDIT_CHAPTER_ID}/edit?paragraph=0`,
      recorder: harness.recorder,
      uploader,
    });
    expect(
      await screen.findByRole("button", { name: "Начать запись" }),
    ).toBeEnabled();
    expect(
      screen.getByRole("dialog", { name: "Правка абзаца 1" }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Начать запись" }));
    await user.click(
      screen.getByRole("button", { name: "Остановить и отправить" }),
    );
    const request = uploader.last().request;
    expect(request.paragraphIndex).toBe(0);
    expect(request.idempotencyKey ?? "").toMatch(UUID_PATTERN);
  });

  it("ошибка ASR сохраняет запись и позволяет повторить правку с тем же ключом", async () => {
    const user = userEvent.setup();
    const server = createServer();
    const harness = createRecorderHarness();
    const uploader = new FakeEditUploader();
    renderSheet({ server, recorder: harness.recorder, uploader });

    await user.click(await screen.findByRole("button", { name: "Начать запись" }));
    await user.click(
      screen.getByRole("button", { name: "Остановить и отправить" }),
    );
    uploader.fail(
      new ApiError(502, "asr_failed", "Не удалось расшифровать аудио."),
    );
    expect(
      await screen.findByText("Не удалось расшифровать аудио."),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Повторить" }));
    expect(uploader.calls).toHaveLength(2);
    expect(uploader.calls[1]?.request.idempotencyKey).toBe(
      uploader.calls[0]?.request.idempotencyKey,
    );

    const preview = previewResponse();
    server.registerPreview(preview);
    uploader.succeed(preview);
    expect(
      await screen.findByText("Абзац 1 · Сократить первый абзац главы."),
    ).toBeInTheDocument();
    expect(screen.getByRole("dialog", { name: "Правка главы" })).toBeInTheDocument();
  });

  it("«Отменить запись» не отправляет аудио", async () => {
    const user = userEvent.setup();
    const server = createServer();
    const harness = createRecorderHarness();
    const uploader = new FakeEditUploader();
    renderSheet({ server, recorder: harness.recorder, uploader });

    await user.click(await screen.findByRole("button", { name: "Начать запись" }));
    await user.click(screen.getByRole("button", { name: "Отменить запись" }));
    expect(screen.getByText("Запись отменена.")).toBeInTheDocument();
    expect(uploader.calls).toHaveLength(0);
    expect(server.callsTo(EDITS_AUDIO_PATH)).toHaveLength(0);
  });

  it("предупреждает за 30 секунд и останавливает запись на лимите 10 минут", async () => {
    const server = createServer();
    const harness = createRecorderHarness();
    const uploader = new FakeEditUploader();
    renderSheet({ server, recorder: harness.recorder, uploader });
    await screen.findByRole("button", { name: "Начать запись" });

    vi.useFakeTimers();
    fireEvent.click(screen.getByRole("button", { name: "Начать запись" }));
    await act(async () => {
      await Promise.resolve();
    });
    await act(async () => {
      vi.advanceTimersByTime(569_000);
    });
    expect(screen.queryByText(/До лимита 10 минут/u)).toBeNull();
    await act(async () => {
      vi.advanceTimersByTime(1_000);
    });
    expect(
      screen.getByText("До лимита 10 минут осталось 30 секунд."),
    ).toBeInTheDocument();
    expect(screen.getByRole("timer")).toHaveTextContent("09:30");

    await act(async () => {
      vi.advanceTimersByTime(30_000);
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(uploader.calls).toHaveLength(1);
    expect(uploader.last().request.durationSec).toBe(600);
    expect(
      screen.getByText("Достигнут лимит записи — 10 минут. Запись остановлена."),
    ).toBeInTheDocument();
  });

  it("недоступная запись объясняется по-русски и предлагает текст", async () => {
    const server = createServer();
    const harness = createRecorderHarness({
      withoutRecorder: true,
    } satisfies RecorderHarnessOptions);
    renderSheet({
      server,
      recorder: harness.recorder,
      uploader: new FakeEditUploader(),
    });

    expect(
      await screen.findByText(
        "Запись голоса недоступна. Опишите правку текстом — так тоже работает.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Начать запись" })).toBeDisabled();
  });
});

describe("шторка «Правка главы»: шаг предпросмотра", () => {
  it("оформляет блоки «до/после», действия предпросмотра и длинный фрагмент без обрезки", async () => {
    const before = Array.from(
      { length: 300 },
      (_, index) => `Строка ${index + 1}: длинный абзац правки.`,
    ).join("\n\n");
    const server = createServer();
    server.registerPreview(
      previewResponse({
        summary: "Переставить финал в начало.",
        fragment: {
          paragraphIndex: 1,
          before,
          after: "Короткий абзац.",
        },
      }),
    );
    rememberEditChapter(EDIT_ID, EDIT_CHAPTER_ID);
    renderSheet({ server, path: `/edits/${EDIT_ID}` });

    const dialog = await screen.findByRole("dialog", { name: "Правка главы" });
    expect(dialog).toHaveClass("sheet__panel", "theme-menu");
    expect(
      within(dialog).getByRole("heading", { level: 2, name: "Правка главы" }),
    ).toBeInTheDocument();
    expect(
      await within(dialog).findByText(
        "Абзац 2 · Переставить финал в начало.",
      ),
    ).toHaveClass("edit-preview__summary", "theme-paper-ink-2");

    // Лишних заголовков и подписей сверх макета нет.
    expect(screen.queryByText("Что изменится")).toBeNull();
    expect(screen.queryByText(/глава «/u)).toBeNull();
    expect(screen.queryByRole("heading", { name: "ДО" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "ПОСЛЕ" })).toBeNull();
    expect(dialog.querySelector(".edit-preview")).not.toBeNull();

    const beforeLabel = screen.getByText("ДО");
    const afterLabel = screen.getByText("ПОСЛЕ");
    expect(beforeLabel).toHaveClass(
      "edit-preview__fragment-title",
      "theme-paper-ink-2",
    );
    expect(afterLabel).toHaveClass(
      "edit-preview__fragment-title",
      "theme-status-success",
    );
    const beforeCard = beforeLabel.closest(".edit-preview__fragment-part");
    const afterCard = afterLabel.closest(".edit-preview__fragment-part");
    expect(beforeCard).toHaveClass(
      "edit-preview__fragment-part--before",
      "theme-paper-btn",
    );
    expect(afterCard).toHaveClass(
      "edit-preview__fragment-part--after",
      "theme-diff-after",
    );

    const blocks = fragmentBlocks();
    expect(blocks).toHaveLength(2);
    expect(blocks[0]?.textContent).toBe(before);
    expect(blocks[0]?.textContent?.split("\n\n")).toHaveLength(300);
    expect(blocks[1]?.textContent).toBe("Короткий абзац.");
    expect(blocks[0]).toHaveClass("theme-paper-ink");
    expect(blocks[1]).toHaveClass("theme-paper-ink");

    const actions = screen
      .getByRole("button", { name: "Назад" })
      .closest(".edit-preview__actions");
    expect(actions).not.toBeNull();
    const actionButtons = within(actions as HTMLElement).getAllByRole("button");
    expect(actionButtons.map((button) => button.textContent)).toEqual([
      "Назад",
      "Применить",
    ]);
    expect(actionButtons[0]).toHaveClass(
      "button",
      "button--secondary",
      "button--full",
      "theme-paper-btn",
    );
    expect(actionButtons[1]).toHaveClass(
      "button",
      "button--primary",
      "button--full",
      "record-lit",
    );
  });

  it("восстанавливает предпросмотр после перезагрузки /edits/:editId", async () => {
    const server = createServer();
    server.registerPreview(
      previewResponse({ summary: "Переставить финал в начало." }),
    );
    rememberEditChapter(EDIT_ID, EDIT_CHAPTER_ID);
    renderSheet({ server, path: `/edits/${EDIT_ID}` });

    expect(
      await screen.findByText("Абзац 1 · Переставить финал в начало."),
    ).toBeInTheDocument();
    expect(screen.getByRole("dialog", { name: "Правка главы" })).toBeInTheDocument();
    const blocks = fragmentBlocks();
    expect(blocks[0]?.textContent).toBe(
      "Первый абзац главы.\n\nВторой абзац главы.",
    );
    expect(blocks[1]?.textContent).toBe("Первый абзац главы.");
    expect(server.callsTo(`/api/edits/${EDIT_ID}`)).toHaveLength(1);

    cleanup();
    renderSheet({ server, path: `/edits/${EDIT_ID}` });
    expect(
      await screen.findByText("Абзац 1 · Переставить финал в начало."),
    ).toBeInTheDocument();
    expect(server.callsTo(`/api/edits/${EDIT_ID}`)).toHaveLength(2);
  });

  it("показывает «Загружаю предпросмотр…», пока правка не пришла", async () => {
    const server = createServer();
    server.registerPreview(previewResponse());
    rememberEditChapter(EDIT_ID, EDIT_CHAPTER_ID);
    const gate = deferred<void>();
    const original = server.fetch;
    server.fetch = async (input, init) => {
      if (String(input) === `/api/edits/${EDIT_ID}`) {
        await gate.promise;
      }
      return original(input, init);
    };
    renderSheet({ server, path: `/edits/${EDIT_ID}` });

    expect(await screen.findByRole("status")).toHaveTextContent(
      "Загружаю предпросмотр…",
    );
    gate.resolve();
    expect(
      await screen.findByRole("button", { name: "Применить" }),
    ).toBeInTheDocument();
  });

  it("404 показывает «Не найдено.» без кнопок решения и забывает подсказку", async () => {
    const server = createServer();
    rememberEditChapter(EDIT_ID, EDIT_CHAPTER_ID);
    renderSheet({ server, path: `/edits/${EDIT_ID}` });

    const dialog = screen.getByRole("dialog", { name: "Правка главы" });
    expect(await within(dialog).findByText(NO_EDITS_MESSAGE)).toBeInTheDocument();
    expect(within(dialog).queryByRole("button", { name: "Применить" })).toBeNull();
    expect(within(dialog).queryByRole("button", { name: "Назад" })).toBeNull();
    expect(within(dialog).queryByText("Повторить")).toBeNull();
    expect(server.callsTo(`/api/edits/${EDIT_ID}`)).toHaveLength(1);
    expect(readEditChapter(EDIT_ID)).toBeNull();
  });

  it("ошибка загрузки предпросмотра показывает русский текст и повтор", async () => {
    const user = userEvent.setup();
    const server = createServer();
    server.registerPreview(previewResponse());
    rememberEditChapter(EDIT_ID, EDIT_CHAPTER_ID);
    const original = server.fetch;
    let failed = false;
    server.fetch = async (input, init) => {
      if (String(input) === `/api/edits/${EDIT_ID}` && !failed) {
        failed = true;
        return apiError(503, "service_unavailable", "Сервис временно недоступен.");
      }
      return original(input, init);
    };
    renderSheet({ server, path: `/edits/${EDIT_ID}` });

    const dialog = screen.getByRole("dialog", { name: "Правка главы" });
    expect(
      await within(dialog).findByText("Сервис временно недоступен."),
    ).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Повторить" }));
    expect(
      await screen.findByText("Абзац 1 · Сократить первый абзац главы."),
    ).toBeInTheDocument();
  });

  it("«Применить» вызывает apply, обновляет кэши главы и структуры, закрывает шторку с уведомлением", async () => {
    const user = userEvent.setup();
    const server = createServer();
    server.registerPreview(
      previewResponse({ summary: "Сократить первый абзац главы." }),
    );
    rememberEditChapter(EDIT_ID, EDIT_CHAPTER_ID);
    const structure: ChapterStructure = {
      book: { ...server.book },
      activeChapterId: EDIT_CHAPTER_ID,
      chapters: [
        {
          id: EDIT_CHAPTER_ID,
          title: "Начало",
          position: 0,
          wordCount: 6,
        },
      ],
      totalWords: 6,
    };
    const { router, queryClient } = renderSheet({
      server,
      path: `/edits/${EDIT_ID}`,
      structure,
    });
    await screen.findByText("Абзац 1 · Сократить первый абзац главы.");

    await user.click(screen.getByRole("button", { name: "Применить" }));

    await waitFor(() => {
      expect(router.state.location.pathname).toBe(
        `/chapters/${EDIT_CHAPTER_ID}`,
      );
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(await screen.findByText("Правка применена.")).toBeInTheDocument();
    expect(server.callsTo(`/api/edits/${EDIT_ID}/apply`)).toHaveLength(1);

    const cachedChapter = queryClient.getQueryData<{
      chapter: { text: string; wordCount: number };
    }>(queryKeys.chapter(EDIT_CHAPTER_ID));
    expect(cachedChapter?.chapter.text).toBe("Первый абзац главы.");
    const cachedStructure = queryClient.getQueryData<ChapterStructure>(
      queryKeys.structure(EDIT_BOOK_ID),
    );
    expect(cachedStructure?.chapters[0]?.wordCount).toBe(3);
    expect(cachedStructure?.totalWords).toBe(3);
    await waitFor(() => {
      expect(
        document.querySelector<HTMLElement>(".chapter-view__text")?.textContent,
      ).toBe("Первый абзац главы.");
    });
  });

  it("409 edit_stale показывает русское сообщение, даёт построить заново с сохранённой областью и повторить без изменения главы", async () => {
    const user = userEvent.setup();
    const server = createServer();
    renderSheet({
      server,
      path: `/chapters/${EDIT_CHAPTER_ID}/edit?paragraph=1`,
    });
    await openTextTab();
    await user.type(
      screen.getByRole("textbox", { name: "Что изменить в главе" }),
      "Сократи второй абзац.",
    );
    await user.click(screen.getByRole("button", { name: "Составить план" }));
    expect(
      await screen.findByText("Абзац 1 · Сократить первый абзац главы."),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("dialog", { name: "Правка абзаца 2" }),
    ).toBeInTheDocument();
    const originalText = server.chapters[0]?.text;

    server.applyResponse = apiError(
      409,
      "edit_stale",
      "Глава изменилась после предпросмотра. Постройте правку заново.",
    );
    await user.click(screen.getByRole("button", { name: "Применить" }));

    expect(
      await screen.findByText(
        "Глава изменилась после предпросмотра. Постройте правку заново.",
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText("Абзац 1 · Сократить первый абзац главы."),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Применить" })).toBeEnabled();
    expect(
      screen.getByRole("link", { name: "Построить правку заново" }),
    ).toHaveAttribute(
      "href",
      `/chapters/${EDIT_CHAPTER_ID}/edit?paragraph=1`,
    );
    expect(server.chapters[0]?.text).toBe(originalText);

    // Повтор после ошибки отправляет тот же apply и меняет главу только после успеха.
    server.applyResponse = null;
    await user.click(screen.getByRole("button", { name: "Повторить" }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(server.chapters[0]?.text).toBe("Первый абзац главы.");
  });

  it("409 edit_already_decided, edit_not_active_chapter, no_active_chapter, 503 и сеть показывают русские сообщения", async () => {
    const cases: ReadonlyArray<{
      status: number;
      code: string;
      message: string;
      network?: boolean;
    }> = [
      {
        status: 409,
        code: "edit_already_decided",
        message: "Решение по правке уже принято.",
      },
      {
        status: 409,
        code: "edit_not_active_chapter",
        message: "Правка относится к другой главе. Выберите её и повторите.",
      },
      {
        status: 409,
        code: "no_active_chapter",
        message: "Сначала выберите главу.",
      },
      {
        status: 503,
        code: "service_unavailable",
        message: "Сервис временно недоступен.",
      },
      {
        status: 0,
        code: "network_error",
        message: "Нет соединения с сервером. Проверьте сеть.",
        network: true,
      },
    ];
    const user = userEvent.setup();

    for (const item of cases) {
      cleanup();
      sessionStorage.clear();
      const server = createServer();
      server.registerPreview(previewResponse());
      rememberEditChapter(EDIT_ID, EDIT_CHAPTER_ID);
      if (item.network === true) {
        const original = server.fetch;
        server.fetch = async (input, init) => {
          if (String(input).endsWith(`/api/edits/${EDIT_ID}/apply`)) {
            throw new TypeError("network down");
          }
          return original(input, init);
        };
      } else {
        server.applyResponse = apiError(item.status, item.code, item.message);
      }
      renderSheet({ server, path: `/edits/${EDIT_ID}` });
      await screen.findByText("Абзац 1 · Сократить первый абзац главы.");
      const originalText = server.chapters[0]?.text;
      await user.click(screen.getByRole("button", { name: "Применить" }));

      expect(await screen.findByText(item.message), item.code).toBeInTheDocument();
      expect(
        screen.getByRole("link", { name: "Построить правку заново" }),
        item.code,
      ).toHaveAttribute("href", `/chapters/${EDIT_CHAPTER_ID}/edit`);
      expect(server.chapters[0]?.text, item.code).toBe(originalText);
    }
  });

  it("«Назад» вызывает reject, не меняет главу и возвращает к шагу инструкции с сохранённой областью после перезагрузки", async () => {
    const user = userEvent.setup();
    const server = createServer();
    renderSheet({
      server,
      path: `/chapters/${EDIT_CHAPTER_ID}/edit?paragraph=1`,
    });
    await openTextTab();
    await user.type(
      screen.getByRole("textbox", { name: "Что изменить в главе" }),
      "Сократи второй абзац.",
    );
    await user.click(screen.getByRole("button", { name: "Составить план" }));
    expect(
      await screen.findByText("Абзац 1 · Сократить первый абзац главы."),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("dialog", { name: "Правка абзаца 2" }),
    ).toBeInTheDocument();
    const originalText = server.chapters[0]?.text;

    // Перезагрузка `/edits/:editId`: предпросмотр снова из API, область — из подсказки.
    cleanup();
    const { router } = renderSheet({
      server,
      path: `/edits/${EDIT_ID}`,
    });
    expect(
      await screen.findByText("Абзац 1 · Сократить первый абзац главы."),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("dialog", { name: "Правка абзаца 2" }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Назад" }));

    await waitFor(() => {
      expect(router.state.location.pathname).toBe(
        `/chapters/${EDIT_CHAPTER_ID}/edit`,
      );
    });
    expect(router.state.location.search).toBe("?paragraph=1");
    expect(server.callsTo(`/api/edits/${EDIT_ID}/reject`)).toHaveLength(1);
    expect(server.chapters[0]?.text).toBe(originalText);

    // Заголовок «Правка абзаца 2» совпадает у предпросмотра и шага инструкции,
    // поэтому сначала дожидаемся вкладки шага инструкции и исчезновения
    // предпросмотра: иначе проверки могли выполниться на ещё не размонтированной
    // шторке предпросмотра до отрисовки шага инструкции.
    expect(
      await screen.findByRole("tab", { name: "Текстом" }),
    ).toBeInTheDocument();
    await waitFor(() => {
      expect(
        screen.queryByText("Абзац 1 · Сократить первый абзац главы."),
      ).toBeNull();
    });
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    expect(
      screen.getByRole("dialog", { name: "Правка абзаца 2" }),
    ).toBeInTheDocument();
  });

  it("«Назад» без подсказки о главе возвращает в «Оглавление» и не меняет текст", async () => {
    const user = userEvent.setup();
    const server = createServer();
    server.registerPreview(previewResponse());
    const originalText = server.chapters[0]?.text;
    const { router } = renderSheet({ server, path: `/edits/${EDIT_ID}` });
    await screen.findByText("Абзац 1 · Сократить первый абзац главы.");

    await user.click(screen.getByRole("button", { name: "Назад" }));
    await waitFor(() => {
      expect(router.state.location.pathname).toBe("/toc");
    });
    expect(server.callsTo(`/api/edits/${EDIT_ID}/reject`)).toHaveLength(1);
    expect(server.chapters[0]?.text).toBe(originalText);
  });

  it("ошибка отказа показывает русский текст, оставляет предпросмотр и даёт повторить", async () => {
    const user = userEvent.setup();
    const server = createServer();
    server.registerPreview(previewResponse());
    rememberEditChapter(EDIT_ID, EDIT_CHAPTER_ID);
    server.rejectResponse = apiError(
      409,
      "edit_already_decided",
      "Решение по правке уже принято.",
    );
    const { router } = renderSheet({ server, path: `/edits/${EDIT_ID}` });
    await screen.findByText("Абзац 1 · Сократить первый абзац главы.");

    await user.click(screen.getByRole("button", { name: "Назад" }));
    expect(
      await screen.findByText("Решение по правке уже принято."),
    ).toBeInTheDocument();
    expect(
      screen.getByText("Абзац 1 · Сократить первый абзац главы."),
    ).toBeInTheDocument();
    expect(fragmentBlocks()).toHaveLength(2);
    expect(router.state.location.pathname).toBe(`/edits/${EDIT_ID}`);

    server.rejectResponse = null;
    await user.click(screen.getByRole("button", { name: "Повторить" }));
    await waitFor(() => {
      expect(router.state.location.pathname).toBe(
        `/chapters/${EDIT_CHAPTER_ID}/edit`,
      );
    });
    expect(server.callsTo(`/api/edits/${EDIT_ID}/reject`)).toHaveLength(2);
  });
});

describe("шторка «Правка главы»: фокус", () => {
  it("удерживает Tab внутри шторки и не заходит в скрытую панель вкладок", async () => {
    const server = createServer();
    const harness = createRecorderHarness();
    renderSheet({
      server,
      recorder: harness.recorder,
      uploader: new FakeEditUploader(),
    });
    const dialog = await screen.findByRole("dialog", { name: "Правка главы" });
    const start = await within(dialog).findByRole("button", {
      name: "Начать запись",
    });
    const close = within(dialog).getByRole("button", { name: "Закрыть" });
    start.focus();
    fireEvent.keyDown(start, { key: "Tab" });
    expect(close).toHaveFocus();
    fireEvent.keyDown(close, { key: "Tab", shiftKey: true });
    expect(start).toHaveFocus();
  });

  it("закрывает шторку кнопкой «Закрыть», Escape и фоном", async () => {
    const server = createServer();
    renderSheet({ server });
    let dialog = await screen.findByRole("dialog", { name: "Правка главы" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Закрыть" }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    cleanup();

    renderSheet({ server });
    dialog = await screen.findByRole("dialog", { name: "Правка главы" });
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    cleanup();

    renderSheet({ server });
    dialog = await screen.findByRole("dialog", { name: "Правка главы" });
    const backdrop = dialog.parentElement?.querySelector(".sheet__backdrop");
    expect(backdrop).not.toBeNull();
    fireEvent.click(backdrop as Element);
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
  });
});

describe("шторка «Правка главы»: безопасность разметки", () => {
  it("не использует innerHTML и dangerouslySetInnerHTML", async () => {
    const sheetSource = readFileSync(
      join(import.meta.dirname, "../components/EditSheet.tsx"),
      "utf8",
    );
    const chapterSource = readFileSync(
      join(import.meta.dirname, "./ChapterScreen.tsx"),
      "utf8",
    );
    expect(sheetSource).not.toMatch(/dangerouslySetInnerHTML|innerHTML/u);
    expect(chapterSource).not.toMatch(/dangerouslySetInnerHTML|innerHTML/u);

    const server = createServer();
    server.registerPreview(previewResponse());
    rememberEditChapter(EDIT_ID, EDIT_CHAPTER_ID);
    renderSheet({ server, path: `/edits/${EDIT_ID}` });
    await screen.findByText("Абзац 1 · Сократить первый абзац главы.");
    expect(document.querySelector("[innerHTML]")).toBeNull();
    expect(document.querySelector(".edit-preview__fragment-text")?.textContent).toBe(
      "Первый абзац главы.\n\nВторой абзац главы.",
    );
  });
});

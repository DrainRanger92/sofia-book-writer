import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ReactNode } from "react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiClientProvider } from "../api/context";
import { TelegramProvider } from "../telegram/context";
import { DeskOverlayStack, useDeskOverlays } from "./DeskOverlayStack";
import {
  RECORD_CHUNK_FAILED_TITLE,
  RECORD_DONE_LABEL,
  RECORD_EMPTY_LIVE_HINT,
  RECORD_FINISH_FAILED_TITLE,
  RECORD_PAUSE_LABEL,
  RECORD_RESTORE_LOADING,
  RECORD_RESUME_LABEL,
  RECORD_SHEET_TITLE,
  RECORD_START_LABEL,
  RECORD_TEXT_PLACEHOLDER,
  RECORD_TEXT_REQUIRED_MESSAGE,
  RECORD_TEXT_SEND_FAILED_TITLE,
  RECORD_TEXT_TAB,
  RECORD_VOICE_TAB,
  RecordSheet,
} from "./RecordSheet";
import {
  RECORDING_ID,
  RECORDING_OWNER_SCOPE,
  UUID_PATTERN,
  asrChunkError,
  createRecordSheetTestDeps,
  deferred,
  failLastUpload,
  lastUploadMeta,
  makeChunkResponse,
  makePart,
  makeRecording,
  networkChunkError,
  renderRecordSheet,
  succeedLastUpload,
} from "../test/record-fakes";
import {
  RECORDING_SESSION_STORAGE_KEY,
  clearStoredRecordingSession,
  readStoredRecordingSession,
  writeStoredRecordingSession,
} from "./record-session";
import {
  apiError,
  fakeTelegramWithBack,
  TEST_INIT_DATA,
} from "../test/fakes";
import { FakeMediaRecorder } from "../test/dictation-fakes";

async function settle(times = 12): Promise<void> {
  for (let index = 0; index < times; index += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

async function advance(ms: number): Promise<void> {
  await act(async () => {
    vi.advanceTimersByTime(ms);
  });
  await settle();
}

async function flushZeroTimers(): Promise<void> {
  await act(async () => {
    vi.advanceTimersByTime(0);
  });
  await settle();
}

function setVisibility(value: "visible" | "hidden"): void {
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => value,
  });
}

function liveBox(): HTMLElement {
  const box = document.querySelector<HTMLElement>(".rec-live");
  if (box === null) {
    throw new Error("Нет живого окна записи");
  }
  return box;
}

function setScrollHeight(element: HTMLElement, value: number): void {
  Object.defineProperty(element, "scrollHeight", {
    configurable: true,
    get: () => value,
  });
}

beforeEach(() => {
  window.sessionStorage.clear();
  window.history.replaceState(null, "", "/desk");
  FakeMediaRecorder.reset();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  window.sessionStorage.clear();
  window.history.replaceState(null, "", "/desk");
  delete (document as unknown as { visibilityState?: unknown }).visibilityState;
});

describe("шторка записи: верх, «Голос» до старта и отсутствие демо", () => {
  it("в стеке оверлеев показывает круглую «✕» и заголовок «Новая запись»", async () => {
    const deps = await createRecordSheetTestDeps();
    const telegram = fakeTelegramWithBack(TEST_INIT_DATA);
    function OpenButton(): ReactNode {
      const overlays = useDeskOverlays();
      return (
        <button
          type="button"
          onClick={() => {
            overlays.open("record", {
              title: RECORD_SHEET_TITLE,
              closeKind: "close",
            });
          }}
        >
          Открыть запись
        </button>
      );
    }
    const sheet = (
      <RecordSheet
        recordings={deps.api}
        recorder={deps.recorder}
        outbox={deps.outbox}
        ownerScope={deps.ownerScope}
        onFinished={deps.onFinished}
      />
    );
    render(
      <TelegramProvider context={telegram}>
        <ApiClientProvider client={deps.client}>
          <DeskOverlayStack renderOverlay={() => sheet}>
            <OpenButton />
          </DeskOverlayStack>
        </ApiClientProvider>
      </TelegramProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Открыть запись" }));
    const dialog = await screen.findByRole("dialog", {
      name: RECORD_SHEET_TITLE,
    });
    expect(dialog).toHaveAttribute("aria-modal", "true");
    const close = within(dialog).getByRole("button", { name: "Закрыть" });
    expect(close).toHaveClass("desk-overlay__close");
    expect(within(dialog).getByText(RECORD_SHEET_TITLE)).toBeInTheDocument();
    expect(within(dialog).getByRole("tab", { name: RECORD_VOICE_TAB })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(within(dialog).getByRole("tab", { name: RECORD_TEXT_TAB })).toBeInTheDocument();
    expect(within(dialog).queryByText("демо: 7-я минута")).toBeNull();
    expect(within(dialog).queryByText("демо: 25 минут")).toBeNull();

    fireEvent.click(close);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("до старта показывает 00:00, волну из 14 полос, подсказку и «Начать запись» без демо-ссылок", async () => {
    const deps = await createRecordSheetTestDeps();
    renderRecordSheet(deps);

    expect(screen.getByRole("tab", { name: RECORD_VOICE_TAB })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(screen.getByRole("tab", { name: RECORD_TEXT_TAB })).toBeInTheDocument();
    expect(screen.getByRole("timer")).toHaveTextContent("00:00");
    expect(document.querySelectorAll(".desk-wave__bar")).toHaveLength(14);
    expect(screen.getByText(RECORD_EMPTY_LIVE_HINT)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: RECORD_START_LABEL })).toBeInTheDocument();
    expect(screen.queryByText("демо: 7-я минута")).toBeNull();
    expect(screen.queryByText("демо: 25 минут")).toBeNull();
    expect(screen.queryByText(/До 10 минут/u)).toBeNull();
    expect(screen.queryByText(/10 минут/u)).toBeNull();
    expect(deps.server.calls).toHaveLength(0);
    expect(deps.uploader.calls).toHaveLength(0);
    expect(deps.media.constraints).toHaveLength(0);

    fireEvent.click(screen.getByRole("tab", { name: RECORD_TEXT_TAB }));
    expect(screen.getByPlaceholderText(RECORD_TEXT_PLACEHOLDER)).toBeInTheDocument();
  });

  it("не содержит innerHTML, dangerouslySetInnerHTML и служебных демо-ссылок в исходниках", () => {
    for (const file of [
      join(import.meta.dirname, "RecordSheet.tsx"),
      join(import.meta.dirname, "record-uploads.ts"),
      join(import.meta.dirname, "record-session.ts"),
      join(import.meta.dirname, "../media/segments.ts"),
      join(import.meta.dirname, "../api/recordings.ts"),
    ]) {
      const source = readFileSync(file, "utf8");
      expect(source, file).not.toMatch(
        /innerHTML|dangerouslySetInnerHTML|outerHTML|демо: 7-я минута|демо: 25 минут/u,
      );
    }
  });
});

describe("шторка записи: запись, таймер, живой текст и пауза", () => {
  it("начинает запись с кнопки, идёт таймер/волна, текст прокручивается вниз, пауза сохраняет время и текст", async () => {
    const deps = await createRecordSheetTestDeps();
    const view = renderRecordSheet(deps);
    vi.useFakeTimers();

    fireEvent.click(screen.getByRole("button", { name: RECORD_START_LABEL }));
    await settle();

    const createCalls = deps.server.callsMatching("POST", /^\/api\/dictation\/recordings$/);
    expect(createCalls).toHaveLength(1);
    expect(createCalls[0]?.headers.get("Idempotency-Key")).toMatch(UUID_PATTERN);
    expect(createCalls[0]?.headers.get("X-Telegram-Init-Data")).toBe(TEST_INIT_DATA);
    expect(readStoredRecordingSession(RECORDING_OWNER_SCOPE)).toBe(RECORDING_ID);
    const storedRaw = window.sessionStorage.getItem(RECORDING_SESSION_STORAGE_KEY) ?? "";
    expect(storedRaw).not.toContain(TEST_INIT_DATA);
    expect(storedRaw).not.toContain("Первая фраза");

    expect(deps.media.constraints).toEqual([{ audio: { channelCount: 1 } }]);
    expect(deps.media.instances()).toHaveLength(1);
    expect(deps.media.instances()[0]?.state).toBe("recording");
    expect(document.querySelector(".desk-wave")).toHaveClass("desk-wave--recording");
    expect(screen.getByRole("button", { name: RECORD_PAUSE_LABEL })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: RECORD_DONE_LABEL })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: RECORD_START_LABEL })).toBeNull();
    expect(screen.queryByText(RECORD_EMPTY_LIVE_HINT)).toBeNull();

    await advance(3_000);
    expect(screen.getByRole("timer")).toHaveTextContent("00:03");

    const box = liveBox();
    setScrollHeight(box, 420);
    box.scrollTop = 0;
    fireEvent.click(screen.getByRole("button", { name: RECORD_PAUSE_LABEL }));
    await settle();

    expect(deps.uploader.calls).toHaveLength(1);
    const first = lastUploadMeta(deps.uploader);
    expect(first.path).toBe(`/api/dictation/recordings/${RECORDING_ID}/chunks`);
    expect(first.partIndex).toBe(1);
    expect(first.chunkIndex).toBe(0);
    expect(first.durationSec).toBe(3);
    expect(first.contentType).toBe("audio/webm;codecs=opus");
    expect(first.audioSize).toBeGreaterThan(0);
    expect(first.idempotencyKey).toMatch(UUID_PATTERN);
    expect(deps.media.instances()[0]?.state).toBe("inactive");
    expect(document.querySelector(".desk-wave")).toHaveClass("desk-wave--paused");
    expect(screen.getByRole("timer")).toHaveTextContent("00:03");
    expect(screen.getByRole("button", { name: RECORD_RESUME_LABEL })).toBeInTheDocument();
    expect(screen.queryByText(/Не удалось/u)).toBeNull();

    setScrollHeight(box, 777);
    succeedLastUpload(deps, { rawText: "Первая фраза." });
    await settle();
    expect(screen.getByText("Первая фраза.")).toHaveClass("rec-live-text");
    expect(box.scrollTop).toBe(777);
    expect(screen.getByRole("timer")).toHaveTextContent("00:03");
    const storedAfterText = window.sessionStorage.getItem(RECORDING_SESSION_STORAGE_KEY) ?? "";
    expect(storedAfterText).not.toContain("Первая фраза");
    const queuedAfterSend = await deps.outboxStorage!.list(RECORDING_OWNER_SCOPE);
    expect(JSON.stringify(queuedAfterSend)).not.toContain(TEST_INIT_DATA);

    fireEvent.click(screen.getByRole("button", { name: RECORD_RESUME_LABEL }));
    await settle();
    expect(deps.media.instances()).toHaveLength(2);
    expect(deps.media.instances()[1]?.stream).toBe(deps.media.instances()[0]?.stream);
    expect(deps.media.constraints).toHaveLength(1);
    expect(document.querySelector(".desk-wave")).toHaveClass("desk-wave--recording");

    await advance(2_000);
    expect(screen.getByRole("timer")).toHaveTextContent("00:05");
    setScrollHeight(box, 900);
    fireEvent.click(screen.getByRole("button", { name: RECORD_PAUSE_LABEL }));
    await settle();
    expect(deps.uploader.calls).toHaveLength(2);
    const second = lastUploadMeta(deps.uploader);
    expect(second.partIndex).toBe(1);
    expect(second.chunkIndex).toBe(1);
    expect(second.durationSec).toBe(2);
    expect(second.idempotencyKey).toMatch(UUID_PATTERN);
    expect(second.idempotencyKey).not.toBe(first.idempotencyKey);

    succeedLastUpload(deps, { rawText: "Первая фраза. Вторая." });
    await settle();
    expect(screen.getByText("Первая фраза. Вторая.")).toBeInTheDocument();
    expect(box.scrollTop).toBe(900);
    expect(screen.getByRole("timer")).toHaveTextContent("00:05");

    view.unmount();
    vi.useRealTimers();
  });

  it("режет запись на самостоятельные сегменты: короткий первый чанк (3–5 с) и последующие длинные (15–25 с) на том же потоке с порядковыми заголовками и ключами", async () => {
    const deps = await createRecordSheetTestDeps();
    const view = renderRecordSheet(deps);
    vi.useFakeTimers();

    fireEvent.click(screen.getByRole("button", { name: RECORD_START_LABEL }));
    await settle();
    await advance(4_000);

    let instances = deps.media.instances();
    expect(instances).toHaveLength(2);
    expect(instances[0]?.state).toBe("inactive");
    expect(instances[1]?.state).toBe("recording");
    expect(instances[1]?.stream).toBe(instances[0]?.stream);
    expect(deps.media.constraints).toHaveLength(1);
    expect(screen.getByRole("timer")).toHaveTextContent("00:04");
    expect(document.querySelector(".desk-wave")).toHaveClass("desk-wave--recording");
    expect(screen.getByRole("button", { name: RECORD_PAUSE_LABEL })).toBeInTheDocument();

    expect(deps.uploader.calls).toHaveLength(1);
    const first = lastUploadMeta(deps.uploader);
    expect(first.partIndex).toBe(1);
    expect(first.chunkIndex).toBe(0);
    expect(first.durationSec).toBe(4);
    expect(first.idempotencyKey).toMatch(UUID_PATTERN);
    succeedLastUpload(deps, { rawText: "Сегмент один.", durationSec: 4 });
    await settle();
    expect(screen.getByText("Сегмент один.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: RECORD_PAUSE_LABEL })).toBeInTheDocument();

    await advance(20_000);
    instances = deps.media.instances();
    expect(instances).toHaveLength(3);
    expect(instances[2]?.stream).toBe(instances[0]?.stream);
    expect(deps.media.constraints).toHaveLength(1);
    expect(screen.getByRole("timer")).toHaveTextContent("00:24");
    expect(deps.uploader.calls).toHaveLength(2);
    const second = lastUploadMeta(deps.uploader);
    expect(second.partIndex).toBe(1);
    expect(second.chunkIndex).toBe(1);
    expect(second.durationSec).toBe(20);
    expect(second.idempotencyKey).toMatch(UUID_PATTERN);
    expect(second.idempotencyKey).not.toBe(first.idempotencyKey);

    succeedLastUpload(deps, {
      rawText: "Сегмент один. Сегмент два.",
      durationSec: 20,
    });
    await settle();
    expect(screen.getByText("Сегмент один. Сегмент два.")).toBeInTheDocument();

    view.unmount();
    vi.useRealTimers();
  });

  it("на записи 10–20 с промежуточный текст чанка появляется в rec-live до «Готово», а «Готово» досылает остаток без дублей", async () => {
    const deps = await createRecordSheetTestDeps();
    const view = renderRecordSheet(deps);
    vi.useFakeTimers();

    fireEvent.click(screen.getByRole("button", { name: RECORD_START_LABEL }));
    await settle();
    await advance(4_000);
    expect(deps.uploader.calls).toHaveLength(1);
    expect(screen.queryByText("Первая фраза.")).toBeNull();

    succeedLastUpload(deps, { rawText: "Первая фраза.", durationSec: 4 });
    await settle();
    expect(screen.getByText("Первая фраза.")).toHaveClass("rec-live-text");
    expect(screen.getByRole("button", { name: RECORD_DONE_LABEL })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: RECORD_PAUSE_LABEL })).toBeInTheDocument();

    await advance(11_000);
    expect(screen.getByRole("timer")).toHaveTextContent("00:15");
    expect(screen.getByText("Первая фраза.")).toHaveClass("rec-live-text");
    expect(deps.uploader.calls).toHaveLength(1);

    fireEvent.click(screen.getByRole("button", { name: RECORD_DONE_LABEL }));
    await settle();
    expect(deps.uploader.calls).toHaveLength(2);
    const residual = lastUploadMeta(deps.uploader);
    expect(residual.partIndex).toBe(1);
    expect(residual.chunkIndex).toBe(1);
    expect(residual.durationSec).toBe(11);
    expect(residual.idempotencyKey).toMatch(UUID_PATTERN);

    succeedLastUpload(deps, {
      rawText: "Первая фраза. Хвост.",
      durationSec: 11,
    });
    await settle();
    await flushZeroTimers();

    const finishParts = deps.server.callsMatching(
      "POST",
      new RegExp(
        `^/api/dictation/recordings/${RECORDING_ID}/parts/1/finish$`,
        "u",
      ),
    );
    expect(finishParts).toHaveLength(1);
    expect(finishParts[0]?.body).toBe(JSON.stringify({ durationSec: 15 }));
    expect(
      deps.server.callsMatching(
        "POST",
        new RegExp(`^/api/dictation/recordings/${RECORDING_ID}/finish$`, "u"),
      ),
    ).toHaveLength(1);
    expect(deps.onFinished).toHaveBeenCalledTimes(1);

    view.unmount();
    vi.useRealTimers();
  });

  it("ошибка сети сохраняет сегмент в офлайн-очереди и повторяет его с тем же Idempotency-Key", async () => {
    const deps = await createRecordSheetTestDeps();
    const view = renderRecordSheet(deps);
    vi.useFakeTimers();

    fireEvent.click(screen.getByRole("button", { name: RECORD_START_LABEL }));
    await settle();
    await advance(3_000);
    fireEvent.click(screen.getByRole("button", { name: RECORD_PAUSE_LABEL }));
    await settle();
    expect(deps.uploader.calls).toHaveLength(1);
    const firstMeta = lastUploadMeta(deps.uploader);
    failLastUpload(deps, networkChunkError());
    await settle();

    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent(RECORD_CHUNK_FAILED_TITLE);
    expect(alert).toHaveTextContent("Нет соединения с сервером. Проверьте сеть.");
    expect(screen.getByRole("button", { name: "Повторить" })).toBeInTheDocument();
    expect(screen.getByRole("timer")).toHaveTextContent("00:03");

    const queued = await deps.outboxStorage!.list(RECORDING_OWNER_SCOPE);
    expect(queued).toHaveLength(1);
    expect(queued[0]?.kind).toBe("audioChunk");
    expect(queued[0]?.idempotencyKey).toBe(firstMeta.idempotencyKey);
    expect(queued[0]?.blob?.size).toBeGreaterThan(0);
    expect(queued[0]?.payload).toMatchObject({
      recordingId: RECORDING_ID,
      partIndex: 1,
      chunkIndex: 0,
      durationSec: 3,
    });
    expect(queued[0]?.attempts).toBe(1);

    fireEvent.click(screen.getByRole("button", { name: "Повторить" }));
    await settle();
    expect(deps.uploader.calls).toHaveLength(2);
    const retryMeta = lastUploadMeta(deps.uploader);
    expect(retryMeta.idempotencyKey).toBe(firstMeta.idempotencyKey);
    expect(retryMeta.partIndex).toBe(1);
    expect(retryMeta.chunkIndex).toBe(0);
    expect(retryMeta.durationSec).toBe(3);

    succeedLastUpload(deps, { rawText: "Восстановлено." });
    await settle();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText("Восстановлено.")).toBeInTheDocument();
    expect(await deps.outboxStorage!.list(RECORDING_OWNER_SCOPE)).toHaveLength(0);
    expect(screen.getByRole("timer")).toHaveTextContent("00:03");

    view.unmount();
    vi.useRealTimers();
  });

  it("ошибка ASR сохраняет чанк и уже распознанный текст, а повтор идёт через retry без новой загрузки", async () => {
    const deps = await createRecordSheetTestDeps();
    const view = renderRecordSheet(deps);
    vi.useFakeTimers();

    fireEvent.click(screen.getByRole("button", { name: RECORD_START_LABEL }));
    await settle();
    await advance(2_000);
    fireEvent.click(screen.getByRole("button", { name: RECORD_PAUSE_LABEL }));
    await settle();
    succeedLastUpload(deps, { rawText: "Уже было." });
    await settle();
    expect(screen.getByText("Уже было.")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: RECORD_RESUME_LABEL }));
    await settle();
    await advance(3_000);
    fireEvent.click(screen.getByRole("button", { name: RECORD_PAUSE_LABEL }));
    await settle();
    expect(deps.uploader.calls).toHaveLength(2);
    failLastUpload(deps, asrChunkError());
    await settle();

    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent(RECORD_CHUNK_FAILED_TITLE);
    expect(alert).toHaveTextContent("Не удалось расшифровать аудио.");
    expect(screen.getByText("Уже было.")).toBeInTheDocument();
    const queued = await deps.outboxStorage!.list(RECORDING_OWNER_SCOPE);
    expect(queued).toHaveLength(1);
    expect(queued[0]?.payload["serverChunk"]).toBe(true);
    expect(queued[0]?.blob?.size).toBeGreaterThan(0);

    deps.server.retryResponse = makeChunkResponse({
      partIndex: 1,
      chunkIndex: 1,
      durationSec: 3,
      rawText: "Уже было. Добавлено.",
    });

    fireEvent.click(screen.getByRole("button", { name: "Повторить" }));
    await settle();

    expect(deps.uploader.calls).toHaveLength(2);
    const retries = deps.server.callsMatching(
      "POST",
      new RegExp(
        `^/api/dictation/recordings/${RECORDING_ID}/parts/1/chunks/1/retry$`,
        "u",
      ),
    );
    expect(retries).toHaveLength(1);
    expect(retries[0]?.headers.get("Idempotency-Key")).toMatch(UUID_PATTERN);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText("Уже было. Добавлено.")).toBeInTheDocument();
    expect(await deps.outboxStorage!.list(RECORDING_OWNER_SCOPE)).toHaveLength(0);

    view.unmount();
    vi.useRealTimers();
  });

  it("«Готово» досылает текущий сегмент, вызывает parts/:N/finish и finish и не останавливает общий поток микрофона", async () => {
    const deps = await createRecordSheetTestDeps();
    const view = renderRecordSheet(deps);
    vi.useFakeTimers();

    fireEvent.click(screen.getByRole("button", { name: RECORD_START_LABEL }));
    await settle();
    await advance(3_000);
    fireEvent.click(screen.getByRole("button", { name: RECORD_DONE_LABEL }));
    await settle();

    expect(deps.uploader.calls).toHaveLength(1);
    const meta = lastUploadMeta(deps.uploader);
    expect(meta.chunkIndex).toBe(0);
    expect(meta.durationSec).toBe(3);
    expect(deps.server.callsMatching("POST", /\/parts\/1\/finish$/u)).toHaveLength(0);

    succeedLastUpload(deps, { rawText: "Итог записи." });
    await settle();
    await flushZeroTimers();

    const finishParts = deps.server.callsMatching(
      "POST",
      new RegExp(
        `^/api/dictation/recordings/${RECORDING_ID}/parts/1/finish$`,
        "u",
      ),
    );
    const finishSessions = deps.server.callsMatching(
      "POST",
      new RegExp(`^/api/dictation/recordings/${RECORDING_ID}/finish$`, "u"),
    );
    expect(finishParts).toHaveLength(1);
    expect(finishParts[0]?.headers.get("Idempotency-Key")).toMatch(UUID_PATTERN);
    expect(finishParts[0]?.body).toBe(JSON.stringify({ durationSec: 3 }));
    expect(finishSessions).toHaveLength(1);
    expect(finishSessions[0]?.headers.get("Idempotency-Key")).toMatch(UUID_PATTERN);
    expect(
      deps.server.calls.indexOf(finishParts[0]!) <
        deps.server.calls.indexOf(finishSessions[0]!),
    ).toBe(true);

    expect(deps.onFinished).toHaveBeenCalledTimes(1);
    expect(readStoredRecordingSession(RECORDING_OWNER_SCOPE)).toBeNull();
    // Завершение отдельной записи не освобождает общий поток сеанса: его
    // остановит уход из TMA (release сеанса/`pagehide`).
    expect(deps.media.streams[0]?.tracks[0]?.stopped).toBe(false);
    deps.media.microphone.release();
    expect(deps.media.streams[0]?.tracks[0]?.stopped).toBe(true);
    expect(screen.getByRole("button", { name: RECORD_START_LABEL })).toBeInTheDocument();
    expect(screen.getByRole("timer")).toHaveTextContent("00:00");

    view.unmount();
    vi.useRealTimers();
  });

  it("ошибка finish сохраняет текст и сессию и даёт повторить завершение", async () => {
    const deps = await createRecordSheetTestDeps();
    const view = renderRecordSheet(deps);
    vi.useFakeTimers();

    fireEvent.click(screen.getByRole("button", { name: RECORD_START_LABEL }));
    await settle();
    await advance(2_000);
    deps.server.finishError = apiError(
      503,
      "tma_unavailable",
      "Сервис временно недоступен.",
    );
    fireEvent.click(screen.getByRole("button", { name: RECORD_DONE_LABEL }));
    await settle();
    succeedLastUpload(deps, { rawText: "Текст перед сбоем." });
    await settle();

    expect(screen.getByText(RECORD_FINISH_FAILED_TITLE)).toBeInTheDocument();
    expect(screen.getByText("Сервис временно недоступен.")).toBeInTheDocument();
    expect(screen.getByText("Текст перед сбоем.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: RECORD_DONE_LABEL })).toBeInTheDocument();
    expect(readStoredRecordingSession(RECORDING_OWNER_SCOPE)).toBe(RECORDING_ID);
    expect(deps.onFinished).not.toHaveBeenCalled();

    deps.server.finishError = null;
    fireEvent.click(screen.getByRole("button", { name: "Повторить" }));
    await settle();
    expect(deps.onFinished).toHaveBeenCalledTimes(1);
    expect(readStoredRecordingSession(RECORDING_OWNER_SCOPE)).toBeNull();
    expect(screen.queryByText("Текст перед сбоем.")).toBeNull();
    await flushZeroTimers();

    view.unmount();
    vi.useRealTimers();
  });
});

describe("шторка записи: восстановление сессии и возврат в TMA", () => {
  it("восстанавливает сессию через GET с текстом и таймером, позволяет продолжить и обновляется при возврате", async () => {
    const deps = await createRecordSheetTestDeps();
    deps.server.recording = makeRecording({
      id: RECORDING_ID,
      status: "recording",
      partIndex: 1,
      parts: [
        makePart({
          partIndex: 1,
          rawText: "Уже распознано.",
          durationSec: 12,
          chunks: [
            {
              id: "d4d4d4d4-d4d4-4d4d-8d4d-d4d4d4d4d4d4",
              partIndex: 1,
              chunkIndex: 0,
              durationSec: 12,
              status: "recognized",
              transcript: "Уже распознано.",
              errorCode: null,
            },
          ],
        }),
      ],
      chunks: [
        {
          id: "d4d4d4d4-d4d4-4d4d-8d4d-d4d4d4d4d4d4",
          partIndex: 1,
          chunkIndex: 0,
          durationSec: 12,
          status: "recognized",
          transcript: "Уже распознано.",
          errorCode: null,
        },
      ],
    });
    writeStoredRecordingSession(RECORDING_OWNER_SCOPE, RECORDING_ID);
    deps.server.getGate = deferred<void>();
    const view = renderRecordSheet(deps);

    expect(screen.getByRole("status")).toHaveTextContent(RECORD_RESTORE_LOADING);
    await act(async () => {
      deps.server.getGate?.resolve();
    });
    await settle();

    const getCalls = deps.server.callsMatching(
      "GET",
      new RegExp(`^/api/dictation/recordings/${RECORDING_ID}$`, "u"),
    );
    expect(getCalls).toHaveLength(1);
    expect(screen.getByText("Уже распознано.")).toHaveClass("rec-live-text");
    expect(screen.getByRole("timer")).toHaveTextContent("00:12");
    expect(document.querySelector(".desk-wave")).toHaveClass("desk-wave--paused");
    expect(screen.getByRole("button", { name: RECORD_RESUME_LABEL })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: RECORD_DONE_LABEL })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: RECORD_START_LABEL })).toBeNull();
    expect(readStoredRecordingSession(RECORDING_OWNER_SCOPE)).toBe(RECORDING_ID);

    vi.useFakeTimers();
    fireEvent.click(screen.getByRole("button", { name: RECORD_RESUME_LABEL }));
    await settle();
    expect(deps.media.constraints).toEqual([{ audio: { channelCount: 1 } }]);
    expect(deps.media.instances()).toHaveLength(1);
    expect(deps.media.instances()[0]?.state).toBe("recording");
    await advance(3_000);
    expect(screen.getByRole("timer")).toHaveTextContent("00:15");
    fireEvent.click(screen.getByRole("button", { name: RECORD_PAUSE_LABEL }));
    await settle();
    expect(deps.uploader.calls).toHaveLength(1);
    const meta = lastUploadMeta(deps.uploader);
    expect(meta.partIndex).toBe(1);
    expect(meta.chunkIndex).toBe(1);
    expect(meta.durationSec).toBe(3);
    succeedLastUpload(deps, { rawText: "Уже распознано. Продолжение." });
    await settle();
    expect(screen.getByText("Уже распознано. Продолжение.")).toBeInTheDocument();
    expect(screen.getByRole("timer")).toHaveTextContent("00:15");

    // Возврат в TMA: GET обновляет распознанный текст активной сессии.
    deps.server.recording = {
      ...deps.server.recording,
      parts: [
        makePart({
          partIndex: 1,
          rawText: "Уже распознано. Продолжение. С сервера.",
          durationSec: 15,
        }),
      ],
    };
    setVisibility("visible");
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await settle();
    expect(
      deps.server.callsMatching(
        "GET",
        new RegExp(`^/api/dictation/recordings/${RECORDING_ID}$`, "u"),
      ),
    ).toHaveLength(2);
    expect(screen.getByText("Уже распознано. Продолжение. С сервера.")).toBeInTheDocument();

    view.unmount();
    vi.useRealTimers();
  });

  it("показывает ошибку восстановления и повторяет GET, а 404 сбрасывает подсказку", async () => {
    const deps = await createRecordSheetTestDeps();
    writeStoredRecordingSession(RECORDING_OWNER_SCOPE, RECORDING_ID);
    deps.server.getError = apiError(
      503,
      "tma_unavailable",
      "Сервис временно недоступен.",
    );
    const view = renderRecordSheet(deps);
    await settle();

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Не удалось восстановить запись");
    expect(alert).toHaveTextContent("Сервис временно недоступен.");
    expect(readStoredRecordingSession(RECORDING_OWNER_SCOPE)).toBe(RECORDING_ID);

    deps.server.getError = null;
    deps.server.recording = makeRecording({
      id: RECORDING_ID,
      status: "recording",
      partIndex: 1,
      parts: [
        makePart({
          partIndex: 1,
          rawText: "Восстановлено после повтора.",
          durationSec: 7,
        }),
      ],
    });
    fireEvent.click(screen.getByRole("button", { name: "Повторить" }));
    await settle();
    expect(screen.getByText("Восстановлено после повтора.")).toBeInTheDocument();
    expect(screen.getByRole("timer")).toHaveTextContent("00:07");
    expect(deps.server.callsMatching(
      "GET",
      new RegExp(`^/api/dictation/recordings/${RECORDING_ID}$`, "u"),
    )).toHaveLength(2);

    view.unmount();

    clearStoredRecordingSession();
    writeStoredRecordingSession(RECORDING_OWNER_SCOPE, RECORDING_ID);
    deps.server.getError = apiError(
      404,
      "not_found",
      "Не найдено.",
    );
    renderRecordSheet(deps);
    await settle();
    expect(screen.getByRole("button", { name: RECORD_START_LABEL })).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(readStoredRecordingSession(RECORDING_OWNER_SCOPE)).toBeNull();
  });

  it("visibilitychange/pagehide досылают текущий сегмент и сохраняют распознанный текст", async () => {
    const deps = await createRecordSheetTestDeps();
    const view = renderRecordSheet(deps);
    vi.useFakeTimers();

    fireEvent.click(screen.getByRole("button", { name: RECORD_START_LABEL }));
    await settle();
    await advance(3_000);
    expect(deps.media.instances()[0]?.state).toBe("recording");

    setVisibility("hidden");
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await settle();

    expect(deps.media.instances()[0]?.state).toBe("inactive");
    expect(screen.getByRole("button", { name: RECORD_RESUME_LABEL })).toBeInTheDocument();
    expect(document.querySelector(".desk-wave")).toHaveClass("desk-wave--paused");
    expect(deps.uploader.calls).toHaveLength(1);
    const first = lastUploadMeta(deps.uploader);
    expect(first.partIndex).toBe(1);
    expect(first.chunkIndex).toBe(0);
    expect(first.durationSec).toBe(3);
    succeedLastUpload(deps, { rawText: "Свернулись." });
    await settle();
    expect(screen.getByText("Свернулись.")).toBeInTheDocument();
    expect(screen.getByRole("timer")).toHaveTextContent("00:03");

    setVisibility("visible");
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await settle();
    expect(
      deps.server.callsMatching(
        "GET",
        new RegExp(`^/api/dictation/recordings/${RECORDING_ID}$`, "u"),
      ),
    ).toHaveLength(1);
    expect(screen.getByText("Свернулись.")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: RECORD_RESUME_LABEL }));
    await settle();
    await advance(2_000);
    await act(async () => {
      window.dispatchEvent(new Event("pagehide"));
    });
    await settle();

    expect(deps.uploader.calls).toHaveLength(2);
    const second = lastUploadMeta(deps.uploader);
    expect(second.partIndex).toBe(1);
    expect(second.chunkIndex).toBe(1);
    expect(second.durationSec).toBe(2);
    succeedLastUpload(deps, { rawText: "Свернулись. И ещё." });
    await settle();
    expect(screen.getByText("Свернулись. И ещё.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: RECORD_RESUME_LABEL })).toBeInTheDocument();

    view.unmount();
    vi.useRealTimers();
  });
});

describe("шторка записи: вкладка «Текст»", () => {
  it("пустой текст не отправляется, а заметка уходит с Idempotency-Key без LLM/ASR; во время отправки кнопки заблокированы", async () => {
    const deps = await createRecordSheetTestDeps();
    renderRecordSheet(deps);

    fireEvent.click(screen.getByRole("tab", { name: RECORD_TEXT_TAB }));
    const textarea = screen.getByPlaceholderText(RECORD_TEXT_PLACEHOLDER);
    const done = screen.getByRole("button", { name: RECORD_DONE_LABEL });

    fireEvent.click(done);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      RECORD_TEXT_REQUIRED_MESSAGE,
    );
    expect(deps.server.notesCreated).toHaveLength(0);

    fireEvent.change(textarea, { target: { value: "   \n " } });
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: RECORD_DONE_LABEL }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      RECORD_TEXT_REQUIRED_MESSAGE,
    );
    expect(deps.server.notesCreated).toHaveLength(0);

    fireEvent.change(textarea, { target: { value: "Заметка для листа" } });
    deps.server.noteGate = deferred<void>();
    fireEvent.click(screen.getByRole("button", { name: RECORD_DONE_LABEL }));
    await settle();

    expect(deps.server.notesCreated).toHaveLength(1);
    const noteCall = deps.server.callsMatching("POST", /^\/api\/dictation\/notes$/u);
    expect(noteCall).toHaveLength(1);
    expect(noteCall[0]?.body).toBe(JSON.stringify({ text: "Заметка для листа" }));
    expect(noteCall[0]?.headers.get("Idempotency-Key")).toMatch(UUID_PATTERN);
    expect(noteCall[0]?.headers.get("X-Telegram-Init-Data")).toBe(TEST_INIT_DATA);
    expect(deps.server.calls).toHaveLength(1);
    expect(screen.getByRole("button", { name: RECORD_DONE_LABEL })).toBeDisabled();
    expect(screen.getByRole("tab", { name: RECORD_VOICE_TAB })).toBeDisabled();
    expect(screen.getByRole("tab", { name: RECORD_TEXT_TAB })).toBeDisabled();
    expect(screen.getByPlaceholderText(RECORD_TEXT_PLACEHOLDER)).toBeDisabled();
    expect(screen.getByPlaceholderText(RECORD_TEXT_PLACEHOLDER)).toHaveValue(
      "Заметка для листа",
    );

    await act(async () => {
      deps.server.noteGate?.resolve();
    });
    await settle();
    expect(deps.onFinished).toHaveBeenCalledTimes(1);
    expect(screen.getByPlaceholderText(RECORD_TEXT_PLACEHOLDER)).toHaveValue("");
    expect(screen.getByRole("button", { name: RECORD_DONE_LABEL })).toBeEnabled();
    expect(screen.getByRole("tab", { name: RECORD_VOICE_TAB })).toBeEnabled();
    expect(screen.getByRole("tab", { name: RECORD_TEXT_TAB })).toBeEnabled();
  });

  it("ошибка сети сохраняет введённый текст и повторяет отправку с тем же ключом", async () => {
    const deps = await createRecordSheetTestDeps();
    renderRecordSheet(deps);
    fireEvent.click(screen.getByRole("tab", { name: RECORD_TEXT_TAB }));
    const textarea = screen.getByPlaceholderText(RECORD_TEXT_PLACEHOLDER);
    fireEvent.change(textarea, { target: { value: "Текст, который нельзя потерять" } });

    deps.server.noteError = apiError(
      503,
      "tma_unavailable",
      "Сервис временно недоступен.",
    );
    fireEvent.click(screen.getByRole("button", { name: RECORD_DONE_LABEL }));
    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent(
        RECORD_TEXT_SEND_FAILED_TITLE,
      );
    });
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Сервис временно недоступен.",
    );
    expect(textarea).toHaveValue("Текст, который нельзя потерять");
    expect(deps.onFinished).not.toHaveBeenCalled();
    const firstCall = deps.server.callsMatching("POST", /^\/api\/dictation\/notes$/u)[0];
    expect(firstCall?.headers.get("Idempotency-Key")).toMatch(UUID_PATTERN);
    const key = firstCall?.headers.get("Idempotency-Key");

    deps.server.noteError = null;
    fireEvent.click(screen.getByRole("button", { name: "Повторить" }));
    await waitFor(() => {
      expect(deps.onFinished).toHaveBeenCalledTimes(1);
    });
    const notes = deps.server.callsMatching("POST", /^\/api\/dictation\/notes$/u);
    expect(notes).toHaveLength(2);
    expect(notes[1]?.headers.get("Idempotency-Key")).toBe(key);
    expect(notes[1]?.body).toBe(JSON.stringify({ text: "Текст, который нельзя потерять" }));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByPlaceholderText(RECORD_TEXT_PLACEHOLDER)).toHaveValue("");
  });

  it("не выводит initData, ownerScope и текст в DOM и консоль", async () => {
    const initData = "secret-init-data-record";
    const ownerScope = "v1-secret-record-owner";
    const consoleSpies = (["log", "warn", "info", "debug"] as const).map(
      (method) => vi.spyOn(console, method).mockImplementation(() => undefined),
    );
    const deps = await createRecordSheetTestDeps({
      initData,
      ownerScope,
      withOutbox: false,
    });
    renderRecordSheet(deps);
    expect(document.documentElement.outerHTML).not.toContain(initData);
    expect(document.documentElement.outerHTML).not.toContain(ownerScope);
    for (const spy of consoleSpies) {
      for (const call of spy.mock.calls) {
        expect(call.map(String).join(" ")).not.toContain(initData);
        expect(call.map(String).join(" ")).not.toContain(ownerScope);
      }
    }
  });
});

describe("шторка записи: общий на сеанс поток микрофона", () => {
  it("закрытие шторки не останавливает общий поток и не запрашивает микрофон повторно", async () => {
    const deps = await createRecordSheetTestDeps();
    const view = renderRecordSheet(deps);

    fireEvent.click(screen.getByRole("button", { name: RECORD_START_LABEL }));
    await settle();
    expect(deps.media.constraints).toHaveLength(1);
    const track = deps.media.streams[0]?.tracks[0];
    expect(track?.stopped).toBe(false);

    view.unmount();
    expect(track?.stopped).toBe(false);
    expect(deps.media.constraints).toHaveLength(1);
    deps.media.microphone.release();
    expect(track?.stopped).toBe(true);
  });

  it("track.onended на паузе: «Продолжить» запрашивает новый поток один раз", async () => {
    const deps = await createRecordSheetTestDeps();
    const view = renderRecordSheet(deps);
    vi.useFakeTimers();

    fireEvent.click(screen.getByRole("button", { name: RECORD_START_LABEL }));
    await settle();
    await advance(3_000);
    fireEvent.click(screen.getByRole("button", { name: RECORD_PAUSE_LABEL }));
    await settle();
    succeedLastUpload(deps, { rawText: "До обрыва.", durationSec: 3 });
    await settle();
    expect(deps.media.constraints).toHaveLength(1);
    const firstTrack = deps.media.streams[0]?.tracks[0];
    firstTrack?.fireEnded();
    expect(deps.media.constraints).toHaveLength(1);

    fireEvent.click(screen.getByRole("button", { name: RECORD_RESUME_LABEL }));
    await settle();
    expect(deps.media.constraints).toHaveLength(2);
    expect(deps.media.streams[1]).toBeDefined();
    expect(deps.media.streams[1]).not.toBe(deps.media.streams[0]);
    expect(screen.getByRole("button", { name: RECORD_PAUSE_LABEL })).toBeInTheDocument();

    view.unmount();
    deps.media.microphone.release();
  });
});

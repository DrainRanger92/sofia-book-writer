import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiClientProvider } from "../api/context";
import { createAppQueryClient, resetAppQueryClients } from "../api/query";
import { FakeMediaRecorder } from "../test/dictation-fakes";
import {
  deferred,
  fakeTelegramWithBack,
  jsonResponse,
  TEST_INIT_DATA,
} from "../test/fakes";
import {
  RECORDING_ID,
  RECORDING_OWNER_SCOPE,
  UUID_PATTERN,
  asrChunkError,
  createRecordSheetTestDeps,
  failLastUpload,
  lastUploadMeta,
  makeChunk,
  makePart,
  makeRecording,
  makeTextDetail,
  networkChunkError,
  recordingTextId,
  renderRecordSheet,
  succeedLastUpload,
  type RecordSheetTestDeps,
} from "../test/record-fakes";
import { LampProvider } from "../theme/context";
import { TelegramProvider } from "../telegram/context";
import {
  MICROPHONE_DENIED_MESSAGE,
  RecordingError,
} from "../media/recorder";
import {
  DESK_HINTS_EMPTY,
  DESK_HINTS_WITH_RECORDS,
  DESK_RECORD_FIRST_SHEET_TOAST,
  DESK_RECORD_NEXT_SHEET_TOAST,
  DESK_RECORD_TITLE,
  DeskScreen,
} from "./DeskScreen";
import {
  RECORD_CHUNK_FAILED_TITLE,
  RECORD_DONE_LABEL,
  RECORD_MICROPHONE_ERROR_MESSAGE,
  RECORD_PAUSE_LABEL,
  RECORD_PART_MAX_SEC,
  RECORD_REMINDER_AFTER_SEC,
  RECORD_RESUME_LABEL,
  RECORD_RETRY_LABEL,
  RECORD_START_LABEL,
  RECORD_TEXT_PLACEHOLDER,
  RECORD_TEXT_TAB,
  RECORD_SHEET_TITLE,
  RecordSheet,
  recordPartSplitToast,
  recordReminderText,
  type RecordSheetFinishResult,
} from "./RecordSheet";
import { DeskOverlayStack, useDeskOverlays } from "./DeskOverlayStack";
import { DESK_PATH } from "./paths";
import {
  readStoredRecordingSession,
  writeStoredRecordingSession,
} from "./record-session";

async function settle(times = 14): Promise<void> {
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

function deskFetchWrapper(withSession = true) {
  return (next: typeof fetch): typeof fetch =>
    (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const url = String(input);
      if (withSession && url === "/api/session") {
        return jsonResponse({
          activeBook: null,
          activeChapter: null,
          botUsername: "sofia_test_bot",
        });
      }
      if (withSession && url === "/api/books") {
        return jsonResponse({ books: [], activeBookId: null });
      }
      return next(input, init);
    }) as typeof fetch;
}

function renderDeskWithRecord(deps: RecordSheetTestDeps) {
  const telegram = fakeTelegramWithBack(TEST_INIT_DATA);
  const queryClient = createAppQueryClient();
  const result = render(
    <LampProvider>
      <TelegramProvider context={telegram}>
        <ApiClientProvider client={deps.client}>
          <QueryClientProvider client={queryClient}>
            <MemoryRouter initialEntries={[DESK_PATH]}>
              <DeskScreen
                recordSheetProps={{
                  recordings: deps.api,
                  recorder: deps.recorder,
                  ...(deps.outbox === undefined ? {} : { outbox: deps.outbox }),
                  ownerScope: deps.ownerScope,
                }}
              />
            </MemoryRouter>
          </QueryClientProvider>
        </ApiClientProvider>
      </TelegramProvider>
    </LampProvider>,
  );
  return { ...result, telegram, queryClient };
}

let fakeTimersActiveInTest = false;

function activateFakeTimers(): void {
  vi.useFakeTimers();
  fakeTimersActiveInTest = true;
}

beforeEach(() => {
  fakeTimersActiveInTest = false;
  window.sessionStorage.clear();
  window.history.replaceState(null, "", DESK_PATH);
  FakeMediaRecorder.reset();
});

afterEach(() => {
  cleanup();
  resetAppQueryClients();
  if (fakeTimersActiveInTest) {
    // Снимаем служебные `setTimeout(0)` jsdom (storage) до проверки гигиены.
    vi.advanceTimersByTime(0);
    fakeTimersActiveInTest = false;
  }
  vi.useRealTimers();
  vi.restoreAllMocks();
  window.sessionStorage.clear();
  window.history.replaceState(null, "", DESK_PATH);
  delete (document as unknown as { visibilityState?: unknown }).visibilityState;
});

describe("правила записи: напоминание после 20 минут", () => {
  it("19:59 → 20:00 показывает тихую строку под таймером, на паузе скрывает, запись не останавливается", async () => {
    const deps = await createRecordSheetTestDeps();
    const view = renderRecordSheet(deps);
    activateFakeTimers();

    fireEvent.click(screen.getByRole("button", { name: RECORD_START_LABEL }));
    await settle();
    await advance(1_199_000);
    expect(screen.getByRole("timer")).toHaveTextContent("19:59");
    expect(screen.queryByText(recordReminderText(20))).toBeNull();
    expect(screen.queryByText(/До 10 минут|10 минут|осталось 30 секунд/u)).toBeNull();

    await advance(1_000);
    expect(screen.getByRole("timer")).toHaveTextContent("20:00");
    const reminder = screen.getByText("идёт 20 минут — можно поставить паузу");
    expect(reminder).toHaveClass("rec-reminder");
    expect(screen.getByRole("button", { name: RECORD_PAUSE_LABEL })).toBeInTheDocument();
    expect(document.querySelector(".desk-wave")).toHaveClass("desk-wave--recording");

    fireEvent.click(screen.getByRole("button", { name: RECORD_PAUSE_LABEL }));
    await settle();
    expect(screen.queryByText(recordReminderText(20))).toBeNull();
    expect(screen.getByRole("timer")).toHaveTextContent("20:00");
    expect(screen.getByRole("button", { name: RECORD_RESUME_LABEL })).toBeInTheDocument();

    // На паузе таймер стоит; после «Продолжить» напоминание возвращается.
    await advance(2_000);
    expect(screen.getByRole("timer")).toHaveTextContent("20:00");
    fireEvent.click(screen.getByRole("button", { name: RECORD_RESUME_LABEL }));
    await settle();
    expect(screen.getByText(recordReminderText(20))).toBeInTheDocument();

    view.unmount();
  });

  it("автостопа на 600 с нет: на 10-й минуте запись продолжается без предупреждений", async () => {
    const deps = await createRecordSheetTestDeps();
    const view = renderRecordSheet(deps);
    activateFakeTimers();

    fireEvent.click(screen.getByRole("button", { name: RECORD_START_LABEL }));
    await settle();
    await advance(600_000);

    expect(screen.getByRole("timer")).toHaveTextContent("10:00");
    expect(screen.getByRole("button", { name: RECORD_PAUSE_LABEL })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: RECORD_DONE_LABEL })).toBeInTheDocument();
    expect(document.querySelector(".desk-wave")).toHaveClass("desk-wave--recording");
    expect(screen.queryByText(/До 10 минут|До лимита|10 минут|осталось 30/u)).toBeNull();
    expect(screen.queryByText("Достигнут лимит записи — 10 минут. Запись остановлена.")).toBeNull();

    view.unmount();
  });
});

describe("правила записи: авто-разбиение на 60-й минуте", () => {
  it("3599 → 3600 закрывает часть 1 через parts/:1/finish, начинает часть 2 без остановки и показывает тост", async () => {
    const deps = await createRecordSheetTestDeps();
    deps.server.recording = makeRecording({
      id: RECORDING_ID,
      status: "recording",
      partIndex: 1,
      parts: [
        makePart({
          partIndex: 1,
          rawText: "Длинная часть.",
          durationSec: 3599,
          chunks: [
            makeChunk({
              partIndex: 1,
              chunkIndex: 0,
              durationSec: 120,
              status: "recognized",
              transcript: "Длинная часть.",
            }),
          ],
        }),
      ],
    });
    writeStoredRecordingSession(RECORDING_OWNER_SCOPE, RECORDING_ID);
    const view = renderRecordSheet(deps);
    await settle();
    expect(screen.getByText("Длинная часть.")).toBeInTheDocument();
    expect(screen.getByRole("timer")).toHaveTextContent("59:59");
    expect(screen.getByRole("button", { name: RECORD_RESUME_LABEL })).toBeInTheDocument();

    activateFakeTimers();
    fireEvent.click(screen.getByRole("button", { name: RECORD_RESUME_LABEL }));
    await settle();
    expect(deps.media.instances()).toHaveLength(1);
    expect(deps.media.instances()[0]?.state).toBe("recording");

    await advance(1_000);
    // Сегмент 1 с закрыт и уходит в часть 1; часть 2 уже пишется на том же потоке.
    expect(deps.uploader.calls).toHaveLength(1);
    const closingMeta = lastUploadMeta(deps.uploader);
    expect(closingMeta.partIndex).toBe(1);
    expect(closingMeta.chunkIndex).toBe(1);
    expect(closingMeta.durationSec).toBe(1);
    expect(deps.media.instances()).toHaveLength(2);
    expect(deps.media.instances()[1]?.state).toBe("recording");
    expect(deps.media.instances()[1]?.stream).toBe(deps.media.instances()[0]?.stream);
    expect(screen.getByRole("timer")).toHaveTextContent("00:00");

    succeedLastUpload(deps, { rawText: "Длинная часть. Конец.", durationSec: 1 });
    await settle();

    const finishPartCalls = deps.server.callsMatching(
      "POST",
      new RegExp(`^/api/dictation/recordings/${RECORDING_ID}/parts/1/finish$`, "u"),
    );
    expect(finishPartCalls).toHaveLength(1);
    expect(finishPartCalls[0]?.headers.get("Idempotency-Key")).toMatch(UUID_PATTERN);
    expect(finishPartCalls[0]?.body).toBe(JSON.stringify({ durationSec: 3600 }));
    const finishedText = deps.server.texts.find((item) => item.id === recordingTextId(1));
    expect(finishedText).toMatchObject({
      title: "Запись · часть 1",
      formatStatus: "queued",
      rawText: "Длинная часть. Конец.",
    });

    const splitToast = screen.getByText(recordPartSplitToast(1));
    expect(splitToast).toBeInTheDocument();
    expect(splitToast.closest(".desk-toast")).toHaveAttribute("role", "status");
    expect(splitToast.closest(".desk-toast")).toHaveTextContent(
      "Часть 1 — в «Листах». Запись продолжается в новом листе",
    );

    // Запись не остановилась: таймер новой части идёт, волна активна.
    expect(screen.getByRole("button", { name: RECORD_PAUSE_LABEL })).toBeInTheDocument();
    expect(document.querySelector(".desk-wave")).toHaveClass("desk-wave--recording");
    await advance(2_000);
    expect(screen.getByRole("timer")).toHaveTextContent("00:02");

    // «Готово» закрывает вторую часть и завершает сессию: оба листа в результате.
    fireEvent.click(screen.getByRole("button", { name: RECORD_DONE_LABEL }));
    await settle();
    expect(deps.uploader.calls).toHaveLength(2);
    const secondMeta = lastUploadMeta(deps.uploader);
    expect(secondMeta.partIndex).toBe(2);
    expect(secondMeta.chunkIndex).toBe(0);
    expect(secondMeta.durationSec).toBe(2);
    succeedLastUpload(deps, { rawText: "Новая часть.", durationSec: 2 });
    await settle();
    await flushZeroTimers();

    const finishPart2 = deps.server.callsMatching(
      "POST",
      new RegExp(`^/api/dictation/recordings/${RECORDING_ID}/parts/2/finish$`, "u"),
    );
    expect(finishPart2).toHaveLength(1);
    expect(finishPart2[0]?.body).toBe(JSON.stringify({ durationSec: 2 }));
    expect(
      deps.server.callsMatching(
        "POST",
        new RegExp(`^/api/dictation/recordings/${RECORDING_ID}/finish$`, "u"),
      ),
    ).toHaveLength(1);

    expect(deps.onFinished).toHaveBeenCalledTimes(1);
    const result = deps.onFinished.mock.calls[0]?.[0] as RecordSheetFinishResult;
    expect(result.kind).toBe("voice");
    expect(result.sheets).toHaveLength(2);
    expect(result.sheets[0]).toMatchObject({
      id: recordingTextId(1),
      title: "Запись · часть 1",
      formatStatus: "queued",
    });
    expect(result.sheets[1]).toMatchObject({
      id: recordingTextId(2),
      title: null,
      formatStatus: "queued",
      rawText: "Новая часть.",
    });
    expect(RECORD_PART_MAX_SEC).toBe(3600);
    expect(RECORD_REMINDER_AFTER_SEC).toBe(1200);

    view.unmount();
  });
});

describe("правила записи: «Готово» и тосты в «Столе»", () => {
  it("текстовый лист со статусом ready открывает ленту, встаёт первым в «Сегодня» и даёт тосты первого/следующего листа", async () => {
    const deps = await createRecordSheetTestDeps({
      wrapFetch: deskFetchWrapper(true),
    });
    renderDeskWithRecord(deps);
    await screen.findByText(DESK_HINTS_EMPTY[0]);

    fireEvent.click(screen.getByRole("button", { name: "Диктовать" }));
    await screen.findByRole("dialog", { name: DESK_RECORD_TITLE });
    fireEvent.click(screen.getByRole("tab", { name: RECORD_TEXT_TAB }));
    fireEvent.change(screen.getByPlaceholderText(RECORD_TEXT_PLACEHOLDER), {
      target: { value: "Первый текст листа" },
    });
    fireEvent.click(screen.getByRole("button", { name: RECORD_DONE_LABEL }));

    expect(
      await screen.findByText(DESK_RECORD_FIRST_SHEET_TOAST),
    ).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).toBeNull();
    const panel = document.getElementById("sheets");
    expect(panel).not.toBeNull();
    expect(panel).not.toHaveAttribute("hidden");
    expect(within(panel!).getByText("Сегодня")).toBeInTheDocument();
    expect(within(panel!).getByText("Первый текст листа")).toBeInTheDocument();
    expect(within(panel!).queryByText("форматируется…")).toBeNull();
    const firstNote = deps.server.texts[0];
    expect(firstNote?.formatStatus).toBe("ready");
    expect(
      panel!.querySelector(`[data-sheet-id="${firstNote?.id}"]`),
    ).not.toBeNull();

    // Второй лист — обычный тост, новый лист первым в «Сегодня».
    fireEvent.click(screen.getByRole("button", { name: "Диктовать" }));
    await screen.findByRole("dialog", { name: DESK_RECORD_TITLE });
    fireEvent.click(screen.getByRole("tab", { name: RECORD_TEXT_TAB }));
    fireEvent.change(screen.getByPlaceholderText(RECORD_TEXT_PLACEHOLDER), {
      target: { value: "Второй текст листа" },
    });
    fireEvent.click(screen.getByRole("button", { name: RECORD_DONE_LABEL }));

    expect(
      await screen.findByText(DESK_RECORD_NEXT_SHEET_TOAST),
    ).toBeInTheDocument();
    expect(screen.queryByText(DESK_RECORD_FIRST_SHEET_TOAST)).toBeNull();
    const panelAfter = document.getElementById("sheets")!;
    expect(panelAfter).not.toHaveAttribute("hidden");
    const cards = Array.from(
      panelAfter.querySelectorAll<HTMLElement>("[data-sheet-id]"),
    );
    expect(cards).toHaveLength(2);
    expect(cards[0]).toHaveTextContent("Второй текст листа");
    expect(cards[1]).toHaveTextContent("Первый текст листа");
  });

  it("голосовой лист со статусом queued показывает «форматируется…» первым в «Сегодня» и обычный тост при существующих листах", async () => {
    const olderIso = new Date(Date.now() - 60_000).toISOString();
    const deps = await createRecordSheetTestDeps({
      wrapFetch: deskFetchWrapper(true),
    });
    deps.server.recordText(
      makeTextDetail("Старый лист", {
        id: recordingTextId(9),
        state: "draft",
        formatStatus: "ready",
        createdAt: olderIso,
        updatedAt: olderIso,
      }),
    );
    vi.spyOn(window.history, "back").mockImplementation(() => undefined);
    renderDeskWithRecord(deps);
    await screen.findByText(DESK_HINTS_WITH_RECORDS[0]);

    activateFakeTimers();
    fireEvent.click(screen.getByRole("button", { name: "Диктовать" }));
    await settle();
    expect(screen.getByRole("dialog", { name: DESK_RECORD_TITLE })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: RECORD_START_LABEL }));
    await settle();
    await advance(3_000);
    fireEvent.click(screen.getByRole("button", { name: RECORD_DONE_LABEL }));
    await settle();
    expect(deps.uploader.calls).toHaveLength(1);
    const meta = lastUploadMeta(deps.uploader);
    expect(meta.partIndex).toBe(1);
    expect(meta.chunkIndex).toBe(0);
    expect(meta.durationSec).toBe(3);
    succeedLastUpload(deps, { rawText: "Голосовой лист", durationSec: 3 });
    await settle();
    await flushZeroTimers();
    await settle();

    expect(screen.queryByRole("dialog")).toBeNull();
    const panel = document.getElementById("sheets")!;
    expect(panel).not.toHaveAttribute("hidden");
    expect(screen.getByText(DESK_RECORD_NEXT_SHEET_TOAST)).toBeInTheDocument();
    expect(screen.queryByText(DESK_RECORD_FIRST_SHEET_TOAST)).toBeNull();
    const cards = Array.from(
      panel.querySelectorAll<HTMLElement>("[data-sheet-id]"),
    );
    expect(cards).toHaveLength(2);
    expect(cards[0]).toHaveTextContent("Голосовой лист");
    expect(cards[0]).toHaveTextContent("форматируется…");
    expect(cards[1]).toHaveTextContent("Старый лист");
    expect(deps.server.texts.find((item) => item.id === recordingTextId(1))?.formatStatus).toBe(
      "queued",
    );
  });
});

describe("правила записи: ошибка микрофона", () => {
  it("заменяет блок записи сообщением и «Повторить», повтор снова запрашивает доступ и начинает запись", async () => {
    let deny = true;
    const deps = await createRecordSheetTestDeps({
      denyMicrophone: () => deny,
    });
    const view = renderRecordSheet(deps);
    activateFakeTimers();

    fireEvent.click(screen.getByRole("button", { name: RECORD_START_LABEL }));
    await settle();
    expect(screen.getByText(RECORD_MICROPHONE_ERROR_MESSAGE)).toBeInTheDocument();
    expect(
      screen.getByText(
        "Не удалось получить доступ к микрофону. Разрешите доступ в Telegram и попробуйте снова.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: RECORD_RETRY_LABEL })).toBeInTheDocument();
    expect(screen.queryByRole("timer")).toBeNull();
    expect(screen.queryByRole("button", { name: RECORD_START_LABEL })).toBeNull();
    expect(deps.media.constraints).toHaveLength(1);
    expect(deps.media.instances()).toHaveLength(0);

    deny = false;
    fireEvent.click(screen.getByRole("button", { name: RECORD_RETRY_LABEL }));
    await settle();
    expect(screen.queryByText(RECORD_MICROPHONE_ERROR_MESSAGE)).toBeNull();
    expect(screen.getByRole("timer")).toHaveTextContent("00:00");
    expect(screen.getByRole("button", { name: RECORD_PAUSE_LABEL })).toBeInTheDocument();
    expect(deps.media.constraints).toHaveLength(2);
    expect(deps.media.instances()).toHaveLength(1);
    expect(deps.media.instances()[0]?.state).toBe("recording");
    // Сессия записи одна и та же: повтор не создаёт дубль.
    expect(
      deps.server.callsMatching("POST", /^\/api\/dictation\/recordings$/u),
    ).toHaveLength(1);
    // Общий поток сеанса остаётся живым после закрытия шторки: дорожки
    // освобождает только уход из TMA (`release()` менеджера).
    const track = deps.media.streams[0]?.tracks[0];
    expect(track?.stopped).toBe(false);
    view.unmount();
    expect(track?.stopped).toBe(false);
    deps.media.microphone.release();
    expect(track?.stopped).toBe(true);
  });

  it("повторное открытие шторки в том же сеансе продолжает запись на общем потоке без нового getUserMedia и без track.stop()", async () => {
    const deps = await createRecordSheetTestDeps();
    const firstView = renderRecordSheet(deps);

    fireEvent.click(screen.getByRole("button", { name: RECORD_START_LABEL }));
    await settle();
    expect(deps.media.constraints).toHaveLength(1);
    const track = deps.media.streams[0]?.tracks[0];
    expect(track?.stopped).toBe(false);

    // Закрытие шторки не освобождает общий поток и не запрашивает микрофон.
    firstView.unmount();
    expect(track?.stopped).toBe(false);
    expect(deps.media.constraints).toHaveLength(1);

    // Возврат в шторку восстанавливает сессию записи; «Продолжить» берёт тот
    // же поток сеанса, не вызывая getUserMedia повторно.
    const secondView = renderRecordSheet(deps);
    const resume = await screen.findByRole("button", {
      name: RECORD_RESUME_LABEL,
    });
    fireEvent.click(resume);
    await settle();
    expect(screen.getByRole("button", { name: RECORD_PAUSE_LABEL })).toBeInTheDocument();
    expect(deps.media.constraints).toHaveLength(1);
    expect(deps.media.streams).toHaveLength(1);
    expect(deps.media.instances().at(-1)?.stream).toBe(deps.media.streams[0]);
    expect(track?.stopped).toBe(false);

    secondView.unmount();
    expect(track?.stopped).toBe(false);
    deps.media.microphone.release();
    expect(track?.stopped).toBe(true);
  });

  it("ошибка при «Продолжить» сохраняет сегменты и текст, повтор продолжает с того же места", async () => {
    const deps = await createRecordSheetTestDeps();
    const baseRecorder = deps.recorder;
    let failResume = false;
    const wrappedRecorder = {
      ...baseRecorder,
      startSegment: async (): Promise<void> => {
        if (failResume) {
          failResume = false;
          throw new RecordingError(MICROPHONE_DENIED_MESSAGE);
        }
        return baseRecorder.startSegment();
      },
    };
    const view = renderRecordSheet({ ...deps, recorder: wrappedRecorder });
    activateFakeTimers();

    fireEvent.click(screen.getByRole("button", { name: RECORD_START_LABEL }));
    await settle();
    await advance(3_000);
    fireEvent.click(screen.getByRole("button", { name: RECORD_PAUSE_LABEL }));
    await settle();
    expect(deps.uploader.calls).toHaveLength(1);
    succeedLastUpload(deps, { rawText: "Уже записано.", durationSec: 3 });
    await settle();
    expect(screen.getByText("Уже записано.")).toBeInTheDocument();

    failResume = true;
    fireEvent.click(screen.getByRole("button", { name: RECORD_RESUME_LABEL }));
    await settle();
    expect(screen.getByText(RECORD_MICROPHONE_ERROR_MESSAGE)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: RECORD_RETRY_LABEL })).toBeInTheDocument();
    expect(screen.queryByRole("timer")).toBeNull();
    expect(readStoredRecordingSession(RECORDING_OWNER_SCOPE)).toBe(RECORDING_ID);

    fireEvent.click(screen.getByRole("button", { name: RECORD_RETRY_LABEL }));
    await settle();
    expect(screen.queryByText(RECORD_MICROPHONE_ERROR_MESSAGE)).toBeNull();
    expect(screen.getByText("Уже записано.")).toBeInTheDocument();
    expect(screen.getByRole("timer")).toHaveTextContent("00:03");
    expect(document.querySelector(".desk-wave")).toHaveClass("desk-wave--recording");

    await advance(2_000);
    expect(screen.getByRole("timer")).toHaveTextContent("00:05");
    fireEvent.click(screen.getByRole("button", { name: RECORD_PAUSE_LABEL }));
    await settle();
    expect(deps.uploader.calls).toHaveLength(2);
    const second = lastUploadMeta(deps.uploader);
    expect(second.partIndex).toBe(1);
    expect(second.chunkIndex).toBe(1);
    expect(second.durationSec).toBe(2);
    succeedLastUpload(deps, {
      rawText: "Уже записано. Продолжение.",
      durationSec: 2,
    });
    await settle();
    expect(screen.getByText("Уже записано. Продолжение.")).toBeInTheDocument();

    view.unmount();
  });

  it("после закрытия с ошибкой микрофона распознанный текст и сессия восстанавливаются", async () => {
    const deps = await createRecordSheetTestDeps();
    const baseRecorder = deps.recorder;
    let failResume = false;
    const wrappedRecorder = {
      ...baseRecorder,
      startSegment: async (): Promise<void> => {
        if (failResume) {
          failResume = false;
          throw new RecordingError(MICROPHONE_DENIED_MESSAGE);
        }
        return baseRecorder.startSegment();
      },
    };
    const firstView = renderRecordSheet({ ...deps, recorder: wrappedRecorder });
    activateFakeTimers();
    fireEvent.click(screen.getByRole("button", { name: RECORD_START_LABEL }));
    await settle();
    await advance(3_000);
    fireEvent.click(screen.getByRole("button", { name: RECORD_PAUSE_LABEL }));
    await settle();
    succeedLastUpload(deps, { rawText: "Сохранённый текст.", durationSec: 3 });
    await settle();
    expect(screen.getByText("Сохранённый текст.")).toBeInTheDocument();

    failResume = true;
    fireEvent.click(screen.getByRole("button", { name: RECORD_RESUME_LABEL }));
    await settle();
    expect(screen.getByText(RECORD_MICROPHONE_ERROR_MESSAGE)).toBeInTheDocument();
    expect(readStoredRecordingSession(RECORDING_OWNER_SCOPE)).toBe(RECORDING_ID);
    firstView.unmount();

    // Закрыли и открыли шторку заново: GET возвращает сессию с текстом.
    const secondView = renderRecordSheet({
      ...deps,
      recorder: wrappedRecorder,
    });
    await settle();
    expect(screen.getByText("Сохранённый текст.")).toBeInTheDocument();
    expect(screen.getByRole("timer")).toHaveTextContent("00:03");
    expect(screen.getByRole("button", { name: RECORD_RESUME_LABEL })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: RECORD_RESUME_LABEL }));
    await settle();
    expect(screen.queryByText(RECORD_MICROPHONE_ERROR_MESSAGE)).toBeNull();
    expect(document.querySelector(".desk-wave")).toHaveClass("desk-wave--recording");
    secondView.unmount();
  });

  it("«✕» закрывает шторку при ошибке микрофона и не теряет сохранённую сессию", async () => {
    const deps = await createRecordSheetTestDeps({
      denyMicrophone: () => true,
    });
    vi.spyOn(window.history, "back").mockImplementation(() => undefined);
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
    render(
      <TelegramProvider context={telegram}>
        <ApiClientProvider client={deps.client}>
          <DeskOverlayStack
            renderOverlay={() => (
              <RecordSheet
                recordings={deps.api}
                recorder={deps.recorder}
                outbox={deps.outbox}
                ownerScope={deps.ownerScope}
                onFinished={deps.onFinished}
              />
            )}
          >
            <OpenButton />
          </DeskOverlayStack>
        </ApiClientProvider>
      </TelegramProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Открыть запись" }));
    const dialog = await screen.findByRole("dialog", {
      name: RECORD_SHEET_TITLE,
    });
    activateFakeTimers();
    fireEvent.click(
      within(dialog).getByRole("button", { name: RECORD_START_LABEL }),
    );
    await settle();
    expect(
      within(dialog).getByText(RECORD_MICROPHONE_ERROR_MESSAGE),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByRole("button", { name: RECORD_RETRY_LABEL }),
    ).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "Закрыть" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    // Сессия записи сохранена для возврата; повторно откроется без потери.
    expect(readStoredRecordingSession(RECORDING_OWNER_SCOPE)).toBe(RECORDING_ID);
  });
});

describe("правила записи: ошибки ASR/сети в процессе записи", () => {
  it("сетевая ошибка сегмента не останавливает запись и не теряет сегменты; повтор досылает их с теми же ключами", async () => {
    const deps = await createRecordSheetTestDeps();
    const view = renderRecordSheet(deps);
    activateFakeTimers();

    fireEvent.click(screen.getByRole("button", { name: RECORD_START_LABEL }));
    await settle();
    await advance(4_000);
    expect(deps.uploader.calls).toHaveLength(1);
    const firstMeta = lastUploadMeta(deps.uploader);
    expect(firstMeta.chunkIndex).toBe(0);
    expect(firstMeta.durationSec).toBe(4);
    failLastUpload(deps, networkChunkError());
    await settle();

    expect(screen.getByRole("alert")).toHaveTextContent(RECORD_CHUNK_FAILED_TITLE);
    expect(screen.getByRole("button", { name: RECORD_PAUSE_LABEL })).toBeInTheDocument();
    expect(deps.media.instances()).toHaveLength(2);
    expect(deps.media.instances()[1]?.state).toBe("recording");
    expect(screen.getByRole("timer")).toHaveTextContent("00:04");

    // Следующий 20-секундный сегмент закрывается и остаётся в очереди.
    await advance(20_000);
    expect(screen.getByRole("timer")).toHaveTextContent("00:24");
    expect(deps.media.instances()).toHaveLength(3);
    expect(deps.media.instances()[2]?.state).toBe("recording");
    expect(deps.uploader.calls).toHaveLength(1);
    const queued = await deps.outboxStorage!.list(RECORDING_OWNER_SCOPE);
    expect(queued).toHaveLength(2);
    expect(queued.map((record) => record.payload["chunkIndex"])).toEqual([0, 1]);
    for (const record of queued) {
      expect(record.kind).toBe("audioChunk");
      expect(record.blob?.size).toBeGreaterThan(0);
      expect(record.idempotencyKey).toMatch(UUID_PATTERN);
    }
    const queuedKeyForChunk = (index: number): string | undefined =>
      queued.find((record) => record.payload["chunkIndex"] === index)
        ?.idempotencyKey;

    fireEvent.click(screen.getByRole("button", { name: "Повторить" }));
    await settle();
    expect(deps.uploader.calls).toHaveLength(2);
    const retryFirst = lastUploadMeta(deps.uploader);
    expect(retryFirst.idempotencyKey).toBe(firstMeta.idempotencyKey);
    expect(retryFirst.idempotencyKey).toBe(queuedKeyForChunk(0));
    expect(retryFirst.partIndex).toBe(1);
    expect(retryFirst.chunkIndex).toBe(0);
    expect(retryFirst.durationSec).toBe(4);
    succeedLastUpload(deps, { rawText: "Первый сегмент.", durationSec: 4 });
    await settle();

    expect(deps.uploader.calls).toHaveLength(3);
    const retrySecond = lastUploadMeta(deps.uploader);
    expect(retrySecond.partIndex).toBe(1);
    expect(retrySecond.chunkIndex).toBe(1);
    expect(retrySecond.durationSec).toBe(20);
    expect(retrySecond.idempotencyKey).toBe(queuedKeyForChunk(1));
    succeedLastUpload(deps, {
      rawText: "Первый сегмент. Второй.",
      durationSec: 20,
    });
    await settle();

    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText("Первый сегмент. Второй.")).toBeInTheDocument();
    expect(screen.getByRole("timer")).toHaveTextContent("00:24");
    expect(document.querySelector(".desk-wave")).toHaveClass("desk-wave--recording");
    expect(await deps.outboxStorage!.list(RECORDING_OWNER_SCOPE)).toHaveLength(0);

    // Ошибка ASR на следующем сегменте тоже не останавливает запись.
    await advance(20_000);
    expect(deps.uploader.calls).toHaveLength(4);
    const thirdMeta = lastUploadMeta(deps.uploader);
    expect(thirdMeta.chunkIndex).toBe(2);
    expect(thirdMeta.durationSec).toBe(20);
    failLastUpload(deps, asrChunkError());
    await settle();
    expect(screen.getByRole("alert")).toHaveTextContent(RECORD_CHUNK_FAILED_TITLE);
    expect(screen.getByRole("alert")).toHaveTextContent("Не удалось расшифровать аудио.");
    expect(screen.getByText("Первый сегмент. Второй.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: RECORD_PAUSE_LABEL })).toBeInTheDocument();
    expect(deps.media.instances()[3]?.state).toBe("recording");
    expect(screen.getByRole("timer")).toHaveTextContent("00:44");

    view.unmount();
  });
});

describe("правила записи: тексты, reduced-motion и отсутствие лимита 10 минут в исходниках", () => {
  it("исходники «Стола» и сегментной записи не содержат лимита 10 минут, предупреждения 30 с и автостопа", () => {
    for (const file of [
      "RecordSheet.tsx",
      "DeskScreen.tsx",
      "record-uploads.ts",
      "sheetCache.ts",
      "AiEditOverlay.tsx",
      "../media/segments.ts",
    ]) {
      const source = readFileSync(join(import.meta.dirname, file), "utf8")
        .replace(/\/\*[\s\S]*?\*\//gu, "")
        .replace(/\/\/.*$/gmu, "");
      expect(source, file).not.toMatch(
        /До 10 минут|До лимита|MAX_RECORDING_SEC|WARNING_RECORDING_SEC|осталось 30 секунд|останавливает запись на 600|innerHTML|dangerouslySetInnerHTML/u,
      );
    }
  });

  it("prefers-reduced-motion оставляет волну записи статичной (14 полос, без анимации)", () => {
    const css = readFileSync(
      join(import.meta.dirname, "../styles/components.css"),
      "utf8",
    );
    const reducedStart = css.indexOf("@media (prefers-reduced-motion: reduce)");
    expect(reducedStart).toBeGreaterThan(-1);
    const reduced = css.slice(reducedStart);
    expect(reduced).toContain(".desk-wave__bar");
    expect(reduced).toMatch(/\.desk-wave__bar\s*\{[^}]*animation:\s*none/u);
    expect(reduced).toMatch(/\.desk-wave__bar\s*\{[^}]*transform:\s*none/u);
    const globalCss = readFileSync(
      join(import.meta.dirname, "../styles/global.css"),
      "utf8",
    );
    expect(globalCss).toMatch(
      /@media \(prefers-reduced-motion: reduce\)[\s\S]*animation:\s*none !important/u,
    );
  });
});

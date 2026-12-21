import { describe, expect, it, vi } from "vitest";
import type { AttachmentRequest, ChapterTextEditRequest, DictationTextEditRequest } from "@contracts";
import { ApiClient, IDEMPOTENCY_HEADER } from "./client";
import {
  ATTACHMENTS_PATH,
  chapterMoveToBookPath,
  chapterTextEditPath,
  chapterToSheetPath,
  createOfflineApi,
  NOTES_PATH,
  RECORDING_CHUNK_DURATION_HEADER,
  RECORDING_CHUNK_INDEX_HEADER,
  RECORDING_PART_HEADER,
  recordingChunksPath,
  sheetTextEditPath,
} from "./offline";
import type { AudioUploader, UploadRequestOptions } from "./upload";

const KEY = "f0f0f0f0-0000-4000-8000-000000000001";
const CHAPTER_ID = "11111111-1111-4111-8111-111111111111";
const TEXT_ID = "22222222-2222-4222-8222-222222222222";
const BOOK_ID = "33333333-3333-4333-8333-333333333333";
const RECORDING_ID = "44444444-4444-4444-8444-444444444444";

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(body),
  } as Response;
}

function createClient(fetchImpl: typeof fetch): ApiClient {
  return new ApiClient({
    getInitData: () => "init-data-value",
    fetchImpl,
  });
}

interface CapturedRequest {
  url: string;
  method: string;
  headers: Headers;
  body: unknown;
}

function capture(fetchMock: ReturnType<typeof vi.fn>): CapturedRequest {
  const call = fetchMock.mock.calls.at(-1);
  if (!call) {
    throw new Error("запрос не выполнен");
  }
  const url = String(call[0]);
  const init = (call[1] ?? {}) as RequestInit;
  const body =
    typeof init.body === "string" ? (JSON.parse(init.body) as unknown) : init.body;
  return {
    url,
    method: init.method ?? "GET",
    headers: new Headers(init.headers),
    body,
  };
}

describe("OfflineApi: пути, методы, тело и Idempotency-Key", () => {
  it("POST /api/dictation/notes отправляет текст и сохранённый ключ", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      jsonResponse({ text: { id: TEXT_ID } }),
    );
    const api = createOfflineApi(createClient(fetchMock));

    await api.note("Текст заметки", KEY);

    const request = capture(fetchMock);
    expect(request.url).toBe(NOTES_PATH);
    expect(request.method).toBe("POST");
    expect(request.headers.get(IDEMPOTENCY_HEADER)).toBe(KEY);
    expect(request.headers.get("X-Telegram-Init-Data")).toBe("init-data-value");
    expect(request.body).toEqual({ text: "Текст заметки" });
  });

  it("PATCH /api/chapters/:chapterId/text передаёт правку главы под ключом", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => jsonResponse({}));
    const api = createOfflineApi(createClient(fetchMock));
    const input: ChapterTextEditRequest = {
      scope: "paragraph",
      expectedText: "Старый текст",
      expectedUpdatedAt: "2025-01-01T00:00:00.000Z",
      paragraphIndex: 1,
      paragraphText: "Новый абзац",
    };

    await api.editChapterText(CHAPTER_ID, input, KEY);

    const request = capture(fetchMock);
    expect(request.url).toBe(chapterTextEditPath(CHAPTER_ID));
    expect(request.url).toBe(`/api/chapters/${CHAPTER_ID}/text`);
    expect(request.method).toBe("PATCH");
    expect(request.headers.get(IDEMPOTENCY_HEADER)).toBe(KEY);
    expect(request.body).toEqual(input);
  });

  it("PATCH /api/dictation/texts/:textId/text передаёт правку листа под ключом", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => jsonResponse({}));
    const api = createOfflineApi(createClient(fetchMock));
    const input: DictationTextEditRequest = {
      variant: "raw",
      text: "Исправленный лист",
      expectedText: "Старый лист",
      expectedUpdatedAt: "2025-01-01T00:00:00.000Z",
    };

    await api.editSheetText(TEXT_ID, input, KEY);

    const request = capture(fetchMock);
    expect(request.url).toBe(sheetTextEditPath(TEXT_ID));
    expect(request.url).toBe(`/api/dictation/texts/${TEXT_ID}/text`);
    expect(request.method).toBe("PATCH");
    expect(request.headers.get(IDEMPOTENCY_HEADER)).toBe(KEY);
    expect(request.body).toEqual(input);
  });

  it("POST /api/attachments, to-sheet, move-to-book и move шлют сохранённый ключ", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => jsonResponse({}));
    const api = createOfflineApi(createClient(fetchMock));
    const attachInput: AttachmentRequest = {
      textId: TEXT_ID,
      variant: "formatted",
      target: { kind: "chapter", chapterId: CHAPTER_ID },
    };

    await api.attach(attachInput, KEY);
    let request = capture(fetchMock);
    expect(request.url).toBe(ATTACHMENTS_PATH);
    expect(request.method).toBe("POST");
    expect(request.headers.get(IDEMPOTENCY_HEADER)).toBe(KEY);
    expect(request.body).toEqual(attachInput);

    await api.chapterToSheet(CHAPTER_ID, true, KEY);
    request = capture(fetchMock);
    expect(request.url).toBe(chapterToSheetPath(CHAPTER_ID));
    expect(request.url).toBe(`/api/chapters/${CHAPTER_ID}/to-sheet`);
    expect(request.method).toBe("POST");
    expect(request.headers.get(IDEMPOTENCY_HEADER)).toBe(KEY);
    expect(request.body).toEqual({ removeChapter: true });

    await api.moveChapterToBook(CHAPTER_ID, BOOK_ID, KEY);
    request = capture(fetchMock);
    expect(request.url).toBe(chapterMoveToBookPath(CHAPTER_ID));
    expect(request.url).toBe(`/api/chapters/${CHAPTER_ID}/move-to-book`);
    expect(request.body).toEqual({ targetBookId: BOOK_ID });
    expect(request.headers.get(IDEMPOTENCY_HEADER)).toBe(KEY);

    await api.moveChapter(CHAPTER_ID, "down", KEY);
    request = capture(fetchMock);
    expect(request.url).toBe(`/api/chapters/${CHAPTER_ID}/move`);
    expect(request.body).toEqual({ direction: "down" });
    expect(request.headers.get(IDEMPOTENCY_HEADER)).toBe(KEY);
  });

  it("GET главы и листа нужны для повтора CAS с актуальной версией", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => jsonResponse({}));
    const api = createOfflineApi(createClient(fetchMock));

    await api.chapter(CHAPTER_ID);
    let request = capture(fetchMock);
    expect(request.url).toBe(`/api/chapters/${CHAPTER_ID}`);
    expect(request.method).toBe("GET");

    await api.sheet(TEXT_ID);
    request = capture(fetchMock);
    expect(request.url).toBe(`/api/dictation/texts/${TEXT_ID}`);
    expect(request.method).toBe("GET");
  });
});

describe("OfflineApi: загрузка чанка записи", () => {
  it("передаёт путь, блоб и заголовки части/чанка/длительности в загрузчик", async () => {
    const fetchMock = vi.fn<typeof fetch>();
    const api = createOfflineApi(createClient(fetchMock), {
      uploader: {
        upload: vi.fn((request: UploadRequestOptions) => {
          expect(request.path).toBe(recordingChunksPath(RECORDING_ID));
          expect(request.idempotencyKey).toBe(KEY);
          expect(request.contentType).toBe("audio/webm");
          expect(request.durationSec).toBe(12);
          expect(request.headers).toEqual({
            [RECORDING_PART_HEADER]: "2",
            [RECORDING_CHUNK_INDEX_HEADER]: "3",
            [RECORDING_CHUNK_DURATION_HEADER]: "12",
          });
          expect(request.audio).toBeInstanceOf(Blob);
          return {
            promise: Promise.resolve({ chunk: { id: RECORDING_ID } }),
            abort: () => undefined,
          };
        }) as AudioUploader["upload"],
      },
    });

    const controller = new AbortController();
    const audio = new Blob(["chunk-bytes"], { type: "audio/webm" });
    const result = await api.uploadRecordingChunk(
      {
        recordingId: RECORDING_ID,
        partIndex: 2,
        chunkIndex: 3,
        durationSec: 12,
        contentType: "audio/webm",
        audio,
      },
      KEY,
      { signal: controller.signal },
    );

    expect(result).toEqual({ chunk: { id: RECORDING_ID } });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("загрузчик по умолчанию получает сигнал отмены", async () => {
    const controller = new AbortController();
    const upload = vi.fn((request: UploadRequestOptions) => {
      expect(request.signal).toBe(controller.signal);
      return {
        promise: Promise.resolve({}),
        abort: () => undefined,
      };
    }) as AudioUploader["upload"];
    const api = createOfflineApi(createClient(vi.fn<typeof fetch>()), {
      uploader: { upload },
    });

    await api.uploadRecordingChunk(
      {
        recordingId: RECORDING_ID,
        partIndex: 1,
        chunkIndex: 0,
        durationSec: 5,
        contentType: "audio/ogg",
        audio: new Blob(["a"], { type: "audio/ogg" }),
      },
      KEY,
      { signal: controller.signal },
    );

    expect(upload).toHaveBeenCalledTimes(1);
  });
});

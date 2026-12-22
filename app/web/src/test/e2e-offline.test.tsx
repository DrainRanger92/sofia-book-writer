/**
 * e2e TMA «Стол»: офлайн-очередь и конфликт `409` на настоящем HTTP API
 * (specs/011-sofia-desk, T-015, T-032, T-034).
 *
 * Сеть к серверу `pg-mem` идёт по loopback; при офлайне клиент получает
 * сетевую ошибку, правка сохраняется в `InMemoryOutboxStorage` с `ownerScope`
 * и `Idempotency-Key`, а после возврата сети досылается. Конфликт `409` не
 * перезаписывает главу молча: показывается панель с «Повторить»/«Скопировать
 * текст»/«Убрать из очереди», повтор применяет текст поверх актуальной версии.
 */
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiClient } from "../api/client";
import { OFFLINE_BANNER_TEXT } from "../components/OfflineBanner";
import { InMemoryOutboxStorage } from "../offline/outbox";
import { PATHS } from "../paths";
import {
  OUTBOX_CONFLICT_COPY_LABEL,
  OUTBOX_CONFLICT_REMOVE_LABEL,
  OUTBOX_CONFLICT_RETRY_LABEL,
} from "../desk/OutboxConflictBar";
import { MANUAL_CHAPTER_PLACEHOLDER } from "../desk/ManualChapterEdit";
import { DESK_LOCAL_SAVED_TOAST, DESK_OFFLINE_TOAST } from "../desk/offline";
import { TEST_PUBLIC_URL } from "../../../test/helpers/init-data.js";
import { fakeTelegram } from "./fakes";
import {
  createLoopbackFetch,
  ALICE_FIRST_NAME,
  ALICE_TELEGRAM_ID,
  ALICE_USERNAME,
  openTma,
  useTmaFixture,
} from "./e2e-harness";
import {
  chapterText,
  createBookViaApi,
  createChapterViaApi,
  expectCleanLogs,
  idempotencyHeaders,
} from "./e2e-helpers";

const fixture = useTmaFixture();

const OWNER_SCOPE = "v1-e2e-owner-alice";
const BOOK_TITLE = "Книга офлайна";
const CHAPTER_TITLE = "Глава офлайна";
const INITIAL_TEXT = "Начальный текст главы.";
const LOCAL_TEXT = "Локальная правка офлайн.";
const EXTERNAL_TEXT = "Внешняя правка во время офлайна.";
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

afterEach(() => {
  vi.restoreAllMocks();
});

interface ToggleableClient {
  readonly client: ApiClient;
  readonly online: { value: boolean };
  readonly requests: Array<{ method: string; path: string }>;
}

function createToggleableClient(
  f: ReturnType<typeof fixture>,
): ToggleableClient {
  const online = { value: true };
  const requests: Array<{ method: string; path: string }> = [];
  const loopback = createLoopbackFetch(TEST_PUBLIC_URL);
  const fetchImpl = (async (
    input: RequestInfo | URL,
    init: RequestInit = {},
  ): Promise<Response> => {
    const raw =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url;
    const url = new URL(raw);
    requests.push({
      method: (init.method ?? "GET").toUpperCase(),
      path: `${url.pathname}${url.search}`,
    });
    if (!online.value) {
      throw new TypeError("Failed to fetch");
    }
    return loopback(raw, init);
  }) as typeof fetch;
  return {
    online,
    requests,
    client: new ApiClient({
      baseUrl: f.server.baseUrl,
      getInitData: () => f.aliceInitData,
      fetchImpl,
    }),
  };
}

async function setChapterText(
  f: ReturnType<typeof fixture>,
  chapterId: string,
  text: string,
): Promise<void> {
  const current = await chapterText(f.aliceClient, chapterId);
  await f.aliceClient.patch(
    `/api/chapters/${chapterId}/text`,
    {
      scope: "chapter",
      text,
      expectedText: current.chapter.text,
      expectedUpdatedAt: current.chapter.updatedAt,
    },
    { headers: idempotencyHeaders() },
  );
}

describe("e2e TMA: офлайн-очередь и конфликт «Стола»", () => {
  it("сохраняет правку главы офлайн, при возврате сети получает 409 и применяет повтор поверх актуальной версии", async () => {
    const f = fixture();
    const user = userEvent.setup();
    const book = await createBookViaApi(f.aliceClient, BOOK_TITLE);
    const structure = await createChapterViaApi(
      f.aliceClient,
      book.id,
      CHAPTER_TITLE,
    );
    const chapterId = structure.chapters[0]!.id;
    await setChapterText(f, chapterId, INITIAL_TEXT);

    const toggle = createToggleableClient(f);
    const storage = new InMemoryOutboxStorage();
    const telegram = {
      ...fakeTelegram(f.aliceInitData),
      ownerScope: OWNER_SCOPE,
    };
    const view = openTma({
      fixture: f,
      client: toggle.client,
      telegram,
      initialEntries: [PATHS.chapter(chapterId)],
      deskProps: {
        offlineEnvironment: {
          storage,
          isOnline: () => toggle.online.value,
          eventTarget: window,
        },
      },
    });

    const chapter = await screen.findByRole("dialog", { name: CHAPTER_TITLE });
    await user.click(
      await within(chapter).findByRole("button", { name: INITIAL_TEXT }),
    );
    const manual = await screen.findByRole("dialog", {
      name: "Правка абзаца",
    });
    const field = within(manual).getByPlaceholderText(MANUAL_CHAPTER_PLACEHOLDER);
    expect(field).toHaveValue(INITIAL_TEXT);

    // Обрыв сети: плашка и тост офлайна, правка сохраняется локально.
    toggle.online.value = false;
    window.dispatchEvent(new Event("offline"));
    expect(await screen.findByText(OFFLINE_BANNER_TEXT)).toBeInTheDocument();
    expect(await screen.findByText(DESK_OFFLINE_TOAST)).toBeInTheDocument();
    expect(document.querySelector(".desk-screen")).toHaveClass(
      "desk-screen--offline",
    );

    await user.clear(field);
    await user.type(field, LOCAL_TEXT);
    await user.click(within(manual).getByRole("button", { name: "Сохранить" }));
    expect(await screen.findByText(DESK_LOCAL_SAVED_TOAST)).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "Правка абзаца" })).toBeNull();
    });

    const queued = await storage.list(OWNER_SCOPE);
    expect(queued).toHaveLength(1);
    const record = queued[0]!;
    expect(record).toMatchObject({
      kind: "chapterTextEdit",
      ownerScope: OWNER_SCOPE,
      status: "pending",
    });
    expect(record.idempotencyKey).toMatch(UUID_PATTERN);
    expect(record.payload).toMatchObject({
      chapterId,
      scope: "paragraph",
      paragraphIndex: 0,
      paragraphText: LOCAL_TEXT,
      expectedText: INITIAL_TEXT,
    });
    expect(
      (await chapterText(f.aliceClient, chapterId)).chapter.text,
    ).toBe(INITIAL_TEXT);

    // Внешняя правка, пока клиент офлайн: повтор получит 409 chapter_changed.
    await setChapterText(f, chapterId, EXTERNAL_TEXT);
    toggle.online.value = true;
    window.dispatchEvent(new Event("online"));

    const conflictBar = await screen.findByRole("alert", {
      name: "Запись не отправлена",
    });
    expect(conflictBar).toHaveTextContent(/изменил/u);
    for (const label of [
      OUTBOX_CONFLICT_RETRY_LABEL,
      OUTBOX_CONFLICT_COPY_LABEL,
      OUTBOX_CONFLICT_REMOVE_LABEL,
    ]) {
      expect(
        within(conflictBar).getByRole("button", { name: label }),
      ).toBeInTheDocument();
    }
    expect((await storage.list(OWNER_SCOPE))[0]?.status).toBe("conflict");
    expect(
      (await chapterText(f.aliceClient, chapterId)).chapter.text,
    ).toBe(EXTERNAL_TEXT);

    // «Повторить» применяет текст поверх актуальной версии и очищает очередь.
    await user.click(
      within(conflictBar).getByRole("button", {
        name: OUTBOX_CONFLICT_RETRY_LABEL,
      }),
    );
    await waitFor(() => {
      expect(
        screen.queryByRole("alert", { name: "Запись не отправлена" }),
      ).toBeNull();
    });
    await waitFor(async () => {
      expect(
        (await chapterText(f.aliceClient, chapterId)).chapter.text,
      ).toBe(LOCAL_TEXT);
    });
    expect(await storage.list(OWNER_SCOPE)).toHaveLength(0);
    expect(
      toggle.requests.some(
        (entry) =>
          entry.method === "PATCH" &&
          entry.path === `/api/chapters/${chapterId}/text`,
      ),
    ).toBe(true);

    // Диалог ручной правки закрыт/глава доступна, рукопись не в DOM-ошибках.
    expect(screen.queryByRole("dialog", { name: "Правка абзаца" })).toBeNull();
    expect(view.router.state.location.pathname).toBe(PATHS.chapter(chapterId));

    expectCleanLogs(
      f,
      [
        BOOK_TITLE,
        CHAPTER_TITLE,
        INITIAL_TEXT,
        LOCAL_TEXT,
        EXTERNAL_TEXT,
        OWNER_SCOPE,
        ALICE_FIRST_NAME,
        ALICE_USERNAME,
        String(ALICE_TELEGRAM_ID),
      ],
      [f.aliceInitData],
    );
  });
});

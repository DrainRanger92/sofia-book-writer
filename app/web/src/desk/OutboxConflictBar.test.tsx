/**
 * Панель конфликта офлайн-очереди «Стола» (T-032, T-034).
 *
 * Проверяет саму `DeskOutboxConflictBar`: показывает первый конфликт с
 * русским текстом и действиями «Повторить»/«Скопировать текст»/«Убрать из
 * очереди», подтверждение удаления, ошибки действий и переход к следующему
 * конфликту после удаления первого.
 */
import { QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiClient } from "../api/client";
import { ApiClientProvider } from "../api/context";
import { createAppQueryClient } from "../api/query";
import { InMemoryOutboxStorage } from "../offline/outbox";
import { OUTBOX_CONFLICT_MESSAGE, OUTBOX_COPY_FAILED_MESSAGE, OUTBOX_RETRY_STILL_CONFLICT_MESSAGE } from "../offline/sync";
import { TelegramProvider } from "../telegram/context";
import { fakeTelegram, apiError, TEST_INIT_DATA } from "../test/fakes";
import {
  DeskOutboxConflictBar,
  OUTBOX_CONFLICT_COPY_LABEL,
  OUTBOX_CONFLICT_HINT,
  OUTBOX_CONFLICT_REMOVE_CANCEL_LABEL,
  OUTBOX_CONFLICT_REMOVE_CONFIRM_LABEL,
  OUTBOX_CONFLICT_REMOVE_CONFIRM_MESSAGE,
  OUTBOX_CONFLICT_REMOVE_LABEL,
  OUTBOX_CONFLICT_RETRY_LABEL,
} from "./OutboxConflictBar";
import { DeskOfflineProvider } from "./offline";

const OWNER_SCOPE = "v1-conflict-bar-owner";
const FIRST_ID = "11111111-1111-4111-8111-111111111111";
const SECOND_ID = "22222222-2222-4222-8222-222222222222";
const FIRST_TEXT = "Первый текст для повтора.";
const SECOND_TEXT = "Второй текст для повтора.";

afterEach(() => {
  vi.restoreAllMocks();
});

function telegramForOwner() {
  return { ...fakeTelegram(TEST_INIT_DATA), ownerScope: OWNER_SCOPE };
}

function createStorage(): InMemoryOutboxStorage {
  return new InMemoryOutboxStorage();
}

async function seedConflict(
  storage: InMemoryOutboxStorage,
  id: string,
  text: string,
  createdAt: number,
): Promise<void> {
  await storage.add({
    id,
    ownerScope: OWNER_SCOPE,
    kind: "textNote",
    payload: { text },
    idempotencyKey: "99999999-9999-4999-8999-999999999999",
    createdAt,
    status: "conflict",
    errorCode: "conflict",
  });
}

function renderBar(options: {
  readonly storage: InMemoryOutboxStorage;
  readonly client?: ApiClient;
  readonly clipboard?: { writeText: (text: string) => Promise<void> | void } | null;
}) {
  const client =
    options.client ??
    new ApiClient({
      getInitData: () => TEST_INIT_DATA,
      fetchImpl: (() =>
        Promise.reject(new TypeError("сеть не нужна"))) as typeof fetch,
    });
  const queryClient = createAppQueryClient();
  render(
    <TelegramProvider context={telegramForOwner()}>
      <ApiClientProvider client={client}>
        <QueryClientProvider client={queryClient}>
          <DeskOfflineProvider
            environment={{
              storage: options.storage,
              ...(options.clipboard === undefined
                ? {}
                : { clipboard: options.clipboard }),
              eventTarget: window,
              isOnline: () => true,
            }}
          >
            <DeskOutboxConflictBar />
          </DeskOfflineProvider>
        </QueryClientProvider>
      </ApiClientProvider>
    </TelegramProvider>,
  );
  return { queryClient };
}

function conflictAlert(): HTMLElement {
  return screen.getByRole("alert", { name: "Запись не отправлена" });
}

describe("DeskOutboxConflictBar: конфликт очереди", () => {
  it("показывает первый конфликт с действиями, подтверждает удаление и переходит к следующему", async () => {
    const storage = createStorage();
    await seedConflict(storage, FIRST_ID, FIRST_TEXT, 1_000);
    await seedConflict(storage, SECOND_ID, SECOND_TEXT, 2_000);
    renderBar({ storage });

    const alert = await screen.findByRole("alert", {
      name: "Запись не отправлена",
    });
    expect(alert).toHaveTextContent(OUTBOX_CONFLICT_MESSAGE);
    expect(alert).toHaveTextContent(OUTBOX_CONFLICT_HINT);
    for (const label of [
      OUTBOX_CONFLICT_RETRY_LABEL,
      OUTBOX_CONFLICT_COPY_LABEL,
      OUTBOX_CONFLICT_REMOVE_LABEL,
    ]) {
      expect(
        within(alert).getByRole("button", { name: label }),
      ).toBeInTheDocument();
    }

    fireEvent.click(
      within(alert).getByRole("button", { name: OUTBOX_CONFLICT_REMOVE_LABEL }),
    );
    expect(alert).toHaveTextContent(OUTBOX_CONFLICT_REMOVE_CONFIRM_MESSAGE);
    const cancel = within(alert).getByRole("button", {
      name: OUTBOX_CONFLICT_REMOVE_CANCEL_LABEL,
    });
    fireEvent.click(cancel);
    expect(alert).not.toHaveTextContent(OUTBOX_CONFLICT_REMOVE_CONFIRM_MESSAGE);
    expect((await storage.list(OWNER_SCOPE)).map((record) => record.id)).toEqual(
      [FIRST_ID, SECOND_ID],
    );

    fireEvent.click(
      within(alert).getByRole("button", { name: OUTBOX_CONFLICT_REMOVE_LABEL }),
    );
    fireEvent.click(
      within(alert).getByRole("button", {
        name: OUTBOX_CONFLICT_REMOVE_CONFIRM_LABEL,
      }),
    );
    await waitFor(async () => {
      expect((await storage.list(OWNER_SCOPE)).map((record) => record.id)).toEqual(
        [SECOND_ID],
      );
    });
    await waitFor(() => {
      expect(conflictAlert()).toBeInTheDocument();
    });

    fireEvent.click(
      within(conflictAlert()).getByRole("button", {
        name: OUTBOX_CONFLICT_REMOVE_LABEL,
      }),
    );
    fireEvent.click(
      within(conflictAlert()).getByRole("button", {
        name: OUTBOX_CONFLICT_REMOVE_CONFIRM_LABEL,
      }),
    );
    await waitFor(() => {
      expect(
        screen.queryByRole("alert", { name: "Запись не отправлена" }),
      ).toBeNull();
    });
    expect(await storage.list(OWNER_SCOPE)).toHaveLength(0);
  });

  it("«Скопировать текст» передаёт текст записи, а ошибка буфера показывается в панели", async () => {
    const storage = createStorage();
    await seedConflict(storage, FIRST_ID, FIRST_TEXT, 1_000);
    const writeText = vi.fn(async () => undefined);
    renderBar({
      storage,
      clipboard: { writeText },
    });
    const alert = await screen.findByRole("alert", {
      name: "Запись не отправлена",
    });
    fireEvent.click(
      within(alert).getByRole("button", { name: OUTBOX_CONFLICT_COPY_LABEL }),
    );
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith(FIRST_TEXT);
    });
    expect(within(alert).queryByRole("status")).toBeNull();
    expect((await storage.list(OWNER_SCOPE))[0]?.status).toBe("conflict");
  });

  it("ошибка буфера показывает русский текст в панели и не удаляет запись", async () => {
    const storage = createStorage();
    await seedConflict(storage, FIRST_ID, FIRST_TEXT, 1_000);
    renderBar({
      storage,
      clipboard: {
        writeText: () => Promise.reject(new Error("clipboard denied")),
      },
    });
    const alert = await screen.findByRole("alert", {
      name: "Запись не отправлена",
    });
    fireEvent.click(
      within(alert).getByRole("button", { name: OUTBOX_CONFLICT_COPY_LABEL }),
    );
    await waitFor(() => {
      expect(within(alert).getByRole("status")).toHaveTextContent(
        OUTBOX_COPY_FAILED_MESSAGE,
      );
    });
    expect((await storage.list(OWNER_SCOPE))[0]?.status).toBe("conflict");
  });

  it("«Повторить» снова получает 409, показывает ошибку и не теряет запись", async () => {
    const storage = createStorage();
    await seedConflict(storage, FIRST_ID, FIRST_TEXT, 1_000);
    const fetchImpl = (async () =>
      apiError(409, "conflict", "Запись устарела.")) as typeof fetch;
    const client = new ApiClient({
      getInitData: () => TEST_INIT_DATA,
      fetchImpl,
    });
    renderBar({ storage, client });
    const alert = await screen.findByRole("alert", {
      name: "Запись не отправлена",
    });
    fireEvent.click(
      within(alert).getByRole("button", { name: OUTBOX_CONFLICT_RETRY_LABEL }),
    );
    await waitFor(() => {
      expect(within(alert).getByRole("status")).toHaveTextContent(
        OUTBOX_RETRY_STILL_CONFLICT_MESSAGE,
      );
    });
    expect((await storage.list(OWNER_SCOPE))[0]?.status).toBe("conflict");
    expect(conflictAlert()).toBeInTheDocument();
  });
});

/**
 * e2e TMA (T-020, T-033): ИИ-правка главы на «Столе».
 *
 * Инструкция уходит в реальный `/api/edits/audio|text`, предпросмотр читается
 * из `GET /api/edits/:id`, решение — `apply`/`reject`/`undo`. Проверено:
 * до решения текст не меняется, «Применить» меняет его, «Отменить» в тосте
 * возвращает `before_text`, `/edits/:editId` возобновляет предпросмотр,
 * сохраняет область абзаца и после отказа возвращает к инструкции, а
 * устаревший/уже решённый план объясняется по-русски без изменения текста.
 */
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import {
  EDIT_PARAGRAPH_NOT_FOUND_MESSAGE,
  EDIT_SCOPE_VIOLATION_MESSAGE,
} from "../../../src/api/contracts.js";
import { buildEditPlan } from "../../../src/domain/edit-plan.js";
import { ApiClient } from "../api/client";
import {
  AI_EDIT_APPLY_LABEL,
  AI_EDIT_AFTER_LABEL,
  AI_EDIT_APPLIED_TOAST,
  AI_EDIT_BEFORE_LABEL,
  AI_EDIT_CANCEL_LABEL,
  AI_EDIT_EMPTY,
  AI_EDIT_FIELD_LABEL,
  AI_EDIT_RECORD_START,
  AI_EDIT_RECORD_STOP,
  AI_EDIT_REBUILD_LABEL,
  AI_EDIT_TAB_TEXT,
  AI_EDIT_UNDO_DONE_TOAST,
  AI_EDIT_UNDO_LABEL,
} from "../desk/AiEditOverlay";
import { PATHS } from "../paths";
import {
  applyEditViaApi,
  chapterText,
  chapterTextBlock,
  dictateTextViaApi,
  expectApiFailure,
  expectCleanLogs,
  idempotencyHeaders,
  occurrences,
  proposeEditViaApi,
  seedBookWithChapter,
} from "./e2e-helpers";
import {
  ALICE_FIRST_NAME,
  ALICE_TELEGRAM_ID,
  ALICE_USERNAME,
  createLoopbackFetch,
  openTma,
  useTmaFixture,
  type TmaE2EFixture,
} from "./e2e-harness";

const CHAPTER_TEXT = "Первый абзац.\n\nВторой абзац длинный.\n\nТретий абзац.";
const SECOND_PARAGRAPH = "Второй абзац длинный.";
const EDITED_PARAGRAPH = "Второй абзац короткий.";
const EDIT_SUMMARY = "Сокращает второй абзац.";
const EDIT_INSTRUCTION = "Сократи второй абзац";
const ADDITION = "Дописано после правки.";
const INVALID_PARAGRAPH_INSTRUCTION = "Сократи несуществующий абзац";
const SCOPE_INSTRUCTION = "Сократи только второй абзац";
const STALE_INSTRUCTION = "Сократи второй абзац после дополнения";

const fixture = useTmaFixture();

async function seedChapter(f: TmaE2EFixture): Promise<string> {
  const { chapterId } = await seedBookWithChapter(
    f.aliceClient,
    "Повесть",
    "Глава первая",
  );
  await dictateTextViaApi(f.aliceClient, CHAPTER_TEXT);
  return chapterId;
}

function shortenPlan(f: TmaE2EFixture, text = EDITED_PARAGRAPH): void {
  f.script.plan = async (input) =>
    buildEditPlan({
      summary: EDIT_SUMMARY,
      operations: [{ type: "shorten_paragraph", paragraphIndex: 1, text }],
      chapterText: input.chapterText,
    });
}

interface RecordedCall {
  readonly method: string;
  readonly path: string;
  readonly body: string | null;
  status: number;
}

/** Клиент с записью запросов и id предложенных правок из ответов API. */
function createRecordingClient(f: TmaE2EFixture, initData: string) {
  const loopback = createLoopbackFetch("https://tma.example.test");
  const calls: RecordedCall[] = [];
  const editIds: string[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(String(input));
    const method = (init.method ?? "GET").toUpperCase();
    const path = `${url.pathname}${url.search}`;
    const body = typeof init.body === "string" ? init.body : null;
    const entry: RecordedCall = { method, path, body, status: 0 };
    calls.push(entry);
    const response = await loopback(`${f.server.baseUrl}${path}`, init);
    entry.status = response.status;
    if (method === "POST" && url.pathname === "/api/edits/text") {
      const text = await response.text();
      try {
        const parsed = JSON.parse(text) as { editId?: string };
        if (typeof parsed.editId === "string") {
          editIds.push(parsed.editId);
        }
      } catch {
        // Ошибка не JSON — id правки не нужен сценарию.
      }
    }
    return response;
  }) as typeof fetch;
  const client = new ApiClient({
    baseUrl: f.server.baseUrl,
    getInitData: () => initData,
    fetchImpl,
  });
  return { client, calls, editIds };
}

async function openTextPreview(
  user: ReturnType<typeof userEvent.setup>,
  dialog: HTMLElement,
): Promise<void> {
  await user.click(await within(dialog).findByRole("tab", { name: AI_EDIT_TAB_TEXT }));
  await user.type(
    within(dialog).getByRole("textbox", { name: AI_EDIT_FIELD_LABEL }),
    SCOPE_INSTRUCTION,
  );
  await user.click(
    within(dialog).getByRole("button", { name: AI_EDIT_APPLY_LABEL }),
  );
  await within(dialog).findByText(EDITED_PARAGRAPH);
}

describe("e2e TMA: правка главы", () => {
  it("голосовая правка показывает «До»/«После», «Применить» меняет текст, «Отменить» возвращает before_text", async () => {
    const f = fixture();
    const user = userEvent.setup();
    const chapterId = await seedChapter(f);
    shortenPlan(f);
    f.script.transcripts.push(EDIT_INSTRUCTION);
    const before = (await chapterText(f.aliceClient, chapterId)).chapter.text;
    expect(before).toBe(CHAPTER_TEXT);

    const view = openTma({
      fixture: f,
      initialEntries: [PATHS.edit(chapterId)],
    });
    const dialog = await screen.findByRole("dialog", { name: "ИИ-правка" });
    await user.click(
      await within(dialog).findByRole("button", { name: AI_EDIT_RECORD_START }),
    );
    await user.click(
      await within(dialog).findByRole("button", { name: AI_EDIT_RECORD_STOP }),
    );

    await within(dialog).findByText(SECOND_PARAGRAPH);
    expect(within(dialog).getByText(EDITED_PARAGRAPH)).toBeInTheDocument();
    expect(within(dialog).getByText(AI_EDIT_BEFORE_LABEL)).toBeInTheDocument();
    expect(within(dialog).getByText(AI_EDIT_AFTER_LABEL)).toBeInTheDocument();
    expect(
      Array.from(dialog.querySelectorAll(".ai-edit__card-text")).map(
        (node) => node.textContent,
      ),
    ).toEqual([SECOND_PARAGRAPH, EDITED_PARAGRAPH]);
    // До решения текст главы не изменился.
    expect((await chapterText(f.aliceClient, chapterId)).chapter.text).toBe(before);

    await user.click(within(dialog).getByRole("button", { name: AI_EDIT_APPLY_LABEL }));
    const afterApply = `Первый абзац.\n\n${EDITED_PARAGRAPH}\n\nТретий абзац.`;
    await waitFor(() => {
      expect(view.router.state.location.pathname).toBe(PATHS.chapter(chapterId));
    });
    await waitFor(() => {
      expect(chapterTextBlock().textContent).toBe(afterApply);
    });
    expect((await chapterText(f.aliceClient, chapterId)).chapter.text).toBe(
      afterApply,
    );

    // Тост «Глава поправлена» с «Отменить»: сервер возвращает before_text.
    expect(await screen.findByText(AI_EDIT_APPLIED_TOAST)).toBeInTheDocument();
    await user.click(
      await screen.findByRole("button", { name: AI_EDIT_UNDO_LABEL }),
    );
    await waitFor(() => {
      expect(chapterTextBlock().textContent).toBe(CHAPTER_TEXT);
    });
    expect(await screen.findByText(AI_EDIT_UNDO_DONE_TOAST)).toBeInTheDocument();
    expect((await chapterText(f.aliceClient, chapterId)).chapter.text).toBe(
      CHAPTER_TEXT,
    );
    expect(f.uploader.requests).toHaveLength(1);
    expect(f.asr.calls).toHaveLength(1);
    expectCleanLogs(
      f,
      [
        CHAPTER_TEXT,
        SECOND_PARAGRAPH,
        EDITED_PARAGRAPH,
        EDIT_SUMMARY,
        EDIT_INSTRUCTION,
        "Повесть",
        "Глава первая",
        ALICE_FIRST_NAME,
        ALICE_USERNAME,
        String(ALICE_TELEGRAM_ID),
      ],
      [f.aliceInitData],
    );
  });

  it("отказ, устаревший план и повторное решение по /edits/:editId не меняют текст молча", async () => {
    const f = fixture();
    const user = userEvent.setup();
    const chapterId = await seedChapter(f);
    shortenPlan(f);
    const view = openTma({
      fixture: f,
      initialEntries: [PATHS.chapter(chapterId)],
    });
    await screen.findByRole("dialog", { name: "Глава первая" });

    // «Отмена» на восстановленном предпросмотре: reject, текст не меняется.
    const rejected = await proposeEditViaApi(f.aliceClient, EDIT_INSTRUCTION);
    await view.router.navigate(PATHS.editPreview(rejected.editId));
    let dialog = await screen.findByRole("dialog", { name: "ИИ-правка" });
    expect(await within(dialog).findByText(SECOND_PARAGRAPH)).toBeInTheDocument();
    expect(within(dialog).getByText(EDITED_PARAGRAPH)).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: AI_EDIT_CANCEL_LABEL }));
    await waitFor(() => {
      expect(view.router.state.location.pathname).not.toBe(
        PATHS.editPreview(rejected.editId),
      );
    });
    expect((await chapterText(f.aliceClient, chapterId)).chapter.text).toBe(
      CHAPTER_TEXT,
    );

    // Устаревший план: после предложения глава изменилась.
    await view.router.navigate(PATHS.chapter(chapterId));
    await screen.findByRole("dialog", { name: "Глава первая" });
    const stale = await proposeEditViaApi(f.aliceClient, EDIT_INSTRUCTION);
    await dictateTextViaApi(f.aliceClient, ADDITION);
    const staleText = (await chapterText(f.aliceClient, chapterId)).chapter.text;
    expect(occurrences(staleText, ADDITION)).toBe(1);
    await view.router.navigate(PATHS.editPreview(stale.editId));
    dialog = await screen.findByRole("dialog", { name: "ИИ-правка" });
    expect(await within(dialog).findByText(SECOND_PARAGRAPH)).toBeInTheDocument();
    expect(within(dialog).getByText(EDITED_PARAGRAPH)).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: AI_EDIT_APPLY_LABEL }));
    expect(
      await within(dialog).findByText(
        "Глава изменилась после предпросмотра. Постройте правку заново.",
      ),
    ).toBeInTheDocument();
    expect(within(dialog).getByText(EDITED_PARAGRAPH)).toBeInTheDocument();
    expect((await chapterText(f.aliceClient, chapterId)).chapter.text).toBe(
      staleText,
    );

    // Повторное решение: правка уже применена сервером, повтор — 409.
    const decided = await proposeEditViaApi(f.aliceClient, EDIT_INSTRUCTION);
    const applied = await applyEditViaApi(f.aliceClient, decided.editId);
    expect(applied.kind).toBe("applied");
    const afterDecision = applied.chapter.text;
    await expectApiFailure(
      applyEditViaApi(f.aliceClient, decided.editId),
      409,
      "edit_already_decided",
    );
    view.unmount();
    openTma({
      fixture: f,
      initialEntries: [PATHS.editPreview(decided.editId)],
    });
    dialog = await screen.findByRole("dialog", { name: "ИИ-правка" });
    expect(await within(dialog).findByText(EDITED_PARAGRAPH)).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: AI_EDIT_APPLY_LABEL }));
    expect(
      await within(dialog).findByText("Решение по правке уже принято."),
    ).toBeInTheDocument();
    expect(within(dialog).getByText(EDITED_PARAGRAPH)).toBeInTheDocument();
    expect((await chapterText(f.aliceClient, chapterId)).chapter.text).toBe(
      afterDecision,
    );
    expect(occurrences(afterDecision, EDITED_PARAGRAPH)).toBe(1);
    expectCleanLogs(
      f,
      [
        CHAPTER_TEXT,
        SECOND_PARAGRAPH,
        EDITED_PARAGRAPH,
        EDIT_SUMMARY,
        EDIT_INSTRUCTION,
        ADDITION,
        "Повесть",
        "Глава первая",
        ALICE_FIRST_NAME,
        ALICE_USERNAME,
        String(ALICE_TELEGRAM_ID),
      ],
      [f.aliceInitData],
    );
  });

  it("область абзаца сохраняется при /edits/:editId: отказ возвращает к инструкции, а stale даёт построить правку заново и применить", async () => {
    const f = fixture();
    const user = userEvent.setup();
    const chapterId = await seedChapter(f);
    shortenPlan(f);
    const recorder = createRecordingClient(f, f.aliceInitData);
    const view = openTma({
      fixture: f,
      client: recorder.client,
      initialEntries: [PATHS.editParagraph(chapterId, 1)],
    });
    let dialog = await screen.findByRole("dialog", { name: "ИИ-правка" });
    await openTextPreview(user, dialog);
    expect(recorder.editIds).toHaveLength(1);
    const firstEditId = recorder.editIds[0]!;
    const proposeCall = recorder.calls.find(
      (call) => call.method === "POST" && call.path === "/api/edits/text",
    );
    expect(JSON.parse(proposeCall?.body ?? "{}")).toEqual({
      instruction: SCOPE_INSTRUCTION,
      paragraphIndex: 1,
    });
    expect((await chapterText(f.aliceClient, chapterId)).chapter.text).toBe(
      CHAPTER_TEXT,
    );

    // «Перезагрузка» /edits/:editId восстанавливает предпросмотр и область.
    view.unmount();
    const reloaded = openTma({
      fixture: f,
      client: recorder.client,
      initialEntries: [PATHS.editPreview(firstEditId)],
    });
    dialog = await screen.findByRole("dialog", { name: "ИИ-правка" });
    expect(await within(dialog).findByText(SECOND_PARAGRAPH)).toBeInTheDocument();
    expect(within(dialog).getByText(EDITED_PARAGRAPH)).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: AI_EDIT_CANCEL_LABEL }));
    await waitFor(() => {
      expect(reloaded.router.state.location.pathname).toBe(
        `/chapters/${chapterId}/edit`,
      );
      expect(reloaded.router.state.location.search).toBe("?paragraph=1");
    });
    await screen.findByRole("tab", { name: AI_EDIT_TAB_TEXT });
    dialog = screen.getByRole("dialog", { name: "ИИ-правка" });
    expect((await chapterText(f.aliceClient, chapterId)).chapter.text).toBe(
      CHAPTER_TEXT,
    );

    // Новая правка той же области; глава меняется после предпросмотра.
    await user.click(within(dialog).getByRole("tab", { name: AI_EDIT_TAB_TEXT }));
    await user.type(
      within(dialog).getByRole("textbox", { name: AI_EDIT_FIELD_LABEL }),
      STALE_INSTRUCTION,
    );
    await user.click(within(dialog).getByRole("button", { name: AI_EDIT_APPLY_LABEL }));
    expect(await within(dialog).findByText(EDITED_PARAGRAPH)).toBeInTheDocument();
    await waitFor(() => {
      expect(recorder.editIds).toHaveLength(2);
    });
    const secondEditId = recorder.editIds[1]!;
    await dictateTextViaApi(f.aliceClient, ADDITION);
    const staleText = (await chapterText(f.aliceClient, chapterId)).chapter.text;

    reloaded.unmount();
    const staleView = openTma({
      fixture: f,
      client: recorder.client,
      initialEntries: [PATHS.editPreview(secondEditId)],
    });
    dialog = await screen.findByRole("dialog", { name: "ИИ-правка" });
    expect(await within(dialog).findByText(EDITED_PARAGRAPH)).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: AI_EDIT_APPLY_LABEL }));
    expect(
      await within(dialog).findByText(
        "Глава изменилась после предпросмотра. Постройте правку заново.",
      ),
    ).toBeInTheDocument();
    expect((await chapterText(f.aliceClient, chapterId)).chapter.text).toBe(
      staleText,
    );
    await user.click(
      within(dialog).getByRole("button", { name: AI_EDIT_REBUILD_LABEL }),
    );
    await waitFor(() => {
      expect(staleView.router.state.location.pathname).toBe(
        `/chapters/${chapterId}/edit`,
      );
      expect(staleView.router.state.location.search).toBe("?paragraph=1");
    });
    await screen.findByRole("tab", { name: AI_EDIT_TAB_TEXT });
    dialog = screen.getByRole("dialog", { name: "ИИ-правка" });
    await user.click(within(dialog).getByRole("tab", { name: AI_EDIT_TAB_TEXT }));
    await user.type(
      within(dialog).getByRole("textbox", { name: AI_EDIT_FIELD_LABEL }),
      STALE_INSTRUCTION,
    );
    await user.click(within(dialog).getByRole("button", { name: AI_EDIT_APPLY_LABEL }));
    expect(await within(dialog).findByText(EDITED_PARAGRAPH)).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: AI_EDIT_APPLY_LABEL }));
    const expected = `Первый абзац.\n\n${EDITED_PARAGRAPH}\n\nТретий абзац.\n\n${ADDITION}`;
    await waitFor(() => {
      expect(staleView.router.state.location.pathname).toBe(
        PATHS.chapter(chapterId),
      );
    });
    await waitFor(() => {
      expect(chapterTextBlock().textContent).toBe(expected);
    });
    const finalText = (await chapterText(f.aliceClient, chapterId)).chapter.text;
    expect(finalText).toBe(expected);
    expect(occurrences(finalText, EDITED_PARAGRAPH)).toBe(1);
    expect(occurrences(finalText, ADDITION)).toBe(1);
    expect(occurrences(finalText, SECOND_PARAGRAPH)).toBe(0);
    expectCleanLogs(
      f,
      [
        CHAPTER_TEXT,
        SECOND_PARAGRAPH,
        EDITED_PARAGRAPH,
        EDIT_SUMMARY,
        EDIT_INSTRUCTION,
        STALE_INSTRUCTION,
        ADDITION,
        "Повесть",
        "Глава первая",
        ALICE_FIRST_NAME,
        ALICE_USERNAME,
        String(ALICE_TELEGRAM_ID),
      ],
      [f.aliceInitData],
    );
  });

  it("невалидный абзац не уходит на сервер из UI, а API отвечает 400/422 и не меняет главу", async () => {
    const f = fixture();
    const chapterId = await seedChapter(f);
    const recorder = createRecordingClient(f, f.aliceInitData);
    openTma({
      fixture: f,
      client: recorder.client,
      initialEntries: [PATHS.editParagraph(chapterId, 99)],
    });
    const dialog = await screen.findByRole("dialog", { name: "ИИ-правка" });
    expect(await within(dialog).findByText(AI_EDIT_EMPTY)).toBeInTheDocument();
    expect(
      recorder.calls.some((call) => call.path.startsWith("/api/edits")),
    ).toBe(false);

    // Прямой API: 400 invalid_paragraph и 422 scope_violation.
    const invalid = await expectApiFailure(
      f.aliceClient.post(
        "/api/edits/text",
        { instruction: INVALID_PARAGRAPH_INSTRUCTION, paragraphIndex: 99 },
        { headers: idempotencyHeaders() },
      ),
      400,
      "invalid_paragraph",
    );
    expect(invalid.message).toBe(EDIT_PARAGRAPH_NOT_FOUND_MESSAGE);

    f.script.plan = async (input) =>
      buildEditPlan({
        summary: EDIT_SUMMARY,
        operations: [
          { type: "shorten_paragraph", paragraphIndex: 0, text: "Первый абзац." },
        ],
        chapterText: input.chapterText,
      });
    const violation = await expectApiFailure(
      f.aliceClient.post(
        "/api/edits/text",
        { instruction: SCOPE_INSTRUCTION, paragraphIndex: 1 },
        { headers: idempotencyHeaders() },
      ),
      422,
      "scope_violation",
    );
    expect(violation.message).toBe(EDIT_SCOPE_VIOLATION_MESSAGE);
    expect((await chapterText(f.aliceClient, chapterId)).chapter.text).toBe(
      CHAPTER_TEXT,
    );
    expectCleanLogs(
      f,
      [
        CHAPTER_TEXT,
        SECOND_PARAGRAPH,
        EDIT_SUMMARY,
        INVALID_PARAGRAPH_INSTRUCTION,
        SCOPE_INSTRUCTION,
        "Повесть",
        "Глава первая",
        ALICE_FIRST_NAME,
        ALICE_USERNAME,
        String(ALICE_TELEGRAM_ID),
      ],
      [f.aliceInitData],
    );
  });
});

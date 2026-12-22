/**
 * API прикрепления листа и отката операций «Стола»
 * (specs/011-sofia-desk/plan.md §2.7, T-023).
 *
 * Тонкая обёртка над `ApiClient`: пути и обязательный `Idempotency-Key`
 * живут здесь, а экраны не собирают URL и заголовки вручную. Типы запросов и
 * ответов берутся из общих контрактов (`import type`, без серверного кода).
 */
import type {
  AttachSheetResponse,
  AttachmentRequest,
  UndoOperationResponse,
} from "@contracts";
import {
  IDEMPOTENCY_HEADER,
  type ApiClient,
  type RequestOptions,
} from "./client";

export const ATTACHMENTS_PATH = "/api/attachments";
export const OPERATIONS_PATH = "/api/operations";

/** `POST /api/attachments`: лист прикрепляется к главе/новой главе/книге. */
export function attachmentsPath(): string {
  return ATTACHMENTS_PATH;
}

/** `POST /api/operations/:operationId/undo`: откат операции владельца. */
export function operationUndoPath(operationId: string): string {
  return `${OPERATIONS_PATH}/${encodeURIComponent(operationId)}/undo`;
}

export interface AttachmentsApi {
  /**
   * `POST /api/attachments` с `{ textId, variant, target }` и обязательным
   * `Idempotency-Key`: повтор с тем же ключом возвращает прежний ответ и не
   * дописывает абзацы второй раз.
   */
  attach(
    input: AttachmentRequest,
    idempotencyKey: string,
    options?: RequestOptions,
  ): Promise<AttachSheetResponse>;
  /**
   * `POST /api/operations/:operationId/undo` с обязательным
   * `Idempotency-Key`: возвращает лист в ленту и откатывает абзацы/сущности
   * операции, если после неё не было изменений.
   */
  undo(
    operationId: string,
    idempotencyKey: string,
    options?: RequestOptions,
  ): Promise<UndoOperationResponse>;
}

export function createAttachmentsApi(client: ApiClient): AttachmentsApi {
  return {
    attach: (input, idempotencyKey, options = {}) =>
      client.post<AttachSheetResponse>(
        attachmentsPath(),
        {
          textId: input.textId,
          variant: input.variant,
          target: input.target,
        },
        {
          ...options,
          headers: { [IDEMPOTENCY_HEADER]: idempotencyKey },
        },
      ),
    undo: (operationId, idempotencyKey, options = {}) =>
      client.post<UndoOperationResponse>(
        operationUndoPath(operationId),
        undefined,
        {
          ...options,
          headers: { [IDEMPOTENCY_HEADER]: idempotencyKey },
        },
      ),
  };
}

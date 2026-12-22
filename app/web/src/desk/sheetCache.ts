import type { QueryClient } from "@tanstack/react-query";
import type {
  DictationTextDetail,
  DictationTextDetailResponse,
  DictationTextListItem,
  DictationTextsListResponse,
} from "@contracts";
import {
  dictationTextQueryKey,
  dictationTextsListQueryKey,
  dictationTextsQueryKey,
} from "../api/dictation-texts";

/** Префикс кэша поиска «Стола»: `["search", q]`. */
export const SHEET_SEARCH_QUERY_KEY = ["search"] as const;

/**
 * Обновление кэшей листов «Стола» после действий ленты (T-019) и «Готово»
 * записи (T-021).
 *
 * Повторяет проверенные правила «Черновиков» (DraftSheet): ответ мутации
 * (`format`) кладётся в списки с любым поисковым запросом по префиксу
 * `["dictation-texts"]` и в детали записи, чтобы карточка сразу показала новый
 * статус без ожидания `GET`; затем списки инвалидируются по тому же префиксу.
 * Тексты и служебные поля не логируются и в кэш сверх DTO не попадают.
 */
/** Предел превью листа в списке (паритет с серверным `preview`). */
export const SHEET_PREVIEW_MAX_CHARS = 200;

function rawTextPreview(rawText: string): string {
  const characters = [...rawText];
  if (characters.length <= SHEET_PREVIEW_MAX_CHARS) {
    return rawText;
  }
  return characters.slice(0, SHEET_PREVIEW_MAX_CHARS).join("");
}

/** Элемент списка из деталей только что созданного/закрытого листа. */
export function finishedSheetListItem(
  text: DictationTextDetail,
): DictationTextListItem {
  return {
    id: text.id,
    title: text.title,
    state: text.state,
    formatStatus: text.formatStatus,
    preview: rawTextPreview(text.rawText),
    hasFormatted:
      text.formattedText !== null && text.formattedText.trim() !== "",
    target: text.target,
    createdAt: text.createdAt,
    updatedAt: text.updatedAt,
  };
}

/**
 * Кладёт листы, созданные «Готово», первыми в ленту «Сегодня» (до ответа
 * `GET /api/dictation/texts`) и в детали, сохраняя порядок `queued`/`ready`
 * для мгновенного показа карточки «форматируется…» или времени.
 */
export function putFinishedSheets(
  queryClient: QueryClient,
  sheets: readonly DictationTextDetail[],
): void {
  if (sheets.length === 0) {
    return;
  }
  for (const text of sheets) {
    queryClient.setQueryData<DictationTextDetailResponse>(
      dictationTextQueryKey(text.id),
      { text },
    );
  }
  const incoming = [...sheets].reverse().map(finishedSheetListItem);
  const incomingIds = new Set(incoming.map((item) => item.id));
  queryClient.setQueryData<DictationTextsListResponse>(
    dictationTextsListQueryKey(""),
    (current) => {
      const existing = (current?.items ?? []).filter(
        (item) => !incomingIds.has(item.id),
      );
      return { items: [...incoming, ...existing] };
    },
  );
}

export function sheetListItemFromDetail(
  item: DictationTextListItem,
  text: DictationTextDetail,
): DictationTextListItem {
  return {
    ...item,
    title: text.title,
    state: text.state,
    formatStatus: text.formatStatus,
    hasFormatted:
      text.formattedText !== null && text.formattedText.trim() !== "",
    target: text.target,
    updatedAt: text.updatedAt,
  };
}

/** Точечно обновляет лист во всех списках и его деталях по ответу сервера. */
export function applySheetUpdate(
  queryClient: QueryClient,
  text: DictationTextDetail,
): void {
  queryClient.setQueriesData<DictationTextsListResponse>(
    { queryKey: dictationTextsQueryKey },
    (current) => {
      if (!current) {
        return current;
      }
      return {
        items: current.items.map((entry) =>
          entry.id === text.id ? sheetListItemFromDetail(entry, text) : entry,
        ),
      };
    },
  );
  queryClient.setQueryData<DictationTextDetailResponse>(
    dictationTextQueryKey(text.id),
    { text },
  );
}

/** Инвалидация списков и счётчика листов по общему префиксу. */
export function invalidateSheets(queryClient: QueryClient): void {
  void queryClient.invalidateQueries({ queryKey: dictationTextsQueryKey });
}

/** Инвалидация списков листов и поиска после правки/повтора/удаления листа. */
export function invalidateSheetQueries(queryClient: QueryClient): void {
  void queryClient.invalidateQueries({ queryKey: dictationTextsQueryKey });
  void queryClient.invalidateQueries({ queryKey: SHEET_SEARCH_QUERY_KEY });
}

/** Убирает лист из всех списков и кэша деталей после успешного удаления. */
export function removeSheetFromCaches(
  queryClient: QueryClient,
  textId: string,
): void {
  queryClient.setQueriesData<DictationTextsListResponse>(
    { queryKey: dictationTextsQueryKey },
    (current) => {
      if (!current) {
        return current;
      }
      return {
        items: current.items.filter((entry) => entry.id !== textId),
      };
    },
  );
  queryClient.removeQueries({ queryKey: dictationTextQueryKey(textId) });
}

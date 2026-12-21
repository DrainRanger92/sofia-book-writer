/**
 * Рендер шторки «Правка главы» и предпросмотра в тестах (010/T-012).
 *
 * Шторка живёт поверх настоящего `ChapterScreen` на маршрутах приложения:
 * `/chapters/:id/edit`, `/edits/:editId` и `/chapters/:id` используют один и
 * тот же экран, поэтому тест проверяет фактические переходы, кэши главы и
 * структуры и перезагрузку `/edits/:id`. Сеть не используется: экран получает
 * `ApiClient` с фейковым `fetchImpl` (`FakeEditServer`) и общий ответ сессии,
 * а порты записи и загрузки подставляются пропсами.
 */
import { QueryClientProvider } from "@tanstack/react-query";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { render } from "@testing-library/react";
import type { ChapterStructure } from "@contracts";
import { ApiClient } from "../api/client";
import { ApiClientProvider } from "../api/context";
import { createAppQueryClient, queryKeys } from "../api/query";
import type { AudioUploader } from "../api/upload";
import type { VoiceRecorder } from "../media/recorder";
import { ChapterScreen } from "../screens/ChapterScreen";
import type { TelegramContext } from "../telegram/adapter";
import { TelegramProvider } from "../telegram/context";
import { fakeTelegram, TEST_INIT_DATA } from "./fakes";
import type { FakeEditServer } from "./edit-fakes";
import { withTestSession } from "./session";

export interface RenderEditOptions {
  server: FakeEditServer;
  /** Путь открытия; по умолчанию `/chapters/<глава сервера>/edit`. */
  path?: string;
  recorder?: VoiceRecorder;
  uploader?: AudioUploader;
  telegram?: TelegramContext;
  /** Готовая структура книги: предзаполняет кэш для проверок apply/undo. */
  structure?: ChapterStructure;
}

export interface RenderedEdit {
  telegram: TelegramContext;
  router: ReturnType<typeof createMemoryRouter>;
  queryClient: ReturnType<typeof createAppQueryClient>;
}

function renderTree(
  options: RenderEditOptions,
  initialEntries: string[],
): RenderedEdit {
  const telegram = options.telegram ?? fakeTelegram(TEST_INIT_DATA);
  const client = new ApiClient({
    getInitData: () => telegram.initData,
    fetchImpl: withTestSession(options.server.fetch as typeof fetch),
  });
  const queryClient = createAppQueryClient();
  if (options.structure) {
    queryClient.setQueryData(
      queryKeys.structure(options.structure.book.id),
      options.structure,
    );
  }
  const screenElement = (
    <ChapterScreen
      editRecorder={options.recorder}
      editUploader={options.uploader}
    />
  );
  const router = createMemoryRouter(
    [
      { path: "/", element: screenElement },
      { path: "/chapters/:chapterId", element: screenElement },
      { path: "/chapters/:chapterId/edit", element: screenElement },
      { path: "/edits/:editId", element: screenElement },
      { path: "/books", element: <p>Книги</p> },
      { path: "/toc", element: <p>Оглавление</p> },
    ],
    { initialEntries },
  );
  render(
    <TelegramProvider context={telegram}>
      <ApiClientProvider client={client}>
        <QueryClientProvider client={queryClient}>
          <RouterProvider router={router} />
        </QueryClientProvider>
      </ApiClientProvider>
    </TelegramProvider>,
  );
  return { telegram, router, queryClient };
}

/** Открывает шторку «Правка главы» или её предпросмотр на настоящем ChapterScreen. */
export function renderEdit(options: RenderEditOptions): RenderedEdit {
  const chapterId = options.server.chapters[0]?.id ?? "";
  return renderTree(
    options,
    [options.path ?? `/chapters/${chapterId}/edit`],
  );
}

/** Открывает предпросмотр сохранённой правки по `/edits/:editId`. */
export function renderPreview(options: RenderEditOptions): RenderedEdit {
  return renderTree(options, [
    options.path ?? `/edits/${options.server.editId}`,
  ]);
}

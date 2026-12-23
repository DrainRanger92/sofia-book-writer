import { useEffect, useMemo, useState, type ReactNode } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider, createBrowserRouter } from "react-router-dom";
import { onUnauthorized, type ApiClient } from "./api/client";
import { ApiClientProvider } from "./api/context";
import { createAppQueryClient } from "./api/query";
import { OpenFromBotScreen } from "./screens/OpenFromBotScreen";
import { routes } from "./routes";
import {
  applyViewportHeightCssVariable,
  getTelegramContext,
  type TelegramContext,
} from "./telegram/adapter";
import { TelegramProvider, useTelegram } from "./telegram/context";
import { LampProvider } from "./theme/context";
import {
  attachMicrophoneSessionLifecycle,
  getDefaultMicrophoneSession,
  type MicrophoneSession,
} from "./media/microphoneSession";
import {
  MicrophoneSessionProvider,
} from "./media/microphoneContext";

/**
 * Применяет высоту из `viewportStableHeight` к корневому контейнеру «Стола»:
 * CSS-переменная `--viewport-stable-height` заменяет `100dvh`, а при
 * отсутствующем/невалидном значении снимается и работает fallback `100dvh`.
 */
function ViewportHeightSync(): null {
  const { viewportStableHeight } = useTelegram();
  useEffect(() => {
    applyViewportHeightCssVariable(viewportStableHeight);
    return () => {
      applyViewportHeightCssVariable(null);
    };
  }, [viewportStableHeight]);
  return null;
}

export interface AppProps {
  /** Адаптер для тестов и нативной оболочки; по умолчанию — из окна. */
  telegram?: TelegramContext;
  /** API-клиент для тестов/оболочки; по умолчанию — общий с `initData` адаптера. */
  client?: ApiClient | undefined;
  /** Общий на сеанс TMA менеджер микрофона (инъекция для тестов). */
  microphone?: MicrophoneSession | undefined;
}

/**
 * Корень приложения: Telegram-адаптер, API-клиент, кэш TanStack Query и
 * маршруты (specs/003-tma/plan.md §5.2).
 *
 * Без `initData` (приложение открыто не из Telegram или мост оболочки пуст)
 * показывается «Откройте из бота» и данные не запрашиваются вовсе. Если сервер
 * всё-таки ответил `401`, клиент уведомляет приложение, маршруты снимаются и
 * новые запросы к данным не уходят.
 */
export function App({ telegram, client, microphone }: AppProps): ReactNode {
  const adapter = useMemo(() => telegram ?? getTelegramContext(), [telegram]);
  const queryClient = useMemo(() => createAppQueryClient(), []);
  const router = useMemo(() => createBrowserRouter(routes), []);
  const microphoneSession = useMemo(
    () => microphone ?? getDefaultMicrophoneSession(),
    [microphone],
  );
  const [unauthorized, setUnauthorized] = useState(
    () => adapter.initData.trim() === "",
  );

  useEffect(() => {
    adapter.ready();
    // На поддерживаемом клиенте — полный экран, иначе адаптер сам делает
    // безопасный fallback на expand().
    adapter.requestFullscreen();
  }, [adapter]);

  useEffect(
    () =>
      onUnauthorized(() => {
        setUnauthorized(true);
      }),
    [],
  );

  // Поток микрофона живёт в пределах сеанса TMA: освобождается при уходе из
  // приложения (`pagehide`/размонтирование корня), но не при смене шторок.
  useEffect(
    () => attachMicrophoneSessionLifecycle(microphoneSession),
    [microphoneSession],
  );

  return (
    <LampProvider>
      <TelegramProvider context={adapter}>
        <MicrophoneSessionProvider session={microphoneSession}>
          <ViewportHeightSync />
          <ApiClientProvider client={client}>
            <QueryClientProvider client={queryClient}>
              {unauthorized ? <OpenFromBotScreen /> : <RouterProvider router={router} />}
            </QueryClientProvider>
          </ApiClientProvider>
        </MicrophoneSessionProvider>
      </TelegramProvider>
    </LampProvider>
  );
}

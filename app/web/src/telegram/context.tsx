import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import {
  TELEGRAM_EVENTS,
  applySafeAreaCssVariables,
  getTelegramContext,
  type SafeAreaInsets,
  type TelegramContext,
} from "./adapter";

/**
 * React-контекст адаптера Telegram. Экраны и компоненты берут `initData`,
 * safe-area и back-кнопку только отсюда и не знают, Telegram это, нативная
 * оболочка или браузер (specs/003-tma/plan.md §3, §5.4).
 *
 * При открытии провайдер применяет начальные safe-area к CSS-переменным
 * `--safe-*` на корне документа и подписывается на события
 * `fullscreenChanged`/`safeAreaChanged`/`contentSafeAreaChanged`/
 * `viewportChanged`; размер окна (`resize`) тоже перечитывает значения.
 * `viewportStableHeight` обновляется в контексте для высоты корневого
 * контейнера; при размонтировании подписки снимаются.
 *
 * Режим оформления (Evening Lamp по умолчанию / Daylight) не зависит от
 * Telegram `colorScheme` и `themeParams`: провайдер не пишет `data-theme`,
 * `data-lamp` и `meta[name="theme-color"]`, а палитру задают токены и
 * атрибут `data-lamp` на <html> (specs/009-tma-prototype-redesign/plan.md §3.1).
 */
const TelegramContextValue = createContext<TelegramContext | null>(null);

function sameSafeArea(a: SafeAreaInsets, b: SafeAreaInsets): boolean {
  return (
    a.top === b.top &&
    a.right === b.right &&
    a.bottom === b.bottom &&
    a.left === b.left
  );
}

export function useTelegram(): TelegramContext {
  return useContext(TelegramContextValue) ?? getTelegramContext();
}

export interface TelegramProviderProps {
  context?: TelegramContext;
  children: ReactNode;
}

export function TelegramProvider({
  context,
  children,
}: TelegramProviderProps): ReactNode {
  const base = useMemo(() => context ?? getTelegramContext(), [context]);
  const [safeArea, setSafeArea] = useState<SafeAreaInsets>(() => base.safeArea);
  const [viewportStableHeight, setViewportStableHeight] = useState<number>(
    () => base.viewportStableHeight,
  );

  useEffect(() => {
    const sync = (): void => {
      const nextSafeArea = base.safeArea;
      applySafeAreaCssVariables(nextSafeArea);
      setSafeArea((previous) =>
        sameSafeArea(previous, nextSafeArea) ? previous : nextSafeArea,
      );
      const nextViewportStableHeight = base.viewportStableHeight;
      setViewportStableHeight((previous) =>
        previous === nextViewportStableHeight
          ? previous
          : nextViewportStableHeight,
      );
    };
    sync();
    const unsubscribes = TELEGRAM_EVENTS.map((event) =>
      base.onEvent(event, sync),
    );
    const canResize = typeof window !== "undefined";
    if (canResize) {
      window.addEventListener("resize", sync);
    }
    return () => {
      for (const unsubscribe of unsubscribes) {
        unsubscribe();
      }
      if (canResize) {
        window.removeEventListener("resize", sync);
      }
    };
  }, [base]);

  const value = useMemo<TelegramContext>(
    () => ({ ...base, safeArea, viewportStableHeight }),
    [base, safeArea, viewportStableHeight],
  );

  return (
    <TelegramContextValue.Provider value={value}>
      {children}
    </TelegramContextValue.Provider>
  );
}

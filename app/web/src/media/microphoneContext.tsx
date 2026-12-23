/**
 * Провайдер общего на сеанс TMA менеджера микрофона (specs/014, T-005).
 *
 * `App` оборачивает дерево в провайдер и привязывает освобождение потока к
 * уходу из TMA; экраны/шторки берут сеанс через `useMicrophoneSession`, а в
 * изолированных тестах могут передать свой `microphone` пропом. Без
 * провайдера используется общий ленивый менеджер процесса (сеанса TMA).
 */
import {
  createContext,
  useContext,
  useMemo,
  type ReactNode,
} from "react";
import {
  getDefaultMicrophoneSession,
  type MicrophoneSession,
} from "./microphoneSession";

const MicrophoneSessionContext = createContext<MicrophoneSession | null>(null);

export interface MicrophoneSessionProviderProps {
  readonly session?: MicrophoneSession | undefined;
  readonly children: ReactNode;
}

export function MicrophoneSessionProvider({
  session,
  children,
}: MicrophoneSessionProviderProps): ReactNode {
  const value = useMemo(
    () => session ?? getDefaultMicrophoneSession(),
    [session],
  );
  return (
    <MicrophoneSessionContext.Provider value={value}>
      {children}
    </MicrophoneSessionContext.Provider>
  );
}

/** Общий сеанс микрофона: из провайдера или ленивый менеджер TMA. */
export function useMicrophoneSession(): MicrophoneSession {
  const context = useContext(MicrophoneSessionContext);
  return context ?? getDefaultMicrophoneSession();
}

/**
 * Тост «Стола» для шторок действий (T-027): в приложении вызов уходит в общий
 * слот `DeskScreen`, а при изолированном рендере (компонентный тест или
 * будущая оболочка) шторка сама показывает `ToastHost`, чтобы сообщения
 * «Выше некуда», «Глава поднята выше», «Глава перенесена…» не терялись.
 */
import { useCallback, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ToastHost, type ToastMessage } from "../components/ToastHost";
import type { PushDeskToast } from "./attachFlow";

export interface DeskToastController {
  readonly pushToast: PushDeskToast;
  readonly toastElement: ReactNode;
}

export function useDeskToast(onToast?: PushDeskToast): DeskToastController {
  const [localToast, setLocalToast] = useState<ToastMessage | null>(null);
  const seqRef = useRef(0);
  const onToastRef = useRef(onToast);
  onToastRef.current = onToast;

  const pushToast = useCallback<PushDeskToast>(
    (toast) => {
      if (onToastRef.current) {
        onToastRef.current(toast);
        return;
      }
      seqRef.current += 1;
      setLocalToast({ id: `desk-action-toast-${String(seqRef.current)}`, ...toast });
    },
    [],
  );

  const toastElement =
    onToast === undefined && localToast !== null && typeof document !== "undefined"
      ? createPortal(
          <ToastHost
            toast={localToast}
            onDismiss={(id) => {
              setLocalToast((current) => (current?.id === id ? null : current));
            }}
          />,
          document.body,
        )
      : null;

  return { pushToast, toastElement };
}

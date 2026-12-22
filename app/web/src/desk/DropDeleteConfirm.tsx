/**
 * Подтверждение удаления сущности после drop в корзину «Стола» (T-030, T-031).
 *
 * Единая панель `ConfirmBar` с «Удалить»/«Отмена» для главы и листа: фокус на
 * первом действии, Escape/отмена возвращают фокус на источник drop, ошибка
 * остаётся на месте для повтора.
 */
import { useEffect, useRef, type ReactNode, type RefObject } from "react";
import { ConfirmBar } from "../components/ConfirmBar";
import { useReturnFocus } from "./useReturnFocus";

export interface DropDeleteConfirmProps {
  readonly message: string;
  readonly confirmLabel: string;
  readonly cancelLabel: string;
  readonly pending: boolean;
  readonly error: string | null;
  readonly returnFocusRef: RefObject<HTMLElement | null>;
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
}

export function DropDeleteConfirm({
  message,
  confirmLabel,
  cancelLabel,
  pending,
  error,
  returnFocusRef,
  onConfirm,
  onCancel,
}: DropDeleteConfirmProps): ReactNode {
  const groupRef = useRef<HTMLDivElement | null>(null);
  const pendingRef = useRef(pending);
  const onCancelRef = useRef(onCancel);
  pendingRef.current = pending;
  onCancelRef.current = onCancel;

  useReturnFocus(true, returnFocusRef);

  useEffect(() => {
    const first = groupRef.current?.querySelector<HTMLElement>("button");
    first?.focus();
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") {
        return;
      }
      event.preventDefault();
      if (!pendingRef.current) {
        onCancelRef.current();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
    };
  }, []);

  return (
    <>
      <div ref={groupRef} className="sheet-drop-confirm">
        <ConfirmBar
          message={message}
          confirmLabel={confirmLabel}
          cancelLabel={cancelLabel}
          tone="danger"
          pending={pending}
          onConfirm={onConfirm}
          onCancel={onCancel}
        />
      </div>
      {error !== null ? (
        <p className="sheet-overlay__error" role="alert">
          {error}
        </p>
      ) : null}
    </>
  );
}

/**
 * Возврат фокуса на триггер после закрытия шторки «Стола» (T-027).
 *
 * `BottomSheet` уже возвращает фокус на активный элемент при открытии, но при
 * долгом нажатии/контекстном меню триггер мог не быть сфокусирован, а при
 * замене шторки (действия → перенос главы) или удалении триггера нужен
 * доступный запасной элемент. Хук запоминает переданный триггер (или активный
 * элемент) при открытии и возвращает на него фокус при закрытии/размонтировании;
 * если триггер исчез — фокусирует первый доступный элемент `main` или заголовок.
 */
import { useEffect, useRef, type RefObject } from "react";
import { focusAvailableFallback } from "./focusFallback";

function restoreFocus(trigger: HTMLElement | null): void {
  if (trigger && trigger.isConnected) {
    trigger.focus();
    return;
  }
  focusAvailableFallback();
}

interface FocusState {
  wasOpen: boolean;
  trigger: HTMLElement | null;
  restore: boolean;
}

export function useReturnFocus(
  open: boolean,
  returnFocusRef?: RefObject<HTMLElement | null> | undefined,
): void {  const stateRef = useRef<FocusState>({
    wasOpen: false,
    trigger: null,
    restore: false,
  });

  if (open && !stateRef.current.wasOpen) {
    const active =
      typeof document !== "undefined" &&
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    stateRef.current.trigger = returnFocusRef?.current ?? active;
    stateRef.current.restore = true;
  }
  stateRef.current.wasOpen = open;

  useEffect(() => {
    if (open || !stateRef.current.restore) {
      return;
    }
    stateRef.current.restore = false;
    restoreFocus(stateRef.current.trigger);
  }, [open]);

  useEffect(
    () => () => {
      if (!stateRef.current.restore) {
        return;
      }
      stateRef.current.restore = false;
      restoreFocus(stateRef.current.trigger);
    },
    [],
  );
}

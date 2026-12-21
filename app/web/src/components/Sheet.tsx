import type { ReactNode } from "react";
import { BottomSheet, type BottomSheetProps } from "./BottomSheet";

export interface SheetProps extends BottomSheetProps {}

/**
 * Нижняя шторка «Стола» поверх существующего `BottomSheet`: скругление
 * 24 px (`--radius-xl`), `role="dialog"`, `aria-modal`, `aria-labelledby`,
 * кнопка закрытия ≥44×44 px, закрытие фоном/Escape/кнопкой, фокус-ловушка,
 * возврат фокуса, блокировка прокрутки фона и safe-area. Презентационный
 * компонент без API и бизнес-логики: открытое состояние задаёт экран.
 */
export function Sheet(props: SheetProps): ReactNode {
  return <BottomSheet {...props} />;
}

export type OverlayProps = SheetProps;

/** Синоним `Sheet` для оверлеев «Стола» с тем же контрактом и поведением. */
export function Overlay(props: OverlayProps): ReactNode {
  return <BottomSheet {...props} />;
}

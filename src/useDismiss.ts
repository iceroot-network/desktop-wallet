import { useEffect } from "react";
import type { RefObject } from "react";

/**
 * Closes an open popover on Escape or on a pointer press outside `root`. `also`, when given, is a
 * second element that belongs to the popover, such as a box rendered elsewhere in the document: a
 * press inside it does not close the popover either.
 */
export function useDismiss(open: boolean, close: () => void, root: RefObject<HTMLElement | null>, also?: RefObject<HTMLElement | null>, escapeFocus?: RefObject<HTMLElement | null>) {
  useEffect(() => {
    if (!open) return;
    const inside = (target: Node) => root.current?.contains(target) === true || also?.current?.contains(target) === true;
    const away = (event: PointerEvent) => { if (event.target instanceof Node && !inside(event.target)) close(); };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      close();
      escapeFocus?.current?.focus();
    };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", escape);
    return () => { document.removeEventListener("pointerdown", away); document.removeEventListener("keydown", escape); };
  }, [open, close, root, also, escapeFocus]);
}

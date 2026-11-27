import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type Ref } from "react";
import type { LucideIcon } from "lucide-react";
import { useDismiss } from "./useDismiss";
import "./settings-wallets.css";

/** How long a mouse pointer rests on a button, or keyboard focus stays on it, before its description shows. */
export const DESCRIPTION_DELAY_MS = 500;

/** The room kept between a shown description and the window's right edge. */
const EDGE_GAP_PX = 16;

/**
 * Whether `element` has focus from the keyboard, as `:focus-visible` tells. An engine that does not
 * know `:focus-visible` throws on it: its focus counts as keyboard focus.
 */
export function keyboardFocused(element: Element): boolean {
  try { return element.matches(":focus-visible"); } catch { return true; }
}

/**
 * A list item holding a button with an icon and a visible label, whose accessible name is `name`,
 * and its description. The description is the button's accessible description at all times, read
 * from a `role="tooltip"` element that stays in the page with `hidden` until it shows. It shows
 * after `DESCRIPTION_DELAY_MS` of a mouse pointer resting on the button or of keyboard focus on
 * it, never from touch or a pen, and never from the focus a click gives. It hides when the pointer
 * leaves the item, which holds the description too, so the pointer can move onto it; when focus
 * leaves while the pointer is elsewhere; and on Escape or a press outside the item, during the
 * delay too, after which it stays hidden until the pointer enters again or focus returns. It
 * appears without animation. A description that would pass the window's right edge moves left.
 * `ref` reaches the button.
 */
export function DescribedButton({ label, name, description, icon: Icon, className = "button button-secondary", onClick, ref }: {
  label: string; name: string; description: string; icon: LucideIcon; className?: string; onClick: () => void; ref?: Ref<HTMLButtonElement>;
}) {
  const id = useId();
  const item = useRef<HTMLLIElement>(null);
  const tip = useRef<HTMLSpanElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hovered = useRef(false);
  const [pending, setPending] = useState(false);
  const [shown, setShown] = useState(false);
  const [shift, setShift] = useState(0);

  const cancel = useCallback(() => {
    if (timer.current !== null) { clearTimeout(timer.current); timer.current = null; }
    setPending(false);
  }, []);
  const hide = useCallback(() => { cancel(); setShown(false); }, [cancel]);
  function start() {
    if (timer.current !== null) return;
    setPending(true);
    timer.current = setTimeout(() => { timer.current = null; setPending(false); setShown(true); }, DESCRIPTION_DELAY_MS);
  }
  useEffect(() => () => { if (timer.current !== null) clearTimeout(timer.current); }, []);
  useDismiss(shown || pending, hide, item);

  // Measured once shown, from the place it takes with no shift.
  useLayoutEffect(() => {
    if (!shown) { setShift(0); return; }
    const box = tip.current?.getBoundingClientRect();
    if (!box) return;
    const excess = box.right - (window.innerWidth - EDGE_GAP_PX);
    setShift(excess > 0 ? Math.min(excess, Math.max(0, box.left)) : 0);
  }, [shown]);

  return <li ref={item} className="settings-wallets-action"
    onPointerEnter={event => { if (event.pointerType !== "mouse") return; hovered.current = true; start(); }}
    onPointerLeave={event => { if (event.pointerType !== "mouse") return; hovered.current = false; hide(); }}>
    <button ref={ref} type="button" className={className} aria-label={name} aria-describedby={id} onClick={onClick}
      onFocus={event => { if (keyboardFocused(event.currentTarget)) start(); }}
      onBlur={() => { if (!hovered.current) hide(); }}>
      <Icon size={16} aria-hidden="true" />{label}
    </button>
    <span ref={tip} role="tooltip" id={id} className="settings-wallets-tooltip" hidden={!shown} style={shift ? { left: -shift } : undefined}>
      <span className="settings-wallets-tooltip-box">{description}</span>
    </span>
  </li>;
}

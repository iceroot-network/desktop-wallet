import { useCallback, useEffect, useLayoutEffect, useState } from "react";

/** The height of the fade at each end of the sidebar's list, in pixels: an item scrolled to is kept clear of it. */
export const NAV_FADE_PX = 30;

/** Whether the list has items hidden above and below what it shows. */
export type NavMore = { readonly above: boolean; readonly below: boolean };

/** A pixel of slack, so a list scrolled to its end by a fractional position does not claim more below. */
export function navMore(nav: Pick<HTMLElement, "scrollTop" | "clientHeight" | "scrollHeight">): NavMore {
  return { above: nav.scrollTop > 1, below: nav.scrollTop + nav.clientHeight < nav.scrollHeight - 1 };
}

/** Scrolls the list the least that brings `item` fully into view, clear of the fades. Nothing else scrolls. */
export function scrollItemIntoNav(nav: HTMLElement, item: HTMLElement) {
  const box = nav.getBoundingClientRect();
  const row = item.getBoundingClientRect();
  if (row.height === 0 || box.height === 0) return;
  const top = row.top - (box.top + NAV_FADE_PX);
  const bottom = row.bottom - (box.bottom - NAV_FADE_PX);
  if (top < 0) nav.scrollTop += top;
  else if (bottom > 0) nav.scrollTop += Math.min(bottom, top);
}

/** The item an arrow key, Home or End moves to from `current`, or null for any other key. */
export function nextNavItem(items: readonly HTMLElement[], current: Element | null, key: string): HTMLElement | null {
  if (items.length === 0) return null;
  const at = current instanceof HTMLElement ? items.indexOf(current) : -1;
  if (key === "Home") return items[0]!;
  if (key === "End") return items[items.length - 1]!;
  if (key === "ArrowDown") return items[Math.min(items.length - 1, at + 1)]!;
  if (key === "ArrowUp") return items[Math.max(0, at === -1 ? 0 : at - 1)]!;
  return null;
}

/**
 * Keeps `NavMore` for the list in `nav`: read when it is shown, when it scrolls, when the window or the list is
 * resized and whenever `watch` changes (the items shown change). `onScroll` goes on the list.
 */
export function useNavMore(nav: HTMLElement | null, watch: readonly unknown[]): { more: NavMore; onScroll: () => void } {
  const [more, setMore] = useState<NavMore>({ above: false, below: false });
  const read = useCallback(() => {
    if (!nav) return;
    const next = navMore(nav);
    setMore(current => current.above === next.above && current.below === next.below ? current : next);
  }, [nav]);
  useLayoutEffect(read, [read, ...watch]);
  useEffect(() => {
    window.addEventListener("resize", read);
    const observer = typeof ResizeObserver === "undefined" || !nav ? null : new ResizeObserver(read);
    if (nav) observer?.observe(nav);
    return () => { window.removeEventListener("resize", read); observer?.disconnect(); };
  }, [nav, read]);
  return { more, onScroll: read };
}

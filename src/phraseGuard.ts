import { useLayoutEffect } from "react";

/** The events that would carry shown words off the screen: the clipboard, the webview's own menu, a drag. */
const CARRIERS = ["copy", "cut", "contextmenu", "dragstart"] as const;

/**
 * Ctrl or Cmd with S (save the page, its text included) or P (print it), matched by the character
 * or by the physical key (`code`), so a layout whose letters are not Latin matches too. Never with
 * Alt: AltGr, which types letters on some layouts, reports Ctrl and Alt together.
 */
function savesOrPrints(event: KeyboardEvent): boolean {
  if (!(event.ctrlKey || event.metaKey) || event.altKey) return false;
  const key = event.key.toLowerCase();
  return key === "s" || key === "p" || event.code === "KeyS" || event.code === "KeyP";
}

/**
 * While the calling component is mounted, copy, cut, the context menu, a drag and the save and
 * print shortcuts do not do their default anywhere on the page, in the capture phase. Paste is left
 * alone, and the events still reach every other listener. For markup that shows the words of a
 * recovery phrase. Set in a layout effect: it is on in the commit that puts the words in the DOM,
 * before they are painted, and off in the commit that removes them.
 */
export function usePhraseGuard(): void {
  useLayoutEffect(() => {
    const cancel = (event: Event) => event.preventDefault();
    const shortcut = (event: KeyboardEvent) => { if (savesOrPrints(event)) event.preventDefault(); };
    for (const type of CARRIERS) document.addEventListener(type, cancel, true);
    document.addEventListener("keydown", shortcut, true);
    return () => {
      for (const type of CARRIERS) document.removeEventListener(type, cancel, true);
      document.removeEventListener("keydown", shortcut, true);
    };
  }, []);
}

/**
 * The guard as an element, placed inside markup that shows words without `PhraseGrid`: it lasts as
 * long as that markup, a step that folds away included (Flow.tsx).
 */
export function PhraseGuard(): null {
  usePhraseGuard();
  return null;
}

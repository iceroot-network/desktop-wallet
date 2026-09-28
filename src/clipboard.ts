export const clipboardClearSeconds = 30;

// Module scope, not component state: the pending clear survives step changes and
// unmounts, and ends only when the window closes.
let pendingClear: number | undefined;

function cancelPendingClear() {
  if (pendingClear !== undefined) window.clearTimeout(pendingClear);
  pendingClear = undefined;
}

/**
 * Copies text, then overwrites the clipboard with an empty string after clipboardClearSeconds.
 * onAutoClear reports whether that overwrite succeeded: webviews refuse clipboard writes
 * while the window is unfocused.
 */
export async function copyWithAutoClear(text: string, onAutoClear?: (cleared: boolean) => void): Promise<void> {
  await navigator.clipboard.writeText(text);
  cancelPendingClear();
  pendingClear = window.setTimeout(() => {
    pendingClear = undefined;
    navigator.clipboard.writeText("").then(() => onAutoClear?.(true), () => onAutoClear?.(false));
  }, clipboardClearSeconds * 1000);
}

/** Overwrites the clipboard now. A pending automatic clear is dropped only after this succeeds. */
export async function clearClipboard(): Promise<void> {
  await navigator.clipboard.writeText("");
  cancelPendingClear();
}

// The recovery phrase is never written to the clipboard: any other program of the user, and every
// clipboard history tool, reads it there, and a delayed clear cannot be relied on (a webview
// refuses a clipboard write that no click started). Only public values are copied (App.tsx,
// WalletPages.tsx), and the backup step offers a clear for a holder who copied the words by hand.

/** Overwrites the clipboard now. Run it from a click: a webview refuses other clipboard writes. */
export async function clearClipboard(): Promise<void> {
  await navigator.clipboard.writeText("");
}

/**
 * The public pages the wallet names but never opens: the wallet has no way to open a page in the
 * system browser (the opener plugin was removed on purpose, and the page may not leave the app), so
 * the dialogs show an address to copy. One place for the two addresses.
 */
export const PUBLIC_PAGES = {
  terms: "https://iceroot.com/terms",
  privacy: "https://iceroot.com/privacy"
} as const;

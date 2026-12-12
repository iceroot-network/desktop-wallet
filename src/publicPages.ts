/**
 * The public pages the wallet names. The desktop app opens them in the system browser by name through
 * `openPublicPage` (openPage.ts); the native side holds the same addresses and a test keeps the two equal.
 * The dialogs also show the address, with a Copy address button, for when the browser cannot be opened and
 * outside the app. One place for the addresses.
 */
export const PUBLIC_PAGES = {
  terms: "https://iceroot.com/terms",
  privacy: "https://iceroot.com/privacy",
  validatorGuide: "https://docs.iceroot.com/network/validators/#register-and-run-a-validator",
  validatorSetup: "https://docs.iceroot.com/network/validators/#go-online",
  validatorFirstBlock: "https://github.com/iceroot-network/heartwood-core/blob/v0.1.0-testnet.5/docs/operating.md#the-signing-record"
} as const;

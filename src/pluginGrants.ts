// The native plugin commands the desktop capability grants, shared by the configuration test and the plugin grants test.

/** The commands of the SDK's native plugin the wallet's key, keystore, recovery phrase and transfer flows use (pqKeys.ts, pqSend.ts), and no other. */
export const PLUGIN_GRANTS = [
  // The wallet (pqKeys.ts): a recovery phrase's check, new phrases held and sealed natively, the keystore's rules
  // decided in Rust, the keys they open, the native lock and the release of one key.
  "iceroot:allow-phrase-check",
  "iceroot:allow-wallet-phrase-new",
  "iceroot:allow-wallet-phrase-words",
  "iceroot:allow-wallet-phrase-discard",
  "iceroot:allow-wallet-seal-new",
  "iceroot:allow-wallet-seal-typed",
  "iceroot:allow-wallet-unlock",
  "iceroot:allow-wallet-reveal",
  "iceroot:allow-wallet-export",
  "iceroot:allow-wallet-restore",
  "iceroot:allow-wallet-lock",
  "iceroot:allow-id-key-release",
  // The transfer (pqSend.ts): the link to the profile's relay, the SDK's amount parser, the draft with its
  // native preview, its signing and the sending of the signed transaction. No command returns a signature.
  "iceroot:allow-id-link-open",
  "iceroot:allow-id-link-close",
  "iceroot:allow-id-amount-parse",
  "iceroot:allow-id-amount-format",
  "iceroot:allow-id-draft-transfer",
  "iceroot:allow-id-draft-sign",
  "iceroot:allow-id-draft-release",
  "iceroot:allow-id-signed-submit",
  "iceroot:allow-id-signed-release"
];

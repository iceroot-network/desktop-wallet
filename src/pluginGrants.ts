// The native plugin commands the desktop capability grants, shared by the configuration test and the plugin grants test.

/** The commands of the SDK's native plugin the wallet's key, keystore, recovery phrase and transaction flows use (pqKeys.ts, pqSend.ts), and no other. */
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
  // Link, amount, draft and submission commands for the shared wallet operations.
  "iceroot:allow-id-link-open",
  "iceroot:allow-id-link-close",
  "iceroot:allow-id-amount-parse",
  "iceroot:allow-id-amount-format",
  "iceroot:allow-id-draft-transfer",
  "iceroot:allow-id-draft-asset-transfer",
  "iceroot:allow-id-draft-burn",
  "iceroot:allow-id-draft-vote",
  "iceroot:allow-id-draft-name-register",
  "iceroot:allow-id-draft-name-claim",
  "iceroot:allow-id-draft-name-authorization",
  "iceroot:allow-id-draft-validator-register",
  "iceroot:allow-id-draft-validator-resign",
  "iceroot:allow-id-validator-keys-new",
  "iceroot:allow-id-validator-keys-save",
  "iceroot:allow-id-validator-keys-release",
  "iceroot:allow-id-name-authorization-sign",
  "iceroot:allow-id-draft-sign",
  "iceroot:allow-id-draft-release",
  "iceroot:allow-id-signed-submit",
  "iceroot:allow-id-signed-release"
];

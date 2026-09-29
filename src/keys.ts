// Keys: deriving an account from a recovery phrase, and, on the desktop, holding one open
// `Account` per wallet id for the session. Nothing here is ever stored.
//
// An `Account` holds a handle to a key that lives in the SDK's WebAssembly memory; the secret key
// never crosses into JavaScript. `release()` wipes it.
//
// Portable: `newPhrase`, `phraseProblem`, `legacyPhraseProblem`, `deriveAccount` and
// `watchAddress`. They take a profile (`ProfileSource`), not a connected network, so they also run
// where there is no network: the browser wallet's sandbox page passes the wallet page's
// `net.profile`, or builds one with `profiles.devnet({ relays, nethash })` without connecting.
// A connected `Network` works too, since it carries its profile.
//
// Desktop only: the session map (`openWallet`, `openNewWallet`, `accountFor`, `releaseWallet`,
// `lockAll`). The desktop wallet has no key store yet, so the holder types the recovery phrase each
// session and only the address, its public key and its index are stored. The app releases every
// handle when the holder locks the wallets, switches profile, closes the window, and after five
// minutes without input (lifecycle.ts), and a single handle when its wallet is removed. Once the
// wallet registers the SDK's native plugin, the derivation becomes
// `net.keys.fromKeystore(stored, password, options)` over the SDK's keystore with the desktop
// preset, and the rest of this module stays.
//
// Porting:
// - Browser wallet (MV3 extension): keys exist only in the sandbox page, for one operation:
//   `deriveAccount`, sign, `release` (browser-wallet.md, step 4 "The sandbox", `withAccount`). The
//   phrase comes from its encrypted vault, which moves to the SDK's keystore with the web preset
//   (keystore.md). The wallet page never holds an `Account`, so it needs no session map. Existing
//   12-word vaults use the `legacy-passphrase` scheme (browser-wallet.md, step 5 "The identity page
//   and the vault"); the desktop wallet never had such identities and never offers the scheme.
// - Mobile wallet (Tauri): on the SDK's native plugin, the phrase is kept only as a keystore with
//   the mobile preset, and an account opens with `net.keys.fromKeystore`, checked against the
//   saved address as `openWallet` checks it (mobile-wallet.md, step 5 "Keys"). The create and
//   import controls come with the app's architecture review of the plugin as its key vault; until
//   then only `watchAddress` applies.

import { Address, Keys, Mnemonic, type Account, type ProfileSource } from "@iceroot-network/sdk";

/**
 * How a phrase gives its key. The same phrase gives unrelated keys under the two schemes, so a
 * wallet stores the scheme with the identity and never guesses it.
 * - `bip32`: every new wallet. 18, 21 or 24 words, derived with hardened steps at `account` and
 *   `index` (`m/44'/1'/account'/0'/index'` on devnets).
 * - `legacy-passphrase`: identities made before the SDK: 12 words, and the key is the SHA-256 of
 *   the phrase. For the browser wallet's existing devnet vaults only; never for a new wallet.
 */
export type KeyScheme = "bip32" | "legacy-passphrase";

/** Where a key sits: an account and address index of a phrase, or the legacy passphrase key. */
export type KeyPlace =
  | { readonly scheme?: "bip32"; readonly account?: number; readonly index: number }
  | { readonly scheme: "legacy-passphrase" };

const handles = new Map<string, Account>();

/** A new 24-word recovery phrase. Show it only to be written down; never store it. */
export function newPhrase(): string {
  return Mnemonic.generate();
}

/** Why `text` cannot be used as a recovery phrase, or null when it can. For feedback while typing. */
export function phraseProblem(text: string): string | null {
  const check = Mnemonic.check(text);
  if (check.ok) return null;
  switch (check.reason) {
    case "empty":
      return "Enter your recovery phrase.";
    case "too-short":
      // A valid phrase of 12 or 15 words: too weak for new keys.
      return "Use your 18, 21 or 24 word recovery phrase. Shorter phrases are not accepted.";
    case "word-count":
      return `A recovery phrase has 18, 21 or 24 words; this one has ${check.words}.`;
    case "unknown-word":
      return check.position === undefined ? "One word is not a recovery phrase word." : `Word ${check.position} is not a recovery phrase word.`;
    case "checksum":
      return "Check the words and their order: this is not a valid recovery phrase.";
    default:
      return "This recovery phrase is not valid.";
  }
}

/**
 * Why `text` cannot be the phrase of a legacy identity, or null when it can. The SDK's legacy
 * import accepts any text, so this check is the only thing that stops a typo from giving a key
 * of its own: 12 words of the recovery phrase word list with a valid checksum. `Mnemonic.check`
 * reports exactly such a phrase as `too-short`.
 */
export function legacyPhraseProblem(text: string): string | null {
  const check = Mnemonic.check(text);
  if (check.words !== 12) return `An older identity's phrase has 12 words; this one has ${check.words}.`;
  if (check.reason === "too-short") return null;
  if (check.reason === "unknown-word" && check.position !== undefined) return `Word ${check.position} is not a recovery phrase word.`;
  return "Check the words and their order: this is not a valid recovery phrase.";
}

/**
 * The account of `phrase` at `place`, for the profile of `source`. The caller releases it: the
 * desktop holds it for the session (`openWallet`), a sandbox page releases it after one
 * operation. Throws a sentence for a phrase that cannot give keys.
 */
export function deriveAccount(source: ProfileSource, phrase: string, place: KeyPlace): Account {
  if (place.scheme === "legacy-passphrase") {
    const problem = legacyPhraseProblem(phrase);
    if (problem) throw new Error(problem);
    // The legacy key is the hash of the exact text, so the typed words are put in the form a
    // generated phrase has: lowercase, single spaces. The address check refuses any other result.
    const canonical = phrase.trim().toLowerCase().split(/\s+/).join(" ");
    return Keys.fromLegacyPassphrase(new TextEncoder().encode(canonical), source);
  }
  const problem = phraseProblem(phrase);
  if (problem) throw new Error(problem);
  // The SDK overwrites a phrase given as bytes with zeros once the key is derived. The string the
  // holder typed cannot be wiped (JavaScript strings are immutable), so the screens clear their
  // copy as soon as this returns.
  return Keys.fromPhrase(new TextEncoder().encode(phrase.trim()), source, { account: place.account ?? 0, index: place.index });
}

/** Holds `account` for `walletId`, releasing any handle the wallet had open. Desktop only. */
function hold(walletId: string, account: Account): Account {
  releaseWallet(walletId);
  handles.set(walletId, account);
  return account;
}

/**
 * Opens the key of a saved wallet for the session. Desktop only.
 *
 * `address` is required: it is the address the holder saw and saved, and the check against it is
 * the wallet's defence against a wrong index, a wrong scheme or the phrase of another wallet. Each
 * of these gives a valid key, of an address the holder never saw, and anything built from that key
 * would be signed as that account. The open handle of the wallet is replaced only when the check
 * passes.
 */
export function openWallet(source: ProfileSource, walletId: string, phrase: string, options: KeyPlace & { readonly address: string }): Account {
  const account = deriveAccount(source, phrase, options);
  if (account.address !== options.address) {
    account.release();
    throw new Error("This recovery phrase belongs to another wallet.");
  }
  return hold(walletId, account);
}

/**
 * Opens the key of a wallet being created or imported, whose address is not known yet: the caller
 * saves `account.address` (and `account.publicKey`) as the wallet's, and every later open goes
 * through `openWallet` with that address. Desktop only.
 */
export function openNewWallet(source: ProfileSource, walletId: string, phrase: string, place: KeyPlace): Account {
  return hold(walletId, deriveAccount(source, phrase, place));
}

/** The open key of a wallet, or undefined when the holder must enter its phrase first. Desktop only. */
export function accountFor(walletId: string): Account | undefined {
  return handles.get(walletId);
}

/** Releases the key of one wallet, if it is open. Desktop only. */
export function releaseWallet(walletId: string): void {
  handles.get(walletId)?.release();
  handles.delete(walletId);
}

/** Releases every open key. Desktop only. */
export function lockAll(): void {
  for (const account of handles.values()) account.release();
  handles.clear();
}

/** Whether any key is open, for the lock button. Desktop only. */
export function anyOpen(): boolean {
  return handles.size > 0;
}

/**
 * The canonical form of an address of this network, for a watch-only wallet or a contact.
 * Throws with a sentence for text that is not an address of the connected network.
 */
export function watchAddress(source: ProfileSource, text: string): string {
  const check = Address.check(text.trim(), source);
  if (!check.ok) throw new Error(`This is not an address of the connected network (${check.reason}).`);
  return Address.parse(text.trim(), source).toString();
}

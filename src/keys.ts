// Keys: deriving an account from a recovery phrase or from the SDK keystore, and, on the desktop,
// holding one open `Account` per wallet id for the session. Nothing here is stored: the keystore
// text `sealNewWallet` returns is kept by keystores.ts.
//
// An `Account` holds a handle to a key that lives in the SDK's WebAssembly memory; the secret key
// never crosses into JavaScript. `release()` wipes it.
//
// Portable: `newPhrase`, `phraseProblem`, `legacyPhraseProblem`, `deriveAccount`,
// `phraseFirstAddress` and `watchAddress`. They take a profile (`ProfileSource`), not a connected
// network, so they also run where there is no network: the browser wallet's sandbox page passes the
// wallet page's `net.profile`, or builds one with `profiles.devnet({ relays, nethash })` without
// connecting. A connected `Network` works too, since it carries its profile.
// `phraseFirstAddress` also calls the `subscribeReleaseFailures` listeners when the release of its
// key throws, and throws that error again on a task of its own: its caller gets the address either
// way, and where nothing subscribed the error shows only as an uncaught one.
//
// Desktop only: the session map (`openWallet`, `openKeystoreWallet`, `openNewWallet`,
// `openNextAddress`, `accountFor`, `releaseWallet`, `lockAll`, `subscribeLocks`,
// `subscribeReleaseFailures`) and the keystore (`sealNewWallet`, and `keystorePhrase`, which shows a
// keystore's words again and opens no key).
// A wallet created in onboarding keeps its phrase only as an SDK keystore, written through the
// SDK's WebAssembly entry with the `web` preset (the SDK's preset for WebAssembly in a webview),
// and opens with its password; other wallets take their recovery phrase each session. A keystore
// is opened only when its header holds exactly the preset's parameters or a set this wallet wrote
// before (`WRITTEN_PARAMS`), so an edited file cannot make an unlock cost more, and a change of
// preset leaves earlier keystores openable. The app releases every handle when the holder locks the
// wallets, switches profile, closes the window or deletes a wallet, and after the device's auto-lock
// period without input (autoLock.ts, lifecycle.ts, and `deleteWalletsNow` in App.tsx).
// The SDK advises releasing a key as soon as the operation is done; this wallet keeps a wallet's
// key open for the session by design, until one of the events above.
// On the SDK's native plugin the desktop preset applies; moving a keystore to it takes `reencrypt`
// after an unlock.
//
// Porting:
// - Browser wallet (MV3 extension): keys exist only in the sandbox page, for one operation:
//   `deriveAccount`, sign, `release`. The phrase comes from its encrypted vault, which moves to the
//   SDK's keystore with the web preset (keystore.md). The wallet page never holds an `Account`, so
//   it needs no session map. Existing
//   12-word vaults use the `legacy-passphrase` scheme; the desktop wallet never had such identities
//   and never offers the scheme.
// - Mobile wallet (Tauri): on the SDK's native plugin, the phrase is kept only as a keystore with
//   the mobile preset, and an account opens with `net.keys.fromKeystore`, checked against the
//   saved address as `openWallet` checks it. The create and import controls come with the app's
//   architecture review of the plugin as its key vault; until then only `watchAddress` applies.

import { Address, Keys, Mnemonic, type Account, type ProfileSource } from "@iceroot-network/sdk";
import { armor, decrypt, encrypt, inspect, MAX_PASSWORD_BYTES, PRESETS, type KeystoreParams } from "@iceroot-network/sdk/keystore";
import { heartwoodOf } from "./heartwoodNetwork";
import { addressProblemFor } from "./heartwood";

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

/** The preset every new keystore of this wallet is written with. */
export const KEYSTORE_PRESET = "web";
const KEYSTORE_PARAMS = PRESETS[KEYSTORE_PRESET];
/**
 * Every parameter set this wallet has written keystores with, whatever the installed SDK's preset
 * is now: the web preset of SDK 0.1.0. When the preset changes (a later SDK, or the desktop preset
 * on the native plugin), the set it replaces is added here, so the keystores written with it still
 * open; moving one to the new preset takes `reencrypt` after an unlock.
 */
const WRITTEN_PARAMS: readonly KeystoreParams[] = [{ memoryKib: 65536, iterations: 4, parallelism: 4 }];
const ACCEPTED_PARAMS: readonly KeystoreParams[] = [KEYSTORE_PARAMS, ...WRITTEN_PARAMS];
/** The most memory an accepted keystore asks for, passed to the SDK as its ceiling. */
const MAX_MEMORY_KIB = Math.max(...ACCEPTED_PARAMS.map(params => params.memoryKib));
/** The shortest password of a new keystore, in characters. The SDK sets no minimum; this is the wallet's rule. */
export const MIN_PASSWORD_CHARS = 12;

/** Why `password` cannot protect a new keystore, or null when it can. */
export function passwordProblem(password: string): string | null {
  if ([...password].length < MIN_PASSWORD_CHARS) return `Use at least ${MIN_PASSWORD_CHARS} characters.`;
  // Measured on a copy that is wiped at once: a password's UTF-8 bytes are a secret too.
  const bytes = new TextEncoder().encode(password);
  const tooLong = bytes.length > MAX_PASSWORD_BYTES;
  bytes.fill(0);
  if (tooLong) return `Use a shorter password: at most ${MAX_PASSWORD_BYTES} bytes.`;
  return null;
}

/** A new UTF-8 copy for the SDK, which overwrites it with zeros once used. */
function secretBytes(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

/**
 * Refuses a keystore this wallet did not write, before any key derivation. Its header is readable
 * and can be edited on disk: parameters within the format's bounds but above the ones the wallet
 * writes would make every unlock block the page for longer before it fails, and an edited header
 * fails anyway, since it is authenticated with the payload. Only the current preset and the sets
 * in `WRITTEN_PARAMS` are accepted.
 */
function checkKeystoreHeader(keystore: string): void {
  const header = inspect(keystore);
  const written = ACCEPTED_PARAMS.some(params => header.memoryKib === params.memoryKib
    && header.iterations === params.iterations && header.parallelism === params.parallelism);
  if (header.payloadKind !== "bip39-entropy" || !written) {
    throw new Error("This keystore was not written with this wallet's settings, so it was not opened.");
  }
}

/** The account a keystore opens to at `place`, refused unless it is the saved address. */
function keystoreAccount(source: ProfileSource, keystore: string, password: string, place: { readonly index: number; readonly address: string }): Account {
  checkKeystoreHeader(keystore);
  const account = Keys.fromKeystore(keystore, secretBytes(password), source, { account: 0, index: place.index, maxMemoryKib: MAX_MEMORY_KIB });
  if (account.address !== place.address) {
    releaseAndReport(account);
    throw new Error("This keystore belongs to another wallet.");
  }
  return account;
}

/**
 * Seals a checked phrase under `password` for a new wallet at index 0: its public fields and the
 * keystore text. The keystore is opened once more and must give the phrase's own address before it
 * is returned, since after this the written-down words and the keystore are the only ways in. Two
 * Argon2id runs block this thread.
 */
export function sealNewWallet(source: ProfileSource, phrase: string, password: string): { address: string; publicKey: string; keystore: string } {
  const problem = passwordProblem(password);
  if (problem) throw new Error(problem);
  const derived = deriveAccount(source, phrase, { index: 0 });
  const { address, publicKey } = derived;
  releaseAndReport(derived);
  const keystore = armor(encrypt(secretBytes(phrase.trim()), secretBytes(password), KEYSTORE_PRESET));
  releaseAndReport(keystoreAccount(source, keystore, password, { index: 0, address }));
  return { address, publicKey, keystore };
}

/** Opens the key of a saved wallet from its keystore for the session, as `openWallet` does from a phrase. Desktop only. */
export function openKeystoreWallet(source: ProfileSource, walletId: string, keystore: string, password: string, place: { readonly index: number; readonly address: string }): Account {
  return hold(walletId, keystoreAccount(source, keystore, password, place));
}

/**
 * The words of a saved wallet's recovery phrase, from its keystore and password, to be shown to the
 * holder again; refused unless the phrase gives the saved address at `place`, as every open is. The
 * header is checked first, and the password goes to the SDK as bytes, which it wipes. The phrase
 * bytes the SDK gives back are overwritten with zeros whatever happens; the words returned are
 * strings, which cannot be wiped, so the caller drops them as soon as they are hidden. No key stays
 * open, and an open key of the wallet is left as it is. One Argon2id run blocks this thread.
 */
export function keystorePhrase(source: ProfileSource, keystore: string, password: string, place?: { readonly index: number; readonly address: string }): readonly string[] {
  checkKeystoreHeader(keystore);
  const { phrase } = decrypt(keystore, secretBytes(password), { maxMemoryKib: MAX_MEMORY_KIB });
  try {
    // With no `place` (a keystore no saved wallet names) there is no address to prove: the words
    // are those the password opens, and the screen says they were not matched to a wallet.
    if (place) {
      // The SDK wipes the copy it is given; the proof key is released at once.
      const proof = Keys.fromPhrase(phrase.slice(), source, { account: 0, index: place.index });
      const proven = proof.address === place.address;
      const failures: unknown[] = [];
      release(proof, failures);
      reportFailures(failures);
      if (!proven) throw new Error("This keystore belongs to another wallet.");
    }
    return new TextDecoder().decode(phrase).split(" ");
  } finally { phrase.fill(0); }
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
    releaseAndReport(account);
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

/** The address at index 0 of `phrase`, at account 0: its first address. No key stays open. */
export function phraseFirstAddress(source: ProfileSource, phrase: string): string {
  const first = deriveAccount(source, phrase, { index: 0 });
  const { address } = first;
  releaseAndReport(first);
  return address;
}

/**
 * Opens the key at `index` of a saved wallet's phrase for the session, as the key of the new
 * wallet `walletId`, and returns it with the phrase's first address. Desktop only.
 *
 * `phrase` must first give `reference.address` at `reference.index`: that proves it is the saved
 * wallet's phrase, and nothing is derived at `index` before it does. The first address is computed
 * from the phrase, never taken from saved metadata. When the saved wallet's group is known by a
 * first address (`reference.firstAddress`), the phrase must give that one too, or nothing opens:
 * edited metadata never lets a new wallet join a group its phrase does not belong to.
 */
export function openNextAddress(source: ProfileSource, walletId: string, phrase: string, reference: { readonly index: number; readonly address: string; readonly firstAddress?: string | null }, index: number): { account: Account; firstAddress: string } {
  const proof = deriveAccount(source, phrase, { index: reference.index });
  const proven = proof.address === reference.address;
  releaseAndReport(proof);
  if (!proven) throw new Error("This recovery phrase belongs to another wallet.");
  const firstAddress = reference.index === 0 ? reference.address : phraseFirstAddress(source, phrase);
  if (reference.firstAddress != null && reference.firstAddress !== firstAddress) throw new Error("This phrase does not match the other addresses in this group. Nothing was saved.");
  return { account: hold(walletId, deriveAccount(source, phrase, { index })), firstAddress };
}

/** The open key of a wallet, or undefined when the holder must enter its phrase first. Desktop only. */
export function accountFor(walletId: string): Account | undefined {
  return handles.get(walletId);
}

/**
 * Releases `account`, keeping what the SDK throws in `failures` instead of throwing it: the SDK
 * forgets the key before it wipes it (`Account.release`), so an account whose release threw signs
 * nothing afterwards either, and the caller's next steps still run.
 */
function release(account: Account, failures: unknown[]): void {
  try { account.release(); } catch (error) { failures.push(error); }
}

const failureListeners = new Set<() => void>();

/**
 * Calls `listener` each time a key release in this module throws, and returns the function that
 * stops it. Every release here goes through `release`, and what it keeps reaches `reportFailures`:
 * `releaseAndReport` and `keystorePhrase` call the listeners right after the release that threw,
 * before their function returns or throws; `releaseWallet` once the wallet is forgotten; `lockAll`
 * once the map is cleared and the `subscribeLocks` listeners have run. The SDK forgets a key before
 * it wipes it (`Account.release`), so that key signs nothing more, but whether its memory was wiped
 * cannot be told from here: a screen tells the holder, and only ending the app clears that memory
 * for sure. The desktop screens subscribe (App.tsx). `keyReleaseGuard.v2.test.ts` fails on a
 * `.release` or `["release"]` access in the sources outside `release`.
 */
export function subscribeReleaseFailures(listener: () => void): () => void {
  failureListeners.add(listener);
  return () => { failureListeners.delete(listener); };
}

/** Calls each of `listeners`, keeping what one throws in `errors`: none stops the others or the caller. */
function callEach(listeners: ReadonlySet<() => void>, errors: unknown[]): void {
  for (const listener of [...listeners]) {
    try { listener(); } catch (error) { errors.push(error); }
  }
}

/** Throws each of `errors` on a task of its own, where no caller waits for it. */
function throwLater(errors: readonly unknown[]): void {
  for (const error of errors) setTimeout(() => { throw error; }, 0);
}

/**
 * Tells each `subscribeReleaseFailures` listener about failed releases, then throws each error on a
 * task of its own. A listener that throws stops neither the others nor the caller: its error is
 * thrown later too.
 */
function reportFailures(errors: readonly unknown[]): void {
  if (errors.length === 0) return;
  const thrown = [...errors];
  callEach(failureListeners, thrown);
  throwLater(thrown);
}

/**
 * Releases `account`, a key no session holds. If the release throws, the `subscribeReleaseFailures`
 * listeners are called before this returns and the error is thrown again on a task of its own
 * (`reportFailures`); the caller's refusal, error or result then follows as after a release that
 * succeeded.
 */
function releaseAndReport(account: Account): void {
  const failures: unknown[] = [];
  release(account, failures);
  reportFailures(failures);
}

/**
 * Releases the key of one wallet, if it is open. The wallet is forgotten first, so a release that
 * throws leaves no key behind in the map, and opening the wallet again (`hold`) still holds its new
 * key; the error is thrown again on a task of its own. Desktop only.
 */
export function releaseWallet(walletId: string): void {
  const account = handles.get(walletId);
  handles.delete(walletId);
  if (!account) return;
  const failures: unknown[] = [];
  release(account, failures);
  reportFailures(failures);
}

let locks = 0;
const lockListeners = new Set<() => void>();

/**
 * Releases every open key, then calls each listener of `subscribeLocks`. A release or a listener
 * that throws stops neither the others nor the lock: the map is cleared and `lockCount` moves on
 * whatever happens, and each error is thrown again on a task of its own, so `lockAll` itself never
 * throws and the caller's next steps run. Desktop only.
 */
export function lockAll(): void {
  const failures: unknown[] = [];
  for (const account of handles.values()) release(account, failures);
  handles.clear();
  locks += 1;
  const listenerErrors: unknown[] = [];
  callEach(lockListeners, listenerErrors);
  reportFailures(failures);
  throwLater(listenerErrors);
}

/**
 * Calls `listener` after every `lockAll`, once every key is released and `lockCount` has moved on,
 * and returns the function that stops it. A screen that shows a secret hides it then, also when the
 * lock leaves that screen open. A listener that throws stops neither the others nor the lock.
 * Desktop only.
 */
export function subscribeLocks(listener: () => void): () => void {
  lockListeners.add(listener);
  return () => { lockListeners.delete(listener); };
}

/** How many times `lockAll` ran: a step that waited compares it to tell that the wallets locked meanwhile. */
export function lockCount(): number {
  return locks;
}

const openChecks = new Set<() => boolean>();

/**
 * Adds a check of keys this module does not hold (the native post-quantum keys of pqKeys.ts), so that
 * `anyOpen` and the inactivity lock count them. Returns the function that removes it.
 */
export function registerOpenCheck(check: () => boolean): () => void {
  openChecks.add(check);
  return () => { openChecks.delete(check); };
}

/** Whether any key is open, for the lock button and the inactivity lock. Desktop only. */
export function anyOpen(): boolean {
  if (handles.size > 0) return true;
  for (const check of openChecks) if (check()) return true;
  return false;
}

/**
 * The canonical form of an address of this network, for a watch-only wallet or a contact: what
 * the SDK's `net.keys.watch` does, without needing a connection.
 * Throws with a sentence for text that is not an address of the connected network.
 */
export function watchAddress(source: ProfileSource, text: string): string {
  const chain = heartwoodOf(source);
  if (chain) {
    const reason = addressProblemFor(text, chain.config.hrp);
    if (reason !== null) throw new Error(`This is not an address of the connected network (${reason}).`);
    return text.trim();
  }
  const check = Address.check(text.trim(), source);
  if (!check.ok) throw new Error(`This is not an address of the connected network (${check.reason}).`);
  return Address.parse(text.trim(), source).toString();
}

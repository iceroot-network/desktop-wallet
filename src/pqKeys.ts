// Post-quantum keys on the desktop: the recovery phrase, the keystore and the open key all live in
// the native plugin (`tauri-plugin-iceroot`, vendored in vendor/iceroot-sdk), never in this page, and the
// plugin, not this page, decides the rules of a keystore.
//
// What crosses the bridge, both ways:
// - To native: a typed password, once per call, as an array of UTF-8 bytes that the plugin overwrites with
//   zeros when the command ends (and this module overwrites its own copy); for an import, the phrase the
//   holder typed; the keystore text; the id of the profile the wallet is saved under (the plugin resolves
//   its relay, indexer and chain pin from what the app saved: this page names none); an address index.
// - From native: a handle (a number), an address, a public key, the keystore text, and the words of a
//   recovery phrase in exactly two cases: the words of a phrase the plugin made, once, to be written down
//   (`newPhrase`), and a saved wallet's words behind its password and address (`showPhrase`).
// No key, seed or password is returned, stored, logged or put in an error. The page cannot ask for one.
// Residual risk, by design on a desktop without a native dialog: the typed password, a typed import phrase and
// the words shown on the two phrase screens are in the webview while they are used.
//
// Every account is post-quantum (ML-DSA-65); there is no other kind here. The rules of the keystore are the
// plugin's: SDK keystore version 1 (Argon2id, XChaCha20-Poly1305, payload = the phrase's entropy) at the
// desktop preset; a password of at least 12 characters; only keystores written with one of the three presets
// are opened, under a 256 MiB ceiling; a keystore never moves to weaker parameters; and a keystore the plugin
// writes is opened once more to the same address before it is handed over. A keystore for another wallet is
// the same keystore at the web preset (`exportKeystore`).
//
// The session map holds one open key per wallet id. `lockAll` of keys.ts (the holder's lock, the inactivity
// lock, a profile switch, a deletion) empties it and calls the plugin's native lock, which wipes every key,
// draft and signed transaction before it answers and drops what a command still running makes afterwards.
// A lock the plugin did not confirm is not forgotten: nothing signs or unlocks until one has (`lockSettled`).
// The plugin also drops every key when the page reloads and when the window closes.
//
// Every wallet of this app is post-quantum: these commands are the only keys and signing there are.
//
// Desktop only: these are the plugin's commands. Outside Tauri the calls refuse.

import { invoke, isTauri } from "@tauri-apps/api/core";
import { MIN_PASSWORD_CHARS, registerOpenCheck, subscribeLocks } from "./keys";
import { PqError } from "./shared/wallet-ops/errors";
import { namesNativeCoin, sentenceFor, type Details, type Phase } from "./pqSentences";
import { NATIVE_SYMBOL } from "./shared/wallet-ops/ticker";
import { PIN_NOT_CHANGED } from "./storage";

/** The keystore format's cap on a password, in bytes of UTF-8 (`MAX_PASSWORD_BYTES` of the keystore crate). */
const MAX_PASSWORD_BYTES = 1024;

/** An open key as the page sees it: a handle, the address and the public key. */
export type PqKey = { readonly handle: number; readonly address: string; readonly publicKey: string };

/** A wallet's place in its phrase: the address index and the address saved for it. */
export type PqPlace = { readonly index: number; readonly address: string };

export { PqError };

const SENTENCES: Readonly<Record<string, string>> = {
  WrongPasswordOrCorrupt: "The password is wrong, or this keystore is damaged.",
  WrongPassword: "That password did not unlock this profile.",
  VaultChanged: "The wallet data changed in another window. Lock and open this profile again.",
  UpgradeAuthenticationFailed: "Enter the password you used when you first tried to upgrade this profile.",
  UpgradeConflict: "The saved vault does not match this profile. Both copies were kept.",
  VaultLocked: "This profile is locked. Unlock it to continue.",
  ProfileNotFound: "That profile was not found.",
  ProfileExists: "A profile with this ID already exists.",
  LegacyProfile: "This profile needs a profile password before it can be unlocked.",
  VaultCorrupt: "The encrypted profile vault could not be read.",
  ResetFailed: "Could not clear wallet data. Your files were kept. Please try again.",
  ResetRestorePending: "Could not clear wallet data. Your files were kept. Please try again.",
  ResetCleanupPending: "Some wallet files could not be removed. Close any app using them and reopen IceRoot Wallet to finish clearing data.",
  PinNotChanged: PIN_NOT_CHANGED,
  PinChangedMeanwhile: "The saved network changed while the question was open. Nothing was saved; try again.",
  KeystoreMissing: "The saved keystore file for this wallet could not be found. Check your backups first. If removal was interrupted, make sure you have the correct recovery phrase before finishing removal and importing again.",
  KeystoreUnreadable: "The stored keystore could not be read.",
  LegacyWalletPasswordRequired: "This wallet still uses its previous wallet password. Enter it once to update it to your profile password.",
  InvalidPassword: "This password cannot be used.",
  InvalidPhrase: "This is not a valid recovery phrase.",
  KeyReleased: "The wallet is locked. Unlock the profile or try again.",
  ParamsOutOfRange: "This keystore was not written with this wallet's settings, so it was not opened.",
  WrongWallet: "This keystore belongs to another wallet.",
  AlreadyShown: "The words of this phrase were shown once and are not shown again.",
  ChainNotPinned: "This network's chain is not confirmed yet. Confirm the network first.",
  InvalidProfile: "This wallet's network settings could not be read.",
  WrongToken: "This node does not use ROOT with 18 decimals, so nothing was read from it.",
  LockFailed: "The wallet could not confirm that its keys were wiped. Close and reopen the app before signing."
};

/** Turns a rejection of the bridge into a `PqError`: the plugin's `{ code, message }` object, or text. */
export function toPqError(reason: unknown, phase: Phase = "read"): PqError {
  if (reason instanceof PqError) return reason;
  if (typeof reason === "object" && reason !== null && "code" in reason && typeof reason.code === "string") {
    const message = "message" in reason && typeof reason.message === "string" ? reason.message : "";
    const details = "details" in reason && typeof reason.details === "object" && reason.details !== null ? reason.details as Details : {};
    const sentence = reason.code === "TooManyAttempts" ? (message || "Too many wrong password attempts. Try again in a moment.")
      : reason.code === "WrongPassword" && message === "That password did not open this wallet." ? message
      : SENTENCES[reason.code] ?? sentenceFor(reason.code, details, phase) ?? (message || "The wallet could not do that.");
    return new PqError(reason.code, sentence, details);
  }
  return new PqError("Unavailable", reason instanceof Error && reason.message ? reason.message : "The wallet could not do that.");
}
const refusal = toPqError;

/** Views without a password form send the user back to the selected wallet. */
export function walletUpdateHint(reason: unknown): string | undefined {
  return reason instanceof PqError && reason.code === "LegacyWalletPasswordRequired"
    ? "Open the selected wallet in Wallets and choose Update this wallet. Then return here and try again."
    : undefined;
}

/** The words for a `PqError` or any error, never a secret. `ticker` is what the network's coin is shown as (`nativeTicker`). */
export function pqErrorText(error: unknown, fallback: string, ticker: string = NATIVE_SYMBOL): string {
  // A bridge refusal is already a `PqError` with a fixed sentence; any other error is this app's own.
  const message = error instanceof Error && error.message !== "" ? error.message : fallback;
  return ticker !== NATIVE_SYMBOL && error instanceof PqError && namesNativeCoin(error.code, error.details) ? message.replace(/\bROOT\b/g, ticker) : message;
}

/** One command of the plugin. `phase` words a node's silence: reading before anything is signed, or sending. */
export async function pqCommand<T>(name: string, args: Record<string, unknown> = {}, phase: Phase = "read"): Promise<T> {
  if (!isTauri()) throw new PqError("Unavailable", "Post-quantum keys need the desktop app.");
  try { return await invoke<T>(`plugin:iceroot|${name}`, args); }
  catch (reason) { throw refusal(reason, phase); }
}
const command = pqCommand;

/**
 * A secret as the plugin reads it: an array of UTF-8 bytes. The typed array is wiped here at once; the
 * plain array that carries it over the bridge cannot be, and is the webview's and Tauri's to drop.
 */
export function secret(text: string): number[] {
  const bytes = new TextEncoder().encode(text);
  const copy = Array.from(bytes);
  bytes.fill(0);
  return copy;
}

/** The text of a secret the plugin answered with; the array is overwritten at once. */
export function revealed(bytes: number[]): string {
  // The plugin answers recovery words as an array of bytes: anything else is not read as words.
  if (!Array.isArray(bytes)) throw new PqError("BadResponse", "The wallet's answer could not be read.");
  const view = Uint8Array.from(bytes);
  bytes.fill(0);
  const text = new TextDecoder().decode(view);
  view.fill(0);
  return text;
}

/** Why `password` cannot protect a new keystore, or null when it can (the wallet's rule: 12 characters). */
export function passwordProblem(password: string): string | null {
  if ([...password].length < MIN_PASSWORD_CHARS) return `Use at least ${MIN_PASSWORD_CHARS} characters.`;
  const bytes = new TextEncoder().encode(password);
  const tooLong = bytes.length > MAX_PASSWORD_BYTES;
  bytes.fill(0);
  return tooLong ? `Use a shorter password: at most ${MAX_PASSWORD_BYTES} bytes.` : null;
}

/** A new phrase the plugin made and holds: its number, and its words to be written down. */
export type NewPhrase = { readonly phrase: number; readonly words: string };

/**
 * A new 24-word recovery phrase, made and held natively. The words come once, to be shown and written down;
 * the phrase is sealed by its number (`sealNew`), so it never goes back to native from this page.
 */
export async function newPhrase(): Promise<NewPhrase> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    await lockSettled();
    const phrase = await command<number>("wallet_phrase_new");
    try { return { phrase, words: revealed(await command<number[]>("wallet_phrase_words", { phrase })) }; }
    catch (reason) {
      await discardPhrase(phrase);
      if (reason instanceof PqError && reason.code === "KeyReleased" && attempt === 0) continue;
      throw reason;
    }
  }
  throw new PqError("Unavailable", "Could not prepare a new recovery phrase.");
}

/** Drops a new phrase that will not be sealed. */
export async function discardPhrase(phrase: number): Promise<void> {
  try { await command("wallet_phrase_discard", { phrase }); } catch { /* a phrase that is gone is dropped */ }
}

/** Why `text` cannot be a recovery phrase, or null when it can. The check runs natively. */
export async function phraseProblem(text: string): Promise<string | null> {
  const check = JSON.parse(await command<string>("phrase_check", { text: secret(text) })) as { ok: boolean; words: number; reason?: string; position?: number };
  if (check.ok) return null;
  switch (check.reason) {
    case "empty": return "Enter your recovery phrase.";
    case "too-short": return "Use your 18, 21 or 24 word recovery phrase. Shorter phrases are not accepted.";
    case "word-count": return `A recovery phrase has 18, 21 or 24 words; this one has ${check.words}.`;
    case "unknown-word": return check.position === undefined ? "One word is not a recovery phrase word." : `Word ${check.position} is not a recovery phrase word.`;
    case "checksum": return "The recovery phrase checksum failed. Check each word and its position against your backup.";
    default: return "This recovery phrase is not valid.";
  }
}

/** The public fields of a wallet that was sealed, and its keystore text. */
export type Sealed = { readonly address: string; readonly publicKey: string; readonly keystore: string };

/**
 * Seals a phrase the plugin made (create) under `password` for a new wallet at index 0. The plugin writes the
 * keystore at the desktop preset, opens it once more and hands it over only when it gives the phrase's own
 * address; the phrase is spent. No key stays open. The password rule is the plugin's; this page's check is
 * only to say so before the work.
 */
export async function sealNew(profileId: string, phrase: number, password: string): Promise<Sealed> {
  await lockSettled();
  const problem = passwordProblem(password);
  if (problem) throw new PqError("InvalidPassword", problem);
  return command<Sealed>("wallet_seal_new", { profile: profileId, phrase, password: secret(password) });
}

/** Seals a phrase the holder typed (import), as `sealNew`. The phrase is wiped natively when the call ends. */
export async function sealTyped(profileId: string, phrase: string, password: string): Promise<Sealed> {
  await lockSettled();
  const problem = passwordProblem(password);
  if (problem) throw new PqError("InvalidPassword", problem);
  const typed = phrase.trim();
  const phraseProblemText = await phraseProblem(typed);
  if (phraseProblemText) throw new PqError("InvalidPhrase", phraseProblemText);
  return command<Sealed>("wallet_seal_typed", { profile: profileId, phrase: secret(typed), password: secret(password) });
}

// ---- the session: unlock, lock ------------------------------------------------------------------

const open = new Map<string, PqKey>();
let locks = 0;
let lockSeq = 0;
/** The native lock of the last `lockAllPq`, and whether the plugin failed to confirm it. */
let nativeLock: Promise<void> = Promise.resolve();
let lockUnconfirmed = false;

/** The open key of a wallet, or undefined when the holder must enter its password first. */
export function pqKeyFor(walletId: string): PqKey | undefined {
  return open.get(walletId);
}

/** Whether any post-quantum key is open. */
export function anyPqOpen(): boolean {
  return open.size > 0;
}

registerOpenCheck(anyPqOpen);

/**
 * Waits for the plugin's lock, and refuses (`LockFailed`) while it has not confirmed one: a key, a draft or a
 * signed transaction it still held would be usable. Everything that opens a key, signs or sends calls this.
 */
export async function lockSettled(): Promise<void> {
  while (true) {
    const pending = nativeLock;
    await pending;
    if (pending === nativeLock) break;
  }
  if (lockUnconfirmed) throw new PqError("LockFailed", SENTENCES["LockFailed"] ?? "The wallet could not confirm the lock.");
}

/**
 * Opens the key of a saved wallet for the session from its keystore and password. The plugin refuses unless
 * the keystore opens to the saved address at `place.index` (another wallet's keystore, or a wrong index, gives a
 * valid key of an address the holder never saw), and drops the key itself when a lock ran while it derived.
 * Replaces the wallet's open key. One Argon2id run, off this thread.
 */
export async function unlockWallet(walletId: string, profileId: string, keystore: string, password: string, place: PqPlace): Promise<PqKey> {
  await lockSettled();
  const before = locks;
  const opened = await command<{ key: number; address: string; publicKey: string }>("wallet_unlock", { profile: profileId, keystore, password: secret(password), index: place.index, address: place.address });
  const key: PqKey = { handle: opened.key, address: opened.address, publicKey: opened.publicKey };
  // A lock the page ran while the key derived: the plugin dropped it with the lock, this page does not keep it.
  if (locks !== before) { await releaseHandle(key.handle); throw new PqError("KeyReleased", "The wallets locked before the key opened. Nothing was signed."); }
  const previous = open.get(walletId);
  open.set(walletId, key);
  if (previous) await releaseHandle(previous.handle);
  return key;
}

async function releaseHandle(handle: number): Promise<void> {
  try { await command("id_key_release", { key: handle }); } catch { /* a handle that is gone is released */ }
}

/** Releases one wallet's key, if it is open. */
export async function lockWallet(walletId: string): Promise<void> {
  const key = open.get(walletId);
  open.delete(walletId);
  if (key) await releaseHandle(key.handle);
}

/**
 * Opens a wallet's signing key using the active unlocked profile vault password (no password prompt).
 * Throws `PqError("LegacyWalletPasswordRequired")` if the wallet still uses an older per-wallet password.
 */
export async function openVaultKey(walletId: string, profileId: string, place: PqPlace): Promise<PqKey> {
  if (!isTauri()) throw new PqError("Unavailable", "Post-quantum keys need the desktop app.");
  await lockSettled();
  const before = locks;
  let opened: { key: number; address: string; publicKey: string };
  try {
    opened = await invoke<{ key: number; address: string; publicKey: string }>("vault_unlock_wallet", {
      profileId,
      walletId,
      index: place.index,
      address: place.address,
    });
  } catch (reason) {
    throw toPqError(reason, "read");
  }
  const key: PqKey = { handle: opened.key, address: opened.address, publicKey: opened.publicKey };
  if (locks !== before) {
    await releaseHandle(key.handle);
    throw new PqError("KeyReleased", "The profile locked before the key opened. Nothing was signed.");
  }
  const previous = open.get(walletId);
  open.set(walletId, key);
  if (previous) await releaseHandle(previous.handle);
  return key;
}

/**
 * Unlocks a legacy wallet using its previous wallet password, re-sealing its keystore under the
 * unlocked profile's password in native memory so future signing needs no prompt.
 */
export async function openLegacyVaultKey(walletId: string, profileId: string, oldPassword: string, place: PqPlace): Promise<PqKey> {
  if (!isTauri()) throw new PqError("Unavailable", "Post-quantum keys need the desktop app.");
  await lockSettled();
  const before = locks;
  let opened: { key: number; address: string; publicKey: string };
  try {
    opened = await invoke<{ key: number; address: string; publicKey: string }>("vault_unlock_legacy_wallet", {
      profileId,
      walletId,
      oldPassword: secret(oldPassword),
      index: place.index,
      address: place.address,
    });
  } catch (reason) {
    throw toPqError(reason, "read");
  }
  const key: PqKey = { handle: opened.key, address: opened.address, publicKey: opened.publicKey };
  if (locks !== before) {
    await releaseHandle(key.handle);
    throw new PqError("KeyReleased", "The profile locked before the key opened. Nothing was signed.");
  }
  const previous = open.get(walletId);
  open.set(walletId, key);
  if (previous) await releaseHandle(previous.handle);
  return key;
}

/** Confirm or update one old wallet without leaving a signing key open. */
export async function updateLocalWallet(
  profileId: string, walletId: string, place: PqPlace, stillOpen: () => boolean, previous?: string,
): Promise<void> {
  if (!isTauri()) throw new PqError("Unavailable", "Post-quantum keys need the desktop app.");
  const epoch = locks;
  const requireSession = () => {
    if (locks !== epoch || !stillOpen()) throw toPqError({ code: "KeyReleased" });
  };
  await lockSettled();
  requireSession();
  const target = { profileId, walletId, index: place.index, address: place.address };
  const bytes = previous === undefined ? undefined : secret(previous);
  try {
    const opened = await invoke<{ key: number; address: string }>(
      bytes ? "vault_unlock_legacy_wallet" : "vault_unlock_wallet",
      bytes ? { ...target, oldPassword: bytes } : target,
    );
    try {
      requireSession();
      if (opened.address !== place.address) throw toPqError({ code: "WrongWallet" });
    } finally {
      try { await command("id_key_release", { key: opened.key }); }
      catch { throw toPqError({ code: "LockFailed" }); }
    }
    requireSession();
  } catch (reason) {
    throw toPqError(reason, "read");
  } finally {
    bytes?.fill(0);
  }
}

/** Invalidate client entries and pending openings without changing native lock confirmation. */
export function forgetOpenWalletKeys(): void {
  open.clear();
  locks += 1;
}

/**
 * Serializes a native lock command (`wallet_lock` or `profile_lock`) onto the shared lock chain so
 * `lockSettled()` always reflects the latest lock request without races.
 */
export function enqueueNativeLock(runNative: () => Promise<void>): Promise<void> {
  forgetOpenWalletKeys();
  if (!isTauri()) return Promise.resolve();
  const seq = ++lockSeq;
  const run = async () => {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        await runNative();
        if (seq === lockSeq) lockUnconfirmed = false;
        return;
      } catch { /* the next try */ }
    }
    if (seq === lockSeq) lockUnconfirmed = true;
  };
  // A new lock waits for the one before it, so the answer of the last one is the state.
  lockUnconfirmed = true;
  nativeLock = nativeLock.then(run, run);
  return nativeLock;
}

/**
 * The holder's lock, the inactivity lock, a switch or a deletion (`lockAll` of keys.ts calls this): the map
 * is cleared at once, so nothing can use a key while the plugin wipes it, and the plugin's lock wipes every
 * key, draft and signed transaction, even one this page lost track of. A failure is retried and, if it stays,
 * kept: `lockSettled` refuses until a lock is confirmed.
 */
export function lockAllPq(): void {
  void enqueueNativeLock(async () => { await invoke("plugin:iceroot|wallet_lock"); });
}

subscribeLocks(lockAllPq);

// ---- backup and export --------------------------------------------------------------------------

/**
 * The words of a saved wallet's recovery phrase, from its keystore and password, to be shown again; the plugin
 * refuses unless the phrase gives the saved address at `place.index`. The plugin returns the phrase bytes, which
 * are overwritten here once decoded; the words returned are strings, which cannot be wiped, so the screen drops
 * them as soon as it hides them. No key stays open.
 */
export async function showPhrase(profileId: string, keystore: string, password: string, place: PqPlace): Promise<readonly string[]> {
  await lockSettled();
  const bytes = await command<number[]>("wallet_reveal", { profile: profileId, keystore, password: secret(password), index: place.index, address: place.address });
  return revealed(bytes).split(" ");
}

/**
 * The keystore for another wallet to open: the same phrase and password at the web preset, every
 * platform's ceiling. Needs the password. The file says which preset it holds (its header).
 */
export async function exportKeystore(keystore: string, password: string): Promise<string> {
  return command<string>("wallet_export", { keystore, password: secret(password) });
}

/**
 * Restores a wallet from a keystore file (from this app or another wallet) and its password: the wallet's
 * public fields at index 0, and the keystore moved to the desktop preset when it is weaker (never to less
 * memory). The plugin opens a moved keystore again and returns it only when it gives the same address, so the
 * caller may retire the old file once this returns.
 */
export async function restoreFromKeystore(profileId: string, keystore: string, password: string): Promise<Sealed & { moved: boolean }> {
  return command<Sealed & { moved: boolean }>("wallet_restore", { profile: profileId, keystore, password: secret(password) });
}

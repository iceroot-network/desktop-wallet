// Post-quantum keys on the desktop: the recovery phrase, the keystore and the open key all live in
// the native plugin (`tauri-plugin-iceroot`, vendored in vendor/iceroot-sdk), never in this page.
//
// What crosses the bridge, both ways:
// - To native: a typed phrase or password, once per call, as an array of UTF-8 bytes that the plugin
//   overwrites with zeros when the command ends (and this module overwrites its own copy); the
//   keystore text; a profile (public settings); an address index.
// - From native: a handle (a number), an address, a public key, the keystore text, and, only for the
//   two screens that show it, the words of a recovery phrase (`newPhrase`, `showPhrase`).
// No key, seed or password is returned, stored, logged or put in an error. The page cannot ask for one.
//
// Every account is post-quantum (ML-DSA-65); there is no other kind here. A new keystore is the SDK's
// keystore version 1 (Argon2id, XChaCha20-Poly1305, payload = the phrase's entropy) written with the
// desktop preset. A keystore for another wallet is the same keystore at the web preset (`exportKeystore`).
//
// The session map holds one open key per wallet id. It is emptied by `lockAll` of keys.ts (the holder's
// lock, the inactivity lock, a profile switch, a deletion): this module subscribes to it. The plugin also
// drops every key when the page reloads and when the window closes.
//
// Behind `VITE_PQ_SIGNING=1` (signing.ts): nothing here is reached by a screen in a build without it.
//
// Desktop only: these are the plugin's commands. Outside Tauri the calls refuse.

import { invoke, isTauri } from "@tauri-apps/api/core";
import { MIN_PASSWORD_CHARS, subscribeLocks } from "./keys";
import type { NetworkSetting } from "./network";
import { sentenceFor, type Details, type Phase } from "./pqSentences";

/** The keystore format's cap on a password, in bytes of UTF-8 (`MAX_PASSWORD_BYTES` of the keystore crate). */
const MAX_PASSWORD_BYTES = 1024;

/** Keystore parameters, as the plugin takes them. */
export type KeystoreParams = { readonly memoryKib: number; readonly iterations: number; readonly parallelism: number };

/**
 * The presets of the keystore crate (`Preset`): desktop 256 MiB x 3 x 4, mobile 128 MiB x 3 x 4, web
 * 64 MiB x 4 x 4. A keystore is opened only when its header holds exactly one of these.
 */
export const KEYSTORE_PRESETS = {
  desktop: { memoryKib: 262_144, iterations: 3, parallelism: 4 },
  mobile: { memoryKib: 131_072, iterations: 3, parallelism: 4 },
  web: { memoryKib: 65_536, iterations: 4, parallelism: 4 }
} as const satisfies Record<string, KeystoreParams>;

/** The most memory an accepted keystore asks for, passed to the plugin as its ceiling. */
const MAX_MEMORY_KIB = Math.max(...Object.values(KEYSTORE_PRESETS).map(params => params.memoryKib));

/** An open key as the page sees it: a handle, the address and the public key. */
export type PqKey = { readonly handle: number; readonly address: string; readonly publicKey: string };

/** A wallet's place in its phrase: the address index and the address saved for it. */
export type PqPlace = { readonly index: number; readonly address: string };

/** A refusal of a command: the SDK's stable code and its message, which never holds a secret. */
export class PqError extends Error {
  readonly code: string;
  /** The structured details of the refusal (no secret): for a node's refusal, its stable codes. */
  readonly details: Details;
  constructor(code: string, message: string, details: Details = {}) {
    super(message);
    this.name = "PqError";
    this.code = code;
    this.details = details;
  }
}

const SENTENCES: Readonly<Record<string, string>> = {
  WrongPasswordOrCorrupt: "The password is wrong, or this keystore is damaged.",
  InvalidPassword: "This password cannot be used.",
  InvalidPhrase: "This is not a valid recovery phrase.",
  KeyReleased: "The wallet is locked. Enter its password again.",
  ParamsOutOfRange: "This keystore asks for more than this wallet allows, so it was not opened."
};

/** Turns a rejection of the bridge into a `PqError`: the plugin's `{ code, message }` object, or text. */
function refusal(reason: unknown, phase: Phase): PqError {
  if (reason instanceof PqError) return reason;
  if (typeof reason === "object" && reason !== null && "code" in reason && typeof reason.code === "string") {
    const message = "message" in reason && typeof reason.message === "string" ? reason.message : "";
    const details = "details" in reason && typeof reason.details === "object" && reason.details !== null ? reason.details as Details : {};
    return new PqError(reason.code, SENTENCES[reason.code] ?? sentenceFor(reason.code, details, phase) ?? (message || "The wallet could not do that."), details);
  }
  return new PqError("Unavailable", "The wallet could not do that.");
}

/** The words for a `PqError` or any error, never a secret. */
export function pqErrorText(error: unknown, fallback: string): string {
  // A bridge refusal is already a `PqError` with a fixed sentence; any other error is this app's own.
  return error instanceof Error && error.message !== "" ? error.message : fallback;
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
function secret(text: string): number[] {
  const bytes = new TextEncoder().encode(text);
  const copy = Array.from(bytes);
  bytes.fill(0);
  return copy;
}

/** The text of a secret the plugin answered with; the array is overwritten at once. */
function revealed(bytes: number[]): string {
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

/** The profile (JSON) the plugin builds keys under: the network's address and chain, no secret. */
export function pqProfileJson(setting: NetworkSetting): string {
  if (setting.kind === "devnet") throw new PqError("InvalidProfile", "The older devnet has no post-quantum keys.");
  return JSON.stringify({
    id: "wallet",
    backend: "iceroot",
    api: { relays: [setting.relay], ...(setting.indexer === undefined ? {} : { indexer: setting.indexer }) },
    chain: { ...(setting.chainId === undefined ? {} : { chainId: setting.chainId }), ...(setting.nethash === undefined ? {} : { genesisHash: setting.nethash }) },
    keyScheme: "slip10-mldsa65"
  });
}

/** A new 24-word recovery phrase, made natively, to be shown once and written down. */
export async function newPhrase(): Promise<string> {
  return command<string>("phrase_generate");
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
    case "checksum": return "Check the words and their order: this is not a valid recovery phrase.";
    default: return "This recovery phrase is not valid.";
  }
}

// ---- keystores ----------------------------------------------------------------------------------

type Header = KeystoreParams & { readonly payloadKind: string };

/** The bytes (hex) of a keystore's text form, which the plugin's commands take. */
const toHex = (keystore: string) => command<string>("keystore_dearmor", { text: keystore });
/** The text form (`irks:`) of a keystore's bytes (hex), which is what the wallet stores. */
const toText = (hex: string) => command<string>("keystore_armor", { keystore: hex });

/**
 * Refuses a keystore this wallet did not write, before any key derivation: its header is readable and
 * can be edited on disk (an edit fails the authentication anyway, but only after the work). Accepted:
 * the phrase's entropy under exactly one of the presets.
 */
async function checkedHeader(hex: string): Promise<KeystoreParams> {
  const header = JSON.parse(await command<string>("keystore_inspect", { keystore: hex })) as Header;
  const known = Object.values(KEYSTORE_PRESETS).some(params => params.memoryKib === header.memoryKib && params.iterations === header.iterations && params.parallelism === header.parallelism);
  if (header.payloadKind !== "bip39-entropy" || !known) throw new PqError("ParamsOutOfRange", "This keystore was not written with this wallet's settings, so it was not opened.");
  return { memoryKib: header.memoryKib, iterations: header.iterations, parallelism: header.parallelism };
}

/** Whether `params` should move to the desktop preset: less memory, or the same memory and fewer passes. */
export function weakerThanDesktop(params: KeystoreParams): boolean {
  const desktop = KEYSTORE_PRESETS.desktop;
  return params.memoryKib < desktop.memoryKib || (params.memoryKib === desktop.memoryKib && params.iterations < desktop.iterations);
}

const paramsJson = (params: KeystoreParams) => JSON.stringify(params);

/** The key at `index` of the phrase in `hex`, opened natively (the phrase never reaches the page). */
async function openKey(profile: string, hex: string, password: string, index: number): Promise<PqKey> {
  const key = await command<{ key: number; address: string; publicKey: string }>("id_key_unlock", { profile, keystore: hex, password: secret(password), account: 0, index, maxMemoryKib: MAX_MEMORY_KIB });
  return { handle: key.key, address: key.address, publicKey: key.publicKey };
}

async function releaseHandle(handle: number): Promise<void> {
  try { await command("id_key_release", { key: handle }); } catch { /* a handle that is gone is released */ }
}

/**
 * Seals a checked phrase under `password` for a new wallet at index 0: its public fields and the
 * keystore text, at the desktop preset. This is create (a phrase from `newPhrase` that the holder wrote
 * down) and import (a phrase the holder typed) alike. The keystore is opened once more and must give the
 * phrase's own address before it is returned, since after this the written-down words and the keystore
 * are the only ways in. No key stays open.
 */
export async function sealWallet(profile: string, phrase: string, password: string): Promise<{ address: string; publicKey: string; keystore: string }> {
  const problem = passwordProblem(password);
  if (problem) throw new PqError("InvalidPassword", problem);
  const phraseProblemText = await phraseProblem(phrase.trim());
  if (phraseProblemText) throw new PqError("InvalidPhrase", phraseProblemText);
  const derived = await command<{ key: number; address: string; publicKey: string }>("id_key_from_phrase", { profile, phrase: secret(phrase.trim()), account: 0, index: 0 });
  await releaseHandle(derived.key);
  const hex = await command<string>("keystore_encrypt", { phrase: secret(phrase.trim()), password: secret(password), params: paramsJson(KEYSTORE_PRESETS.desktop) });
  const reopened = await openKey(profile, hex, password, 0);
  await releaseHandle(reopened.handle);
  if (reopened.address !== derived.address) throw new PqError("WrongPasswordOrCorrupt", "The keystore did not open to the phrase's own address, so nothing was saved.");
  return { address: derived.address, publicKey: derived.publicKey, keystore: await toText(hex) };
}

// ---- the session: unlock, lock ------------------------------------------------------------------

const open = new Map<string, PqKey>();
let locks = 0;

/** The open key of a wallet, or undefined when the holder must enter its password first. */
export function pqKeyFor(walletId: string): PqKey | undefined {
  return open.get(walletId);
}

/** Whether any post-quantum key is open. */
export function anyPqOpen(): boolean {
  return open.size > 0;
}

/**
 * Opens the key of a saved wallet for the session from its keystore and password, refused unless it is the
 * saved address (a wrong index or another wallet's keystore gives a valid key of an address the holder never
 * saw). Replaces the wallet's open key only when the check passes. One Argon2id run, off this thread.
 */
export async function unlockWallet(walletId: string, profile: string, keystore: string, password: string, place: PqPlace): Promise<PqKey> {
  const before = locks;
  const hex = await toHex(keystore);
  await checkedHeader(hex);
  const key = await openKey(profile, hex, password, place.index);
  // A lock that ran while the key derived: the key is not kept.
  if (locks !== before) { await releaseHandle(key.handle); throw new PqError("KeyReleased", "The wallets locked before the key opened. Nothing was signed."); }
  if (key.address !== place.address) { await releaseHandle(key.handle); throw new PqError("WrongPasswordOrCorrupt", "This keystore belongs to another wallet."); }
  const previous = open.get(walletId);
  open.set(walletId, key);
  if (previous) await releaseHandle(previous.handle);
  return key;
}

/** Releases one wallet's key, if it is open. */
export async function lockWallet(walletId: string): Promise<void> {
  const key = open.get(walletId);
  open.delete(walletId);
  if (key) await releaseHandle(key.handle);
}

/**
 * Releases every open key. The map is cleared at once, so nothing can use a key while the plugin wipes it;
 * `lockAll` of keys.ts calls this (the holder's lock, the inactivity lock, a switch, a deletion).
 */
export function lockAllPq(): void {
  const keys = [...open.values()];
  open.clear();
  locks += 1;
  for (const key of keys) void releaseHandle(key.handle);
}

subscribeLocks(lockAllPq);

// ---- backup and export --------------------------------------------------------------------------

/**
 * The words of a saved wallet's recovery phrase, from its keystore and password, to be shown again;
 * refused unless the phrase gives the saved address at `place` (when given). The plugin returns the
 * phrase bytes, which are overwritten here once decoded; the words returned are strings, which cannot be
 * wiped, so the screen drops them as soon as it hides them. No key stays open.
 */
export async function showPhrase(profile: string, keystore: string, password: string, place?: PqPlace): Promise<readonly string[]> {
  const hex = await toHex(keystore);
  await checkedHeader(hex);
  const bytes = await command<number[]>("keystore_decrypt", { keystore: hex, password: secret(password), maxMemoryKib: MAX_MEMORY_KIB });
  const phrase = revealed(bytes);
  if (place) {
    const proof = await command<{ key: number; address: string }>("id_key_from_phrase", { profile, phrase: secret(phrase), account: 0, index: place.index });
    await releaseHandle(proof.key);
    if (proof.address !== place.address) throw new PqError("WrongPasswordOrCorrupt", "This keystore belongs to another wallet.");
  }
  return phrase.split(" ");
}

/**
 * The keystore for another wallet to open: the same phrase and password at the web preset, every
 * platform's ceiling. Needs the password. The file says which preset it holds (its header).
 */
export async function exportKeystore(keystore: string, password: string): Promise<string> {
  const hex = await toHex(keystore);
  await checkedHeader(hex);
  const moved = await command<string>("keystore_reencrypt", { keystore: hex, password: secret(password), params: paramsJson(KEYSTORE_PRESETS.web), maxMemoryKib: MAX_MEMORY_KIB });
  return toText(moved);
}

/**
 * Restores a wallet from a keystore file (from this app or another wallet) and its password: the wallet's
 * public fields at index 0, and the keystore moved to the desktop preset when it is weaker (never to less
 * memory). The password opens it once to read the address and, when it moves, once more to write.
 */
export async function restoreFromKeystore(profile: string, keystore: string, password: string): Promise<{ address: string; publicKey: string; keystore: string; moved: boolean }> {
  const hex = await toHex(keystore);
  const params = await checkedHeader(hex);
  const key = await openKey(profile, hex, password, 0);
  await releaseHandle(key.handle);
  if (!weakerThanDesktop(params)) return { address: key.address, publicKey: key.publicKey, keystore: await toText(hex), moved: false };
  const moved = await command<string>("keystore_reencrypt", { keystore: hex, password: secret(password), params: paramsJson(KEYSTORE_PRESETS.desktop), maxMemoryKib: MAX_MEMORY_KIB });
  return { address: key.address, publicKey: key.publicKey, keystore: await toText(moved), moved: true };
}

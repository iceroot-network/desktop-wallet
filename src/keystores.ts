// Wallet keystores: each wallet's recovery phrase as the SDK keystore's text form (`irks:`),
// encrypted by the SDK under that wallet's password (keys.ts, `sealNewWallet`). Never a phrase or
// a password.
//
// Desktop only: the native app keeps one file per wallet under `keystores/` in its local data
// directory, through the commands of `src-tauri/src/lib.rs`, which check both ids and the text form
// again and never replace a file. Saving the text a file already holds succeeds: another try after
// a failed save may find the keystore its first try left. Keystores stay out of `app-state.json`, so the metadata file and
// its export hold none. The browser preview has no app data directory: it keeps keystores in this
// module's memory until the page reloads, and the create step says so.
import { invoke, isTauri } from "@tauri-apps/api/core";
import { lockSettled, revealed, secret, toPqError } from "./pqKeys";

/** The longest keystore text accepted: `MAX_KEYSTORE_CHARS` in lib.rs. */
export const MAX_KEYSTORE_CHARS = 1024;

export function validKeystoreText(value: unknown): value is string {
  return typeof value === "string" && value.length <= MAX_KEYSTORE_CHARS && /^irks:[A-Za-z0-9_-]+$/.test(value);
}

/** Whether keystores outlive the page: true in the desktop app, false in the browser preview. */
export function keystoresPersist(): boolean {
  return isTauri();
}

/**
 * A native command. Tauri rejects with the command's error text as a plain string; it goes on as
 * an Error, whose message the screens show (network.ts, `errorText`).
 */
async function command<T>(...call: Parameters<typeof invoke>): Promise<T> {
  try { return await invoke<T>(...call); }
  catch (reason) { throw reason instanceof Error ? reason : new Error(String(reason)); }
}

const previewKeystores = new Map<string, string>();
const previewKey = (profileId: string, walletId: string) => `${profileId}/${walletId}`;

export async function saveKeystore(profileId: string, walletId: string, keystore: string): Promise<void> {
  if (!validKeystoreText(keystore)) throw new Error("This is not a wallet keystore. Nothing was saved.");
  if (isTauri()) { await command("save_keystore", { profileId, walletId, keystore }); return; }
  const existing = previewKeystores.get(previewKey(profileId, walletId));
  if (existing === keystore) return;
  if (existing !== undefined) throw new Error("This wallet already has a keystore.");
  previewKeystores.set(previewKey(profileId, walletId), keystore);
}

/** The wallet's keystore text, or null when it has none. */
export async function loadKeystore(profileId: string, walletId: string): Promise<string | null> {
  const text = isTauri()
    ? await command<string | null>("load_keystore", { profileId, walletId })
    : previewKeystores.get(previewKey(profileId, walletId)) ?? null;
  if (text !== null && !validKeystoreText(text)) throw new Error("The stored keystore could not be read.");
  return text;
}

export async function removeKeystore(profileId: string, walletId: string): Promise<void> {
  if (isTauri()) { await command("remove_keystore", { profileId, walletId }); return; }
  previewKeystores.delete(previewKey(profileId, walletId));
}

export async function removeProfileKeystores(profileId: string): Promise<void> {
  if (isTauri()) { await command("remove_profile_keystores", { profileId }); return; }
  for (const key of [...previewKeystores.keys()]) if (key.startsWith(`${profileId}/`)) previewKeystores.delete(key);
}

export async function removeAllKeystores(): Promise<void> {
  if (isTauri()) { await command("remove_all_keystores"); return; }
  previewKeystores.clear();
}

/** A keystore file that no wallet of the current wallet data names. */
export type OrphanKeystore = { profileId: string; walletId: string };

/** The keystore files no saved wallet names. None in the browser preview, which keeps no files. */
export async function listOrphanKeystores(): Promise<OrphanKeystore[]> {
  return isTauri() ? command<OrphanKeystore[]>("list_orphan_keystores") : [];
}

/** The host checks again that no saved wallet uses this keystore before opening it. */
export async function revealOrphanPhrase(profileId: string, walletId: string, password: string): Promise<readonly string[]> {
  if (!isTauri()) throw new Error("Only the desktop app keeps keystore files.");
  await lockSettled();
  const encoded = secret(password);
  try {
    const bytes = await invoke<number[]>("reveal_orphan_keystore_phrase", { profileId, walletId, password: encoded });
    return revealed(bytes).split(" ");
  } catch (reason) {
    throw toPqError(reason);
  } finally {
    encoded.fill(0);
  }
}

/**
 * "Start over" after wallet data that was refused: the native side renames `app-state.json` to
 * `app-state.rejected-<UTC time>.json`, never deleting or replacing a file, and leaves `keystores/`
 * alone. Returns the new file name.
 */
export async function startOver(): Promise<string> {
  if (!isTauri()) throw new Error("Only the desktop app keeps a wallet data file.");
  return command<string>("start_over");
}

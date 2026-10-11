// Deleting wallets of a profile, in the one order every deletion uses: the open keys first, then,
// one wallet at a time, its keystore and then the metadata without it.
//
// A keystore holds a wallet's recovery phrase, encrypted under its password (keystores.ts), and goes
// before the reference that names it: a keystore without a reference would keep an encrypted phrase
// on this device that no screen lists. A reference without a keystore is a wallet that asks for its
// recovery phrase to sign, as every wallet added from the Wallets page does. The next wallet's
// keystore is removed only once the save without the one before it has resolved, and the first step
// that fails stops the deletion; removing a keystore that is already gone succeeds (`removed` in
// src-tauri/src/lib.rs), so a deletion that stopped finishes when run again.

export type DeletionSteps = {
  /** Releases the open keys before any keystore goes. */
  readonly releaseKeys: (walletIds: readonly string[]) => void;
  /** Removes one wallet's keystore; a wallet without one succeeds. */
  readonly removeKeystore: (walletId: string) => Promise<void>;
  /** Saves the profile without this wallet, built from the newest state. */
  readonly saveWithout: (walletId: string) => Promise<void>;
  /** Removes what is left in the profile's keystore folder, once every wallet asked for is deleted. */
  readonly removeLeftovers?: () => Promise<void>;
};

export type DeletionOutcome = {
  /** Gone from the keystores and from the metadata. */
  readonly deleted: readonly string[];
  /** At most one: its keystore is gone, but the metadata that lists it could not be saved. */
  readonly unsaved: readonly string[];
  /** Untouched: keystore and reference as they were. */
  readonly kept: readonly string[];
  /** Each failure, wrapped, so a rejection without a reason still counts. */
  readonly keystoreError?: { readonly reason: unknown };
  readonly metadataError?: { readonly reason: unknown };
  readonly leftoverError?: { readonly reason: unknown };
};

/** The profiles of an app state, as far as a deletion reads them: their ids and their wallets' ids. */
type Listing = { readonly userProfiles: readonly { readonly id: string; readonly wallets: readonly { readonly id: string }[] }[] };

/** Whether every id is a wallet `profileId` lists in `state`, and there is at least one. */
export function stillListed(state: Listing, profileId: string, walletIds: readonly string[]): boolean {
  const listed = new Set(state.userProfiles.find(profile => profile.id === profileId)?.wallets.map(wallet => wallet.id));
  return walletIds.length > 0 && walletIds.every(id => listed.has(id));
}

/** Whether `profileId` is in `state` and lists no wallet: only then may its keystore folder go. */
export function listsNoWallet(state: Listing, profileId: string): boolean {
  return state.userProfiles.find(profile => profile.id === profileId)?.wallets.length === 0;
}

/** Deletes `walletIds` in list order through `steps`, and says what was and was not deleted. */
export async function deleteWallets(walletIds: readonly string[], steps: DeletionSteps): Promise<DeletionOutcome> {
  steps.releaseKeys(walletIds);
  const deleted: string[] = [];
  for (const [at, id] of walletIds.entries()) {
    try { await steps.removeKeystore(id); }
    catch (reason) { return { deleted, unsaved: [], kept: walletIds.slice(at), keystoreError: { reason } }; }
    try { await steps.saveWithout(id); }
    catch (reason) { return { deleted, unsaved: [id], kept: walletIds.slice(at + 1), metadataError: { reason } }; }
    deleted.push(id);
  }
  if (!steps.removeLeftovers) return { deleted, unsaved: [], kept: [] };
  try { await steps.removeLeftovers(); return { deleted, unsaved: [], kept: [] }; }
  catch (reason) { return { deleted, unsaved: [], kept: [], leftoverError: { reason } }; }
}

// The Accounts page's view of a profile: its recovery-phrase wallets, grouped by phrase. Addresses
// of one phrase are unrelated without it (hardened derivation), so a group is known only from a
// wallet at index 0 or from a stored first address (storage.ts, `firstAddress`).

import { MAX_INDEX, type WalletReference } from "./storage";

export type PhraseGroup = {
  /** The phrase's first address, or null for a wallet above index 0 saved without one. */
  readonly firstAddress: string | null;
  /** The group's wallets by address index, lowest first. */
  readonly wallets: readonly WalletReference[];
  /** The index after the group's highest one, or null past the last index. */
  readonly nextIndex: number | null;
};

/** A wallet's address index. One saved without an index is at index 0, as signing reads it. */
export function indexOf(wallet: WalletReference): number {
  return wallet.index ?? 0;
}

/** The first address of a phrase wallet's phrase, when it is known; null for any other wallet. */
export function firstAddressOf(wallet: WalletReference): string | null {
  if (wallet.kind !== "phrase") return null;
  return indexOf(wallet) === 0 ? wallet.address : wallet.firstAddress ?? null;
}

/** A phrase wallet above index 0 saved without a first address: nothing public tells its phrase. */
function unlinked(wallet: WalletReference): boolean {
  return wallet.kind === "phrase" && indexOf(wallet) > 0 && wallet.firstAddress === undefined;
}

/** A phrase wallet above index 0 grouped under `firstAddress`: a wallet of that phrase already. */
function groupedUnder(wallet: WalletReference, firstAddress: string): boolean {
  return indexOf(wallet) > 0 && firstAddressOf(wallet) === firstAddress;
}

/**
 * Whether adding a phrase's next address passes over `address`, an address of that phrase, because
 * the profile's `wallets` hold it already; then the ids of the wallets it links, otherwise null.
 * `firstAddress` is the phrase's first address, as the checked phrase gave it. The address is
 * passed over only when every wallet holding it is one of:
 * - a phrase wallet above index 0 saved without a first address: it has this address, so it is
 *   this phrase's, and it takes the phrase's first address when the new wallet is saved;
 * - a phrase wallet above index 0 grouped under `firstAddress`: it is in this phrase's group
 *   already, so nothing is linked and it is left as it is;
 * - a tracked address, which is left as it is.
 * An address no wallet holds is the one to add; one any other wallet holds is not passed over, and
 * the save refuses it as an address the profile already holds.
 */
export function passOver(wallets: readonly WalletReference[], address: string, firstAddress: string): string[] | null {
  const holders = wallets.filter(wallet => wallet.address === address);
  if (!holders.length || !holders.every(wallet => wallet.kind === "watch" || unlinked(wallet) || groupedUnder(wallet, firstAddress))) return null;
  return holders.filter(unlinked).map(wallet => wallet.id);
}

/**
 * The profile's phrase wallets by phrase, in the order each phrase first appears. A tracked
 * address has no phrase and is left out; a wallet above index 0 saved without a first address
 * stands alone, since nothing public tells which phrase it belongs to.
 */
export function phraseGroups(wallets: readonly WalletReference[]): PhraseGroup[] {
  const groups: { firstAddress: string | null; wallets: WalletReference[] }[] = [];
  for (const wallet of wallets) {
    if (wallet.kind !== "phrase") continue;
    const first = firstAddressOf(wallet);
    const group = first === null ? undefined : groups.find(item => item.firstAddress === first);
    if (group) group.wallets.push(wallet);
    else groups.push({ firstAddress: first, wallets: [wallet] });
  }
  return groups.map(({ firstAddress, wallets: members }) => {
    const sorted = [...members].sort((a, b) => indexOf(a) - indexOf(b));
    const highest = indexOf(sorted[sorted.length - 1]);
    return { firstAddress, wallets: sorted, nextIndex: highest < MAX_INDEX ? highest + 1 : null };
  });
}

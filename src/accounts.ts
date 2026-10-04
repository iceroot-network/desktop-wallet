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

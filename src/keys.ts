// Keys for the session only: one open `Account` per wallet id, never stored.
//
// An `Account` holds a handle to a key that lives in the SDK's WebAssembly memory; the secret key
// never crosses into JavaScript. `release()` wipes it. The app releases every handle when the
// holder locks the wallets, switches profile, closes the window, and after five minutes without
// input (App.tsx), and a single handle when its wallet is removed.
//
// Desktop only, until the native plugin: the desktop wallet has no key store yet, so the holder
// types the recovery phrase each session and only the address and its index are stored. With the
// native plugin, `openWallet` becomes `net.keys.fromKeystore(stored, password, options)` over the
// SDK's keystore with the desktop preset, and the rest of this module stays.
//
// Porting:
// - Browser wallet (MV3 extension): keys exist only in the sandbox page, for one operation
//   (`Keys.fromPhrase`, sign, `release`), unlocked from its encrypted vault, which moves to the
//   SDK's keystore with the web preset. The wallet page never holds an `Account`.
// - Mobile wallet (Tauri): no create, import or signing until the native plugin and its keystore
//   with the mobile preset; until then only `watchAddress` applies.

import { Address, Mnemonic, type Account, type Network } from "@iceroot-network/sdk";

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
 * Derives the key of `phrase` at account 0 and `index`, and holds it for `walletId` until it is
 * released. With `address`, the key must belong to it: a phrase of another wallet is refused.
 * Every open handle of the wallet is replaced.
 */
export function openWallet(net: Network, walletId: string, phrase: string, options: { index: number; address?: string }): Account {
  const problem = phraseProblem(phrase);
  if (problem) throw new Error(problem);
  // The SDK overwrites a phrase given as bytes with zeros once the key is derived. The string the
  // holder typed cannot be wiped (JavaScript strings are immutable), so the screens clear their
  // copy as soon as this returns.
  const account = net.keys.fromPhrase(new TextEncoder().encode(phrase.trim()), { account: 0, index: options.index });
  if (options.address !== undefined && account.address !== options.address) {
    account.release();
    throw new Error("This recovery phrase belongs to another wallet.");
  }
  releaseWallet(walletId);
  handles.set(walletId, account);
  return account;
}

/** The open key of a wallet, or undefined when the holder must enter its phrase first. */
export function accountFor(walletId: string): Account | undefined {
  return handles.get(walletId);
}

/** Releases the key of one wallet, if it is open. */
export function releaseWallet(walletId: string): void {
  handles.get(walletId)?.release();
  handles.delete(walletId);
}

/** Releases every open key. */
export function lockAll(): void {
  for (const account of handles.values()) account.release();
  handles.clear();
}

/** Whether any key is open, for the lock button. */
export function anyOpen(): boolean {
  return handles.size > 0;
}

/**
 * The canonical form of an address of this network, for a watch-only wallet or a contact.
 * Throws with a sentence for text that is not an address of the connected network.
 */
export function watchAddress(net: Network, text: string): string {
  const check = Address.check(text.trim(), net);
  if (!check.ok) throw new Error(`This is not an address of the connected network (${check.reason}).`);
  return Address.parse(text.trim(), net).toString();
}

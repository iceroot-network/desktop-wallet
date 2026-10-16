// What the pages show, read from the network: the profile's wallets with their balances and
// votes, the validator directory, and a wallet's history.
//
// A node failure throws: the pages show an error, never sample or cached data as if it were
// current. Amounts stay `bigint` base units until `formatAmount` turns them into text.
//
// Porting: the same calls serve the browser wallet's page (`wallet.js`, browser-wallet.md, step 6)
// and the mobile wallet's domain layer (mobile-wallet.md, step 2). Only where the list of wallets
// comes from differs. Take `safeText` as it is here: it escapes what the SDK now escapes in the
// lines of what is signed (invisible format characters, spaces other than the ASCII space, runs of
// spaces), which is more than the older copy in the SDK's browser wallet guide.

import { Address, Amount, balanceOf, type AccountInfo, type Network, type TxRecord, type ValidatorInfo, type ValidatorStatus } from "@iceroot-network/sdk";

/** A wallet of the profile to read, as storage.ts keeps it. */
export type WalletRef = { readonly id: string; readonly name: string; readonly address: string };

/** One wallet as the pages show it. */
export type WalletView = {
  readonly ref: WalletRef;
  /** Balances per asset, nonce, current vote (entries of `{ validator, basisPoints }`), validator name. */
  readonly info: AccountInfo;
  /** ROOT in base units. */
  readonly balance: bigint;
};

/** What the pages read. */
export type WalletData = {
  readonly wallets: readonly WalletView[];
  /** Wallets whose stored address is not an address of the connected network, with the reason. */
  readonly unreadable: readonly { readonly ref: WalletRef; readonly problem: string }[];
  /** Every registered validator, in rank order. */
  readonly validators: readonly ValidatorInfo[];
  /** The node's last block when the data was read. */
  readonly height: bigint;
};

/**
 * Reads every wallet and the validator directory. A wallet whose address belongs to another
 * network (a devnet that was reset with another address format) is listed in `unreadable`
 * instead of failing the whole read.
 */
export async function loadWalletData(net: Network, refs: readonly WalletRef[]): Promise<WalletData> {
  // Reads the node's status: the height the pages show ("Read at block N"), which `net.rules` and
  // the fees of the next draft follow. The SDK caches no reads, so nothing else needs refreshing.
  // One request per call: on a `net.watch` block event the watch has just read the status, so a
  // wallet on a slow link may skip it there and use `net.height`.
  const status = await net.refresh();
  const readable: WalletRef[] = [];
  const unreadable: { ref: WalletRef; problem: string }[] = [];
  for (const ref of refs) {
    const problem = addressProblem(net, ref.address);
    if (problem) unreadable.push({ ref, problem });
    else readable.push(ref);
  }
  const wallets = await Promise.all(
    readable.map(async (ref) => {
      // An address the chain has never seen reads as an empty account, not as an error.
      const info = await net.accounts.get(ref.address);
      return { ref, info, balance: balanceOf(info) };
    }),
  );
  const validators: ValidatorInfo[] = [];
  for (let page = 1; ; page += 1) {
    const listing = await net.validators.list({ page, limit: 100 });
    validators.push(...listing.items);
    if (!listing.hasNext) break;
  }
  return { wallets, unreadable, validators, height: status.height };
}

/** One page of a wallet's history, newest first. One transfer is one record, however many recipients it pays. */
export async function historyOf(net: Network, address: string, page = 1): Promise<{ readonly records: readonly TxRecord[]; readonly hasNext: boolean }> {
  const listing = await net.history.forAccount(address, { page, limit: 25 });
  return { records: listing.items, hasNext: listing.hasNext };
}

/** An amount of the network's token with its symbol, such as "1,250.5 dRT". */
export function formatAmount(net: Network, units: bigint): string {
  return `${Amount.format(units, net.token.decimals, { grouping: true })} ${net.token.symbol}`;
}

/**
 * Text from the chain or the node, made safe to show: a memo, a validator's name, an address in a
 * record, a node's message. Control characters, line and paragraph separators, bidirectional
 * formatting and other invisible format characters, every space but the ASCII space and every
 * space of a run of two or more ASCII spaces are written as `\uXXXX`, and a backslash as `\\`, as
 * the SDK writes the lines of `draft.summary`. React already escapes HTML; this stops text that
 * reorders, splits or pads what the holder reads, such as a memo with U+202E that shows an address
 * backwards, or a run of blank space that pushes text out of sight.
 */
export function safeText(text: string): string {
  // The same characters as the SDK's own escaping of `draft.summary.lines`.
  const escape = (char: string) => `\\u${(char.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")}`;
  return text.replace(/[\\\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Bidi_Control}]|(?! )\p{Zs}| {2,}/gu, (match) =>
    match === "\\" ? "\\\\" : match.startsWith(" ") ? escape(" ").repeat(match.length) : escape(match));
}

/** Why `text` is not an address of the connected network, or null when it is one. */
export function addressProblem(net: Network, text: string): string | null {
  const check = Address.check(text.trim(), net);
  return check.ok ? null : `This is not an address of the connected network (${check.reason}).`;
}

/** A validator's status as the pages word it. */
export const STATUS_WORDS: Readonly<Record<ValidatorStatus, string>> = {
  active: "active",
  standby: "on standby",
  "resigned-temporary": "resigned for now",
  "resigned-permanent": "resigned for good",
};

/**
 * A validator's produced blocks against its assigned slots, in percent with two decimals, or null
 * before its first slot. The node reports lifetime counters today, not a recent window.
 */
export function uptime(validator: ValidatorInfo): number | null {
  const assigned = validator.production.produced + validator.production.missed;
  return assigned === 0n ? null : Number((validator.production.produced * 10_000n) / assigned) / 100;
}

/** A validator's lifetime production as the pages word it: its share of assigned slots (`uptime`) and its produced blocks. */
export function productionText(validator: ValidatorInfo): string {
  const production = uptime(validator);
  return `${production === null ? "No slots yet" : `${production}% of slots produced`} · ${String(validator.production.produced)} blocks`;
}

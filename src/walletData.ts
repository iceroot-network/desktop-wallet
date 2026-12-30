// What the pages show, read from the network: the profile's wallets with their balances and
// votes, the validator directory, and a wallet's history.
//
// A node failure throws: the pages show an error, never sample or cached data as if it were
// current. Amounts stay `bigint` base units until `formatAmount` turns them into text.
//
// Porting: the same calls serve the browser wallet's page (`wallet.js`)
// and the mobile wallet's domain layer. Only where the list of wallets comes from differs. Take
// `safeText` as it is here: it escapes what the SDK now escapes in the lines of what is signed
// (invisible format characters, spaces other than the ASCII space, runs of spaces), which is more
// than the older copy in the SDK's browser wallet guide.

import { heartwoodOf } from "./heartwoodNetwork";
import { addressProblemFor, ChainError } from "./heartwood";
import { Amount } from "./amount";
import type { AccountInfo, Network, TxRecord, ValidatorDirectoryPage, ValidatorInfo, ValidatorStatus } from "./chainTypes";
import { BadResponse } from "./iceRootErrors";

import { nativeTicker } from "./shared/wallet-ops/ticker";

/**
 * Request guards and validator sessions return already formatted refusal messages.
 * Mask only their held amount at render time so toggling privacy updates an open
 * error too. Transaction amounts, fees and signing status must stay readable.
 */
export function operationMessage(text: string, hideBalances = false): string {
  return hideBalances ? text.replace(/(account holds )\d[\d.,]*/g, "$1••••") : text;
}

/** A wallet of the profile to read, as storage.ts keeps it. */
export type WalletRef = { readonly id: string; readonly name: string; readonly address: string; readonly icon?: string };

/** One wallet as the pages show it. */
export type WalletView = {
  readonly ref: WalletRef;
  /** Balances per asset, nonce, current vote (entries of `{ validator, basisPoints }`), validator name. */
  readonly info: AccountInfo;
  /** ROOT in base units. */
  readonly balance: bigint;
  /** The sender has been checked, but this row still belongs to the previous read. */
  readonly awaitingRefresh?: true;
};

/** What the pages read. */
export type WalletData = {
  readonly wallets: readonly WalletView[];
  /** Wallets whose stored address is not an address of the connected network, with the reason. */
  readonly unreadable: readonly { readonly ref: WalletRef; readonly problem: string }[];
  /** Every registered validator, in rank order. */
  readonly validators: readonly ValidatorInfo[];
  /** A refused directory has no usable entries. A complete, empty directory has no flag. */
  readonly directoryUnavailable?: true;
  /** Present only when all pages form a complete snapshot at one block. */
  readonly directoryBlock?: string;
  /** The node's last block and synchronization flag from the same status read. */
  readonly height: bigint;
  readonly synced?: boolean | null;
};

const ACCOUNT_READERS = 4;

/** A closed profile no longer needs queued reads. The network has not failed. */
export class WalletReadStopped extends Error {}

/** Keep at most four distinct account reads active. Never carry an answer into the next refresh. */
async function readAccounts(net: Network, refs: readonly WalletRef[], stopped?: () => boolean): Promise<WalletView[]> {
  const addresses = [...new Set(refs.map(ref => ref.address))];
  const accounts = new Map<string, AccountInfo>();
  let next = 0;
  const worker = async () => {
    while (!stopped?.() && next < addresses.length) {
      const address = addresses[next++]!;
      try {
        accounts.set(address, await net.accounts.get(address));
      } catch (error) {
        // Do not start another lookup after a failure. Let the other in-flight reads settle.
        next = addresses.length;
        throw error;
      }
    }
  };
  const results = await Promise.allSettled(Array.from({ length: Math.min(addresses.length, ACCOUNT_READERS) }, worker));
  const failed = results.find(result => result.status === "rejected");
  if (failed) throw failed.reason;
  if (stopped?.()) throw new WalletReadStopped();
  return refs.map(ref => {
    const info = accounts.get(ref.address)!;
    return { ref, info, balance: info.balances.find(balance => balance.asset === net.token.assetId)?.amount ?? 0n };
  });
}

/**
 * Reads every wallet and the validator directory. A wallet whose address belongs to another
 * network (a devnet that was reset with another address format) is listed in `unreadable`
 * instead of failing the whole read.
 */
export async function loadWalletData(net: Network, refs: readonly WalletRef[], options: {
  readonly afterWatch?: boolean;
  readonly stopped?: () => boolean;
  /** The lifecycle can retain accounts after a directory refusal by rechecking the chain identity. */
  readonly onDirectoryError?: (error: BadResponse | ChainError) => void;
} = {}): Promise<WalletData> {
  // Reads the node's status: the height the pages show ("Read at block N"), which `net.rules` and
  // the fees of the next draft follow. After a `net.watch` block event the watch's poll has just
  // refreshed the network, so its height stands; every other read asks the node.
  const { height, synced } = options.afterWatch ? net : await net.refresh();
  if (options.stopped?.()) throw new WalletReadStopped();
  const readable: WalletRef[] = [];
  const unreadable: { ref: WalletRef; problem: string }[] = [];
  for (const ref of refs) {
    const problem = addressProblem(net, ref.address);
    if (problem) unreadable.push({ ref, problem });
    else readable.push(ref);
  }
  const readingWallets = readAccounts(net, readable, options.stopped);
  // Overlap the first directory page with the accounts. Observe an early page failure immediately,
  // but keep account errors first and never request further pages if an account failed.
  const firstPage = Promise.allSettled([net.validators.list({ page: 1, limit: DIRECTORY_PAGE, offset: 0 })]);
  const wallets = await readingWallets;
  const [first] = await firstPage;
  if (options.stopped?.()) throw new WalletReadStopped();
  try {
    if (first.status === "rejected") throw first.reason;
    const directory = await readDirectory(net, first.value, options.stopped);
    return { wallets, unreadable, ...directory, height, synced };
  } catch (error) {
    // Connection, identity and account failures must still go through the normal failure path.
    if (!options.onDirectoryError || !(error instanceof BadResponse || (error instanceof ChainError && error.code === "bad-answer"))) throw error;
    options.onDirectoryError(error);
    return { wallets, unreadable, height, synced, validators: [], directoryUnavailable: true };
  }
}

/** The page size of the directory read: the node API's largest, as the SDK's own reader asks. */
const DIRECTORY_PAGE = 100;
/** The most validators the directory read takes: as many as the SDK's vote snapshot reads. */
const MAX_DIRECTORY = 2_000;

/** Accept a contiguous list of distinct validators. Only a single block can also verify seats. */
async function readDirectory(net: Network, first: ValidatorDirectoryPage, stopped?: () => boolean) {
  let directoryBlock = first.block;
  const names = new Set<string>();
  const validators: ValidatorInfo[] = [];
  let listing = first;
  for (let page = 1; ; page += 1) {
    if (listing.items.length > DIRECTORY_PAGE) throw new BadResponse(`a page of validators has more than ${DIRECTORY_PAGE} items`, { reason: "page-too-long", page });
    if (listing.total > BigInt(MAX_DIRECTORY)) throw new BadResponse(`the node lists more than ${MAX_DIRECTORY} validators`, { reason: "too-many", limit: MAX_DIRECTORY });
    if (listing.block !== first.block) directoryBlock = undefined;
    const end = validators.length + listing.items.length;
    if (listing.page !== page || listing.totalIsEstimate || listing.total !== first.total || BigInt(end) > first.total) {
      throw new BadResponse("inconsistent validator count", { reason: "total", page });
    }
    for (const item of listing.items) {
      if (!item.name.trim() || names.has(item.name)) throw new BadResponse("invalid validator name in directory", { reason: "name", page });
      names.add(item.name);
      validators.push(item);
    }
    // A continuation must start at the first unread row. Each request consumes at least one
    // entry of the bounded total, except for the valid empty directory.
    const next = listing.nextOffset;
    const more = BigInt(end) < first.total;
    if (listing.hasNext !== more || (more && !listing.items.length) || next !== (more ? end : null)) {
      throw new BadResponse("incomplete validator directory", { reason: "continuation", page });
    }
    if (next === null) return { validators, directoryBlock };
    if (stopped?.()) throw new WalletReadStopped();
    listing = await net.validators.list({ page: page + 1, limit: DIRECTORY_PAGE, offset: next });
  }
}

/** One page of a wallet's history, newest first. One transfer is one record, however many recipients it pays. */
export async function historyOf(net: Network, address: string, page = 1): Promise<{ readonly records: readonly TxRecord[]; readonly hasNext: boolean; readonly skipped: number; readonly indexedHeight?: bigint }> {
  const listing = await net.history.forAccount(address, { page, limit: 25 });
  return { records: listing.items, hasNext: listing.hasNext, skipped: listing.skipped ?? 0, indexedHeight: listing.indexedHeight };
}

/** A displayed amount or sum of the network's coin with its ticker, such as "1,250.5 ROOT" ("tROOT" on the test network). */
export function formatAmount(net: Network, units: bigint): string {
  return `${Amount.formatTotal(units, net.token.decimals, { grouping: true })} ${nativeTicker(net)}`;
}

/**
 * Text from the chain or the node, made safe to show: a memo, a validator's name, an address in a
 * record, a node's message. Control characters, line and paragraph separators, bidirectional
 * formatting and other invisible format characters (also the letters and marks that are drawn as nothing,
 * such as the Hangul fillers and the variation selectors, the braille blank, and unassigned, private-use and
 * surrogate code points), every space but the ASCII space and every
 * space of a run of two or more ASCII spaces are written as `\u{XXXX}` (the code point in hexadecimal, at least four digits, with the closing brace), and a backslash as `\\`, as
 * the SDK writes the lines of `draft.summary`. React already escapes HTML; this stops text that
 * reorders, splits or pads what the holder reads, such as a memo with U+202E that shows an address
 * backwards, or a run of blank space that pushes text out of sight.
 */
export function safeText(text: string): string {
  // The same characters as the SDK's own escaping of `draft.summary.lines`.
  // Every escape ends with a brace, so a code point above U+FFFF and a short one followed by a digit never read the same.
  const escape = (char: string) => `\\u{${(char.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")}}`;
  return text.replace(/[\\\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Bidi_Control}\p{Default_Ignorable_Code_Point}\p{Cn}\p{Co}\p{Cs}\u2800]|(?! )\p{Zs}| {2,}/gu, (match) =>
    match === "\\" ? "\\\\" : match.startsWith(" ") ? escape(" ").repeat(match.length) : escape(match));
}

/** Reads an address of a network that is not a Heartwood connection: the reason it is none, or null. For the unit tests' recorded network. */
type ForeignAddressReader = (net: object, text: string) => string | null;
let foreignAddressReader: ForeignAddressReader | null = null;

/** Registers the reader of addresses of a network that is not a Heartwood connection (null removes it). Only the unit tests' recorded network has one. */
export function registerForeignAddressReader(reader: ForeignAddressReader | null): void {
  foreignAddressReader = reader;
}

/** Why `text` is not an address of the connected network, or null when it is one. */
export function addressProblem(net: Network, text: string): string | null {
  const chain = heartwoodOf(net);
  if (chain) {
    const reason = addressProblemFor(text, chain.config.hrp);
    return reason === null ? null : `This is not an address of the connected network (${reason}).`;
  }
  // A connection that is not Heartwood's reads addresses only through a reader a test registers for its recorded network.
  const reason = foreignAddressReader?.(net, text.trim());
  return reason === undefined ? "This is not an address of the connected network (no connection)." : reason === null ? null : `This is not an address of the connected network (${reason}).`;
}

/** A validator's status as the pages word it. */
export const STATUS_WORDS: Readonly<Record<ValidatorStatus, string>> = {
  active: "registered",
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

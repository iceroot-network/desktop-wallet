// What the pages show, read from the network: the profile's wallets with their balances and
// votes, the validator directory, and a wallet's history. Replaces the sample data of the preview.
//
// A node failure throws: the pages show an error and a retry, never sample or cached data as if it
// were current. Amounts stay `bigint` base units until `formatAmount` turns them into text.
//
// Porting: the same calls serve the browser wallet's page (`wallet.js`) and the mobile wallet's
// domain layer. Only where the list of wallets comes from differs.

import { Address, Amount, balanceOf, type AccountInfo, type Network, type TxRecord, type ValidatorInfo } from "@iceroot-network/sdk";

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
 * network (a devnet that was reset with another address format, or a reference saved by the
 * preview without checks) is listed in `unreadable` instead of failing the whole read.
 */
export async function loadWalletData(net: Network, refs: readonly WalletRef[]): Promise<WalletData> {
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

/** Why `text` is not an address of the connected network, or null when it is one. */
export function addressProblem(net: Network, text: string): string | null {
  const check = Address.check(text.trim(), net);
  return check.ok ? null : `This is not an address of the connected network (${check.reason}).`;
}

/**
 * A validator's produced blocks against its assigned slots, in percent with two decimals, or null
 * before its first slot. The node reports lifetime counters today, not a recent window.
 */
export function uptime(validator: ValidatorInfo): number | null {
  const assigned = validator.production.produced + validator.production.missed;
  return assigned === 0n ? null : Number((validator.production.produced * 10_000n) / assigned) / 100;
}

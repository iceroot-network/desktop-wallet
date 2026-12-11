// The refusals the page can make before anything is signed, for the requests of the asset group, the locks, the swaps and
// the keys: the holder is told from a fresh read of the account that the transaction cannot be paid (an asset short, ROOT
// short for the amount or for the fee), or that the lock or the offer it names is not there to act on. The node judges
// every transaction again; this only keeps a transaction that is bound to be refused from being drafted, signed and sent.
// A read that fails does not refuse anything: the node decides then. Nothing here signs or sends.

import type { HeartwoodReader } from './shared/wallet-ops/heartwood';
import { exactAmount } from './shared/wallet-ops/pqOperations';
import { nativeTicker } from './shared/wallet-ops/ticker';
import type { DraftRequest } from './shared/wallet-ops/transferSession';

const ROOT_ID = '0'.repeat(64);
const NOTHING_SIGNED = 'Nothing was signed.';

/** A sentence the page gives before signing: the transaction would be refused. Any other error of a read is not one. */
export class PreSignRefusal extends Error {
  constructor(sentence: string) {
    super(`${sentence} ${NOTHING_SIGNED}`);
    this.name = 'PreSignRefusal';
  }
}

export type Spend = { readonly asset: { readonly id: string; readonly symbol: string; readonly decimals: number }; readonly amount: bigint };

/** A request and what it needs of the chain before it is drafted. */
export type GuardedRequest = DraftRequest & {
  /** What the transaction takes from the balances (ROOT's fee is checked besides, from the preview). */
  readonly spends?: readonly Spend[];
  /** Reads the chain and throws a `PreSignRefusal` when the transaction names something that is not there to act on. */
  readonly precheck?: (reader: HeartwoodReader, address: string) => Promise<void>;
};

type Read = <T>(query: (reader: HeartwoodReader) => Promise<T>) => Promise<T>;

const amountText = (amount: bigint, asset: Spend['asset']) => `${exactAmount(amount, asset.decimals)} ${asset.symbol}`;

/**
 * The same request that refuses before the draft when the balances or the named lock or asset cannot do it, and after the
 * draft when ROOT cannot pay the fee on top of what the transaction moves in ROOT. The page asks for a new request from
 * its form at every review, so what was read belongs to this review only.
 */
export function guarded(request: GuardedRequest, read: Read, address: string): DraftRequest {
  let rootBalance: bigint | null = null;
  return {
    memo: request.memo,
    build: async (link, key) => {
      const spends = request.spends ?? [];
      let found: { readonly root: bigint; readonly held: ReadonlyMap<string, bigint> } | null = null;
      try {
        found = await read(async reader => {
          const root = (await reader.account(address)).balance;
          const held = new Map<string, bigint>();
          if (spends.some(spend => spend.asset.id !== ROOT_ID)) for (const item of await reader.assetBalances(address)) held.set(item.id, item.balance);
          if (request.precheck) await request.precheck(reader, address);
          return { root, held };
        });
      } catch (reason) {
        if (reason instanceof PreSignRefusal) throw reason;
        // The read failed: the node's own judgment stays the last word.
      }
      if (found) {
        rootBalance = found.root;
        for (const spend of spends) {
          const have = spend.asset.id === ROOT_ID ? found.root : found.held.get(spend.asset.id) ?? 0n;
          if (have < spend.amount) {
            throw new PreSignRefusal(spend.asset.id === ROOT_ID
              ? `This account holds ${amountText(have, spend.asset)}, which is less than the ${amountText(spend.amount, spend.asset)} this needs, before the network fee.`
              : `This account holds ${amountText(have, spend.asset)}, which is less than the ${amountText(spend.amount, spend.asset)} this needs.`);
          }
        }
      }
      return request.build(link, key);
    },
    check: (preview, extras) => {
      const review = request.check(preview, extras);
      if (rootBalance !== null) {
        const fee = BigInt(preview.fee);
        if (rootBalance < review.rootDebit + fee) {
          const root = { id: ROOT_ID, symbol: nativeTicker(preview), decimals: 18 };
          throw new PreSignRefusal(review.rootDebit === 0n
            ? `This account holds ${amountText(rootBalance, root)}, which does not cover the network fee of ${amountText(fee, root)}.`
            : `This account holds ${amountText(rootBalance, root)}, which does not cover ${amountText(review.rootDebit, root)} and the network fee of ${amountText(fee, root)}.`);
        }
      }
      return review;
    },
  };
}

/**
 * The maker's side of an offer: an account that holds less of the asset it gives than the offer says is refused before the
 * offer is drafted or signed, as the taker's side is by `guarded`. A read that fails refuses nothing; the taker's swap is
 * judged by the node in any case.
 */
export async function refuseOfferShort(read: Read, address: string, asset: Spend['asset'], amount: bigint): Promise<void> {
  let have: bigint;
  try {
    have = await read(async reader => {
      if (asset.id === ROOT_ID) return (await reader.account(address)).balance;
      return (await reader.assetBalances(address)).find(item => item.id === asset.id)?.balance ?? 0n;
    });
  } catch {
    return;
  }
  if (have < amount) throw new PreSignRefusal(`This account holds ${amountText(have, asset)}, which is less than the ${amountText(amount, asset)} the offer gives.`);
}

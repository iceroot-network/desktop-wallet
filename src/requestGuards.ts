// The refusals the page can make before anything is signed, for the requests of the asset group, the locks, the swaps and
// the keys: the holder is told from a fresh read of the account that the transaction cannot be paid (an asset short, ROOT
// short for the amount or for the fee), or that the lock or the offer it names is not there to act on. The node judges
// every transaction again; this only keeps a transaction that is bound to be refused from being drafted, signed and sent.
// Locks and offers require a fresh balance. Other requests can defer failed reads to the node.

import { walletCopy as copy } from './shared/wallet-ops/copy';
import type { AssetBalance, HeartwoodReader } from './shared/wallet-ops/heartwood';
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
  /** Require a verified spend and fee before a new signature. */
  readonly requireBalance?: boolean;
  /** Revalidate the maker after the taker's own spend and fee checks, as close as possible to confirmation. */
  readonly verifyOffer?: (reader: HeartwoodReader) => Promise<void>;
  /** Confirm the current signing roles and local selection independently of the displayed member list. */
  readonly verifyMembers?: (reader: HeartwoodReader, address: string) => Promise<void>;
  /** Reads the chain and throws a `PreSignRefusal` when the transaction names something that is not there to act on. */
  readonly precheck?: (reader: HeartwoodReader, address: string) => Promise<void>;
};

type Read = <T>(query: (reader: HeartwoodReader) => Promise<T>) => Promise<T>;

const amountText = (amount: bigint, asset: Spend['asset']) => `${exactAmount(amount, asset.decimals)} ${asset.symbol}`;

export type CheckedRequest = DraftRequest & { readonly verifyBalance?: () => Promise<void> };

/** A changed denomination or conflicting rows cannot confirm the selected balance. */
function holding(assets: readonly AssetBalance[], asset: Spend['asset'], required: boolean): bigint {
  const rows = assets.filter(item => item.id === asset.id);
  const row = rows.at(-1);
  if (!row) return 0n;
  if (required && (rows.length !== 1 || row.decimals !== asset.decimals || row.symbol !== asset.symbol)) {
    throw new PreSignRefusal(copy.assetsError);
  }
  return row.balance;
}

/** Check the spend before drafting and the fee once the draft is available. */
export function guarded(request: GuardedRequest, read: Read, address: string): CheckedRequest {
  let rootBalance: bigint | null = null;
  let checkFee: ((balance: bigint) => void) | undefined;

  async function verifyBalance() {
    const spends = request.spends ?? [];
    let found: { readonly root: bigint; readonly held: readonly AssetBalance[] };
    try {
      found = await read(async reader => {
        if (request.precheck) await request.precheck(reader, address);
        const root = (await reader.account(address)).balance;
        const held = spends.some(spend => spend.asset.id !== ROOT_ID) ? await reader.assetBalances(address) : [];
        return { root, held };
      });
    } catch (reason) {
      if (reason instanceof PreSignRefusal) throw reason;
      if (request.requireBalance) throw new PreSignRefusal(copy.assetsError);
      return;
    }
    rootBalance = found.root;
    for (const spend of spends) {
      const have = spend.asset.id === ROOT_ID ? found.root : holding(found.held, spend.asset, !!request.requireBalance);
      if (have < spend.amount) {
        throw new PreSignRefusal(spend.asset.id === ROOT_ID
          ? `This account holds ${amountText(have, spend.asset)}, which is less than the ${amountText(spend.amount, spend.asset)} this needs, before the network fee.`
          : `This account holds ${amountText(have, spend.asset)}, which is less than the ${amountText(spend.amount, spend.asset)} this needs.`);
      }
    }
    checkFee?.(found.root);
    if (request.verifyOffer) await read(request.verifyOffer);
  }

  return {
    memo: request.memo,
    verifyBalance: request.requireBalance || request.verifyMembers ? async () => {
      if (request.requireBalance) await verifyBalance();
      const verify = request.verifyMembers;
      if (verify) await read(reader => verify(reader, address));
    } : undefined,
    build: async (link, key) => {
      await verifyBalance();
      return request.build(link, key);
    },
    check: (preview, extras) => {
      const review = request.check(preview, extras);
      if (rootBalance !== null) {
        const fee = BigInt(preview.fee);
        checkFee = balance => {
          if (balance >= review.rootDebit + fee) return;
          const root = { id: ROOT_ID, symbol: nativeTicker(preview), decimals: 18 };
          throw new PreSignRefusal(review.rootDebit === 0n
            ? `This account holds ${amountText(balance, root)}, which does not cover the network fee of ${amountText(fee, root)}.`
            : `This account holds ${amountText(balance, root)}, which does not cover ${amountText(review.rootDebit, root)} and the network fee of ${amountText(fee, root)}.`);
        };
        checkFee(rootBalance);
      }
      return review;
    },
  };
}

/** The maker must still hold what the offer gives at review and signing. */
export async function refuseOfferShort(read: Read, address: string, asset: Spend['asset'], amount: bigint): Promise<void> {
  let have: bigint;
  try {
    have = await read(async reader => {
      if (asset.id === ROOT_ID) return (await reader.account(address)).balance;
      return holding(await reader.assetBalances(address), asset, true);
    });
  } catch {
    throw new PreSignRefusal(copy.assetsError);
  }
  if (have < amount) throw new PreSignRefusal(`This account holds ${amountText(have, asset)}, which is less than the ${amountText(amount, asset)} the offer gives.`);
}

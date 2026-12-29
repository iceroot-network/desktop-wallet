import type { MaxQuote } from "./MaxAmount";
import { exactAmount, type OperationForm } from "./shared/wallet-ops/pqOperations";
import type { TransferSession } from "./shared/wallet-ops/transferSession";
import type { AccountOperations } from "./walletOperations";

export const MAX_CHANGED = "The balance or fee changed. Check the updated amount and fee, then review again.";

export function checkedFee({ fee, feeFloor }: { fee: string; feeFloor: string }) {
  if (typeof fee !== "string" || fee !== feeFloor || !/^(0|[1-9][0-9]{0,38})$/.test(fee) || BigInt(fee) >= 1n << 128n) {
    throw new Error("The network fee could not be verified.");
  }
  return BigInt(fee);
}

/** A transfer of another asset spends only the network fee in the native coin. */
export async function checkAssetFee(operations: Pick<AccountOperations, "balance" | "ticker">, fee: bigint) {
  if (await operations.balance() < fee) {
    throw new Error(`You need at least the network fee in ${operations.ticker} to send this asset.`);
  }
}

export type AssetMax = {
  quote: MaxQuote;
  height?: bigint;
  balance: bigint;
  operations: Pick<AccountOperations, "assetBalances" | "balance" | "ticker">;
  update: (quote: MaxQuote, amount: string) => void;
};

/** Only the fresh, unchanged review can keep its draft. Quotes never leave a signable draft. */
export async function prepareAssetMax(form: Extract<OperationForm, { kind: "asset-transfer" }>, session: TransferSession,
  max: AssetMax, fill: boolean | "refresh", signal: AbortSignal): Promise<string> {
  const { operations, quote, update } = max;
  if (form.entries.length !== 1) throw new Error("Max is available for one recipient.");
  let keep = false;
  if (fill === true) update(null, "");
  try {
    const balances = await operations.assetBalances();
    if (signal.aborted) return "";
    const asset = balances.find(item => item.id === form.asset.id);
    if (!asset || asset.balance <= 0n) throw new Error("There is no available balance of this asset to send.");
    if (asset.decimals !== form.asset.decimals || asset.symbol !== form.asset.symbol) throw new Error("The asset details changed. Choose the asset again.");
    const amount = exactAmount(asset.balance, asset.decimals);
    if (fill) {
      // Never consume an acknowledgement or advance the signing session for a quote.
      const fee = await session.transferFee(form.entries[0].recipient, form.memo, form.asset, signal, amount);
      if (signal.aborted) return "";
      await checkAssetFee(operations, fee);
      if (!signal.aborted) update({ fee: fee.toString(), height: max.height, balance: max.balance }, amount);
      return "";
    }
    await session.prepareOperation({ ...form, entries: [{ ...form.entries[0], amount }] });
    const review = session.view.review;
    if (signal.aborted) return "";
    if (session.reminders && !review && !session.view.error) return "";
    if (review?.kind !== "transaction") throw new Error(session.view.error || "The network fee could not be verified.");
    const fee = checkedFee(review.preview);
    await checkAssetFee(operations, fee);
    if (signal.aborted) return "";
    update({ fee: review.preview.fee, height: max.height, balance: max.balance }, amount);
    if (!quote || quote === "refresh" || quote.fee !== review.preview.fee || amount !== form.entries[0].amount) return MAX_CHANGED;
    keep = true;
    return "";
  } catch (error) {
    if (!fill && !signal.aborted) update(null, "");
    throw error;
  } finally {
    if (!keep && !signal.aborted && session.view.review) await session.editDetails();
  }
}

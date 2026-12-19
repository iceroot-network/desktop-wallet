// One native receipt per taker in the encrypted profile. Unless the node
// refuses this take, wait for finality before replacing the receipt.
import { invoke } from "@tauri-apps/api/core";
import { ask } from "./chainReads";
import { addressProblemFor } from "./heartwood";
import { readStatus } from "./shared/wallet-ops/heartwood";
import { currentSwapTip, SWAP_TESTNET } from "./swapProtocol";
import type { AccountOperations } from "./walletOperations";

export type SwapReceipt = Readonly<{
  taker: string;
  offerId: string;
  transactionId: string;
  chainId: number;
  genesisHash: string;
  expiryHeight: number;
}>;

const hash = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const address = (value: unknown): value is string =>
  typeof value === "string" && value === value.trim() && addressProblemFor(value, "tice") === null;
const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

function requireTestnet(ops: AccountOperations) {
  const pin = ops.pin();
  if (pin?.chainId !== String(SWAP_TESTNET.chainId) || pin.genesisHash !== SWAP_TESTNET.genesisHash) {
    throw new Error("Connect to Testnet to check this Swap receipt.");
  }
}

function checkReceipt(ops: AccountOperations, value: unknown): asserts value is SwapReceipt {
  requireTestnet(ops);
  if (!record(value) || Object.keys(value).length !== 6 || !address(value.taker) || value.taker !== ops.wallet().address ||
      value.chainId !== SWAP_TESTNET.chainId || value.genesisHash !== SWAP_TESTNET.genesisHash ||
      !hash(value.offerId) || !hash(value.transactionId) || typeof value.expiryHeight !== "number" ||
      !Number.isInteger(value.expiryHeight) || value.expiryHeight < 2 || value.expiryHeight > 0xffffffff) {
    throw new Error("The Swap receipt does not match this wallet.");
  }
}

export async function loadReceipt(ops: AccountOperations): Promise<SwapReceipt | null> {
  requireTestnet(ops);
  const saved = await invoke<unknown>("swap_receipt", {
    profileId: ops.profileId, taker: ops.wallet().address, receipt: null, previous: null,
  }).catch(() => { throw new Error("The wallet could not read the last Swap receipt. Check it before taking another offer."); });
  if (saved === null) return null;
  checkReceipt(ops, saved);
  return Object.freeze(saved);
}

/** The native vault checks the previous ID atomically. Never submit if writing or checking the record fails. */
export async function saveReceipt(ops: AccountOperations, receipt: SwapReceipt, previous: string | null): Promise<void> {
  checkReceipt(ops, receipt);
  const problem = "The wallet could not save this Swap receipt. Check the latest receipt before taking another offer.";
  if (previous !== null && !hash(previous)) throw new Error(problem);
  const saved = await invoke<unknown>("swap_receipt", {
    profileId: ops.profileId, taker: ops.wallet().address, receipt, previous,
  }).catch(() => { throw new Error(problem); });
  checkReceipt(ops, saved);
  if (saved.offerId !== receipt.offerId || saved.transactionId !== receipt.transactionId ||
      saved.expiryHeight !== receipt.expiryHeight) throw new Error(problem);
}

/** Remove only the receipt saved for the take the node just refused. */
export async function clearReceipt(ops: AccountOperations, receipt: SwapReceipt): Promise<void> {
  checkReceipt(ops, receipt);
  const problem = "The wallet could not clear this Swap receipt. Check the latest take.";
  const saved = await invoke<unknown>("swap_receipt", {
    profileId: ops.profileId, taker: receipt.taker, receipt: null, previous: receipt.transactionId, clear: true,
  }).catch(() => { throw new Error(problem); });
  if (saved !== null) throw new Error(problem);
}

const uncertain = () => ({
  message: "Waiting for the node and indexer to confirm the swap status. Do not submit again.",
  resolved: false,
});

/** Re-read the current branch every poll. A disappearing fill goes back to pending. */
export async function trackReceipt(ops: AccountOperations, receipt: SwapReceipt): Promise<{ message: string; resolved: boolean }> {
  try {
    checkReceipt(ops, receipt);
    return await ops.read(async reader => {
      if (reader.networkName !== SWAP_TESTNET.network) return uncertain();
      const [relay, index] = await Promise.all([
        reader.status(), ask(reader, "indexer", "/network/status").then(readStatus),
      ]);
      if (!currentSwapTip(relay) || !currentSwapTip(index) || index.height !== relay.height ||
          index.hash !== relay.hash || index.timestampMs !== relay.timestampMs) return uncertain();

      // Filter only by offer. A taker or transaction filter would hide a competing fill.
      const history = await ask(reader, "indexer", "/swap/list", {
        offer_id: receipt.offerId, min_block: 1, max_block: index.height, offset: 0, limit: 1,
      });
      ops.requireIdentity();
      checkReceipt(ops, receipt);
      const { block_identifier: stamp, swaps } = history;
      if (!record(stamp) || stamp.index !== index.height || stamp.hash !== index.hash || history.timestamp !== index.timestampMs ||
          !Array.isArray(swaps) || swaps.length > 1 || swaps.length !== history.total_count || history.next_offset != null) {
        return uncertain();
      }

      const finalized = Math.min(relay.finalizedHeight, index.finalizedHeight);
      if (swaps.length === 0) {
        if (finalized >= receipt.expiryHeight - 1) {
          return { message: "The offer expired without a fill. All eligible blocks are final.", resolved: true };
        }
        return { message: "No fill is visible on the current chain. The outcome is still unknown. Do not submit again.", resolved: false };
      }

      const [row] = swaps;
      if (!record(row) || row.offer_id !== receipt.offerId || !address(row.taker) || !record(row.transaction_identifier) ||
          !hash(row.transaction_identifier.hash) || !record(row.block_identifier) || !hash(row.block_identifier.hash)) return uncertain();
      const height = row.block_identifier.index;
      if (typeof height !== "number" || !Number.isInteger(height) || height < 1 || height > index.height ||
          height >= receipt.expiryHeight || (height === index.height && row.block_identifier.hash !== index.hash)) return uncertain();
      const matches = row.transaction_identifier.hash === receipt.transactionId;
      if (matches && row.taker !== receipt.taker) return uncertain();
      const subject = matches ? "Your swap" : row.taker === receipt.taker
        ? "A different transaction from this wallet" : "Another taker’s swap";
      const resolved = height <= finalized;
      return {
        message: resolved ? `${subject} filled the offer in block ${height}. The fill is finalized.`
          : `${subject} is included in block ${height}. Awaiting finality. Do not submit again.`,
        resolved,
      };
    });
  } catch {
    return uncertain();
  }
}

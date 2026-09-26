import type { DemoData, DemoTransaction } from "./mockData";
import { sameVote, voteProblem } from "./vote";
import type { VoteEntry } from "./vote";

export type DemoTransferEntry = { recipient: string; amount: string };
export type DemoTransferResult = { status: "confirmed" | "failed"; ids: string[]; fee: number; reason?: string };
// ROOT has 18 decimals. Demo arithmetic runs on integer base units.
const DECIMALS = 18;
const ONE_ROOT = 10n ** 18n;
/** One transfer pays 1 to 256 recipients, and its memo holds at most 255 bytes of UTF-8. */
export const MAX_TRANSFER_RECIPIENTS = 256;
export const MAX_MEMO_BYTES = 255;
export const memoBytes = (memo: string) => new TextEncoder().encode(memo).length;
/** Sample fee for a vote. A real fee is size-based, and the wallet reads its inputs from the node. */
export const DEMO_VOTE_FEE = 0.1;
const plain = (value: number) => {
  const text = String(value);
  return /e/i.test(text) ? value.toFixed(DECIMALS) : text;
};
const units = (value: number | string) => {
  const [whole, fraction = ""] = (typeof value === "number" ? plain(value) : value).split(".");
  return BigInt(whole) * ONE_ROOT + BigInt(fraction.padEnd(DECIMALS, "0").slice(0, DECIMALS));
};
const decimal = (value: bigint) => Number(`${value / ONE_ROOT}.${(value % ONE_ROOT).toString().padStart(DECIMALS, "0")}`);

/** In-memory fixture operations only. There is no signing or network client. */
export function demoTransfer(data: DemoData, walletId: string, entries: DemoTransferEntry[], memo: string): { data: DemoData; result: DemoTransferResult } {
  const wallet = data.wallets.find(item => item.id === walletId);
  if (!wallet) throw new Error("Choose a sample wallet first.");
  if (entries.length > MAX_TRANSFER_RECIPIENTS) throw new Error(`A transfer pays at most ${MAX_TRANSFER_RECIPIENTS} recipients.`);
  if (memoBytes(memo) > MAX_MEMO_BYTES) throw new Error(`A memo holds at most ${MAX_MEMO_BYTES} bytes.`);
  if (!entries.length || entries.some(item => !/^\d+(?:\.\d{1,18})?$/.test(item.amount) || item.amount.length > 40 || units(item.amount) <= 0n || !/^DEMO-[A-Za-z0-9-]+$/.test(item.recipient))) throw new Error("Use a demo address and an amount with up to 18 decimal places.");
  const amounts = entries.map(item => units(item.amount));
  const fee = ONE_ROOT / 10n * BigInt(entries.length);
  const total = amounts.reduce((sum, value) => sum + value, 0n) + fee;
  const failed = units(wallet.balance) < total;
  const timestamp = new Date().toISOString();
  const height = Math.max(...data.transactions.map(tx => tx.blockHeight ?? 0)) + 1;
  const receipts: DemoTransaction[] = entries.map(item => ({
    id: `DEMO-TX-${crypto.randomUUID()}`, walletId, kind: "transfer", direction: "outgoing",
    status: failed ? "failed" : "confirmed", amount: Number(item.amount), assetId: "root", fee: failed ? 0 : .1,
    timestamp, from: wallet.address, to: item.recipient, memo, blockHeight: failed ? null : height
  }));
  const wallets = data.wallets.map(item => {
    if (failed) return item;
    const received = entries.reduce((sum, entry, index) => entry.recipient === item.address ? sum + amounts[index] : sum, 0n);
    const balance = units(item.balance) - (item.id === walletId ? total : 0n) + received;
    return { ...item, balance: decimal(balance) };
  });
  const incoming: DemoTransaction[] = failed ? [] : receipts.flatMap(tx => {
    const receiver = data.wallets.find(item => item.address === tx.to);
    return receiver ? [{ ...tx, id: `${tx.id}-IN`, walletId: receiver.id, direction: "incoming" as const, fee: 0 }] : [];
  });
  return { data: { ...data, wallets, transactions: [...receipts, ...incoming, ...data.transactions] }, result: { status: failed ? "failed" : "confirmed", ids: receipts.map(tx => tx.id), fee: failed ? 0 : decimal(fee), ...(failed ? { reason: "This sample wallet does not have enough ROOT for the amount and demo fee." } : {}) } };
}

export function demoVote(data: DemoData, walletId: string, vote: VoteEntry[]): DemoData {
  const wallet = data.wallets.find(item => item.id === walletId);
  if (!wallet) throw new Error("Choose a sample wallet first.");
  if (data.validators.some(validator => validator.address === wallet.address)) throw new Error("Validator accounts cannot vote.");
  const problem = voteProblem(vote, new Set(data.validators.map(validator => validator.id)));
  if (problem) throw new Error(problem);
  if (!vote.length && !wallet.vote.length) throw new Error("There is no demo vote to remove.");
  if (sameVote(wallet.vote, vote)) throw new Error("This sample wallet already has that vote.");
  const fee = units(DEMO_VOTE_FEE);
  if (units(wallet.balance) < fee) throw new Error(`This sample wallet needs ${DEMO_VOTE_FEE} ROOT for the demo fee.`);
  const tx: DemoTransaction = { id: `DEMO-TX-${crypto.randomUUID()}`, walletId, kind: vote.length ? "vote" : "unvote", direction: "neutral", status: "confirmed", amount: 0, assetId: "root", fee: DEMO_VOTE_FEE, timestamp: new Date().toISOString(), from: wallet.address, to: null, memo: vote.length ? `Demo vote for ${vote.length} validators` : "Demo vote removed", blockHeight: Math.max(...data.transactions.map(tx => tx.blockHeight ?? 0)) + 1, ...(vote.length ? { validatorCount: vote.length } : {}) };
  return { ...data, wallets: data.wallets.map(item => item.id === walletId ? { ...item, balance: decimal(units(item.balance) - fee), vote } : item), transactions: [tx, ...data.transactions] };
}

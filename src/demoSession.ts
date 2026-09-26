import type { DemoData, DemoTransaction } from "./mockData";

export type DemoTransferEntry = { recipient: string; amount: string };
export type DemoTransferResult = { status: "confirmed" | "failed"; ids: string[]; fee: number; reason?: string };
// ROOT has 18 decimals. Demo arithmetic runs on integer base units.
const DECIMALS = 18;
const ONE_ROOT = 10n ** 18n;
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

export function demoVote(data: DemoData, walletId: string, validatorId: string | null): DemoData {
  const wallet = data.wallets.find(item => item.id === walletId);
  const validator = data.validators.find(item => item.id === validatorId);
  if (!wallet || (validatorId !== null && !validator)) throw new Error("Select a sample validator.");
  if (wallet.voteValidatorId === validatorId) throw new Error(validatorId ? "This sample wallet already supports that validator." : "There is no demo vote to remove.");
  if (wallet.balance < 1) throw new Error("This sample wallet needs 1 ROOT for the demo fee.");
  const tx: DemoTransaction = { id: `DEMO-TX-${crypto.randomUUID()}`, walletId, kind: validatorId === null ? "unvote" : "vote", direction: "neutral", status: "confirmed", amount: 0, assetId: "root", fee: 1, timestamp: new Date().toISOString(), from: wallet.address, to: validator?.address ?? "DEMO-VALIDATOR-UNVOTE", memo: validator ? `Demo vote for ${validator.name}` : "Demo vote removed", blockHeight: Math.max(...data.transactions.map(tx => tx.blockHeight ?? 0)) + 1, ...(validatorId ? { validatorId } : {}) };
  return { ...data, wallets: data.wallets.map(item => item.id === walletId ? { ...item, balance: decimal(units(item.balance) - ONE_ROOT), voteValidatorId: validatorId } : item), transactions: [tx, ...data.transactions] };
}

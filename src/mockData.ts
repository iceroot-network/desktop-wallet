import type { Contact } from "./storage";
import { VOTE_MAX_VALIDATORS, VOTE_MIN_VALIDATORS, voteProblem } from "./vote";
import type { VoteEntry } from "./vote";

export type DemoAsset = {
  id: string; name: string; symbol: string; decimals: number;
  color: "ice" | "lilac" | "moss"; description: string; reference: string;
};
export type DemoHolding = { assetId: string; balance: number; openingBalance: number };
export type DemoWallet = {
  id: string; name: string; address: string; balance: number; openingBalance: number;
  assets: DemoHolding[]; vote: VoteEntry[]; createdAt: string;
};
export type DemoValidator = {
  id: string; name: string; tagline: string; rank: number; uptime: number;
  votingBalance: number; validatedBlocks: number; status: "active" | "standby";
  color: DemoAsset["color"]; address: string;
};
export type DemoTransaction = {
  id: string; walletId: string; kind: "transfer" | "vote" | "unvote" | "migration";
  direction: "incoming" | "outgoing" | "neutral";
  status: "confirmed" | "pending" | "failed";
  amount: number; assetId: string; fee: number; timestamp: string;
  /** A vote names validators instead of a recipient, so its `to` is null. */
  from: string; to: string | null; memo: string; blockHeight: number | null;
  validatorCount?: number;
};
export type DemoData = {
  schemaVersion: 1; network: "testnet"; snapshotAt: string; historyStartsAt: string;
  wallets: DemoWallet[]; assets: DemoAsset[]; transactions: DemoTransaction[];
  validators: DemoValidator[]; contacts: Contact[];
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
const string = (value: unknown): value is string => typeof value === "string" && value.length > 0;
const amount = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0;
const reference = (value: unknown): value is string => string(value) && value.startsWith("DEMO-");
const color = (value: unknown) => value === "ice" || value === "lilac" || value === "moss";
const date = (value: unknown) => string(value) && Number.isFinite(Date.parse(value));
// An IceRoot name is 1 to 20 lowercase letters from a to z.
const validatorName = (value: unknown) => typeof value === "string" && /^[a-z]{1,20}$/.test(value);
const voteEntry = (value: unknown) => isRecord(value) && string(value.validatorId) && Number.isInteger(value.basisPoints);
const voteKind = (value: unknown) => value === "vote" || value === "unvote";
const validatorCount = (value: unknown) => Number.isInteger(value) && Number(value) >= VOTE_MIN_VALIDATORS && Number(value) <= VOTE_MAX_VALIDATORS;

/** This separate fixture never reads or writes a real profile or contacts. */
export async function loadDemoData(): Promise<DemoData> {
  const response = await fetch(`${import.meta.env.BASE_URL}mock-test-api.json`, { cache: "no-store" });
  if (!response.ok) throw new Error("Could not load the demo profile.");
  const data: unknown = await response.json();
  if (!isRecord(data) || data.schemaVersion !== 1 || data.network !== "testnet" || !date(data.snapshotAt) || !date(data.historyStartsAt)
    || !Array.isArray(data.assets) || !data.assets.length || !data.assets.every(item => isRecord(item) && string(item.id) && string(item.name) && string(item.symbol) && Number.isInteger(item.decimals) && Number(item.decimals) >= 0 && Number(item.decimals) <= 18 && color(item.color) && string(item.description) && reference(item.reference))
    || !Array.isArray(data.validators) || !data.validators.every(item => isRecord(item) && string(item.id) && validatorName(item.name) && string(item.tagline) && amount(item.rank) && amount(item.uptime) && item.uptime <= 100 && amount(item.votingBalance) && amount(item.validatedBlocks) && (item.status === "active" || item.status === "standby") && color(item.color) && reference(item.address))
    || !Array.isArray(data.wallets) || !data.wallets.length || !data.wallets.every(item => isRecord(item) && string(item.id) && string(item.name) && reference(item.address) && amount(item.balance) && amount(item.openingBalance) && date(item.createdAt) && Array.isArray(item.vote) && item.vote.every(voteEntry) && Array.isArray(item.assets) && item.assets.every(holding => isRecord(holding) && string(holding.assetId) && amount(holding.balance) && amount(holding.openingBalance)))
    || !Array.isArray(data.transactions) || !data.transactions.every(item => isRecord(item) && reference(item.id) && string(item.walletId) && ["transfer", "vote", "unvote", "migration"].includes(String(item.kind)) && ["incoming", "outgoing", "neutral"].includes(String(item.direction)) && ["confirmed", "pending", "failed"].includes(String(item.status)) && amount(item.amount) && string(item.assetId) && amount(item.fee) && date(item.timestamp) && reference(item.from) && (voteKind(item.kind) ? item.to === null : reference(item.to)) && typeof item.memo === "string" && (item.blockHeight === null || amount(item.blockHeight)) && (item.kind === "vote" ? validatorCount(item.validatorCount) : item.validatorCount === undefined))
    || !Array.isArray(data.contacts) || !data.contacts.every(item => isRecord(item) && string(item.id) && string(item.name) && reference(item.address) && typeof item.note === "string")) {
    throw new Error("The demo fixture has an invalid format.");
  }
  const result = data as DemoData;
  const assetIds = new Set(result.assets.map(item => item.id));
  const walletIds = new Set(result.wallets.map(item => item.id));
  const validatorIds = new Set(result.validators.map(item => item.id));
  const transactionIds = new Set(result.transactions.map(item => item.id));
  if (!assetIds.has("root") || assetIds.size !== result.assets.length || walletIds.size !== result.wallets.length || validatorIds.size !== result.validators.length || transactionIds.size !== result.transactions.length
    || result.wallets.some(wallet => wallet.assets.some(holding => !assetIds.has(holding.assetId)))
    || result.transactions.some(transaction => !assetIds.has(transaction.assetId) || !walletIds.has(transaction.walletId))) {
    throw new Error("The demo fixture contains an unknown or duplicate reference.");
  }
  // Each vote follows the network's vote rules, and validator accounts cannot vote.
  const validatorAddresses = new Set(result.validators.map(item => item.address));
  if (result.wallets.some(wallet => voteProblem(wallet.vote, validatorIds) !== null || (wallet.vote.length > 0 && validatorAddresses.has(wallet.address)))) {
    throw new Error("The demo fixture contains an invalid vote.");
  }
  return result;
}

export function formatDemoAmount(value: number, maximumFractionDigits = 18): string {
  // Rounding to 15 significant digits removes binary floating-point noise before display.
  return new Intl.NumberFormat("en-US", { maximumFractionDigits }).format(Number(value.toPrecision(15)));
}

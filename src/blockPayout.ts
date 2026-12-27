// A block can retain its nominal reward even when the producer's share was withheld.
// Only identify the source if the credited operations and the matching header agree.
import { readUnits } from "./amount";

type Json = Record<string, unknown>;
const isRecord = (value: unknown): value is Json => value !== null && typeof value === "object" && !Array.isArray(value);

export type PayoutSource = "fee_share" | "block_reward" | "unknown";

type Credit = { hash: string; paid: bigint; donations: bigint };

/** Block records include all donations followed by the producer credit, even for a single viewer. */
function creditFor(item: Json, account: string): Credit | null {
  const block = item["block_identifier"];
  const tx = item["transaction"];
  if (!isRecord(block) || !isRecord(tx) || !isRecord(tx["transaction_identifier"])) return null;
  const hash = block["hash"];
  if (typeof hash !== "string" || !/^[0-9a-f]{64}$/.test(hash) || tx["transaction_identifier"]["hash"] !== hash) return null;
  const ops = tx["operations"];
  if (!Array.isArray(ops)) return null;
  let donations = 0n;
  const recipients = new Set<string>();
  for (const [index, op] of ops.entries()) {
    if (!isRecord(op) || !isRecord(op["amount"]) || !isRecord(op["account"]) || op["status"] !== "SUCCESS") return null;
    const who = op["account"]["address"];
    const amount = readUnits(op["amount"]["value"]);
    const currency = op["amount"]["currency"];
    if (typeof who !== "string" || !who || amount === null || !isRecord(currency) || currency["decimals"] !== 18
      || !isRecord(currency["metadata"]) || currency["metadata"]["asset_id"] !== "0".repeat(64)) return null;
    if (op["type"] === "REWARD") {
      return who === account && amount > 0n && index === ops.length - 1 ? { hash, paid: amount, donations } : null;
    }
    if (op["type"] !== "DONATION" || recipients.has(who)) return null;
    recipients.add(who);
    donations += amount;
  }
  return null;
}

/** A repeated height is ambiguous even if one of the two records looks complete. */
function paidBlocks(items: readonly unknown[], account: string) {
  const credits = new Map<number, Credit | null>();
  for (const item of items) {
    if (!isRecord(item) || !isRecord(item["transaction"]) || !isRecord(item["block_identifier"])) continue;
    const tx = item["transaction"];
    const height = item["block_identifier"]["index"];
    if (!isRecord(tx["metadata"]) || tx["metadata"]["kind"] !== "block"
      || typeof height !== "number" || !Number.isSafeInteger(height) || height < 0) continue;
    credits.set(height, credits.has(height) ? null : creditFor(item, account));
  }
  return credits;
}

function payoutSource(header: Json, credit: Credit): PayoutSource {
  const reward = readUnits(header["reward"]);
  const fees = readUnits(header["total_fee"]);
  if (reward === null || fees === null || reward < credit.donations || readUnits(header["forger_payout"]) !== credit.paid) return "unknown";
  const issuance = reward - credit.donations;
  // The fee burn is rounded per transaction. An aggregate fee only bounds the producer's share.
  const feeOnly = credit.paid <= fees;
  const withReward = issuance > 0n && credit.paid >= issuance && credit.paid - issuance <= fees;
  if (feeOnly && (issuance === 0n || !withReward)) return "fee_share";
  if (withReward && !feeOnly) return "block_reward";
  return "unknown";
}

/** One bounded header request for the page. Missing or inconsistent evidence leaves the credit unchanged. */
export async function readPayoutSources(search: (body: Json) => Promise<Json>, account: string, items: readonly unknown[]): Promise<ReadonlyMap<number, PayoutSource>> {
  const credits = paidBlocks(items, account);
  const sources = new Map<number, PayoutSource>();
  for (const [height, credit] of credits) if (credit) sources.set(height, "unknown");
  if (!sources.size) return sources;
  const heights = [...sources.keys()];
  try {
    const answer = await search({ validator_identifier: { address: account }, min_block: Math.min(...heights), max_block: Math.max(...heights), offset: 0, limit: 100 });
    const seen = new Set<number>();
    for (const block of Array.isArray(answer["blocks"]) ? answer["blocks"] : []) {
      if (!isRecord(block) || !isRecord(block["block_identifier"])) continue;
      const id = block["block_identifier"];
      const height = id["index"];
      if (typeof height !== "number") continue;
      const credit = credits.get(height);
      if (!credit) continue;
      const matches = !seen.has(height) && id["hash"] === credit.hash && block["producer"] === account;
      sources.set(height, matches ? payoutSource(block, credit) : "unknown");
      seen.add(height);
    }
  } catch {
    // The payout remains visible without a source.
  }
  return sources;
}

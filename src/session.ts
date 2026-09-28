// Transactions in three steps, which the send and governance screens show as Details, Review and
// Result:
//
//   1. Details: `prepareTransfer`, `prepareVote`, `prepareRegistration` or `prepareResignation`
//      build a draft. The builder reads the sender's nonce and the fee floor from the node and
//      checks the draft against every rule of the next block, so nothing here is a constant.
//   2. Review: the screen shows exactly the draft (`draft.summary.lines`, `draft.fee`,
//      `draft.summary.total`); nothing is signed yet.
//   3. Result: `send` signs the reviewed draft, submits it and follows it into a block.
//
// Porting:
// - Browser wallet (MV3 extension): the wallet page builds the draft and passes
//   `draft.serialize()` to the sandbox, which recomputes the review from the bytes
//   (`Draft.deserialize`), signs and returns `signed.serialize()`; the wallet page restores it with
//   `SignedTransaction.deserialize(bytes, net.profile)` and calls `submitSigned`. `send` itself is
//   the one-context shortcut used here.
// - Mobile wallet (Tauri): the prepare functions give real fee quotes now, from the sender's
//   address or public key; `send` waits for the native plugin.

import {
  Address,
  Amount,
  IceRootError,
  type Account,
  type Draft,
  type Network,
  type RejectionReason,
  type Resignation,
  type SignedTransaction,
  type VoteEntry,
} from "@iceroot-network/sdk";

/** One row of the Details step, as typed. */
export type TransferEntry = { readonly recipient: string; readonly amount: string };

/** The network's own limits for the transfer form. */
export function transferLimits(net: Network) {
  return { maxRecipients: net.rules.transfer.maxRecipients, maxMemoBytes: net.rules.memo.maxBytes };
}

/** A memo's size as the network counts it: its UTF-8 bytes, not its characters. */
export const memoBytes = (memo: string) => new TextEncoder().encode(memo).length;

/**
 * The Details step of a transfer: one transaction to every recipient, with one memo and one fee.
 * Throws a sentence that names the row for an address of another network or an amount with more
 * decimals than the token has, before anything is asked of the node.
 */
export async function prepareTransfer(net: Network, from: Account, entries: readonly TransferEntry[], memo: string): Promise<Draft> {
  const { decimals, symbol } = net.token;
  const to = entries.map((entry, index) => {
    const check = Address.check(entry.recipient.trim(), net);
    if (!check.ok) throw new Error(`Check the address of recipient ${index + 1} (${check.reason}).`);
    let amount: bigint;
    try {
      // Decimal text to base units, exactly: never through a floating-point number.
      amount = Amount.parse(entry.amount.trim(), decimals);
    } catch {
      throw new Error(`Enter the amount of recipient ${index + 1} in ${symbol}, with at most ${decimals} decimal places.`);
    }
    return { address: Address.parse(entry.recipient.trim(), net), amount };
  });
  const { maxMemoBytes } = transferLimits(net);
  if (memoBytes(memo.trim()) > maxMemoBytes) throw new Error(`A memo holds at most ${maxMemoBytes} bytes.`);
  // `from` is the Account, not its address: a new account has not sent a transaction yet, so the
  // node does not know its public key and would refuse a draft built from the address alone.
  return net.build.transfer({ from, to, memo: memo.trim() });
}

/** The Details step of a vote. No entries withdraws the account's vote. */
export function prepareVote(net: Network, from: Account, entries: readonly VoteEntry[]): Promise<Draft> {
  return net.build.vote({ from, entries });
}

/**
 * The Details step of a validator registration. The registration surcharge is part of
 * `draft.fee`, and the builder refuses a name the network does not accept (`InvalidName`).
 */
export function prepareRegistration(net: Network, from: Account, name: string): Promise<Draft> {
  return net.build.registerValidator({ from, name: name.trim() });
}

/** The Details step of a temporary or permanent resignation, or the revoke of a temporary one. */
export function prepareResignation(net: Network, from: Account, resignation: Resignation): Promise<Draft> {
  return net.build.resignValidator({ from, resignation });
}

/** How a transaction ended. One transaction has one id, however many recipients it pays. */
export type SendResult =
  | { readonly state: "confirmed"; readonly id: string; readonly height: bigint | undefined }
  | { readonly state: "rejected"; readonly id: string; readonly reason: RejectionReason; readonly nodeCode: string; readonly message: string }
  | { readonly state: "dropped" | "not-yet"; readonly id: string };

/** The Result step: signs the draft the Review step showed, submits it and waits for a block. */
export async function send(net: Network, draft: Draft, account: Account): Promise<SendResult> {
  // Throws `WrongKey` for a key the draft does not name, and for a sender with a second key.
  return submitSigned(net, draft.sign(account));
}

/** Submits a transaction signed elsewhere (in the browser wallet, its sandbox page) and follows it. */
export async function submitSigned(net: Network, signed: SignedTransaction): Promise<SendResult> {
  // A refusal is an outcome with its reason, not an error.
  const result = await net.submit(signed);
  if (result.status !== "accepted") {
    return { state: "rejected", id: signed.id, reason: result.reason, nodeCode: result.nodeCode, message: result.message };
  }
  try {
    // Polls until the transaction is in a block (one confirmation), or until it is missing from
    // both the pool and the chain for a few blocks (dropped). Throws `Timeout` after 60 seconds or
    // ten blocks, whichever is longer.
    const outcome = await net.transactions.wait(signed.id, { until: "confirmed" });
    if (outcome.state === "dropped") return { state: "dropped", id: signed.id };
    return { state: "confirmed", id: signed.id, height: outcome.record.block?.height };
  } catch (error) {
    // Not a failure: the transaction may still be included. The history will show it.
    if (error instanceof IceRootError && error.code === "Timeout") return { state: "not-yet", id: signed.id };
    throw error;
  }
}

/** Whether a refusal means "the account sent another transaction since the draft was built". */
export function isStaleNonce(result: SendResult): boolean {
  return result.state === "rejected" && result.reason === "nonce";
}

/** Whether the node refused a vote naming a validator whose node it has not seen running. */
export function isOfflineValidator(result: SendResult): boolean {
  return result.state === "rejected" && result.nodeCode === "ERR_OFFLINE";
}

/**
 * The Result step's sentence. "Confirmed in block N", and "final" only on a network with
 * finality: today's devnet has none, so no number of confirmations makes a transaction final.
 */
export function resultText(net: Network, result: SendResult): string {
  switch (result.state) {
    case "confirmed": {
      const block = result.height === undefined ? "a block" : `block ${result.height}`;
      return net.capabilities.has("finality") ? `Confirmed in ${block}.` : `Confirmed in ${block}. Not final: this network has no finality.`;
    }
    case "rejected":
      return `The network refused the transaction (${result.reason}, ${result.nodeCode}): ${result.message}`;
    case "dropped":
      return "The network dropped the transaction. It is not on chain; review it again.";
    case "not-yet":
      return "No block has included the transaction yet. Check the history later before sending it again.";
  }
}

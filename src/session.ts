// Transactions in three steps, which the send and voting screens show as Details, Review and
// Result:
//
//   1. Details: `prepareTransfer`, `prepareVote`, `prepareRegistration` or `prepareResignation`
//      build a draft. No key is needed: the sender is its public key (or its address, once the
//      account has sent a transaction). The builder reads the sender's nonce and the fee floor from
//      the node and checks the draft against the transaction rules of the next block's milestone
//      and its fee floor. The node applies the state rules when the transaction arrives (balance,
//      the nonce against pooled transactions, a name already taken, the resignation rules). Nothing
//      here is a constant.
//   2. Review: the screen shows exactly the draft (`draft.summary.lines`, `draft.fee` with
//      `feeNote`, `draft.summary.total`); nothing is signed yet.
//   3. Result: the key is opened only now; the reviewed draft is signed, submitted and followed
//      into a block.
//
// Two ways to sign, for the two shapes of wallet:
// - One context (this desktop wallet): `send` signs the `Draft` object the Review step showed,
//   submits it and waits.
// - Two contexts (the browser wallet): the context with the network builds the draft and passes
//   `draft.serialize()` to the context with the key. That one recomputes the review from the bytes
//   (`reviewDraft`), shows it, and on approval signs with `signDraft`, which checks that the bytes
//   still give the summary the holder saw. `signed.serialize()` goes back; the network side
//   restores it with `restoreSigned`, which refuses anything but that draft, signed, and calls
//   `submitSigned`.
//
// Reading a draft from its bytes: `reviewDraft` and `signDraft` take the connected `Network` where
// the context has one, and then read the draft on the chain that connection loaded: a fee at the
// floor reads `floor`, and a draft built under other network rules (another fee table, or rules
// that changed since it was built) is refused with `NetworkMismatch`, reason `configuration`. That
// floor is the one at the draft's height, which its builder chose, so `feeNote` calls it the
// minimum only where the fee rules at that height are those of the connection's next block. A
// context with no network, such as a sandbox page, passes the profile alone. The draft then
// carries the rules it was built under, which the pinned network hash does not cover, so its fee
// reads `unverified`: show it as an amount (`feeNote`), never as the network's minimum.
//
// Porting:
// - Browser wallet (MV3 extension): the wallet page calls the prepare functions with the
//   identity's public key from its metadata, then `restoreSigned` and `submitSigned`; the sandbox
//   page runs `reviewDraft` and `signDraft` with the profile, so its approval screen shows an
//   `unverified` fee as an amount. The wallet page, which is connected, may read the same bytes
//   with `reviewDraft` and its `Network` to check the rules. The wallet page never holds a key.
// - Mobile wallet (Tauri): the prepare functions give real fee quotes now, from the stored address
//   or public key, on the native plugin's entry. Signing is one context, as here: `send` with the
//   account the plugin opened from the keystore, so the fee reads `floor`. There `net.chain.rules`
//   returns a promise, so `feeNote` awaits it.

import {
  Address,
  Amount,
  Draft,
  IceRootError,
  SignedTransaction,
  type Account,
  type DraftSummary,
  type Network,
  type OperationSummary,
  type ProfileSource,
  type RejectionReason,
  type Resignation,
  type Rules,
  type VoteEntry,
} from "@iceroot-network/sdk";

/**
 * Who a draft is from. Building needs no key, so a wallet builds with a string:
 * - the sender's public key (hex): works for every account, including one that has never sent a
 *   transaction. The wallet keeps it with the address when the wallet is created or imported.
 * - the sender's address: works once the account has sent a transaction, since the node learns
 *   the public key from it. For a new account the builder refuses it with `InvalidArgument`.
 * An open `Account` works too, but the wallet never opens a key just to build.
 */
export type Sender = Account | string;

/**
 * The sender to build with for a saved wallet, with no key: its public key when the wallet kept
 * one, else its address. A kept public key must give the kept address, since a draft names its
 * sender by public key and the review shows the address derived from it.
 */
export function senderOf(net: Network, wallet: { readonly address: string; readonly publicKey?: string }): string {
  if (wallet.publicKey === undefined) return wallet.address;
  if (Address.fromPublicKey(wallet.publicKey, net).toString() !== wallet.address) {
    throw new Error("This wallet's public key does not match its address. Delete the wallet and import it again.");
  }
  return wallet.publicKey;
}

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
export async function prepareTransfer(net: Network, from: Sender, entries: readonly TransferEntry[], memo: string): Promise<Draft> {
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
  // See `Sender` for what `from` may be.
  return net.build.transfer({ from, to, memo: memo.trim() });
}

/** How many recipients a draft's transfer pays (`summary.operation.to`); 0 for another operation. */
export function recipientCount(draft: Draft): number {
  return draft.summary.operation.kind === "transfer" ? draft.summary.operation.to.length : 0;
}

/** The Details step of a vote. No entries withdraws the account's vote. */
export function prepareVote(net: Network, from: Sender, entries: readonly VoteEntry[]): Promise<Draft> {
  return net.build.vote({ from, entries });
}

/**
 * The Details step of a validator registration. The registration surcharge is part of
 * `draft.fee`. The builder refuses a name of a form the network does not accept (`InvalidName`);
 * whether the name is still free is the node's check.
 */
export function prepareRegistration(net: Network, from: Sender, name: string): Promise<Draft> {
  return net.build.registerValidator({ from, name: name.trim() });
}

/** The Details step of a temporary or permanent resignation, or the revoke of a temporary one. */
export function prepareResignation(net: Network, from: Sender, resignation: Resignation): Promise<Draft> {
  return net.build.resignValidator({ from, resignation });
}

/** How a transaction ended. One transaction has one id, however many recipients it pays. */
export type SendResult =
  | { readonly state: "confirmed"; readonly id: string; readonly height: bigint | undefined }
  | { readonly state: "rejected"; readonly id: string; readonly reason: RejectionReason; readonly nodeCode: string; readonly message: string }
  | { readonly state: "dropped" | "not-yet"; readonly id: string };

/**
 * The Result step in one context: signs the `Draft` object the Review step showed, submits it and
 * waits for a block. Throws `WrongKey` for a key the draft does not name, and for a sender with a
 * second key.
 */
export async function send(net: Network, draft: Draft, account: Account): Promise<SendResult> {
  return submitSigned(net, draft.sign(account));
}

/**
 * What the Review step says of a draft's fee, next to the amount, by where the fee comes from
 * (`summary.fee.source`). `net` is the connection the draft was built or read on, where the
 * context has one.
 * - `floor`: the exact floor under the connection's rules, at the draft's height (`summary.height`).
 *   The builder chose that height, and a milestone between it and the next block can change the
 *   fee table, so the fee is called the minimum only where the fee rules at both heights are the
 *   same. The wallet's own drafts are built for the next block. Without `net`, nothing here says
 *   which rules are the network's, and the fee is shown as an amount.
 * - `explicit`: a fee the draft was built with (an exact amount, or a multiple of the floor), or a
 *   fee read from bytes that is not the floor. An exact amount can equal the floor and still read
 *   `explicit`, so the note never says it is not the minimum.
 * - `unverified`: a draft read from its bytes with a profile alone. Whoever built it chose the
 *   rules its floor comes from, so the fee is shown as an amount and never called the network's
 *   minimum.
 */
export function feeNote(summary: DraftSummary, net?: Network): string {
  const { source } = summary.fee;
  if (source === "explicit") return "A fee chosen when this transaction was prepared, not computed as the network's minimum.";
  if (source === "floor" && net) {
    return sameFeeRules(net, summary.height)
      ? "The minimum fee under the connected network's rules."
      : "The network's fee rules differ between the height this transaction was prepared for and the next block: this is the amount the transaction pays.";
  }
  return "Not checked against the network's rules here: this is the amount the transaction pays.";
}

/**
 * Whether the fee rules at `height` are those of the connection's next block: whether a floor is
 * in force, and the same dynamic fee table (enabled or not, its minimum fee and the bytes it adds
 * for each operation). A floor computed at `height` is then the next block's. A height the chain
 * gives no rules for counts as different.
 */
function sameFeeRules(net: Network, height: number): boolean {
  const feeRules = ({ fees: { floorAvailable, dynamic } }: Rules) => JSON.stringify([
    floorAvailable,
    dynamic && [dynamic.enabled, dynamic.minFee, Object.entries(dynamic.addonBytes).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))],
  ]);
  try {
    return feeRules(net.chain.rules(height)) === feeRules(net.rules);
  } catch {
    return false;
  }
}

/**
 * The Review step where the key is: the draft again from its bytes (`draft.serialize()`), with the
 * summary and fee recomputed from the transaction's own fields, so the screen shows what will be
 * signed, not what it was told. Refuses a draft for another network or profile
 * (`NetworkMismatch`).
 *
 * `source` is the connected `Network` where the context has one: the draft is then read on that
 * connection's chain, a fee at the floor of the draft's height reads `floor` (show it with
 * `feeNote` and that network), and a draft built under other network rules is refused
 * (`NetworkMismatch`, reason `configuration`). Without a network, `source` is the
 * profile, with a pinned network hash, and a fee at the floor the bytes carry reads `unverified`
 * (see `feeNote`). In the browser wallet this runs in the sandbox page, with the profile the wallet
 * page stored.
 */
export function reviewDraft(source: Network | ProfileSource, bytes: Uint8Array): Draft {
  return Draft.deserialize(bytes, source);
}

/**
 * Signs a draft that travelled as bytes, but only if its bytes still give the summary the holder
 * reviewed (`reviewed`: the summary `reviewDraft` returned, or a JSON copy of it with amounts as
 * decimal strings). Reads the bytes as `reviewDraft` does, with the same `source`, and refuses a
 * key the draft does not name with `WrongKey`. In the browser wallet this runs in the sandbox page,
 * with a key derived for this one call and released after it; `signed.serialize()` goes back to the
 * wallet page, which checks it with `restoreSigned`.
 */
export function signDraft(source: Network | ProfileSource, bytes: Uint8Array, reviewed: DraftSummary, account: Account): SignedTransaction {
  const draft = Draft.deserialize(bytes, source);
  if (reviewText(draft.summary) !== reviewText(reviewed)) {
    throw new Error("This is not the transaction you reviewed. Review it again.");
  }
  return draft.sign(account);
}

/**
 * The signed transaction a signing context sent back (`signed.serialize()` of `signDraft`),
 * restored on the network side and checked to be exactly `draft`, the one that was sent for
 * signing: its unsigned bytes, signed, at its height (`signed.matches`). A mix-up of requests, or
 * a context that signed something else, is refused before anything is submitted.
 */
export function restoreSigned(net: Network, draft: Draft, bytes: Uint8Array): SignedTransaction {
  const signed = SignedTransaction.deserialize(bytes, net.profile);
  if (!signed.matches(draft)) throw new Error("The signed transaction is not the one you reviewed. Nothing was sent.");
  return signed;
}

/**
 * What the holder saw of a draft, as text for comparison: the network, the sender, the nonce, every
 * line (each effect, the memo and the fee), the amount, the fee and the total. Amounts are decimal
 * strings, so a JSON copy of a summary compares the same as the summary itself.
 */
function reviewText(summary: DraftSummary): string {
  const { nethash, kind, from, publicKey, nonce, lines, amount, total, fee, secondSignature } = summary;
  return JSON.stringify([nethash, kind, from, publicKey, String(nonce), lines, String(amount), String(total), String(fee.amount), secondSignature]);
}

/**
 * Submits a signed transaction and follows it into a block: the one `send` signed, or the one
 * `restoreSigned` restored from the bytes a signing context returned.
 */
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

/**
 * Whether the node refused a vote or a revoke because it has not seen a validator's node running.
 * The chain's pool answers `ERR_APPLY` with "<transaction> cannot be applied: <name> is not
 * operating a node on the network", which the SDK reads as reason `invalid`; `ERR_OFFLINE` is the
 * code the protocol reference names for it (docs/protocol.md).
 */
export function isOfflineValidator(result: SendResult): boolean {
  if (result.state !== "rejected") return false;
  return result.nodeCode === "ERR_OFFLINE" || (result.nodeCode === "ERR_APPLY" && result.message.endsWith(" is not operating a node on the network"));
}

/**
 * What that refusal means for the operation that was sent. A node takes votes and resignation
 * revokes only for validators it has attested online; no other operation gets this refusal.
 */
export function offlineText(operation: OperationSummary): string | null {
  if (operation.kind === "vote") return "A validator named in this vote stopped running since the validators were read. Read them again and make a new selection.";
  if (operation.kind === "resign-validator" && operation.resignation === "revoke") return "The network has not seen this validator running, so it refused the revoke. Run the validator's node until the network attests it online, then send the revoke again.";
  return null;
}

/**
 * What follows every inclusion in a block. Only the node's report that a transaction is final may
 * drop it; `send` waits for inclusion only and reads no such report. On a network without
 * finality nothing ever becomes final.
 */
export function notFinalText(net: Pick<Network, "capabilities">): string {
  return net.capabilities.has("finality") ? "Not final yet." : "Not final: this network has no finality.";
}

/** The Result step's sentence. An inclusion in a block is never called final (`notFinalText`). */
export function resultText(net: Pick<Network, "capabilities">, result: SendResult): string {
  switch (result.state) {
    case "confirmed": {
      const block = result.height === undefined ? "a block" : `block ${result.height}`;
      return `Confirmed in ${block}. ${notFinalText(net)}`;
    }
    case "rejected":
      // The node's code and message are its own words, which the SDK escapes and cuts to 200
      // characters: shown as what the node said, never as the wallet's sentence.
      return `The network refused the transaction (${result.reason}). The node said: ${result.nodeCode}, "${result.message}"`;
    case "dropped":
      // What the relay reports: the transaction is in no block and no longer in the pool. It stays
      // valid, and a relay that kept it back can still broadcast it. A draft built again takes the
      // account's next nonce, which is the dropped one's while that one is not executed, so then
      // at most one of the two can be.
      return "The network reports the transaction dropped: it is in no block and no longer waiting. Check the history, then review it again to send it.";
    case "not-yet":
      return "No block has included the transaction yet. Check the history later before sending it again.";
  }
}

// What a refusal of the native plugin or of the node says to the holder, in plain sentences.
//
// The plugin answers with `{ code, message, details }`: the SDK's stable code, a message that never holds
// a secret, and structured details. A node's error arrives as code `Node` with the number of its table in
// `details.code`, and a refused transaction as `NotSent` with the node's stable refusal code in
// `details.refusal` (`bad_nonce`, `fee_too_low`, ...) or the pool's reason in `details.reason`. The wallet
// words these from its own table; the node's text is never shown as a decision, and a code this table does
// not know is shown as the code (bounded and escaped by the SDK's reader).

export type Details = Readonly<Record<string, unknown>>;

/** Which step the wallet was in, since the same silence from a node means different things in each. */
export type Phase = "read" | "send";

const NOTHING_SENT = "Nothing was sent.";

/** What the screen keeps saying once an earlier try of the same send got no answer: the node may hold the transaction. */
export const MAY_HAVE_BEEN_RECEIVED = "The network may already have received this transaction. Look at the activity before sending anything again.";

/**
 * The words for a failed try after an earlier try of the same transaction got no answer. The earlier try may have
 * been admitted, so a later refusal's own claim that nothing was sent is dropped and the uncertainty is kept, until
 * the transaction's state is known (an admission, or the holder reading the activity).
 */
export function keepUncertainty(sentence: string, earlierUnknown: boolean): string {
  if (!earlierUnknown) return sentence;
  const rest = sentence.replace(/\s*Nothing was (?:sent|signed)\.?/g, "").trim();
  return rest.includes(MAY_HAVE_BEEN_RECEIVED) ? rest : `${rest} ${MAY_HAVE_BEEN_RECEIVED}`.trim();
}

/** The pool's reasons for a valid transaction it did not take (`excess`). */
const POOL_REASONS: Readonly<Record<string, string>> = {
  pool_full: "The network's waiting list is full right now. Nothing was sent. Try again in a moment.",
  sender_pool_limit: "This account already has as many transactions waiting as the network allows. Wait until they are in a block, then try again."
};

/**
 * The node's refusals of a transaction itself, by the stable code of its specification. `fresh` marks the
 * ones where the signed transaction can no longer be sent as it is: it must be reviewed and signed again.
 */
const REFUSALS: Readonly<Record<string, { readonly text: string; readonly fresh: boolean }>> = {
  bad_nonce: { text: "Another transaction from this account was sent meanwhile, so this one's number is taken. Review the transfer again.", fresh: true },
  fee_below_floor: { text: "The fee is below what the network asks now. Review the transfer again to see the new fee.", fresh: true },
  fee_too_low: { text: "The fee is below what the network asks now. Review the transfer again to see the new fee.", fresh: true },
  insufficient_balance: { text: "The account does not hold enough ROOT for this amount and the fee.", fresh: true },
  amount_zero: { text: "An amount must be more than zero.", fresh: true },
  amount_overflow: { text: "An amount or a sum is too large for the network.", fresh: true },
  tx_too_large: { text: "The transfer is too large for one transaction. Pay fewer recipients.", fresh: true },
  already_in_pool: { text: "The network already has this transaction waiting. It does not need to be sent again.", fresh: false },
  already_confirmed: { text: "This transaction is already in a block. It does not need to be sent again.", fresh: false },
  bad_signature: { text: "The network could not accept the signature of this transaction.", fresh: true },
  key_missing: { text: "The network does not have this account's key yet. Review the transfer again.", fresh: true },
  pool_disabled: { text: "This node is not taking transactions right now. Try another node or try later.", fresh: false },
  verifier_unavailable: { text: "This node cannot check signatures right now. Try again later.", fresh: false },
  view_unavailable: { text: "This node cannot judge this account's waiting transactions right now. Try again later.", fresh: false },
  name_taken: { text: "That name is already taken. Choose another name.", fresh: true },
  name_reserved: { text: "That name is reserved. Choose another name.", fresh: true },
  name_banned: { text: "That name is not allowed. Choose another name.", fresh: true },
  name_forbidden_substring: { text: "That name contains a word that is not allowed. Choose another name.", fresh: true },
  already_has_name: { text: "This account already has a name.", fresh: true },
  // The asset group, the locks and the swaps. Each says what the network found, and that nothing moved.
  asset_not_found: { text: "The network does not know this asset.", fresh: true },
  paused: { text: "The network has paused most transactions for now. Try again later.", fresh: false },
  burn_below_minimum: { text: "A burn of ROOT must be at least the network's minimum.", fresh: true },
  root_cannot_exit: { text: "ROOT cannot leave this network.", fresh: true },
  asset_has_no_authority: { text: "This asset has no authority that can be changed.", fresh: true },
  authority_renounced: { text: "The authority of this asset was given up for good.", fresh: true },
  not_authority_holder: { text: "This account does not hold the authority of this asset.", fresh: true },
  metadata_unchanged: { text: "The document of this asset is already the one entered.", fresh: true },
  proposal_to_holder: { text: "The authority is already held by that account.", fresh: true },
  no_pending_proposal: { text: "No offer of this authority is waiting.", fresh: true },
  not_pending_holder: { text: "The authority was not offered to this account.", fresh: true },
  htlc_expiry_too_soon: { text: "The expiry block is too near. Choose a later block.", fresh: true },
  htlc_expired: { text: "This hash lock has expired, so it can no longer be claimed.", fresh: true },
  htlc_not_expired: { text: "This hash lock has not expired yet, so it cannot be taken back.", fresh: true },
  htlc_secret_mismatch: { text: "That secret does not open this hash lock.", fresh: true },
  not_lock_sender: { text: "Only the account that made this lock can take it back.", fresh: true },
  time_lock_not_unlocked: { text: "A lock in the list is not open yet.", fresh: true },
  escrow_entry_not_found: { text: "This lock is not open any more: it was claimed or taken back.", fresh: true },
  escrow_kind_mismatch: { text: "This lock is of the other kind: a time lock and a hash lock are claimed differently.", fresh: true },
  escrow_asset_mismatch: { text: "This lock holds another asset than the one chosen.", fresh: true },
  escrow_claim_pending: { text: "Someone else's claim of this lock is waiting with a fee at least as high. Try again after it is in a block.", fresh: false },
  offer_expired: { text: "This offer has expired.", fresh: true },
  offer_nonce_mismatch: { text: "The maker has sent another transaction since signing this offer, so it no longer holds.", fresh: true },
  entry_below_minimum: { text: "An entry of a time lock must be at least the network's minimum.", fresh: true },
  unlock_not_in_future: { text: "The time to open a lock is too soon. The network needs it after the end of the current round, which can be several minutes ahead. Choose a later time.", fresh: true },
  too_many_balance_rows: { text: "The transaction touches too many accounts at once. Split it.", fresh: true }
};

/** The numbers of the node's error table the wallet words itself (`details.code` of a `Node` error). */
const NODE_CODES: Readonly<Record<number, string>> = {
  1001: "This node serves another network than the one the wallet asked for.",
  4000: "The node is still catching up with the network. Try again in a moment.",
  4001: "The node's index is behind the network. Try again in a moment.",
  5000: "The node asked the wallet to slow down. Try again in a moment.",
  6000: "The node had a problem of its own. Try again later.",
  6001: "The node is not available right now. Try again later."
};

/** The refusals that say the node already holds the transaction: it was admitted earlier, so a send is not a failure. */
const ADMISSIONS = new Set(["already_in_pool", "already_confirmed"]);

/** Whether the node's refusal says it already holds this very transaction (in its waiting list or in a block). */
export function refusalIsAdmission(code: unknown): boolean {
  return typeof code === "string" && ADMISSIONS.has(code);
}

/** Whether the node's refusal means the signed transaction is stale: the holder must review and sign again. */
export function refusalIsFresh(code: unknown): boolean {
  return typeof code === "string" && REFUSALS[code]?.fresh === true;
}

/** The node's refusals whose sentence names the native coin: the wallet writes it with the ticker of the connected network. */
const COIN_REFUSALS = new Set(["insufficient_balance", "burn_below_minimum", "root_cannot_exit"]);

/** Whether the wallet's own sentence for this refusal names the native coin (it says "ROOT" and is shown with the network's ticker). */
export function namesNativeCoin(code: string, details: Details): boolean {
  return code === "InsufficientRoot" || (code === "NotSent" && typeof details["refusal"] === "string" && COIN_REFUSALS.has(details["refusal"]));
}

const text = (value: unknown): string | undefined => (typeof value === "string" && value !== "" ? value : undefined);

/** The words for a refusal of a send step, or undefined when this table has none for `code`. */
export function sentenceFor(code: string, details: Details, phase: Phase): string | undefined {
  switch (code) {
    case "WrongChain":
    case "ChainMismatch":
      return `The node serves a different chain than the one this wallet is pinned to. ${NOTHING_SENT}`;
    case "NotSent": {
      const refusal = text(details["refusal"]);
      if (refusal) return REFUSALS[refusal]?.text ?? `The network refused the transaction (${refusal}). ${NOTHING_SENT}`;
      const reason = text(details["reason"]);
      return (reason && POOL_REASONS[reason]) || `The network did not take the transaction. ${NOTHING_SENT}`;
    }
    case "Node": {
      const number = typeof details["code"] === "number" ? details["code"] : undefined;
      return number !== undefined ? NODE_CODES[number] ?? "The node refused the request." : "The node refused the request.";
    }
    case "RateLimited": return "The node asked the wallet to slow down. Try again in a moment.";
    case "NodeUnavailable":
    case "Timeout":
      return phase === "send"
        ? "The node did not answer. The transaction may not have been received: send it again, it cannot be applied twice."
        : `The node did not answer. ${NOTHING_SENT}`;
    case "BadResponse":
      return phase === "send"
        ? "The node's answer could not be read. The transaction may not have been received: check the history before sending it again."
        : "The node's answer could not be read. Nothing was signed.";
    case "PreviewMismatch": return "The signed transaction was not the one that was shown, so it was not sent.";
    case "InvalidSignature": return "The signature did not check out, so nothing was sent.";
    case "NonceExhausted": return "This account cannot send another transaction.";
    case "FeeBelowFloor": return "The fee is below what the network asks now. Review the transfer again.";
    case "InvalidAddress": return "Check the recipient's address.";
    case "InvalidAmount": return "Enter the amount as digits with at most 18 decimal places, for example 1.5.";
    case "BuildRefused": {
      const problem = text(details["problem"]);
      return problem === "nonce-exhausted" ? "This account cannot send another transaction." : "The transfer could not be put together.";
    }
    default: return undefined;
  }
}

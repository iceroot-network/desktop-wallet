import { afterEach, describe, expect, test, vi } from "vitest";
import { PqError } from "./pqKeys";
import { formKey, isSettled, previewProblem, sendNeedsNewDraft, sendOutcomeUnknown, sendWasAdmitted, stateText, TRANSFER_LIMITS, transactionState, trustedChain, type Output, type TransferPreview } from "./pqSend";
import { refusalIsAdmission, refusalIsFresh, sentenceFor } from "./pqSentences";

afterEach(() => { vi.unstubAllEnvs(); });

const OWN = "tice1t570a4fs7epum2rqszxp76xtpuza7s6xsv433rgyt787mg7qw5aspxxkr5";
const FIRST = "tice1a6tx5cs3yja4fnf2tya27kkkrn65f0yy6a3gjq9rxve2y2uvyzzs4j38de";
const SECOND = "tice1pv9suq2xgq25f8cwpp9h7x88h8kc8jrxqskrwsffmqlq8v73ndgs5h5jwh";
const GENESIS = "6c682c47c636de7d1f89ec1ee80caa9b669a260ecff1e40c0f63c7d7fc2f46f0";
const preview = (over: Partial<TransferPreview> = {}): TransferPreview => ({
  id: "ab".repeat(32), kind: "transfer", sender: OWN, nonce: "7", fee: "40375000000000000", feeFloor: "40375000000000000", memo: "rent",
  operation: { outputs: [{ address: FIRST, amount: "1" }, { address: SECOND, amount: "2" }] }, network: "devnet", chainId: "27668", genesisHash: GENESIS, ...over
});
const outputs: Output[] = [{ address: FIRST, amount: "1" }, { address: SECOND, amount: "2" }];

test("the form's key changes with every field: an address, an amount, a row, the memo", () => {
  const base = [{ recipient: FIRST, amount: "1" }, { recipient: SECOND, amount: "2" }];
  const key = formKey(base, "rent");
  expect(formKey([{ recipient: ` ${FIRST} `, amount: " 1" }, { recipient: SECOND, amount: "2 " }], " rent ")).toBe(key);
  expect(formKey([{ recipient: SECOND, amount: "1" }, base[1]!], "rent")).not.toBe(key);
  expect(formKey([base[0]!, { recipient: SECOND, amount: "3" }], "rent")).not.toBe(key);
  expect(formKey([base[1]!, base[0]!], "rent")).not.toBe(key);
  expect(formKey([base[0]!], "rent")).not.toBe(key);
  expect(formKey([...base, { recipient: "", amount: "" }], "rent")).not.toBe(key);
  expect(formKey(base, "rent.")).not.toBe(key);
  expect(formKey(base, "")).not.toBe(key);
  // Rows cannot run together into another form.
  expect(formKey([{ recipient: "a", amount: "bc" }], "")).not.toBe(formKey([{ recipient: "ab", amount: "c" }], ""));
});

test("a preview is accepted only for the transfer asked for: sender, recipients, amounts, order, memo and the chain the holder pinned", () => {
  const net = { chainId: "27668", genesisHash: GENESIS };
  expect(previewProblem(preview(), outputs, "rent", OWN, net, net)).toBeNull();
  // A form address in capitals is the same address the plugin writes in lower case.
  expect(previewProblem(preview(), [{ address: FIRST.toUpperCase(), amount: "1" }, outputs[1]!], " rent ", OWN, net, net)).toBeNull();
  expect(previewProblem(preview({ kind: "burn" }), outputs, "rent", OWN, net, net)).toBe("The preview is not a transfer.");
  expect(previewProblem(preview({ sender: FIRST }), outputs, "rent", OWN, net, net)).toBe("The preview is from another account than this wallet's.");
  const amounts = preview({ operation: { outputs: [{ address: FIRST, amount: "1" }, { address: SECOND, amount: "3" }] } });
  expect(previewProblem(amounts, outputs, "rent", OWN, net, net)).toBe("The preview pays other recipients or amounts than the form.");
  const swapped = preview({ operation: { outputs: [outputs[1]!, outputs[0]!] } });
  expect(previewProblem(swapped, outputs, "rent", OWN, net, net)).toBe("The preview pays other recipients or amounts than the form.");
  const fewer = preview({ operation: { outputs: [outputs[0]!] } });
  expect(previewProblem(fewer, outputs, "rent", OWN, net, net)).toBe("The preview pays other recipients or amounts than the form.");
  expect(previewProblem(preview({ memo: "rent!" }), outputs, "rent", OWN, net, net)).toBe("The preview carries another memo than the form.");
});

test("the chain a preview names is the one the holder pinned, not the one the link says: both ids and the genesis, and none unpinned", () => {
  const pinned = { chainId: "27668", genesisHash: GENESIS };
  const other = "ab".repeat(32);
  // The relay and the preview agree on another chain: the old check passed this, the pin does not.
  expect(previewProblem(preview({ chainId: "1" }), outputs, "rent", OWN, pinned, { chainId: "1", genesisHash: GENESIS })).toBe("The preview is for another chain than the one this wallet is pinned to.");
  expect(previewProblem(preview({ genesisHash: other }), outputs, "rent", OWN, pinned, { chainId: "27668", genesisHash: other })).toBe("The preview is for another chain than the one this wallet is pinned to.");
  // A link on another chain than the pin, whatever the preview says.
  expect(previewProblem(preview(), outputs, "rent", OWN, pinned, { chainId: "27668", genesisHash: other })).toBe("The connected node is on another chain than the one this wallet is pinned to.");
  // No pin saved: no preview is accepted.
  expect(previewProblem(preview(), outputs, "rent", OWN, null, pinned)).toBe("This network's chain is not confirmed yet.");
  expect(trustedChain({ chainId: "27668", nethash: GENESIS })).toEqual(pinned);
  expect(trustedChain({ chainId: "27668" })).toBeNull();
  expect(trustedChain({})).toBeNull();
});

test("the transfer's limits are the protocol's: 256 payments and a memo of 255 bytes", () => {
  expect(TRANSFER_LIMITS).toEqual({ maxRecipients: 256, maxMemoBytes: 255 });
});

test("the node's error codes are words, and a node's own text is never one", () => {
  const send = (code: string, details: Record<string, unknown> = {}) => sentenceFor(code, details, "send");
  expect(send("NotSent", { refusal: "bad_nonce" })).toMatch(/^Another transaction from this account was sent meanwhile/);
  expect(send("NotSent", { refusal: "fee_too_low" })).toMatch(/^The fee is below what the network asks now/);
  // The node's stable code for a fee under the floor (the plugin reports it as it is) has its sentence.
  expect(send("NotSent", { refusal: "fee_below_floor" })).toMatch(/^The fee is below what the network asks now/);
  // The same node code answers a short ROOT balance and a short asset balance, so the sentence names both.
  expect(send("NotSent", { refusal: "insufficient_balance" })).toBe("The account does not hold enough for this amount and the fee. The amount is taken from the asset being sent and the fee from ROOT: check both balances.");
  // A claim or an accept the node cannot place is not an outage, and a key the network knows has its own words.
  expect(send("NotSent", { refusal: "view_unavailable" })).toMatch(/check that the lock or the offer is still open/);
  expect(send("NotSent", { refusal: "key_in_use" })).toMatch(/already knows this key/);
  expect(send("NotSent", { refusal: "already_in_pool" })).toMatch(/does not need to be sent again/);
  expect(send("NotSent", { reason: "pool_full" })).toMatch(/waiting list is full/);
  expect(send("NotSent", { reason: "sender_pool_limit" })).toMatch(/as many transactions waiting as the network allows/);
  expect(send("NotSent", { reason: "refused" })).toBe("The network did not take the transaction. Nothing was sent.");
  // A refusal code this table does not know is shown as the code, which the SDK bounds and escapes.
  expect(send("NotSent", { refusal: "something_new" })).toBe("The network refused the transaction (something_new). Nothing was sent.");
  expect(send("Node", { code: 4000 })).toMatch(/still catching up/);
  expect(send("Node", { code: 5000 })).toMatch(/slow down/);
  expect(send("Node", { code: 6001 })).toMatch(/not available/);
  expect(send("Node", { code: 9999 })).toBe("The node refused the request.");
  expect(send("RateLimited")).toMatch(/slow down/);
  expect(send("WrongChain")).toMatch(/different chain than the one this wallet is pinned to/);
  expect(send("PreviewMismatch")).toBe("The signed transaction was not the one that was shown, so it was not sent.");
  expect(send("InvalidSignature")).toBe("The signature did not check out, so nothing was sent.");
  expect(send("NonceExhausted")).toBe("This account cannot send another transaction.");
  expect(send("Unlisted")).toBeUndefined();
  // The same silence means different things before and after signing.
  expect(sentenceFor("Timeout", {}, "read")).toBe("The node did not answer. Nothing was sent.");
  expect(sentenceFor("Timeout", {}, "send")).toMatch(/may not have been received: send it again, it cannot be applied twice/);
  expect(sentenceFor("BadResponse", {}, "read")).toMatch(/Nothing was signed/);
  expect(sentenceFor("BadResponse", {}, "send")).toMatch(/check the history before sending it again/);
});

test("a refusal leaves a signed transaction that is stale only when the rule says it cannot be sent as it is", () => {
  for (const code of ["bad_nonce", "fee_too_low", "fee_below_floor", "insufficient_balance", "amount_zero", "tx_too_large"]) expect(refusalIsFresh(code), code).toBe(true);
  for (const code of ["already_in_pool", "already_confirmed", "pool_disabled", "something_new", undefined, 7]) expect(refusalIsFresh(code), String(code)).toBe(false);
  expect(sendNeedsNewDraft(new PqError("NotSent", "x", { refusal: "bad_nonce" }))).toBe(true);
  expect(sendNeedsNewDraft(new PqError("NotSent", "x", { reason: "pool_full" }))).toBe(false);
  expect(sendNeedsNewDraft(new PqError("NodeUnavailable", "x"))).toBe(false);
  expect(sendNeedsNewDraft(new Error("x"))).toBe(false);
  // A lock wipes the signed transaction natively: it is gone, so the review starts again.
  expect(sendNeedsNewDraft(new PqError("KeyReleased", "x"))).toBe(true);
});

test("a node that already holds the transaction admitted it: duplicates are not failures", () => {
  for (const code of ["already_in_pool", "already_confirmed"]) {
    expect(refusalIsAdmission(code), code).toBe(true);
    expect(sendWasAdmitted(new PqError("NotSent", "x", { refusal: code })), code).toBe(true);
  }
  for (const code of ["bad_nonce", "fee_below_floor", "pool_disabled", "something_new", undefined, 7]) expect(refusalIsAdmission(code), String(code)).toBe(false);
  expect(sendWasAdmitted(new PqError("NotSent", "x", { reason: "pool_full" }))).toBe(false);
  expect(sendWasAdmitted(new PqError("Timeout", "x", { refusal: "already_in_pool" }))).toBe(false);
  expect(sendWasAdmitted(new Error("x"))).toBe(false);
});

test("an answer that never came, or could not be read, may follow an admission: the outcome is unknown", () => {
  for (const code of ["Timeout", "NodeUnavailable", "BadResponse"]) expect(sendOutcomeUnknown(new PqError(code, "x")), code).toBe(true);
  for (const code of ["NotSent", "WrongChain", "KeyReleased", "InvalidSignature"]) expect(sendOutcomeUnknown(new PqError(code, "x")), code).toBe(false);
  expect(sendOutcomeUnknown(new Error("x"))).toBe(false);
});

test("a sent transaction's state comes from the sender's history: not found, in a block, final, or on a network without finality", async () => {
  const id = "cd".repeat(32);
  const reader = (entries: { id: string; height: number; finalized: boolean | null }[]) => ({ history: vi.fn(async () => ({ entries, total: entries.length, nextOffset: null })) } as never);
  expect(await transactionState(reader([]), OWN, id)).toEqual({ kind: "waiting" });
  expect(await transactionState(reader([{ id: "ef".repeat(32), height: 3, finalized: true }]), OWN, id)).toEqual({ kind: "waiting" });
  expect(await transactionState(reader([{ id, height: 12, finalized: false }]), OWN, id)).toEqual({ kind: "included", height: 12 });
  expect(await transactionState(reader([{ id, height: 12, finalized: true }]), OWN, id)).toEqual({ kind: "final", height: 12 });
  expect(await transactionState(reader([{ id, height: 12, finalized: null }]), OWN, id)).toEqual({ kind: "no-finality", height: 12 });
  expect(stateText({ kind: "included", height: 12 })).toBe("In block 12. Not final yet.");
  expect(stateText({ kind: "no-finality", height: 12 })).toMatch(/no finality/);
  expect([{ kind: "waiting" }, { kind: "included", height: 1 }, { kind: "final", height: 1 }, { kind: "no-finality", height: 1 }].map(state => isSettled(state as never))).toEqual([false, false, true, true]);
});

test("transactionState pages up to 4 history pages (100 entries) when a transaction is past the first 25", async () => {
  const id = "ab".repeat(32);
  const filler = (prefix: string) => Array.from({ length: 25 }, (_, i) => ({ id: `${prefix}${String(i).padStart(2, "0")}`.padEnd(64, "0"), height: 100 - i, finalized: true }));
  const history = vi.fn(async (_address: string, offset: number) => {
    if (offset === 0) return { entries: filler("aa"), total: 120, nextOffset: 25 };
    if (offset === 25) return { entries: filler("bb"), total: 120, nextOffset: 50 };
    if (offset === 50) return { entries: [{ id, height: 42, finalized: true }], total: 120, nextOffset: 75 };
    return { entries: [], total: 120, nextOffset: null };
  });
  expect(await transactionState({ history } as never, OWN, id)).toEqual({ kind: "final", height: 42 });
  expect(history).toHaveBeenCalledTimes(3);

  const bounded = vi.fn(async (_address: string, offset: number) => ({ entries: filler("cc"), total: 200, nextOffset: offset + 25 }));
  expect(await transactionState({ history: bounded } as never, OWN, id)).toEqual({ kind: "waiting" });
  expect(bounded).toHaveBeenCalledTimes(4);
});

describe("transactionState asks the indexer for the id itself", () => {
  const id = "ab".repeat(32);
  const other = (n: number) => ({ id: String(n).padStart(64, "0"), height: 90, finalized: true });
  const noHistory = () => vi.fn(async () => { throw new Error("history must not be read"); });

  test("an account with more than 100 newer transactions still finds it, in one request", async () => {
    const lookup = vi.fn(async () => [{ id, height: 7, finalized: false }]);
    const history = noHistory();
    expect(await transactionState({ history, lookup } as never, OWN, id)).toEqual({ kind: "included", height: 7 });
    expect(lookup).toHaveBeenCalledWith(OWN, id);
    expect(history).not.toHaveBeenCalled();
    expect(await transactionState({ history, lookup: async () => [{ id, height: 7, finalized: true }] } as never, OWN, id)).toEqual({ kind: "final", height: 7 });
    expect(await transactionState({ history, lookup: async () => [{ id, height: 7, finalized: null }] } as never, OWN, id)).toEqual({ kind: "no-finality", height: 7 });
  });

  test("an answer with no entry says the transaction is still waiting, without reading the history", async () => {
    const history = noHistory();
    expect(await transactionState({ history, lookup: async () => [] } as never, OWN, id)).toEqual({ kind: "waiting" });
    expect(history).not.toHaveBeenCalled();
  });

  test("an indexer that fails the lookup, or ignores the filter, is read through the history", async () => {
    const history = vi.fn(async () => ({ entries: [{ id, height: 4, finalized: true }], total: 1, nextOffset: null }));
    const failing = vi.fn(async () => { throw new Error("not_supported"); });
    expect(await transactionState({ history, lookup: failing } as never, OWN, id)).toEqual({ kind: "final", height: 4 });
    expect(history).toHaveBeenCalledTimes(1);
    const ignoring = vi.fn(async () => [other(1), other(2)]);
    expect(await transactionState({ history, lookup: ignoring } as never, OWN, id)).toEqual({ kind: "final", height: 4 });
    expect(history).toHaveBeenCalledTimes(2);
  });

  test("when both reads fail the error reaches the caller, who tries again at the next turn", async () => {
    const failing = async () => { throw new Error("offline"); };
    await expect(transactionState({ history: failing, lookup: failing } as never, OWN, id)).rejects.toThrow("offline");
  });
});

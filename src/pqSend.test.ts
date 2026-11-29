import { afterEach, expect, test, vi } from "vitest";
import { PqError } from "./pqKeys";
import { formKey, isSettled, previewProblem, sendNeedsNewDraft, stateText, TRANSFER_LIMITS, transactionState, type Output, type TransferPreview } from "./pqSend";
import { refusalIsFresh, sentenceFor } from "./pqSentences";
import { classicalSigningAvailable, pqSigningAvailable, signingAvailable } from "./signing";

afterEach(() => { vi.unstubAllEnvs(); });

const OWN = "tice1t570a4fs7epum2rqszxp76xtpuza7s6xsv433rgyt787mg7qw5aspxxkr5";
const FIRST = "tice1a6tx5cs3yja4fnf2tya27kkkrn65f0yy6a3gjq9rxve2y2uvyzzs4j38de";
const SECOND = "tice1pv9suq2xgq25f8cwpp9h7x88h8kc8jrxqskrwsffmqlq8v73ndgs5h5jwh";
const preview = (over: Partial<TransferPreview> = {}): TransferPreview => ({
  id: "ab".repeat(32), kind: "transfer", sender: OWN, nonce: "7", fee: "40375000000000000", feeFloor: "40375000000000000", memo: "rent",
  operation: { outputs: [{ address: FIRST, amount: "1" }, { address: SECOND, amount: "2" }] }, network: "devnet", chainId: "27668", ...over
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

test("a preview is accepted only for the transfer asked for: sender, recipients, amounts, order, memo and chain", () => {
  const net = { chainId: "27668" };
  expect(previewProblem(preview(), outputs, "rent", OWN, net)).toBeNull();
  // A form address in capitals is the same address the plugin writes in lower case.
  expect(previewProblem(preview(), [{ address: FIRST.toUpperCase(), amount: "1" }, outputs[1]!], " rent ", OWN, net)).toBeNull();
  expect(previewProblem(preview({ kind: "burn" }), outputs, "rent", OWN, net)).toBe("The preview is not a transfer.");
  expect(previewProblem(preview({ sender: FIRST }), outputs, "rent", OWN, net)).toBe("The preview is from another account than this wallet's.");
  const amounts = preview({ operation: { outputs: [{ address: FIRST, amount: "1" }, { address: SECOND, amount: "3" }] } });
  expect(previewProblem(amounts, outputs, "rent", OWN, net)).toBe("The preview pays other recipients or amounts than the form.");
  const swapped = preview({ operation: { outputs: [outputs[1]!, outputs[0]!] } });
  expect(previewProblem(swapped, outputs, "rent", OWN, net)).toBe("The preview pays other recipients or amounts than the form.");
  const fewer = preview({ operation: { outputs: [outputs[0]!] } });
  expect(previewProblem(fewer, outputs, "rent", OWN, net)).toBe("The preview pays other recipients or amounts than the form.");
  expect(previewProblem(preview({ memo: "rent!" }), outputs, "rent", OWN, net)).toBe("The preview carries another memo than the form.");
  expect(previewProblem(preview({ chainId: "1" }), outputs, "rent", OWN, net)).toBe("The preview is for another chain than the connected network.");
});

test("the transfer's limits are the protocol's: 256 payments and a memo of 255 bytes", () => {
  expect(TRANSFER_LIMITS).toEqual({ maxRecipients: 256, maxMemoBytes: 255 });
});

test("the node's error codes are words, and a node's own text is never one", () => {
  const send = (code: string, details: Record<string, unknown> = {}) => sentenceFor(code, details, "send");
  expect(send("NotSent", { refusal: "bad_nonce" })).toMatch(/^Another transaction from this account was sent meanwhile/);
  expect(send("NotSent", { refusal: "fee_too_low" })).toMatch(/^The fee is below what the network asks now/);
  expect(send("NotSent", { refusal: "insufficient_balance" })).toBe("The account does not hold enough ROOT for this amount and the fee.");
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
  for (const code of ["bad_nonce", "fee_too_low", "insufficient_balance", "amount_zero", "tx_too_large"]) expect(refusalIsFresh(code), code).toBe(true);
  for (const code of ["already_in_pool", "already_confirmed", "pool_disabled", "something_new", undefined, 7]) expect(refusalIsFresh(code), String(code)).toBe(false);
  expect(sendNeedsNewDraft(new PqError("NotSent", "x", { refusal: "bad_nonce" }))).toBe(true);
  expect(sendNeedsNewDraft(new PqError("NotSent", "x", { reason: "pool_full" }))).toBe(false);
  expect(sendNeedsNewDraft(new PqError("NodeUnavailable", "x"))).toBe(false);
  expect(sendNeedsNewDraft(new Error("x"))).toBe(false);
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

test("post-quantum signing is offered on the networks of the current API with its flag, classical signing on the legacy devnet with its own", () => {
  const legacy = { kind: "devnet", relay: "http://127.0.0.1:6003/api" } as const;
  const current = { kind: "custom", relay: "http://127.0.0.1:27669/api" } as const;
  expect([pqSigningAvailable(current), signingAvailable(current)]).toEqual([false, false]);
  vi.stubEnv("VITE_PQ_SIGNING", "1");
  expect([pqSigningAvailable(current), signingAvailable(current), classicalSigningAvailable(current)]).toEqual([true, true, false]);
  // The legacy devnet has no post-quantum keys: the PQ flag alone offers nothing there.
  expect([pqSigningAvailable(legacy), signingAvailable(legacy)]).toEqual([false, false]);
  vi.stubEnv("VITE_CLASSICAL_SIGNING", "1");
  expect([pqSigningAvailable(legacy), signingAvailable(legacy), classicalSigningAvailable(legacy)]).toEqual([false, true, true]);
});

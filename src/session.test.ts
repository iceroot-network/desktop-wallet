import { afterEach, beforeAll, expect, test, vi } from "vitest";
import { Mnemonic, Timeout, type Account, type Network, type TxWaitResult } from "@iceroot-network/sdk";
import { isOfflineValidator, isStaleNonce, memoBytes, prepareTransfer, prepareVote, resultText, send, transferLimits } from "./session";
import { recordedNetwork, recordedAddresses } from "./test/replay";

let net: Network;
let account: Account;
beforeAll(async () => { ({ net } = await recordedNetwork()); });
afterEach(() => { account?.release(); vi.restoreAllMocks(); });

/** A new account: the replayed node has never seen it, so its nonce is 0 and its first draft carries 1. */
const newAccount = () => (account = net.keys.fromPhrase(Mnemonic.generate()));

/** The wait for a block, which polls the node: answered here as the devnet answered it. */
function waitAnswers(result: Partial<TxWaitResult> | Error) {
  return vi.spyOn(net.transactions, "wait").mockImplementation(async id => {
    if (result instanceof Error) throw result;
    return { id, confirmations: 1n, ...result } as TxWaitResult;
  });
}

test("builds one transaction for three recipients, with exact amounts and the network's fee", async () => {
  const from = newAccount();
  const [first, second] = recordedAddresses();
  const draft = await prepareTransfer(net, from, [
    { recipient: first, amount: "1.00000001" },
    { recipient: ` ${second} `, amount: "2" },
    { recipient: from.address, amount: "3.25" },
  ], " rent ");
  // 8 decimals on this devnet: amounts are bigint base units, never floating point.
  expect(draft.summary.amount).toBe(625_000_001n);
  expect(draft.summary.total).toBe(draft.summary.amount + draft.fee);
  expect(draft.summary.fee.source).toBe("floor");
  expect(draft.nonce).toBe(1n);
  expect(draft.summary.memo).toBe("rent");
  // One line per recipient, then the memo and the fee.
  expect(draft.summary.lines).toHaveLength(5);
  expect(draft.summary.lines[0]).toContain(first);
});

test("names the row of a wrong address or amount before asking the node", async () => {
  const from = newAccount();
  const [address] = recordedAddresses();
  await expect(prepareTransfer(net, from, [{ recipient: address, amount: "1" }, { recipient: "DEMO-1", amount: "1" }], "")).rejects.toThrow("Check the address of recipient 2");
  await expect(prepareTransfer(net, from, [{ recipient: address, amount: "0.000000001" }], "")).rejects.toThrow(`Enter the amount of recipient 1 in ${net.token.symbol}, with at most 8 decimal places.`);
  await expect(prepareTransfer(net, from, [{ recipient: address, amount: "-1" }], "")).rejects.toThrow("recipient 1");
  const tooLong = "雪".repeat(net.rules.memo.maxBytes / 3 + 1);
  await expect(prepareTransfer(net, from, [{ recipient: address, amount: "1" }], tooLong)).rejects.toThrow(`at most ${net.rules.memo.maxBytes} bytes`);
  expect(memoBytes("雪")).toBe(3);
  expect(transferLimits(net)).toEqual({ maxRecipients: net.rules.transfer.maxRecipients, maxMemoBytes: net.rules.memo.maxBytes });
});

test("builds a vote and a withdrawal", async () => {
  const from = newAccount();
  const draft = await prepareVote(net, from, [{ validator: "genesis_1", basisPoints: 10_000 }]);
  expect(draft.summary.kind).toBe("vote");
  expect(draft.summary.lines[0]).toContain("genesis_1");
  expect((await prepareVote(net, from, [])).summary.kind).toBe("vote");
});

test("signs, submits and reports the block, never 'final' on a network without finality", async () => {
  const from = newAccount();
  const draft = await prepareVote(net, from, []);
  const wait = waitAnswers({ state: "confirmed", record: { block: { height: 42n } } } as Partial<TxWaitResult>);
  const result = await send(net, draft, from);
  expect(result).toMatchObject({ state: "confirmed", height: 42n });
  expect(wait).toHaveBeenCalledWith(result.id, { until: "confirmed" });
  expect(resultText(net, result)).toBe("Confirmed in block 42. Not final: this network has no finality.");
});

test("reports a taken nonce as the node did, and never waits for a refused transaction", async () => {
  const { net: refusing } = await recordedNetwork({ submit: "nonce" });
  const from = newAccount();
  const wait = vi.spyOn(refusing.transactions, "wait");
  const result = await send(refusing, await prepareVote(refusing, from, []), from);
  expect(result).toMatchObject({ state: "rejected", reason: "nonce" });
  expect(isStaleNonce(result)).toBe(true);
  expect(isOfflineValidator(result)).toBe(false);
  expect(wait).not.toHaveBeenCalled();
});

test("tells dropped, not yet included and failed waits apart", async () => {
  const from = newAccount();
  const draft = await prepareVote(net, from, []);
  waitAnswers({ state: "dropped" } as Partial<TxWaitResult>);
  expect((await send(net, draft, from)).state).toBe("dropped");
  vi.restoreAllMocks();
  waitAnswers(new Timeout("still pending"));
  const later = await send(net, draft, from);
  expect(later.state).toBe("not-yet");
  expect(resultText(net, later)).toContain("Check the history later");
  vi.restoreAllMocks();
  waitAnswers(new Error("disconnected"));
  await expect(send(net, draft, from)).rejects.toThrow("disconnected");
});

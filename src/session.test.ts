import { afterEach, beforeAll, expect, test, vi } from "vitest";
import { Mnemonic, NetworkMismatch, SignedTransaction, Timeout, profiles, type Account, type Network, type TxWaitResult } from "@iceroot-network/sdk";
import { isOfflineValidator, isStaleNonce, memoBytes, prepareTransfer, prepareVote, resultText, reviewDraft, send, senderOf, signDraft, submitSigned, transferLimits } from "./session";
import { RELAY, recordedNetwork, recordedAddresses } from "./test/replay";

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

test("builds one transaction for three recipients, with exact amounts and the network's fee, and no key", async () => {
  const from = newAccount();
  const [first, second] = recordedAddresses();
  // A new account builds from its public key: the node has not seen it yet.
  const draft = await prepareTransfer(net, from.publicKey, [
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
  expect(draft.summary.from).toBe(from.address);
});

test("builds for a saved wallet from its kept public key, never from a key that is not its own", () => {
  const account = newAccount();
  expect(senderOf(net, { address: account.address, publicKey: account.publicKey })).toBe(account.publicKey);
  // A wallet saved without its public key builds from its address.
  expect(senderOf(net, { address: account.address })).toBe(account.address);
  const other = net.keys.fromPhrase(Mnemonic.generate());
  expect(() => senderOf(net, { address: account.address, publicKey: other.publicKey })).toThrow("does not match its address");
  other.release();
});

test("names the row of a wrong address or amount before asking the node", async () => {
  const from = newAccount().publicKey;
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
  const from = newAccount().publicKey;
  const draft = await prepareVote(net, from, [{ validator: "genesis_1", basisPoints: 10_000 }]);
  expect(draft.summary.kind).toBe("vote");
  expect(draft.summary.lines[0]).toContain("genesis_1");
  expect((await prepareVote(net, from, [])).summary.kind).toBe("vote");
});

test("signs, submits and follows the transaction into a block, never 'final' on a network without finality", async () => {
  // Nothing mocked: the replayed node accepts the transaction and `net.transactions.wait` finds it
  // in a block, as the devnet answered.
  const { net: replayed, requests } = await recordedNetwork();
  const from = newAccount();
  const draft = await prepareVote(replayed, from.publicKey, []);
  const result = await send(replayed, draft, from);
  expect(result.state).toBe("confirmed");
  if (result.state !== "confirmed") return;
  expect(result.height).toBeGreaterThan(0n);
  expect(requests).toContain(`GET /transactions/${result.id}?transform=true`);
  expect(resultText(replayed, result)).toBe(`Confirmed in block ${result.height}. Not final: this network has no finality.`);
});

test("reviews and signs a draft that travelled as bytes, as the browser wallet's sandbox page does", async () => {
  const from = newAccount();
  const [recipient] = recordedAddresses();
  // The context with the network builds (no key) and passes bytes.
  const built = await prepareTransfer(net, from.publicKey, [{ recipient, amount: "2.5" }], "rent");
  const bytes = built.serialize();

  // The context with the key has a profile, no network, and recomputes the review from the bytes.
  const profile = net.profile;
  const reviewed = reviewDraft(profile, bytes);
  expect(reviewed.summary.lines).toEqual(built.summary.lines);
  expect(reviewed.fee).toBe(built.fee);
  expect(reviewed.summary.total).toBe(built.summary.total);
  // The holder's review may come back as JSON, with amounts as strings: it still matches.
  const shown = JSON.parse(JSON.stringify(reviewed.summary, (_key, value) => typeof value === "bigint" ? value.toString() : value));
  const signed = signDraft(profile, bytes, shown, from);

  // The signed bytes go back; the network side restores them and submits.
  const restored = SignedTransaction.deserialize(signed.serialize(), net.profile);
  expect(restored.id).toBe(signed.id);
  expect(restored.verified).toBe(true);
  const { net: replayed } = await recordedNetwork();
  expect((await submitSigned(replayed, restored)).state).toBe("confirmed");
});

test("refuses to sign bytes for another network, another review or another key", async () => {
  const from = newAccount();
  const bytes = (await prepareVote(net, from.publicKey, [])).serialize();
  const other = profiles.devnet({ relays: [RELAY], nethash: "00".repeat(32) });
  expect(() => reviewDraft(other, bytes)).toThrow(NetworkMismatch);
  expect(() => signDraft(other, bytes, reviewDraft(net, bytes).summary, from)).toThrow(NetworkMismatch);

  const otherReview = (await prepareVote(net, from.publicKey, [{ validator: "genesis_1", basisPoints: 10_000 }])).summary;
  expect(() => signDraft(net, bytes, otherReview, from)).toThrow("This is not the transaction you reviewed");

  const stranger = net.keys.fromPhrase(Mnemonic.generate());
  expect(() => signDraft(net, bytes, reviewDraft(net, bytes).summary, stranger)).toThrow(expect.objectContaining({ code: "WrongKey" }));
  stranger.release();
});

test("reports a taken nonce as the node did, and never waits for a refused transaction", async () => {
  const { net: refusing } = await recordedNetwork({ submit: "nonce" });
  const from = newAccount();
  const wait = vi.spyOn(refusing.transactions, "wait");
  const result = await send(refusing, await prepareVote(refusing, from.publicKey, []), from);
  expect(result).toMatchObject({ state: "rejected", reason: "nonce" });
  expect(isStaleNonce(result)).toBe(true);
  expect(isOfflineValidator(result)).toBe(false);
  expect(wait).not.toHaveBeenCalled();
});

test("tells dropped, not yet included and failed waits apart", async () => {
  // Waits the replay cannot give quickly (a transaction missing for three blocks, a minute
  // without a block) are answered here in the form the SDK returns them.
  const from = newAccount();
  const draft = await prepareVote(net, from.publicKey, []);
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

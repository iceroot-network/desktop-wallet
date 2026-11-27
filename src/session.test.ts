import { afterEach, beforeAll, expect, test, vi } from "vitest";
import { Address, Chain, Draft, Mnemonic, NetworkMismatch, NodeUnavailable, Timeout, profiles, type Account, type IceRootError, type Network, type TxWaitResult } from "@iceroot-network/sdk";
import { errorText } from "./network";
import { feeNote, isOfflineValidator, isStaleNonce, memoBytes, offlineText, prepareTransfer, prepareVote, recipientCount, restoreSigned, resultText, reviewDraft, send, senderOf, signDraft, submitSigned, transferLimits } from "./session";
import { RELAY, recordedCryptoConfiguration, recordedNetwork, recordedAddresses } from "./test/replay";

let net: Network;
let account: Account;
beforeAll(async () => { ({ net } = await recordedNetwork()); });
afterEach(() => { account?.release(); vi.restoreAllMocks(); });

/** A new account: the replayed node has never seen it, so its nonce is 0 and its first draft carries 1. */
const newAccount = () => (account = net.keys.fromPhrase(Mnemonic.generate()));

/**
 * The wait for a block, which polls the node, answered here for the id it waits for in the SDK's
 * own shapes: a dropped result with its id, a confirmed one with its record and confirmations, or
 * one of the SDK's errors, which the wait throws.
 */
function waitAnswers(answer: (id: string) => TxWaitResult | IceRootError) {
  return vi.spyOn(net.transactions, "wait").mockImplementation(async id => {
    const result = answer(id);
    if (result instanceof Error) throw result;
    return result;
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
  expect(() => senderOf(net, { address: account.address, publicKey: other.publicKey })).toThrow("This wallet's public key does not match its address. Delete the wallet and import it again.");
  other.release();
});

test("names the row of a wrong address or amount before asking the node", async () => {
  const from = newAccount().publicKey;
  const [address] = recordedAddresses();
  await expect(prepareTransfer(net, from, [{ recipient: address, amount: "1" }, { recipient: "NOT-AN-ADDRESS-1", amount: "1" }], "")).rejects.toThrow("Check the address of recipient 2");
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

test("counts the recipients a draft pays from its own transfer, and none for a vote", async () => {
  const from = newAccount();
  const [first, second] = recordedAddresses();
  const three = await prepareTransfer(net, from.publicKey, [
    { recipient: first, amount: "1" },
    { recipient: second, amount: "2" },
    { recipient: from.address, amount: "3" },
  ], "");
  expect(recipientCount(three)).toBe(3);
  // The same draft read back from its bytes (`reviewDraft`) gives the same count.
  expect(recipientCount(reviewDraft(net, three.serialize()))).toBe(3);
  expect(recipientCount(await prepareTransfer(net, from.publicKey, [{ recipient: second, amount: "1" }], ""))).toBe(1);
  expect(recipientCount(await prepareVote(net, from.publicKey, [{ validator: "genesis_1", basisPoints: 10_000 }]))).toBe(0);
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
  // The bytes carry the rules the draft was built under, which the pinned network hash does not
  // cover: without a network, a fee at their floor is unverified, never the network's minimum.
  expect(reviewed.summary.fee.source).toBe("unverified");
  expect(feeNote(reviewed.summary)).not.toMatch(/minimum/i);
  // The holder's review may come back as JSON, with amounts as strings: it still matches.
  const shown = JSON.parse(JSON.stringify(reviewed.summary, (_key, value) => typeof value === "bigint" ? value.toString() : value));
  const signed = signDraft(profile, bytes, shown, from);

  // The signed bytes go back; the network side restores them, checks they are the draft it sent,
  // and submits.
  const restored = restoreSigned(net, built, signed.serialize());
  expect(restored.id).toBe(signed.id);
  expect(restored.verified).toBe(true);
  const { net: replayed } = await recordedNetwork();
  expect((await submitSigned(replayed, restored)).state).toBe("confirmed");
});

test("reads a draft on the connection, where its fee is the floor, and refuses one of other network rules", async () => {
  const from = newAccount();
  const [recipient] = recordedAddresses();
  const built = await prepareTransfer(net, from.publicKey, [{ recipient, amount: "1" }], "");
  // With the connected network, the draft is read on the chain this connection loaded.
  const onConnection = reviewDraft(net, built.serialize());
  expect(onConnection.summary.fee.source).toBe("floor");
  expect(feeNote(onConnection.summary, net)).toBe("The minimum fee under the connected network's rules.");

  // A draft built under a fee table of its builder's choosing: ten times the devnet's floor.
  const configuration = recordedCryptoConfiguration() as { milestones: { dynamicFees?: { minFee: number } }[] };
  const tampered = { ...configuration, milestones: configuration.milestones.map(milestone => milestone.dynamicFees ? { ...milestone, dynamicFees: { ...milestone.dynamicFees, minFee: milestone.dynamicFees.minFee * 10 } } : milestone) };
  const chain = Chain.load(net.profile, tampered);
  const operation = { kind: "transfer" as const, to: [{ address: Address.parse(recipient, net), amount: 100_000_000n }] };
  const bytes = Draft.build(chain, { operation }, { sender: from.publicKey, nonce: 1n, height: net.nextHeight }).serialize();
  // Read with the profile alone, its own floor makes the fee look like "the floor": it is not.
  const offline = reviewDraft(net.profile, bytes);
  expect(offline.summary.fee.source).toBe("unverified");
  expect(offline.fee).toBeGreaterThan(built.fee);
  // Read on the connection, it is refused, and the holder is asked to prepare it again.
  let refusal: unknown;
  try { reviewDraft(net, bytes); } catch (error) { refusal = error; }
  expect(refusal).toBeInstanceOf(NetworkMismatch);
  expect((refusal as NetworkMismatch).details["reason"]).toBe("configuration");
  expect(errorText(refusal, "Could not review the transaction")).toBe("This transaction was prepared under other network rules than the connected network's. Prepare it again.");
  expect(() => signDraft(net, bytes, offline.summary, from)).toThrow(NetworkMismatch);
});

test("calls a fee the minimum only under the fee rules of the connection's next block", async () => {
  // The recorded devnet with one more milestone, a few blocks after its next one, that doubles the
  // minimum fee. The pinned network hash does not cover milestones, so the chain is the same.
  const configuration = recordedCryptoConfiguration() as { milestones: { height: number; dynamicFees?: { minFee: number } }[] };
  const last = configuration.milestones[configuration.milestones.length - 1];
  const change = net.nextHeight + 3;
  const milestones = [...configuration.milestones, { ...last, height: change, dynamicFees: { ...last.dynamicFees!, minFee: last.dynamicFees!.minFee * 2 } }];
  const { net: changing } = await recordedNetwork({ configuration: { ...configuration, milestones } });
  const from = newAccount();
  const [recipient] = recordedAddresses();

  // The wallet's own draft is built for the next block: its floor is that block's minimum.
  const built = await prepareTransfer(changing, from.publicKey, [{ recipient, amount: "1" }], "");
  expect(built.summary.height).toBe(changing.nextHeight);
  expect(feeNote(built.summary, changing)).toBe("The minimum fee under the connected network's rules.");
  // Without the connection, nothing says which rules are the network's.
  expect(feeNote(built.summary)).not.toMatch(/minimum/i);

  // A builder may choose a height after the milestone. Its fee is the floor of that height, twice
  // the next block's minimum. Read on the connection, the SDK calls it `unverified`, since a change
  // of the fee table lies between that height and the next block: it is shown as an amount.
  const operation = { kind: "transfer" as const, to: [{ address: Address.parse(recipient, changing), amount: 100_000_000n }] };
  const later = reviewDraft(changing, Draft.build(changing.chain, { operation }, { sender: from.publicKey, nonce: 1n, height: change + 2 }).serialize());
  expect(later.summary.fee.source).toBe("unverified");
  expect(later.fee).toBe(built.fee * 2n);
  expect(feeNote(later.summary, changing)).toBe("Not checked against the network's rules here: this is the amount the transaction pays.");

  // An exact fee equal to the floor reads `explicit`: never called the minimum, nor denied to be it.
  const exact = Draft.build(changing.chain, { operation, fee: built.fee }, { sender: from.publicKey, nonce: 1n, height: changing.nextHeight });
  expect(exact.summary.fee).toMatchObject({ amount: exact.summary.fee.floor, source: "explicit" });
  expect(feeNote(exact.summary, changing)).toBe("A fee chosen when this transaction was prepared, not computed as the network's minimum.");
});

test("submits a returned transaction only if it is the draft that was sent", async () => {
  const from = newAccount();
  const sent = await prepareVote(net, from.publicKey, []);
  const other = await prepareVote(net, from.publicKey, [{ validator: "genesis_1", basisPoints: 10_000 }]);
  const signedOther = signDraft(net.profile, other.serialize(), reviewDraft(net.profile, other.serialize()).summary, from);
  expect(() => restoreSigned(net, sent, signedOther.serialize())).toThrow("The signed transaction is not the one you reviewed. Nothing was sent.");
  expect(restoreSigned(net, other, signedOther.serialize()).id).toBe(signedOther.id);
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
  // The node's code and message are shown as the node's words.
  const lowFee = { state: "rejected", id: "ab".repeat(32), reason: "low-fee", nodeCode: "ERR_LOW_FEE", message: "fee too low" } as const;
  expect(resultText(refusing, lowFee)).toBe(`The network refused the transaction (low-fee). The node said: ERR_LOW_FEE, "fee too low"`);
});

test("never calls an inclusion in a block final, even on a network that offers finality", () => {
  // A profile that lists finality: SDK 0.1.0 reports no transaction final, so the inclusion keeps
  // its qualifier there too.
  const withFinality: Pick<Network, "capabilities"> = { capabilities: { has: capability => capability === "finality", list: () => ["finality"] } };
  const confirmed = { state: "confirmed", id: "ab".repeat(32), height: 7n } as const;
  expect(resultText(withFinality, confirmed)).toBe("Confirmed in block 7. Not final yet.");
  expect(resultText(net, confirmed)).toBe("Confirmed in block 7. Not final: this network has no finality.");
});

test("reads a refusal with ERR_OFFLINE as a validator not seen running, and words it only for votes and revokes", () => {
  const offline = { state: "rejected", id: "ab".repeat(32), reason: "other", nodeCode: "ERR_OFFLINE", message: "validator is offline" } as const;
  expect(isOfflineValidator(offline)).toBe(true);
  expect(offlineText({ kind: "vote", entries: [] })).toMatch(/^A validator named in this vote/);
  expect(offlineText({ kind: "resign-validator", resignation: "revoke" })).toMatch(/refused the revoke/);
  // No other operation gets this refusal, so no sentence is made up for one.
  expect(offlineText({ kind: "resign-validator", resignation: "temporary" })).toBeNull();
  expect(offlineText({ kind: "transfer", to: [] })).toBeNull();
});

test("reads the chain's refusal of a vote for a validator it has not seen running as that refusal, and no other ERR_APPLY", async () => {
  // The chain's pool refuses it with ERR_APPLY and its own text, which the SDK reads as `invalid`.
  const { net: refusing } = await recordedNetwork({ submit: "offline" });
  const from = newAccount();
  const result = await send(refusing, await prepareVote(refusing, from.publicKey, [{ validator: "genesis_1", basisPoints: 10_000 }]), from);
  expect(result).toMatchObject({ state: "rejected", reason: "invalid", nodeCode: "ERR_APPLY", message: `${from.address}#1 ${result.id.slice(-8)} Vote v3 cannot be applied: genesis_1 is not operating a node on the network` });
  expect(isOfflineValidator(result)).toBe(true);
  // A vote refused for another reason under the same code is not that refusal: only the node's words show.
  const other = { state: "rejected", id: result.id, reason: "invalid", nodeCode: "ERR_APPLY", message: `${from.address}#1 ${result.id.slice(-8)} Vote v3 cannot be applied: Failed to apply transaction, because 'genesis_1' is not a delegate` } as const;
  expect(isOfflineValidator(other)).toBe(false);
});

test("tells dropped, not yet included and failed waits apart", async () => {
  // Waits the replay cannot give quickly (a transaction missing for three blocks, a minute
  // without a block) are answered here in the form the SDK returns them.
  const from = newAccount();
  const draft = await prepareVote(net, from.publicKey, []);
  waitAnswers(id => ({ state: "dropped", id }));
  const dropped = await send(net, draft, from);
  expect(dropped.state).toBe("dropped");
  // The relay's report, not a fact of the chain: the history comes first.
  expect(resultText(net, dropped)).toBe("The network reports the transaction dropped: it is in no block and no longer waiting. Check the history, then review it again to send it.");
  vi.restoreAllMocks();
  // The SDK's wait gives up after 60 seconds or ten blocks, whichever is longer (80 seconds on
  // this devnet), while the transaction still waits in the pool.
  waitAnswers(id => new Timeout(`transaction ${id} was not confirmed within 80000 ms`, { id, state: "pending" }));
  const later = await send(net, draft, from);
  expect(later.state).toBe("not-yet");
  expect(resultText(net, later)).toContain("Check the history later");
  vi.restoreAllMocks();
  // A poll that no relay answers, as the SDK reports it.
  waitAnswers(id => {
    const url = `${RELAY}/transactions/${id}?transform=true`;
    return new NodeUnavailable(`GET ${url} failed: disconnected`, { url });
  });
  await expect(send(net, draft, from)).rejects.toThrow("disconnected");
});

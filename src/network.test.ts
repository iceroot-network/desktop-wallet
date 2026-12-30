import { expect, test } from "vitest";
import { BadResponse, IceRootError, NetworkMismatch } from "./iceRootErrors";
import { ChainError } from "./heartwood";
import { changedIdentity, errorText, isNetworkChanged, isNodeFailure } from "./network";
import { InvalidPassword, Malformed, NodeUnavailable, OutOfMemory, ParamsOutOfRange, RateLimited, Refused, Timeout, WrongPasswordOrCorrupt } from "./test/chainErrors";
import { recordedAddresses, recordedNetwork, type ReplayOptions } from "./test/replay";

test("recognises a reset devnet and says what went wrong in a sentence", () => {
  expect(isNetworkChanged(new NetworkMismatch("another chain"))).toBe(true);
  expect(isNetworkChanged(new Error("other"))).toBe(false);
  // Both identities, to show the holder before the new one is pinned.
  const reset = new NetworkMismatch("another chain", { reason: "nethash", expected: "ab".repeat(32), actual: "cd".repeat(32) });
  expect(changedIdentity(reset)).toEqual({ pinned: "ab".repeat(32), served: "cd".repeat(32) });
  expect(changedIdentity(new NetworkMismatch("another profile", { reason: "profile", expected: "devnet", actual: "testnet" }))).toBeNull();
  expect(changedIdentity(new NodeUnavailable("no relay answered"))).toBeNull();
  // A draft built under other network rules is refused on the connection; the chain is the same.
  const otherRules = new NetworkMismatch("the draft was built under another network configuration", { reason: "configuration" });
  expect(isNetworkChanged(otherRules)).toBe(false);
  expect(changedIdentity(otherRules)).toBeNull();
  expect(errorText(otherRules, "Could not sign")).toBe("This transaction was prepared under other network rules than the connected network's. Prepare it again.");
  expect(errorText(reset, "Could not connect")).toBe("The network was reset: it now has another identity.");
  expect(errorText(new NodeUnavailable("no relay answered"), "Could not connect")).toBe("The network is unavailable. Try again in a moment.");
  expect(errorText(new IceRootError("InvalidName", "names are 1 to 20 characters"), "Could not register")).toBe("Could not register: names are 1 to 20 characters.");
  expect(errorText(new Error("This recovery phrase belongs to another wallet."), "Could not sign")).toBe("This recovery phrase belongs to another wallet.");
  expect(errorText("thrown text", "Could not sign")).toBe("Could not sign.");
});

test("words the keystore's refusals for the holder", () => {
  expect(errorText(new WrongPasswordOrCorrupt(), "Could not open")).toBe("Wrong password.");
  expect(errorText(new ParamsOutOfRange("memory above the limit", { param: "memory" }), "Could not open")).toBe("This keystore asks for more memory or work than this wallet allows, so it was not opened.");
  expect(errorText(new OutOfMemory("no memory", { memoryKib: 65536 }), "Could not open")).toBe("This device could not spare the memory to open the keystore. Close other apps and try again.");
  expect(errorText(new InvalidPassword("too long", { reason: "too-long", bytes: 2000, maximum: 1024 }), "Could not open")).toBe("The password is longer than 1,024 bytes.");
  expect(errorText(new InvalidPassword("empty", { reason: "empty" }), "Could not open")).toBe("Enter the password.");
  expect(errorText(new Malformed("not a keystore", { reason: "magic" }), "Could not open")).toBe("The stored keystore could not be read. Nothing was opened.");
});

/** An account address of the connected network, and the answer it is read with. */
const [ACCOUNT] = recordedAddresses();

/** The error reading `ACCOUNT` from the replayed node gives, which answers as `options` say. */
async function replayedError(options: ReplayOptions): Promise<unknown> {
  const { net } = await recordedNetwork(options);
  const error: unknown = await net.accounts.get(ACCOUNT).then(() => undefined, (thrown: unknown) => thrown);
  if (!(error instanceof ChainError)) throw new Error(`the read gave no chain error: ${String(error)}`);
  return error;
}

test("words a relay's limits in the wallet's own sentences, never in the node's text", async () => {
  // The relay's wait, when it is one the wallet would honour; a longer one is not repeated.
  expect(errorText(new RateLimited("the node is rate limiting requests", { retryAfterSeconds: 30 }), "Could not read")).toBe("The node is limiting requests. Try again in 30 seconds.");
  expect(errorText(new RateLimited("the node is rate limiting requests", { retryAfterSeconds: 1 }), "Could not read")).toBe("The node is limiting requests. Try again in 1 second.");
  expect(errorText(new RateLimited("the node is rate limiting requests", { retryAfterSeconds: 86_400 }), "Could not read")).toBe("The node is limiting requests. Try again later.");
  expect(errorText(new RateLimited("the node is rate limiting requests"), "Could not read")).toBe("The node is limiting requests. Try again later.");
  // An answer the wallet refuses to read is a bad response: a node failure.
  expect(errorText(new BadResponse("answer too large", { limit: 8 * 1024 * 1024 }), "Could not read")).toBe("The network is unavailable. Try again in a moment.");
  // A refusal keeps the node's own text in its details: the sentence uses the wallet's words only.
  const refused = await replayedError({ unprocessable: ACCOUNT });
  expect(refused).toMatchObject({ code: "refused", details: { status: 422, nodeCode: "Unprocessable Entity" } });
  expect(errorText(refused, "Could not read the account")).toBe("Could not read the account: the node refused the request.");
  // A server error from the only relay is the node failing, not a refusal of the request.
  const failed = await replayedError({ serverError: ACCOUNT });
  expect(failed).toMatchObject({ code: "refused", details: { status: 500 } });
  expect(errorText(new Refused("the node answered with a server error", { status: 500, message: "An internal server error occurred" }), "Could not read the account")).toBe("The network is unavailable. Try again in a moment.");
  expect((failed as ChainError).message).toBe("The network is unavailable. Try again in a moment.");
});

test.each([422, 500])("wrapped account failures keep the HTTP status category (%i)", async status => {
  const failure = await replayedError(status === 500 ? { serverError: ACCOUNT } : { unprocessable: ACCOUNT });
  expect(failure).toMatchObject({ code: "refused", details: { status } });
  expect(errorText(failure, "Could not read the account")).toBe(status === 500
    ? "The network is unavailable. Try again in a moment."
    : "Could not read the account: the node refused the request.");
});

test.each(["Could not load", "Could not load."])("error punctuation uses one separator for %s", async heading => {
  const refused = await replayedError({ unprocessable: ACCOUNT });
  expect(errorText(refused, heading)).toBe("Could not load: the node refused the request.");
  const malformed = new ChainError("bad-answer", "ignored", { what: "account" });
  expect(errorText(malformed, heading)).toBe("Could not load: the node's answer was not in the form this wallet reads.");
  expect(errorText(new IceRootError("InvalidName", "invalid name"), heading)).toBe("Could not load: invalid name.");
});

test.each(["Could not load", "Could not load."])("error punctuation leaves one final period for %s", heading => {
  expect(errorText(null, heading)).toBe("Could not load.");
});

test("error punctuation preserves dedicated messages and internal periods", async () => {
  const subject = "Reading version 1.2 failed.";
  const refused = await replayedError({ unprocessable: ACCOUNT });
  expect(errorText(refused, subject)).toBe("Reading version 1.2 failed: the node refused the request.");
  const failed = await replayedError({ serverError: ACCOUNT });
  expect(errorText(failed, subject)).toBe("The network is unavailable. Try again in a moment.");
  expect(errorText(new ChainError("bad-answer", "ignored", { what: "vote[]" }), subject)).toBe("Vote status unavailable");
});

test("tells a node that does not answer from every other failure", async () => {
  const refused = await replayedError({ unprocessable: ACCOUNT });
  // The only relay's server error is `refused` with the HTTP status.
  const failed = await replayedError({ serverError: ACCOUNT });
  const down = new ChainError("unavailable", "The network is unavailable. Try again in a moment.");
  for (const error of [new NodeUnavailable("no relay answered"), new Timeout("the request ran out of time"), new BadResponse("answer too large"), down, failed, new Refused("server error", { status: 503 }), new RateLimited("the node is rate limiting requests", { retryAfterSeconds: 30 })]) {
    expect(isNodeFailure(error)).toBe(true);
  }
  // The app's own save command rejects with its error text as a plain string.
  for (const error of [new NetworkMismatch("another chain"), refused, new Refused("not found", { status: 404 }), new Error("This recovery phrase belongs to another wallet."), "Wallet metadata is too large."]) {
    expect(isNodeFailure(error)).toBe(false);
  }
});

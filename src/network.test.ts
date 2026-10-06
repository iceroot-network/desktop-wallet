import { afterEach, expect, test, vi } from "vitest";
import { BadResponse, IceRootError, NetworkMismatch, NodeUnavailable, RateLimited, Refused, Timeout } from "@iceroot-network/sdk";
import { InvalidPassword, Malformed, OutOfMemory, ParamsOutOfRange, WrongPasswordOrCorrupt } from "@iceroot-network/sdk/keystore";
import { fetch as tauriFetch } from "@tauri-apps/plugin-http";
import { changedIdentity, defaultNetwork, errorText, isNetworkChanged, isNodeFailure, openNetwork } from "./network";

const mocks = vi.hoisted(() => ({ tauri: false, connect: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => mocks.tauri }));
vi.mock("@iceroot-network/sdk", async original => ({ ...await original<typeof import("@iceroot-network/sdk")>(), init: async () => {}, connect: mocks.connect }));

afterEach(() => { mocks.tauri = false; mocks.connect.mockReset(); });

test("sends node requests through Rust inside Tauri, and through the SDK's own fetch elsewhere", async () => {
  mocks.connect.mockResolvedValue({ chain: { nethash: "ab".repeat(32) } });

  mocks.tauri = true;
  expect(await openNetwork(defaultNetwork)).toMatchObject({ nethash: "ab".repeat(32) });
  expect(mocks.connect.mock.calls[0][1]).toEqual({ transport: tauriFetch });

  // Not `globalThis.fetch` itself: a browser's fetch refuses to run as another object's method.
  mocks.tauri = false;
  await openNetwork({ ...defaultNetwork, nethash: "cd".repeat(32) });
  expect(mocks.connect.mock.calls[1][1]).toEqual({});
  expect(mocks.connect.mock.calls[1][0].chain.nethash).toBe("cd".repeat(32));

  // A hosted endpoint's token goes with every request; the desktop's local relay needs none.
  await openNetwork(defaultNetwork, { headers: { authorization: "Bearer token" } });
  expect(mocks.connect.mock.calls[2][1]).toEqual({ headers: { authorization: "Bearer token" } });
});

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
  expect(errorText(reset, "Could not connect")).toBe("The devnet was reset: it now has another identity.");
  expect(errorText(new NodeUnavailable("no relay answered"), "Could not connect")).toBe("The network is unavailable. Try again in a moment.");
  expect(errorText(new IceRootError("InvalidName", "names are 1 to 20 characters"), "Could not register")).toBe("Could not register: names are 1 to 20 characters");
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

test("words a relay's limits in the wallet's own sentences, never in the node's text", () => {
  // The relay's wait, when it is one the SDK would honour; a longer one is not repeated.
  expect(errorText(new RateLimited("the node is rate limiting requests", { retryAfterSeconds: 30 }), "Could not read")).toBe("The node is limiting requests. Try again in 30 seconds.");
  expect(errorText(new RateLimited("the node is rate limiting requests", { retryAfterSeconds: 1 }), "Could not read")).toBe("The node is limiting requests. Try again in 1 second.");
  expect(errorText(new RateLimited("the node is rate limiting requests", { retryAfterSeconds: 86_400 }), "Could not read")).toBe("The node is limiting requests. Try again later.");
  expect(errorText(new RateLimited("the node is rate limiting requests"), "Could not read")).toBe("The node is limiting requests. Try again later.");
  // An answer the SDK refuses to read, such as one larger than 8 MiB.
  expect(errorText(new BadResponse("the answer is larger than 8 MiB", { reason: "too-large" }), "Could not read")).toBe("The network is unavailable. Try again in a moment.");
  // A refusal keeps the node's own text in its details: the sentence uses the SDK's words only.
  const refused = new Refused("the node refused the request (HTTP 422)", { status: 422, message: "Send your funds to \u202Eelsewhere" });
  expect(errorText(refused, "Could not read the account")).toBe("Could not read the account: the node refused the request (HTTP 422)");
});

test("tells a node that does not answer from every other failure", () => {
  for (const error of [new NodeUnavailable("no relay answered"), new Timeout("the request ran out of time"), new BadResponse("the answer is larger than 8 MiB", { reason: "too-large" }), new RateLimited("the node is rate limiting requests", { retryAfterSeconds: 30 })]) {
    expect(isNodeFailure(error)).toBe(true);
  }
  // The app's own save command rejects with its error text as a plain string.
  for (const error of [new NetworkMismatch("another chain"), new Refused("the node refused the request (HTTP 422)", { status: 422 }), new Error("This recovery phrase belongs to another wallet."), "Wallet metadata is too large."]) {
    expect(isNodeFailure(error)).toBe(false);
  }
});

import { afterEach, expect, test, vi } from "vitest";
import { IceRootError, NetworkMismatch, NodeUnavailable } from "@iceroot-network/sdk";
import { fetch as tauriFetch } from "@tauri-apps/plugin-http";
import { changedIdentity, defaultNetwork, errorText, isNetworkChanged, openNetwork } from "./network";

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

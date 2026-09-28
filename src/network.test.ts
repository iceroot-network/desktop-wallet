import { afterEach, expect, test, vi } from "vitest";
import { IceRootError, NetworkMismatch, NodeUnavailable } from "@iceroot-network/sdk";
import { fetch as tauriFetch } from "@tauri-apps/plugin-http";
import { defaultNetwork, errorText, isNetworkChanged, openNetwork } from "./network";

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
});

test("recognises a reset devnet and says what went wrong in a sentence", () => {
  expect(isNetworkChanged(new NetworkMismatch("another chain"))).toBe(true);
  expect(isNetworkChanged(new Error("other"))).toBe(false);
  expect(errorText(new NodeUnavailable("no relay answered"), "Could not connect")).toBe("The network is unavailable. Try again in a moment.");
  expect(errorText(new IceRootError("InvalidName", "names are 1 to 20 characters"), "Could not register")).toBe("Could not register: names are 1 to 20 characters");
  expect(errorText(new Error("This recovery phrase belongs to another wallet."), "Could not sign")).toBe("This recovery phrase belongs to another wallet.");
  expect(errorText("thrown text", "Could not sign")).toBe("Could not sign.");
});

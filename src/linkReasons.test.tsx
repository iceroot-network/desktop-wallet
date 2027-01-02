// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { PqError, toPqError } from "./pqKeys";
import { PortalSignIn } from "./PortalSignIn";
import { SwapConnect } from "./SwapConnect";
import { SWAP_ORIGIN, SWAP_TESTNET } from "./swapProtocol";
import * as receipts from "./swapReceipt";
import * as trades from "./swapTrade";
import { addressFor } from "./test/addresses";
import type { AccountOperations } from "./walletOperations";

const account = addressFor("selected");
const encoder = new TextEncoder();
const hex = (bytes: ArrayBuffer) => Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, "0")).join("");
const random = () => hex(crypto.getRandomValues(new Uint8Array(32)).buffer);
const sha = async (text: string) => hex(await crypto.subtle.digest("SHA-256", encoder.encode(text)));
const sorted = (data: unknown) => JSON.stringify(data, (_, value) => value && typeof value === "object" && !Array.isArray(value)
  ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : 1)) : value);

/** A real link of Swap, sealed as the site seals it, behind a stand-in for the native relay command. */
async function link(expiresIn = 180_000) {
  const token = random(), secret = random();
  const requestId = await sha(token);
  const data = { version: 1, kind: "desktop", origin: SWAP_ORIGIN, ...SWAP_TESTNET, sessionId: random(), requestId,
    expiresAt: Date.now() + expiresIn, account: null, method: "connectSwap", payload: {} };
  const digest = await sha("iceroot.swap.request.v1\n" + sorted(data));
  const key = await crypto.subtle.importKey("raw", Uint8Array.from(secret.match(/../g)!, p => parseInt(p, 16)), "AES-GCM", false, ["encrypt"]);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: encoder.encode("iceroot.swap.v1.request." + requestId) }, key, encoder.encode(sorted({ ...data, digest })));
  const packet = btoa(String.fromCharCode(...iv, ...new Uint8Array(sealed))).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
  const invoke = vi.fn(async (_: string, args: { step: string }) =>
    args.step === "request" ? JSON.stringify({ packet, claimToken: random() }) : args.step === "claim" ? '{"claimed":true}' : '{"received":true}');
  (window as unknown as Record<string, unknown>)["__TAURI_INTERNALS__"] = { invoke };
  return SWAP_ORIGIN + "/wallet/desktop#v1." + token + "." + secret;
}

afterEach(() => { cleanup(); vi.restoreAllMocks(); delete (window as unknown as Record<string, unknown>)["__TAURI_INTERNALS__"]; });

const ops = (over: object = {}) => ({
  wallet: () => ({ address: account, kind: "phrase", id: "w" }), profileId: "p", requireIdentity: vi.fn(), isUnlocked: () => true,
  pin: () => ({ chainId: "17668", genesisHash: SWAP_TESTNET.genesisHash }), hrp: () => "tice", ...over,
}) as unknown as AccountOperations;

function page(operations: AccountOperations) {
  vi.spyOn(receipts, "loadReceipt").mockResolvedValue(null);
  vi.spyOn(trades, "prepareSwap").mockResolvedValue({ review: { account, accountKey: null }, dispose: async () => {} });
  render(<SwapConnect operations={operations} walletName="Alder" onExit={vi.fn()} onChanged={vi.fn()} onActivity={vi.fn()} />);
}
async function paste(text: string) {
  fireEvent.paste(screen.getByLabelText("Desktop link"), { clipboardData: { getData: () => text } });
  fireEvent.click(screen.getByRole("button", { name: "Review request" }));
}

test("a link of a new tab while connected: the page says to disconnect first", async () => {
  page(ops());
  await paste(await link());
  fireEvent.click(await screen.findByRole("checkbox", { name: /I started this request/ }));
  fireEvent.click(screen.getByRole("button", { name: "Connect" }));
  await screen.findByText(/^Connected\. Compare/);
  await paste(await link());
  expect((await screen.findByRole("alert")).textContent).toBe("Disconnect the current Swap connection before connecting a new tab.");
});

test("a clock that is a minute slow: the page names the clock", async () => {
  page(ops());
  await paste(await link(240_000));
  expect((await screen.findByRole("alert")).textContent).toContain("the clock differs");
});

test("another link: the page says which link it wants", async () => {
  page(ops());
  await paste("https://swap.iceroot.com/wallet/mobile#v1." + random() + "." + random());
  expect((await screen.findByRole("alert")).textContent).toBe("Paste the complete Desktop link from https://swap.iceroot.com.");
});

const missing = () => toPqError({ code: "KeystoreMissing" });
test("Connect to Swap with the key file gone: the page says so", async () => {
  page(ops({ isUnlocked: () => false, unlock: async () => { throw missing(); } }));
  await paste("https://swap.iceroot.com/x");
  expect((await screen.findByRole("alert")).textContent).toBe(missing().message);
});

test("the Portal sign-in with the key file gone: the page says so", async () => {
  render(<PortalSignIn operations={ops({ isUnlocked: () => false, unlock: async () => { throw missing(); } })} onExit={vi.fn()} />);
  expect((await screen.findByRole("alert")).textContent).toBe(missing().message);
});

test.each([new Error("internal detail"), new PqError("Unavailable", "")])("an error without words for the user keeps the general sentence (%s)", async failure => {
  page(ops({ isUnlocked: () => false, unlock: async () => { throw failure; } }));
  await paste("https://swap.iceroot.com/x");
  expect((await screen.findByRole("alert")).textContent).toContain("Could not verify this Desktop link");
});

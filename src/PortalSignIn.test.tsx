// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { lockAll } from "./keys";
import { PortalSignIn, portalReview } from "./PortalSignIn";
import * as keys from "./pqKeys";
import { addressFor } from "./test/addresses";
import type { AccountOperations } from "./walletOperations";

vi.mock("@tauri-apps/api/core", async importOriginal => ({
  ...await importOriginal<typeof import("@tauri-apps/api/core")>(), invoke: vi.fn(),
}));

const account = { handle: 3, publicKey: "ab".repeat(1952), address: addressFor("portal") };
const now = Math.floor(Date.now() / 1000) * 1000;
const date = (offset: number) => new Date(now + offset).toISOString().replace(".000", "");
const message = [
  "IceRoot Validator Portal sign-in", "Version: 2", "Origin: https://validators.iceroot.com",
  "URI: https://validators.iceroot.com/login", "Network: testnet", "Algorithm: ml-dsa-65",
  `Public key: ${account.publicKey}`, `Address: ${account.address}`, `Nonce: ${"bc".repeat(32)}`,
  `Issued at: ${date(0)}`, `Expires at: ${date(300000)}`,
  "Intent: Sign in to manage your validator proposal and contributions.", "No transaction or transfer is authorized.",
].join("\n");
const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test.each(["legacy", "other"])("an older active wallet gets local guidance only for a typed refusal in Portal (%s)", async kind => {
  const failure = kind === "legacy" ? keys.toPqError({ code: "LegacyWalletPasswordRequired" }) : new Error("LegacyWalletPasswordRequired");
  const unlock = vi.fn().mockRejectedValue(failure);
  const ops = {
    wallet: () => ({ address: account.address, kind: "phrase", id: "test" }),
    isUnlocked: () => false, unlock, requireIdentity: vi.fn(), profileId: "test",
  };
  const view = render(<PortalSignIn operations={ops as unknown as AccountOperations} onExit={vi.fn()} />);
  expect((await screen.findByRole("alert")).textContent).toBe(kind === "legacy"
    ? "Open the selected wallet in Wallets and choose Update this wallet. Then return here and try again."
    : "Unlock your signing wallet on IceRoot Testnet and try again.");
  expect(unlock).toHaveBeenCalledTimes(1);
  expect(invoke).not.toHaveBeenCalled();
  expect(view.container.querySelector('input[type="password"]')).toBeNull();
});

test("a portal review requires the whole canonical message, the selected account and a live five-minute request", () => {
  expect(portalReview(message, account, now)?.message).toBe(message);
  for (const bad of [
    "Sign a transaction", message + "\n", message + " ", message.replaceAll("https:", "http:"),
    message.replaceAll("validators.iceroot.com", "validators.iceroot.com.example"),
    message.replace("/login", "/path"), message.replace("Version: 2", "Version: 1"),
    message.replace(account.address, addressFor("other")), message.replace(account.publicKey, "ff".repeat(1952)),
    message.replace("testnet", "devnet"), message.replace("ml-dsa-65", "other"),
    message.replace("Nonce: ", "Nonce: 4"), message.replace("Sign in", "Send"),
    message.replace("No transaction", "One transaction"), message.replace(date(300000), date(301000)),
    message.replace(date(300000), date(0)), message.replace(date(0), "2026-02-30T00:00:00Z"),
  ]) expect(portalReview(bad, account, now)).toBeNull();
  expect(portalReview(message, account, now + 300000)).toBeNull();
  expect(portalReview(message, account, now - 31000)).toBeNull();
});

function setup(genesisHash = "355df584875be7a1f2d5c581afc3e6cb161e70fc9ea114922336139c16a9f454") {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
  const held = vi.spyOn(keys, "pqKeyFor").mockReturnValue(account);
  const ops = {
    wallet: () => ({ address: account.address, kind: "phrase", id: "account" }), profileId: "test",
    requireIdentity: vi.fn(), isUnlocked: () => true, hrp: () => "tice", pin: () => ({ chainId: "17668", genesisHash }),
  } as unknown as AccountOperations;
  const onExit = vi.fn();
  render(<PortalSignIn operations={ops} onExit={onExit} />);
  return { onExit, held, writeText };
}

function review() {
  fireEvent.change(screen.getByRole("textbox", { name: "Sign-in message" }), { target: { value: message } });
  fireEvent.click(button("Review message"));
  expect(screen.getByLabelText<HTMLTextAreaElement>("Exact sign-in message").value).toBe(message);
  expect(screen.getByText("bcbcbcbcbcbc")).toBeTruthy();
  expect(screen.getByText(date(300000))).toBeTruthy();
  expect(button("Sign message").disabled).toBe(true);
  fireEvent.click(screen.getByRole("checkbox"));
  expect(invoke).not.toHaveBeenCalled();
}

test("only explicit confirmation requests this exact message and only a user action copies the reply", async () => {
  const { writeText } = setup();
  fireEvent.click(button("Copy public key"));
  expect(writeText).toHaveBeenCalledWith(account.publicKey);
  const signature = "aa".repeat(3309);
  vi.mocked(invoke).mockResolvedValueOnce(signature);
  review();
  fireEvent.click(button("Sign message"));
  expect(invoke).toHaveBeenCalledExactlyOnceWith("sign_validator_portal", { key: account.handle, profileId: "test", message });
  const copy = await screen.findByRole("button", { name: "Copy signature" });
  expect(writeText).toHaveBeenCalledTimes(1);
  fireEvent.click(copy);
  await waitFor(() => expect(writeText).toHaveBeenLastCalledWith(signature));
});

test("native refusal clears the review without a signature", async () => {
  setup();
  review();
  vi.mocked(invoke).mockRejectedValueOnce("Declined");
  fireEvent.click(button("Sign message"));
  expect((await screen.findByRole("alert")).textContent).toContain("cancelled");
  expect(screen.queryByRole("button", { name: "Copy signature" })).toBeNull();
});

test("a different genesis cannot start a portal request", () => {
  setup("01".repeat(32));
  expect(screen.getByRole("alert").textContent).toContain("Testnet");
  expect(screen.queryByLabelText("Public key")).toBeNull();
  expect(invoke).not.toHaveBeenCalled();
});

test("expiry and key replacement invalidate the reviewed message", () => {
  vi.useFakeTimers();
  vi.setSystemTime(now);
  const { held } = setup();
  review();
  act(() => vi.advanceTimersByTime(300000));
  expect(screen.getByRole("alert").textContent).toContain("expired");
  expect(screen.queryByRole("button", { name: "Sign message" })).toBeNull();
  vi.setSystemTime(now);
  review();
  held.mockReturnValue({ ...account, handle: 7 });
  fireEvent.click(button("Sign message"));
  expect(invoke).not.toHaveBeenCalled();
});

test("locking during confirmation ignores a late signature", async () => {
  const { onExit } = setup();
  review();
  let finish!: (signature: string) => void;
  const result = new Promise<string>(resolve => { finish = resolve; });
  vi.mocked(invoke).mockReturnValueOnce(result);
  fireEvent.click(button("Sign message"));
  act(() => lockAll());
  expect(onExit).toHaveBeenCalledOnce();
  await act(async () => finish("aa".repeat(3309)));
  expect(screen.queryByRole("button", { name: "Copy signature" })).toBeNull();
});

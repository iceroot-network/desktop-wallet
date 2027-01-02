// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { lockAll } from "./keys";
import { PqError } from "./pqKeys";
import { SwapConnect } from "./SwapConnect";
import { SWAP_ORIGIN, SWAP_TESTNET, SwapSession, type SwapRequest } from "./swapProtocol";
import * as receipts from "./swapReceipt";
import * as trades from "./swapTrade";
import { addressFor } from "./test/addresses";
import type { AccountOperations } from "./walletOperations";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const account = addressFor("selected");
const maker = addressFor("other maker");
// The same ticker and prefix must never obscure which asset or scale applies.
const left = { id: "a".repeat(64), symbol: "ICE", decimals: 2 };
const right = { id: "a".repeat(63) + "b", symbol: "ICE", decimals: 6 };
const terms = {
  giveAsset: left.id, giveAmount: "1250", wantAsset: right.id, wantAmount: "3000001",
  expiryHeight: 130, makerNonce: "9007199254740993",
};
const offer = { offerId: "c".repeat(64), offerFile: "signed offer" };
const take = { ...offer, fee: "1250000000000000", takerNonce: "9007199254740995" };
const receipt = {
  taker: account, chainId: 17668, genesisHash: SWAP_TESTNET.genesisHash,
  offerId: offer.offerId, transactionId: "e".repeat(64), expiryHeight: terms.expiryHeight,
};
const signing: trades.Trade = {
  id: offer.offerId, maker: account, makerNonce: terms.makerNonce, expiryHeight: terms.expiryHeight,
  give: { asset: left.id, amount: terms.giveAmount }, want: { asset: right.id, amount: terms.wantAmount },
  send: left, receive: right, fee: "0",
};
const taking: trades.Trade = {
  ...signing, maker, send: right, receive: left, fee: take.fee,
  takerNonce: take.takerNonce, transactionId: receipt.transactionId,
};

const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });
function fact(label: string, value: string, note?: string) {
  const field = screen.getByText(label, { selector: "dt" }).nextElementSibling!;
  expect(field.firstChild?.textContent).toBe(value);
  if (note) expect(field.querySelector("small")?.textContent).toBe(note);
}

function setup() {
  const operations = {
    wallet: () => ({ address: account, kind: "phrase" }), requireIdentity: vi.fn(), isUnlocked: () => true,
    pin: () => ({ chainId: "17668", genesisHash: SWAP_TESTNET.genesisHash }), hrp: () => "tice",
  } as unknown as AccountOperations;
  const onExit = vi.fn();
  const onChanged = vi.fn();
  const open = vi.spyOn(SwapSession.prototype, "open");
  const deny = vi.spyOn(SwapSession.prototype, "deny").mockResolvedValue(undefined);
  const disconnect = vi.spyOn(SwapSession.prototype, "disconnect");
  const cancel = vi.spyOn(SwapSession.prototype, "cancel");
  const connected = vi.spyOn(SwapSession.prototype, "connected", "get").mockReturnValue(false);
  const approve = vi.spyOn(SwapSession.prototype, "approve").mockImplementation(async (_, perform) => {
    if (perform) await perform(() => {});
    else connected.mockReturnValue(true);
  });
  vi.spyOn(receipts, "loadReceipt").mockResolvedValue(null);
  vi.spyOn(receipts, "trackReceipt").mockResolvedValue({ message: "Waiting for finality.", resolved: false });
  const prepare = vi.spyOn(trades, "prepareSwap");
  const dispose = vi.fn(async () => {});
  const execute = vi.fn<NonNullable<trades.SwapDraft["execute"]>>(async (_, record) => {
    record(receipt);
    return { offerId: offer.offerId, transactionId: receipt.transactionId, status: "submitted" };
  });
  const { unmount } = render(<SwapConnect operations={operations} walletName="Selected"
    onExit={onExit} onChanged={onChanged} onActivity={vi.fn()} />);

  async function review(action: "Connect" | "Sign offer" | "Take offer", shownTrade?: trades.Trade) {
    const id = String(open.mock.calls.length + 1).repeat(64);
    const common = {
      version: 1, kind: "desktop", origin: SWAP_ORIGIN, ...SWAP_TESTNET, sessionId: "f".repeat(64),
      requestId: id, digest: "1a2bc34d" + id.slice(8), expiresAt: Date.now() + 180_000,
    } as const;
    const request: SwapRequest = action === "Connect" ? { ...common, method: "connectSwap", account: null, payload: {} }
      : action === "Sign offer" ? { ...common, method: "signSwapOffer", account, payload: terms }
      : { ...common, method: "takeSwapOffer", account, payload: take };
    const trade = action === "Connect" ? undefined : shownTrade ?? (action === "Sign offer" ? signing : taking);
    const draft = { review: { account, accountKey: null, trade }, dispose, execute: trade ? execute : undefined };
    if (action === "Sign offer") execute.mockResolvedValue(offer);
    open.mockResolvedValueOnce(request);
    prepare.mockResolvedValue(draft);

    const input = screen.getByLabelText<HTMLInputElement>("Desktop link");
    const link = SWAP_ORIGIN + "/wallet/desktop#v1." + id + "." + "5".repeat(64);
    expect(input.type).toBe("password");
    expect(input.value).toBe("");
    expect(button("Review request").disabled).toBe(true);
    fireEvent.paste(input, { clipboardData: { getData: () => link } });
    expect(input.value).toBe(link);
    expect(open).not.toHaveBeenCalledWith(link, account);
    await act(async () => { fireEvent.click(button("Review request")); });
    expect(screen.getByRole("heading", { name: "Review · " + action })).toBeTruthy();
    expect(open).toHaveBeenLastCalledWith(link, account);
    expect(prepare).toHaveBeenLastCalledWith(operations, request, expect.any(Function));
    expect(screen.queryByDisplayValue(link)).toBeNull();
    fact("Site", "https://swap.iceroot.com");
    fact("Match code", "1a2bc34d");
    fact("Network", "IceRoot Testnet · 17668");
    fact("Your account", account);
    fact("Request expires", new Date(request.expiresAt).toLocaleTimeString());
    const check = screen.getByRole<HTMLInputElement>("checkbox", { name: /I started this request and the code matches/ });
    expect(check.checked).toBe(false);
    expect(button(action).disabled).toBe(true);
    expect(execute).not.toHaveBeenCalled();
    return { request, draft, confirm: () => {
      const approvals = approve.mock.calls.length;
      fireEvent.click(check);
      expect(button(action).disabled).toBe(false);
      expect(approve).toHaveBeenCalledTimes(approvals);
      fireEvent.click(button(action));
    } };
  }

  return { review, open, prepare, dispose, execute, approve, deny, disconnect, cancel, onExit, onChanged, unmount };
}

test("an older active wallet needs a local update before opening a Desktop link", async () => {
  const unlock = vi.fn().mockRejectedValue(new PqError("LegacyWalletPasswordRequired", "Update needed"));
  const ops = {
    wallet: () => ({ address: account, kind: "phrase" }), requireIdentity: vi.fn(), isUnlocked: () => false, unlock,
    pin: () => ({ chainId: "17668", genesisHash: SWAP_TESTNET.genesisHash }), hrp: () => "tice",
  };
  const request = vi.spyOn(SwapSession.prototype, "open").mockRejectedValue(new Error("Unexpected request"));
  vi.spyOn(receipts, "loadReceipt").mockResolvedValue(null);
  vi.spyOn(SwapSession.prototype, "cancel").mockImplementation(() => {});
  vi.spyOn(SwapSession.prototype, "disconnect").mockImplementation(() => {});
  const view = render(<SwapConnect operations={ops as unknown as AccountOperations} walletName="Selected"
    onExit={vi.fn()} onChanged={vi.fn()} onActivity={vi.fn()} />);
  const link = screen.getByLabelText<HTMLInputElement>("Desktop link");
  fireEvent.change(link, { target: { value: "offline placeholder" } });
  fireEvent.click(screen.getByRole("button", { name: "Review request" }));
  expect((await screen.findByRole("alert")).textContent).toBe(
    "Open the selected wallet in Wallets and choose Update this wallet. Then return here and try again.",
  );
  expect(unlock).toHaveBeenCalledTimes(1);
  expect(request).not.toHaveBeenCalled();
  expect(link.value).toBe("");
  // The one-use Desktop link stays masked. No wallet password field should appear.
  expect(screen.getByLabelText("Desktop link")).toBe(link);
  expect(link.type).toBe("password");
  expect(link.autocomplete).toBe("off");
  const inputs = view.container.querySelectorAll("input");
  expect(inputs).toHaveLength(1);
  expect(inputs[0]).toBe(link);
  expect(screen.queryByLabelText(/previous password/i)).toBeNull();
});

test("an overlong paste clears the previous link and cannot reach the relay", () => {
  const { open } = setup();
  const field = screen.getByLabelText<HTMLInputElement>("Desktop link");
  fireEvent.change(field, { target: { value: "previous link" } });
  fireEvent.paste(field, { clipboardData: { getData: () => "x".repeat(257) } });
  expect(field.value).toBe("");
  expect(button("Review request").disabled).toBe(true);
  expect(screen.getByRole("alert").textContent).toContain("short Desktop link");
  expect(open).not.toHaveBeenCalled();
});

test.each(["Connect", "Sign offer", "Take offer"] as const)("%s can be declined without checking the code", async action => {
  const page = setup();
  const { request } = await page.review(action);
  fireEvent.click(button("Decline"));
  await screen.findByText("Request declined.");
  expect(page.deny).toHaveBeenCalledExactlyOnceWith(request);
  expect(page.approve).not.toHaveBeenCalled();
  expect(page.execute).not.toHaveBeenCalled();
  expect(page.dispose).toHaveBeenCalledTimes(1);
  expect(screen.getByLabelText<HTMLInputElement>("Desktop link").value).toBe("");
});

test("connecting only shares an address and leaves the next maker review unchecked", async () => {
  const page = setup();
  const connect = await page.review("Connect");
  expect(screen.getByText(/Connecting costs 0 tROOT/)).toBeTruthy();
  expect(page.approve).not.toHaveBeenCalled();
  connect.confirm();
  await screen.findByRole("heading", { name: "Connected to Swap" });
  expect(page.approve).toHaveBeenCalledExactlyOnceWith(connect.request, undefined);
  const sign = await page.review("Sign offer");
  fact("Maker", account);
  fact("You send", "12.5 ICE (asset aaaa…aaaa, named by its creator)", "1250 base units");
  fact("Send asset ID", left.id);
  fact("You receive", "3.000001 ICE (asset aaaa…aaab, named by its creator)", "3000001 base units");
  fact("Receive asset ID", right.id);
  fact("Network fee", "0 tROOT", "Signing is free. The taker pays the fee.");
  fact("Maker nonce", terms.makerNonce);
  fact("Expiry block", "130");
  fact("Last possible fill block", "129");
  fact("Offer ID", offer.offerId);
  expect(screen.getByText("Anyone with this offer can take it. No funds are reserved. Another transaction can invalidate all your offers at this nonce.")).toBeTruthy();
  expect(screen.getByText(/The host can read and use a reply.*Removing it cannot revoke the signature.*before block 130/)).toBeTruthy();
  expect(page.approve).toHaveBeenCalledTimes(1);
  sign.confirm();
  await screen.findByText(/Signed offer sent to Swap/);
  expect(page.approve).toHaveBeenLastCalledWith(sign.request, expect.any(Function));
  expect(page.execute).toHaveBeenCalledTimes(1);
  expect(page.dispose).toHaveBeenCalledTimes(4);
  expect(page.onChanged).not.toHaveBeenCalled();
  fireEvent.click(button("Disconnect"));
  expect(page.disconnect).toHaveBeenCalledTimes(1);
});

test("a taker sees reversed terms and a separate fee, then keeps the receipt if the response is lost", async () => {
  const page = setup();
  const { confirm } = await page.review("Take offer");
  fact("Maker", maker);
  fact("Send asset ID", right.id);
  fact("You send", "3.000001 ICE (asset aaaa…aaab, named by its creator)", "3000001 base units");
  fact("Receive asset ID", left.id);
  fact("You receive", "12.5 ICE (asset aaaa…aaaa, named by its creator)", "1250 base units");
  fact("Network fee", "0.00125 tROOT", "Paid separately by you");
  fact("Maker nonce", terms.makerNonce);
  fact("Your next nonce", take.takerNonce);
  fact("Expiry block", "130");
  fact("Last possible fill block", "129");
  fact("Transaction ID", receipt.transactionId);
  expect(screen.getByText(/Another taker can win even after you submit.*Wait for finality/)).toBeTruthy();
  page.approve.mockImplementationOnce(async (_, perform) => {
    await perform!(() => {});
    throw new Error("Interrupted");
  });
  confirm();
  expect((await screen.findByRole("alert")).textContent).toContain("do not submit again");
  await screen.findByText("Waiting for finality.");
  fact("Transaction ID", receipt.transactionId);
  fact("Offer ID", receipt.offerId);
  fact("Taker", account);
  expect(page.execute).toHaveBeenCalledTimes(1);
  expect(page.onChanged).toHaveBeenCalledTimes(1);
  expect(page.deny).not.toHaveBeenCalled();
});

test.each(["delivered", "lost"])("a refused take stops polling when the reply is %s", async delivery => {
  const page = setup();
  const { confirm } = await page.review("Take offer");
  page.execute.mockImplementationOnce(async (_, record, refused) => {
    record(receipt);
    refused?.("The maker no longer holds what the offer gives.");
    return { offerId: offer.offerId, transactionId: receipt.transactionId, status: "refused" };
  });
  if (delivery === "lost") page.approve.mockImplementationOnce(async (_, perform) => {
    await perform!(() => {});
    throw new Error("Interrupted");
  });
  confirm();
  await screen.findByText(/The node refused this take\. The maker no longer holds what the offer gives\. .*review another offer/);
  expect(screen.queryByText("Latest Testnet take")).toBeNull();
  expect(receipts.trackReceipt).not.toHaveBeenCalled();
  expect(page.execute).toHaveBeenCalledTimes(1);
  expect(page.deny).not.toHaveBeenCalled();
});

test("changing the fee at approval discards both drafts without signing or submitting", async () => {
  const page = setup();
  const { draft, confirm } = await page.review("Take offer");
  page.prepare.mockResolvedValueOnce({ ...draft, review: { ...draft.review, trade: { ...taking, fee: "1" } } });
  confirm();
  expect((await screen.findByRole("alert")).textContent).toContain("terms changed");
  expect(page.dispose).toHaveBeenCalledTimes(2);
  expect(page.cancel).toHaveBeenCalledTimes(1);
  expect(page.approve).not.toHaveBeenCalled();
  expect(page.execute).not.toHaveBeenCalled();
  expect(screen.queryByRole("checkbox")).toBeNull();
});

test("an unanswered review closes at its deadline even with the match box checked", async () => {
  const page = setup();
  vi.useFakeTimers();
  await page.review("Sign offer");
  fireEvent.click(screen.getByRole("checkbox"));
  expect(button("Sign offer").disabled).toBe(false);
  act(() => vi.advanceTimersByTime(180_000));
  expect(screen.getByRole("alert").textContent).toContain("request expired");
  expect(screen.queryByRole("checkbox")).toBeNull();
  expect(page.cancel).toHaveBeenCalledTimes(1);
  expect(page.approve).not.toHaveBeenCalled();
  expect(page.execute).not.toHaveBeenCalled();
});

test.each(["lock", "leave"])("%s during the final check invalidates even a matching draft", async interruption => {
  const page = setup();
  const { confirm, draft } = await page.review("Sign offer");
  let finish!: () => void;
  page.prepare.mockReturnValueOnce(new Promise(resolve => { finish = () => resolve(draft); }));
  confirm();
  expect(page.prepare).toHaveBeenCalledTimes(2);
  if (interruption === "lock") {
    act(() => lockAll());
    expect(page.onExit).toHaveBeenCalledTimes(1);
  } else page.unmount();
  await act(async () => { finish(); });
  expect(page.disconnect).toHaveBeenCalledTimes(1);
  expect(page.dispose).toHaveBeenCalledTimes(2);
  expect(page.approve).not.toHaveBeenCalled();
  expect(page.execute).not.toHaveBeenCalled();
  expect(screen.queryByRole("checkbox")).toBeNull();
});

test("a connected review names a made asset by its creator and asks for one more box when it reads like the coin", async () => {
  const coin = { id: "0".repeat(64), symbol: "tROOT", decimals: 18 };
  const fake = { id: "c".repeat(64), symbol: "TROOT", decimals: 18 };
  for (const [action, trade] of [
    ["Sign offer", { ...signing, give: { asset: fake.id, amount: "1000" }, want: { asset: coin.id, amount: "500" }, send: fake, receive: coin }],
    ["Take offer", { ...taking, give: { asset: fake.id, amount: "1000" }, want: { asset: coin.id, amount: "500" }, send: coin, receive: fake }],
  ] as const) {
    const page = setup();
    const { request } = await page.review(action, trade);
    const fakeLabel = action === "Sign offer" ? "You send" : "You receive";
    const coinLabel = action === "Sign offer" ? "You receive" : "You send";
    fact(fakeLabel, "0.000000000000001 TROOT (asset cccc…cccc, named by its creator)");
    fact(coinLabel, "0.0000000000000005 tROOT");
    expect(screen.getByText("Check the asset", { selector: "dt" }).nextElementSibling?.textContent).toContain("is a different asset");
    const matches = screen.getByRole<HTMLInputElement>("checkbox", { name: /I started this request and the code matches/ });
    const assets = screen.getByRole<HTMLInputElement>("checkbox", { name: /I checked the asset ids/ });
    expect(button(action).disabled).toBe(true);
    fireEvent.click(matches);
    expect(button(action).disabled).toBe(true);
    fireEvent.click(assets);
    expect(button(action).disabled).toBe(false);
    fireEvent.click(assets);
    expect(button(action).disabled).toBe(true);
    fireEvent.click(assets);
    expect(page.approve).not.toHaveBeenCalled();
    fireEvent.click(button(action));
    await act(async () => {});
    expect(page.approve).toHaveBeenCalledTimes(1);
    expect(request.method).toBe(action === "Sign offer" ? "signSwapOffer" : "takeSwapOffer");
    cleanup();
    vi.restoreAllMocks();
  }
});

test("an ordinary asset in a connected review raises no warning and needs no extra box", async () => {
  const page = setup();
  await page.review("Sign offer");
  expect(screen.queryByText("Check the asset")).toBeNull();
  expect(screen.queryByRole("checkbox", { name: /I checked the asset ids/ })).toBeNull();
});

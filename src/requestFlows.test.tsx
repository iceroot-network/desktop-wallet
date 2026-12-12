// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { BurnAsset, CreateAsset, ExitAsset, MyAssets } from "./AssetTools";
import { AccountKeysPage } from "./AccountKeysPage";
import { LocksPage } from "./LocksPage";
import { SwapPage } from "./SwapPage";
import { ShareDeclareFlow, ValidatorUpdateFlow } from "./ValidatorKeyFlows";
import { FUNDED_ADDRESS } from "./test/heartwoodReplay";
import { pin, testOperationScreen } from "./test/operationScreen";
import type { AccountOperations } from "./walletOperations";
import type { DataProps } from "./requestKit";

afterEach(cleanup);

const GOLD = { id: "a".repeat(64), symbol: "GOLD", decimals: 2, balance: 1205n };
const LOCK = "1b".repeat(32);
const ROOT_BALANCE = 5_000_000_000_000_000_000n;

type Fake = { reader: Record<string, unknown>; peers: { wallet: Record<string, unknown>; open: boolean }[] };

/** The operations of the page of a request: the basic ones of the test screen, and the reads and the wallet of an account. */
function account(details: Record<string, unknown>, fake: Partial<Fake> = {}) {
  const base = testOperationScreen(details);
  const reader = { account: async () => ({ balance: ROOT_BALANCE }), assetBalances: async () => [GOLD], ...fake.reader };
  const wallet = { id: "w1", name: "Devnet wallet", kind: "phrase", address: FUNDED_ADDRESS, createdAt: "" };
  const operations = {
    ...base.props.operations,
    platform: { command: async <T,>(name: string, args: Record<string, unknown>) => await base.command(name, args) as T, lockSettled: vi.fn() },
    read: async <T,>(query: (reader: never) => Promise<T>) => query(reader as never),
    wallet: () => wallet,
    addressCheck: (text: string) => text.startsWith("tice1") ? null : "That address is not valid.",
    peers: () => fake.peers ?? [{ wallet, open: true }],
    unlockPeer: vi.fn(), dropSigner: vi.fn(async () => undefined), makeSigner: vi.fn(), signingKey: vi.fn(async () => 2), pin: () => null, profileId: "profile", hrp: () => "tice",
  } as unknown as AccountOperations;
  const props: DataProps = { operations, walletName: "Devnet wallet", onExit: vi.fn(), onActivity: vi.fn(), onChanged: vi.fn(), height: 40n };
  return { props, command: base.command };
}

test.each([["burn", BurnAsset], ["asset-exit", ExitAsset]] as const)("%s respects Hide balances while editing and reviewing", async (kind, Tool) => {
  const memo = kind === "asset-exit" ? "elsewhere:addr" : "";
  const { props } = account({ kind, operation: { asset: GOLD.id, amount: "50" }, memo });
  const { rerender } = render(<Tool {...props} asset={GOLD} />);
  expect(screen.getByText("Available: 12.05 GOLD.")).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Amount in GOLD"), { target: { value: "0.5" } });
  if (memo) fireEvent.change(screen.getByLabelText("Destination (required)"), { target: { value: memo } });
  rerender(<Tool {...props} asset={GOLD} privateMode />);
  expect(screen.queryByText(/12\.05/)).toBeNull();
  expect(screen.getByDisplayValue("0.5")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  await screen.findByRole("button", { name: "Sign and send" });
  const review = within(screen.getByLabelText("What you sign"));
  expect(review.getByText("Fee").nextElementSibling?.textContent).toBe("0.000000000000001 ROOT");
  expect(review.queryByText("ROOT balance after")).toBeNull();
  expect(review.queryByText("4.999999999999999 ROOT")).toBeNull();
  rerender(<Tool {...props} asset={GOLD} privateMode={false} />);
  expect(screen.getByText("ROOT balance after").nextElementSibling?.textContent).toBe("4.999999999999999 ROOT");
});

test("burning an asset is reviewed with its fee and the ROOT balance after, then sent", async () => {
  const { props, command } = account({ kind: "burn", operation: { asset: GOLD.id, amount: "50" } });
  render(<BurnAsset {...props} asset={GOLD} />);
  fireEvent.change(screen.getByLabelText("Amount in GOLD"), { target: { value: "0.5" } });
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  await screen.findByRole("button", { name: "Sign and send" });
  const review = within(screen.getByLabelText("What you sign"));
  expect(review.getByText("Burned for good").nextElementSibling?.textContent).toContain("0.5 GOLD");
  expect(review.getByText("Fee").nextElementSibling?.textContent).toBe("0.000000000000001 ROOT");
  // 5 ROOT minus the fee of 1000 base units.
  expect(review.getByText("ROOT balance after").nextElementSibling?.textContent).toBe("4.999999999999999 ROOT");
  expect(command).toHaveBeenCalledWith("id_draft_burn_asset", { link: 3, key: 2, asset: GOLD.id, amount: "50", memo: null });
  fireEvent.click(screen.getByRole("button", { name: "Sign and send" }));
  // The receipt says a burn was a burn, not a transfer.
  expect(await screen.findByText("0.5 GOLD burned. Network fee: 0.000000000000001 ROOT.")).toBeTruthy();
});

test("a burn of more than the account holds is refused on the details, before any draft or signature", async () => {
  const { props, command } = account({ kind: "burn", operation: { asset: GOLD.id, amount: "1300" } });
  const { rerender } = render(<BurnAsset {...props} asset={GOLD} />);
  fireEvent.change(screen.getByLabelText("Amount in GOLD"), { target: { value: "13" } });
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  expect((await screen.findByRole("alert")).textContent).toBe("This account holds 12.05 GOLD, which is less than the 13 GOLD this needs. Nothing was signed.");
  rerender(<BurnAsset {...props} asset={GOLD} privateMode />);
  expect(screen.getByRole("alert").textContent).toBe("This account holds •••• GOLD, which is less than the 13 GOLD this needs. Nothing was signed.");
  expect(screen.queryByRole("button", { name: "Sign and send" })).toBeNull();
  expect(command).not.toHaveBeenCalledWith("id_draft_burn_asset", expect.anything());
  expect(command).not.toHaveBeenCalledWith("id_draft_sign", expect.anything());
});

test("an account that cannot pay the fee in ROOT is told so before the review, and the draft is released", async () => {
  const { props, command } = account({ kind: "burn", operation: { asset: GOLD.id, amount: "50" } }, { reader: { account: async () => ({ balance: 400n }) } });
  render(<BurnAsset {...props} asset={GOLD} />);
  fireEvent.change(screen.getByLabelText("Amount in GOLD"), { target: { value: "0.5" } });
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  expect((await screen.findByRole("alert")).textContent).toMatch(/does not cover the network fee of 0.000000000000001 ROOT. Nothing was signed.$/);
  expect(screen.queryByRole("button", { name: "Sign and send" })).toBeNull();
  expect(command).toHaveBeenCalledWith("id_draft_release", expect.anything());
  expect(command).not.toHaveBeenCalledWith("id_draft_sign", expect.anything());
});

test("a preview that burns another amount than the form says is refused before any signature", async () => {
  const { props, command } = account({ kind: "burn", operation: { asset: GOLD.id, amount: "51" } });
  render(<BurnAsset {...props} asset={GOLD} />);
  fireEvent.change(screen.getByLabelText("Amount in GOLD"), { target: { value: "0.5" } });
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  expect(await screen.findByRole("alert")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Sign and send" })).toBeNull();
  expect(command).not.toHaveBeenCalledWith("id_draft_sign", expect.anything());
});

test("an exit needs its destination before it can be reviewed, and writes it as the memo", async () => {
  const { props, command } = account({ kind: "asset-exit", operation: { asset: GOLD.id, amount: "100" }, memo: "elsewhere:addr" });
  render(<ExitAsset {...props} asset={GOLD} />);
  fireEvent.change(screen.getByLabelText("Amount in GOLD"), { target: { value: "1" } });
  expect((screen.getByRole("button", { name: "Review transaction" }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.change(screen.getByLabelText("Destination (required)"), { target: { value: "elsewhere:addr" } });
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  await screen.findByRole("button", { name: "Sign and send" });
  expect(command).toHaveBeenCalledWith("id_draft_asset_exit", { link: 3, key: 2, asset: GOLD.id, amount: "100", memo: "elsewhere:addr" });
  expect(within(screen.getByLabelText("What you sign")).getByText("Destination (the memo)")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Sign and send" }));
  expect(await screen.findByText("1 GOLD taken out of this network. Network fee: 0.000000000000001 ROOT.")).toBeTruthy();
});

test("making an asset asks for a name, a symbol and a supply, and names the document problem", async () => {
  const { props } = account({});
  render(<CreateAsset {...props} />);
  expect(screen.getByText(/Each listed recipient receives their amount at issuance/)).toBeTruthy();
  expect(screen.getByText(/plus any amount you assign to its own address/)).toBeTruthy();
  const review = screen.getByRole("button", { name: "Review transaction" }) as HTMLButtonElement;
  expect(review.disabled).toBe(true);
  fireEvent.change(screen.getByLabelText("Asset name"), { target: { value: "Gold" } });
  fireEvent.change(screen.getByLabelText("Symbol"), { target: { value: "GLD" } });
  fireEvent.change(screen.getByLabelText("Whole supply"), { target: { value: "1000" } });
  expect(review.disabled).toBe(false);
  fireEvent.change(screen.getByLabelText("Document address"), { target: { value: "http://example.org/a.json" } });
  expect(await screen.findByRole("alert")).toBeTruthy();
  expect(review.disabled).toBe(true);
});

const wireLock = (over: Record<string, unknown>) => ({
  lock_id: LOCK, kind: "time-lock", role: "recipient", sender: "tice1sender", recipient: FUNDED_ADDRESS, amount: "500",
  currency: { symbol: "GOLD", decimals: 2, metadata: { asset_id: GOLD.id } }, claimable_now: false, ...over,
});

function lockReader(locks: Record<string, unknown>[], detail: Record<string, unknown> = {}) {
  const relay = { epoch_unix: 1_700_000_000, seedbed: { assets: true, time_locks: true, htlc: true, swaps: true }, milestone: { blockTime: 8 } };
  return {
    networkName: "devnet", target: { relay: "relay", indexer: "indexer" }, configuration: async () => undefined,
    account: async () => ({ balance: ROOT_BALANCE }), assetBalances: async () => [GOLD],
    post: async (_base: string, route: string, body: Record<string, unknown>) => {
      if (route === "/network/configuration") return relay;
      if (route === "/account/locks") return { locks: locks.filter(lock => lock["role"] === body["role"]) };
      if (route === "/lock") return { lock: { lock_id: LOCK, kind: "htlc", state: "open", ...detail } };
      throw new Error(route);
    },
  };
}

function lockPage(locks: Record<string, unknown>[], detail: Record<string, unknown> = {}) {
  const made = account({});
  const reader = lockReader(locks, detail);
  vi.spyOn(made.props.operations, "read").mockImplementation((async (query: (reader: never) => Promise<unknown>) => query(reader as never)) as never);
  render(<LocksPage {...made.props} />);
  return made;
}

test("an empty wallet shows one lock inbox with both ways to start a payment", async () => {
  lockPage([]);
  expect(await screen.findByRole("heading", { name: "No open locks yet" })).toBeTruthy();
  expect(screen.queryByText("Locks you made")).toBeNull();
  expect(screen.getByRole("button", { name: "Lock until a time", description: /can’t take it back/ })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Lock with a hash", description: /secret/ }));
  expect(await screen.findByLabelText("Expiry block")).toBeTruthy();
});

test("private locks obscure amounts in the inbox and the accessible claim label", async () => {
  const { props } = account({}, { reader: lockReader([wireLock({})]) });
  const { rerender } = render(<LocksPage {...props} privateMode />);
  const checkbox = await screen.findByRole("checkbox");
  expect(checkbox.getAttribute("aria-label")).not.toContain("5 GOLD");
  expect(screen.queryByText(/5 GOLD|tice1sender/)).toBeNull();
  rerender(<LocksPage {...props} privateMode={false} />);
  expect(screen.getByLabelText(`Claim 5 GOLD from lock ${LOCK.slice(0, 8)}`)).toBe(checkbox);
});

test("the swap choices open separate offer forms without signing", async () => {
  const { props, command } = account({}, { reader: lockReader([]) });
  render(<SwapPage {...props} />);
  expect(screen.getAllByRole("listitem")).toHaveLength(3);
  fireEvent.click(screen.getByRole("button", { name: "Make an offer" }));
  expect(await screen.findByLabelText("Amount you want")).toBeTruthy();
  expect((screen.getByRole("button", { name: "Review the offer" }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Back" }));
  fireEvent.click(screen.getByRole("button", { name: "Take an offer" }));
  expect(await screen.findByLabelText("Offer file")).toBeTruthy();
  expect((screen.getByRole("button", { name: "Read the offer" }) as HTMLButtonElement).disabled).toBe(true);
  expect(command).not.toHaveBeenCalled();
});

test("a rejected swap offer hides the balance and keeps the proposed amount visible", async () => {
  const { props, command } = account({}, { reader: lockReader([]) });
  vi.spyOn(props.operations, "pin").mockReturnValue(pin);
  const { rerender } = render(<SwapPage {...props} privateMode />);
  fireEvent.click(screen.getByRole("button", { name: "Make an offer" }));
  await within(screen.getByLabelText("You want")).findByRole("option", { name: /GOLD/ });
  fireEvent.change(screen.getByLabelText("Amount you give in ROOT"), { target: { value: "10" } });
  fireEvent.change(screen.getByLabelText("You want"), { target: { value: GOLD.id } });
  fireEvent.change(screen.getByLabelText("Amount you want"), { target: { value: "3" } });
  fireEvent.change(screen.getByLabelText("Offer stays open until block"), { target: { value: "50" } });
  fireEvent.click(screen.getByRole("button", { name: "Review the offer" }));
  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toContain("holds •••• ROOT");
  expect(alert.textContent).toContain("10 ROOT");
  rerender(<SwapPage {...props} privateMode={false} />);
  expect(alert.textContent).toContain("holds 5 ROOT");
  expect(command).not.toHaveBeenCalled();
});

test("a time lock that is not open yet is refused before it is reviewed, and one that is open is reviewed", async () => {
  lockPage([wireLock({})]);
  fireEvent.click(await screen.findByLabelText(`Claim 5 GOLD from lock ${LOCK.slice(0, 8)}`));
  fireEvent.click(screen.getByRole("button", { name: "Claim the chosen locks" }));
  expect(await screen.findByText(/not open yet/)).toBeTruthy();
  expect(screen.getAllByRole("alert").some(alert => /not open yet/.test(alert.textContent ?? ""))).toBe(true);
  expect((screen.getByRole("button", { name: "Review transaction" }) as HTMLButtonElement).disabled).toBe(true);
  cleanup();
  lockPage([wireLock({ claimable_now: true })]);
  fireEvent.click(await screen.findByLabelText(`Claim 5 GOLD from lock ${LOCK.slice(0, 8)}`));
  fireEvent.click(screen.getByRole("button", { name: "Claim the chosen locks" }));
  expect((await screen.findByRole("button", { name: "Review transaction" }) as HTMLButtonElement).disabled).toBe(false);
});

test("locks beyond the first 300 are reached with Show more, and the screen says how many are shown of how many", async () => {
  const hex = (index: number) => index.toString(16).padStart(4, "0").repeat(16);
  const rows = Array.from({ length: 305 }, (_, index) => wireLock({ lock_id: hex(index), kind: "time-lock", role: "recipient", claimable_now: true }));
  const asked: number[] = [];
  const made = account({});
  const reader = lockReader([]);
  const base = reader.post;
  reader.post = async (target: string, route: string, body: Record<string, unknown>) => {
    if (route !== "/account/locks") return base(target, route, body);
    if (body["role"] !== "recipient") return { locks: [], total_count: 0 };
    const offset = body["offset"] as number, limit = body["limit"] as number;
    asked.push(offset);
    const page = rows.slice(offset, offset + limit);
    return { locks: page, total_count: rows.length, ...(offset + limit < rows.length ? { next_offset: offset + limit } : {}) };
  };
  vi.spyOn(made.props.operations, "read").mockImplementation((async (query: (reader: never) => Promise<unknown>) => query(reader as never)) as never);
  render(<LocksPage {...made.props} />);
  expect(await screen.findByText("Showing 300 of 305.")).toBeTruthy();
  expect(asked).toEqual([0, 100, 200]);
  expect(screen.queryByLabelText(`Claim 5 GOLD from lock ${hex(304).slice(0, 8)}`)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Show more locks" }));
  expect(await screen.findByLabelText(`Claim 5 GOLD from lock ${hex(304).slice(0, 8)}`)).toBeTruthy();
  expect(asked).toEqual([0, 100, 200, 300]);
  // All of them are on screen: no note, no button.
  expect(screen.queryByText(/Showing \d+ of/)).toBeNull();
  expect(screen.queryByRole("button", { name: "Show more locks" })).toBeNull();
});

test("a hash lock is taken back only once its expiry is final", async () => {
  lockPage([wireLock({ kind: "htlc", role: "sender" })], { expiry_height: 90, expiry_final: false });
  fireEvent.click(await screen.findByRole("button", { name: `Take back hash lock ${LOCK.slice(0, 8)}` }));
  expect(await screen.findByText(/The expiry is not final yet/)).toBeTruthy();
  expect((screen.getByRole("button", { name: "Review transaction" }) as HTMLButtonElement).disabled).toBe(true);
  cleanup();
  lockPage([wireLock({ kind: "htlc", role: "sender" })], { expiry_height: 90, expiry_final: true });
  fireEvent.click(await screen.findByRole("button", { name: `Take back hash lock ${LOCK.slice(0, 8)}` }));
  await waitFor(() => expect((screen.getByRole("button", { name: "Review transaction" }) as HTMLButtonElement).disabled).toBe(false));
});

test("the key pages offer a second key, a new key and a multisig, and ask to unlock the other wallets first", async () => {
  const reader = { networkName: "devnet", target: { relay: "relay", indexer: "indexer" }, configuration: async () => undefined,
    post: async () => ({ address: FUNDED_ADDRESS, nonce: "1", mempool_nonce: "1", block_identifier: { index: 5, hash: "c".repeat(64) }, authentication: { state: "none" } }) };
  const other = { id: "w2", name: "Second wallet", kind: "phrase", address: "tice1second", createdAt: "", publicKey: "cd".repeat(8) };
  const self = { id: "w1", name: "Devnet wallet", kind: "phrase", address: FUNDED_ADDRESS, createdAt: "", publicKey: "ab".repeat(8) };
  const { props } = account({}, { peers: [{ wallet: self, open: true }, { wallet: other, open: false }] });
  vi.spyOn(props.operations, "read").mockImplementation((async (query: (reader: never) => Promise<unknown>) => query(reader as never)) as never);
  render(<AccountKeysPage {...props} />);
  expect(await screen.findByText("One key: the key of this wallet. This account has not sent a transaction yet.")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Unlock Second wallet" }));
  await waitFor(() => expect(props.operations.unlockPeer).toHaveBeenCalledWith(other));
  fireEvent.click(screen.getByRole("button", { name: "Make this account multisig" }));
  const review = await screen.findByRole("button", { name: "Review transaction" }) as HTMLButtonElement;
  // One member is not a multisig, and nothing is reviewed without the confirmation.
  expect(review.disabled).toBe(true);
});

test("a validator key change and the reward share are desktop pages with their own refusals", async () => {
  const { props, command } = account({ kind: "share-declare", operation: { shareBasisPoints: 2550, intervalDays: 7, payout: FUNDED_ADDRESS } });
  render(<ShareDeclareFlow {...props} />);
  fireEvent.change(screen.getByLabelText("Share for voters (percent)"), { target: { value: "101" } });
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  expect(await screen.findByRole("alert")).toBeTruthy();
  expect(command).not.toHaveBeenCalledWith("id_draft_share_declare", expect.anything());
  fireEvent.change(screen.getByLabelText("Share for voters (percent)"), { target: { value: "25.5" } });
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  await screen.findByRole("button", { name: "Sign and send" });
  expect(command).toHaveBeenCalledWith("id_draft_share_declare", { link: 3, key: 2, shareBasisPoints: 2550, intervalDays: 7, payout: FUNDED_ADDRESS, memo: null });
  expect(within(screen.getByLabelText("What you sign")).getByText("Share for voters").nextElementSibling?.textContent).toContain("25.5 percent");
  cleanup();
  const none = account({});
  render(<ValidatorUpdateFlow {...none.props} />);
  expect(screen.getByText("No other wallet is unlocked. Unlock it under Account keys first.")).toBeTruthy();
  expect((screen.getByRole("button", { name: "Review transaction" }) as HTMLButtonElement).disabled).toBe(true);
});

test("the list of assets a wallet made says it is a history, and that an authority handed to it is opened by id", () => {
  const { props } = account({});
  render(<MyAssets {...props} onOpen={() => undefined} />);
  expect(screen.getByRole("heading", { name: "Made by this wallet" })).toBeTruthy();
  expect(screen.getByText(/history of what this wallet made, including assets whose authority it has since handed on/)).toBeTruthy();
  expect(screen.getByText(/An asset whose authority was handed or offered to this wallet is not listed: open it by its id above/)).toBeTruthy();
});

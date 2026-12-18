// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { BurnAsset, CreateAsset, ExitAsset, ManageAsset, MyAssets } from "./AssetTools";
import { ChainError } from "./shared/wallet-ops/heartwood";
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

test("creating an asset displays the 256-recipient capacity through 65 and 256 rows and stops at 256", () => {
  const { props } = account({});
  render(<CreateAsset {...props} />);
  expect(screen.getByText("Up to 256 initial recipients (0 of 256).")).toBeTruthy();
  const add = screen.getByRole("button", { name: "Add recipient" });
  act(() => { for (let i = 0; i < 65; i += 1) add.click(); });
  expect(screen.getByText("Up to 256 initial recipients (65 of 256).")).toBeTruthy();
  expect(screen.getByLabelText("Recipient 65 address")).toBeTruthy();
  act(() => { for (let i = 65; i < 257; i += 1) add.click(); });
  expect(screen.getByText("Up to 256 initial recipients (256 of 256).")).toBeTruthy();
  expect(screen.getByLabelText("Recipient 256 address")).toBeTruthy();
  expect(screen.queryByLabelText("Recipient 257 address")).toBeNull();
  expect(screen.getByText("Maximum of 256 initial recipients reached.")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Add recipient" })).toBeNull();
}, 20_000);

const wireLock = (over: Record<string, unknown>) => ({
  lock_id: LOCK, kind: "time-lock", role: "recipient", sender: "tice1sender", recipient: FUNDED_ADDRESS, amount: "500",
  currency: { symbol: "GOLD", decimals: 2, metadata: { asset_id: GOLD.id } }, claimable_now: false, ...over,
});

function lockReader(locks: Record<string, unknown>[], detail: Record<string, unknown> = {}, statusHeight = 40) {
  const relay = { epoch_unix: 1_700_000_000, seedbed: { assets: true, time_locks: true, htlc: true, swaps: true }, milestone: { blockTime: 8 } };
  return {
    networkName: "devnet", target: { relay: "relay", indexer: "indexer" }, configuration: async () => undefined,
    status: async () => ({ height: statusHeight, hash: "b".repeat(64), timestampMs: 1_700_000_000_000, synced: true, chainId: 27668, genesisHash: "a".repeat(64), finalizedHeight: statusHeight }),
    account: async () => ({ balance: ROOT_BALANCE }), assetBalances: async () => [GOLD],
    post: async (_base: string, route: string, body: Record<string, unknown>) => {
      if (route === "/network/configuration") return relay;
      if (route === "/account/locks") return { locks: locks.filter(lock => lock["role"] === body["role"]) };
      if (route === "/lock") return { lock: { lock_id: LOCK, kind: "htlc", state: "open", ...detail } };
      if (route === "/account/details") return { address: FUNDED_ADDRESS, nonce: "1", mempool_nonce: "1", block_identifier: { index: statusHeight, hash: "b".repeat(64) }, authentication: { state: "none" } };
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

test("time-lock scheduling rejects skipped local hours, offers both UTC offsets for repeated hours, and supports explicit UTC mode", async () => {
  const procEnv = (globalThis as unknown as { process: { env: Record<string, string | undefined> } }).process.env;
  const previousTz = procEnv["TZ"];
  procEnv["TZ"] = "America/New_York";
  try {
    const recipient = "tice1recipient0000";
    const epochUnix = 1_700_000_000;
    const blockTime = 8;
    const slotFor = (iso: string) => Math.ceil((Date.parse(iso) / 1000 - epochUnix) / blockTime);
    const reader = lockReader([]);
    const made = account({ kind: "time-lock-transfer", operation: { asset: "0".repeat(64), entries: [] } }, { reader });
    vi.spyOn(made.props.operations, "read").mockImplementation((async (query: (r: never) => Promise<unknown>) => query(reader as never)) as never);
    render(<LocksPage {...made.props} />);
    fireEvent.click(await screen.findByRole("button", { name: "Lock until a time" }));
    const review = await screen.findByRole("button", { name: "Review transaction" }) as HTMLButtonElement;
    fireEvent.change(screen.getByLabelText("Recipient address"), { target: { value: recipient } });
    fireEvent.change(screen.getByLabelText("Amount in ROOT"), { target: { value: "1" } });

    // Skipped hour (2027-03-14 02:30 in America/New_York) is rejected inline and blocks review.
    fireEvent.change(screen.getByLabelText("Opens at"), { target: { value: "2027-03-14T02:30" } });
    expect((await screen.findByRole("alert")).textContent).toMatch(/does not exist/i);
    expect(review.disabled).toBe(true);

    // Repeated hour (2027-11-07 01:30 in America/New_York) requires explicit offset selection and resolves both instants.
    fireEvent.change(screen.getByLabelText("Opens at"), { target: { value: "2027-11-07T01:30" } });
    expect((await screen.findByRole("alert")).textContent).toMatch(/happens twice/i);
    expect(review.disabled).toBe(true);
    const offsetSelect = screen.getByLabelText("UTC offset for repeated time") as HTMLSelectElement;
    expect(Array.from(offsetSelect.options).map(option => option.textContent)).toEqual([
      "Choose which occurrence",
      "UTC-04:00 (2027-11-07 05:30 UTC)",
      "UTC-05:00 (2027-11-07 06:30 UTC)",
    ]);

    const origCmd = made.command.getMockImplementation();
    made.command.mockImplementation((async (name: string, args: Record<string, unknown>) => {
      if (name === "id_draft_time_lock_transfer") {
        const entries = JSON.parse(String(args["entries"]));
        return {
          draft: 9,
          preview: JSON.stringify({
            id: "cc".repeat(32), kind: "time-lock-transfer", sender: FUNDED_ADDRESS, fee: "1000", feeFloor: "1000", nonce: "1",
            memo: "", chainId: pin.chainId, genesisHash: pin.genesisHash, network: "devnet",
            operation: { asset: "0".repeat(64), entries },
          }),
          escrowIds: ["dd".repeat(32)],
        };
      }
      return origCmd ? origCmd(name, args) : undefined;
    }) as never);

    fireEvent.change(offsetSelect, { target: { value: "-240" } });
    expect(review.disabled).toBe(false);
    expect(screen.getByText(/Opens 2027-11-07 05:30 UTC/)).toBeTruthy();
    fireEvent.click(review);
    await screen.findByRole("button", { name: "Sign and send" });
    const earlierDraft = made.command.mock.calls.filter(call => call[0] === "id_draft_time_lock_transfer").at(-1);
    expect(JSON.parse(String((earlierDraft![1] as Record<string, unknown>)["entries"]))[0].unlockSlot).toBe(slotFor("2027-11-07T05:30:00Z"));
    fireEvent.click(screen.getByRole("button", { name: "Edit details" }));
    await screen.findByLabelText("UTC offset for repeated time");

    fireEvent.change(screen.getByLabelText("UTC offset for repeated time"), { target: { value: "-300" } });
    expect((screen.getByRole("button", { name: "Review transaction" }) as HTMLButtonElement).disabled).toBe(false);
    expect(screen.getByText(/Opens 2027-11-07 06:30 UTC/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
    await screen.findByRole("button", { name: "Sign and send" });
    const laterDraft = made.command.mock.calls.filter(call => call[0] === "id_draft_time_lock_transfer").at(-1);
    expect(JSON.parse(String((laterDraft![1] as Record<string, unknown>)["entries"]))[0].unlockSlot).toBe(slotFor("2027-11-07T06:30:00Z"));
    fireEvent.click(screen.getByRole("button", { name: "Edit details" }));
    await screen.findByLabelText("Opens at");

    // Switching to explicit UTC mode converts to 06:30 UTC and drafts the exact slot for 05:30 UTC when edited.
    fireEvent.click(screen.getByRole("button", { name: "UTC" }));
    const utcInput = screen.getByLabelText("Opens at (UTC)") as HTMLInputElement;
    expect(utcInput.value).toBe("2027-11-07T06:30");
    fireEvent.change(utcInput, { target: { value: "2027-11-07T05:30" } });
    expect(screen.getByText(/Opens 2027-11-07 05:30 UTC/)).toBeTruthy();
    const expectedSlot = slotFor("2027-11-07T05:30:00Z");
    fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
    await screen.findByRole("button", { name: "Sign and send" });
    const draftCall = made.command.mock.calls.filter(call => call[0] === "id_draft_time_lock_transfer").at(-1);
    expect(draftCall).toBeTruthy();
    const draftedEntries = JSON.parse(String((draftCall![1] as Record<string, unknown>)["entries"]));
    expect(draftedEntries[0].unlockSlot).toBe(expectedSlot);
  } finally {
    if (previousTz === undefined) delete procEnv["TZ"];
    else procEnv["TZ"] = previousTz;
  }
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
  fireEvent.change(screen.getByLabelText("Expiry block"), { target: { value: "50" } });
  fireEvent.click(screen.getByRole("button", { name: "Review the offer" }));
  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toContain("holds •••• ROOT");
  expect(alert.textContent).toContain("10 ROOT");
  rerender(<SwapPage {...props} privateMode={false} />);
  expect(alert.textContent).toContain("holds 5 ROOT");
  expect(command).not.toHaveBeenCalled();
});

test("making a swap offer fails closed without a live height, refreshes before review and signing, and invalidates aged drafts", async () => {
  // 1. Missing live height refuses before drafting.
  const offlineReader = { ...lockReader([]), status: async () => { throw new Error("offline"); } };
  const offline = account({}, { reader: offlineReader });
  vi.spyOn(offline.props.operations, "pin").mockReturnValue(pin);
  render(<SwapPage {...offline.props} height={undefined} />);
  fireEvent.click(screen.getByRole("button", { name: "Make an offer" }));
  await within(screen.getByLabelText("You want")).findByRole("option", { name: /GOLD/ });
  fireEvent.change(screen.getByLabelText("Amount you give in ROOT"), { target: { value: "1" } });
  fireEvent.change(screen.getByLabelText("You want"), { target: { value: GOLD.id } });
  fireEvent.change(screen.getByLabelText("Amount you want"), { target: { value: "2" } });
  fireEvent.change(screen.getByLabelText("Expiry block"), { target: { value: "42" } });
  fireEvent.click(screen.getByRole("button", { name: "Review the offer" }));
  expect((await screen.findByRole("alert")).textContent).toMatch(/current block height is unavailable/i);
  expect(offline.command).not.toHaveBeenCalled();
  cleanup();

  // 2. Tip+1 is refused on live refresh even when props.height was stale, and tip+2 reaches review with exclusive boundary wording;
  // advancing the height during review invalidates and releases the draft before signing.
  let liveHeight = 40;
  const offerId = "ef".repeat(32);
  const reader = {
    ...lockReader([]),
    status: async () => ({ height: liveHeight, hash: "b".repeat(64), timestampMs: 1_700_000_000_000, synced: true, chainId: 27668, genesisHash: "a".repeat(64), finalizedHeight: liveHeight }),
    post: async (_base: string, route: string, body: Record<string, unknown>) => {
      if (route === "/network/configuration") return { epoch_unix: 1_700_000_000, seedbed: { assets: true, time_locks: true, htlc: true, swaps: true }, milestone: { blockTime: 8 } };
      if (route === "/account/details") return { address: FUNDED_ADDRESS, nonce: "1", mempool_nonce: "1", block_identifier: { index: liveHeight, hash: "b".repeat(64) }, authentication: { state: "none" } };
      if (route === "/account/locks") return { locks: [] };
      throw new Error(`${route}:${JSON.stringify(body)}`);
    },
  };
  const made = account({}, { reader });
  vi.spyOn(made.props.operations, "pin").mockReturnValue(pin);
  const origCmd = made.command.getMockImplementation();
  made.command.mockImplementation((async (name: string, args: Record<string, unknown>) => {
    if (name === "id_draft_offer") {
      const terms = JSON.parse(String(args["terms"]));
      return {
        draft: 7,
        preview: JSON.stringify({
          kind: "offer", id: offerId, maker: FUNDED_ADDRESS, give: terms.give, want: terms.want,
          expiryHeight: terms.expiryHeight, makerNonce: terms.makerNonce,
          chainId: pin.chainId, genesisHash: pin.genesisHash, network: "devnet",
        }),
      };
    }
    return origCmd ? origCmd(name, args) : undefined;
  }) as never);
  const { rerender } = render(<SwapPage {...made.props} height={38n} />);
  fireEvent.click(screen.getByRole("button", { name: "Make an offer" }));
  await within(screen.getByLabelText("You want")).findByRole("option", { name: /GOLD/ });
  fireEvent.change(screen.getByLabelText("Amount you give in ROOT"), { target: { value: "1" } });
  fireEvent.change(screen.getByLabelText("You want"), { target: { value: GOLD.id } });
  fireEvent.change(screen.getByLabelText("Amount you want"), { target: { value: "2" } });
  // Stale prop height is 38, live height is 40 -> expiry 41 (tip + 1) must be refused on review.
  fireEvent.change(screen.getByLabelText("Expiry block"), { target: { value: "41" } });
  fireEvent.click(screen.getByRole("button", { name: "Review the offer" }));
  expect((await screen.findByRole("alert")).textContent).toMatch(/block 42 or later/);
  expect(made.command).not.toHaveBeenCalledWith("id_draft_offer", expect.anything());

  // Expiry 42 (tip + 2) succeeds into review and shows exclusive boundary + last fill block 41.
  fireEvent.change(screen.getByLabelText("Expiry block"), { target: { value: "42" } });
  fireEvent.click(screen.getByRole("button", { name: "Review the offer" }));
  await screen.findByRole("button", { name: "Sign the offer" });
  const reviewFacts = within(screen.getByLabelText("What you sign"));
  expect(reviewFacts.getByText("Expiry block").nextElementSibling?.textContent).toContain("42");
  expect(reviewFacts.getByText("Expiry block").nextElementSibling?.textContent).toMatch(/first block that excludes the offer/i);
  expect(reviewFacts.getByText("Last possible fill block").nextElementSibling?.textContent).toBe("41");

  // Live relay advances to 41 right before clicking Sign (even before props.height updates): sign must recheck and refuse without signing.
  liveHeight = 41;
  fireEvent.click(screen.getByRole("button", { name: "Sign the offer" }));
  expect((await screen.findByRole("alert")).textContent).toMatch(/block 43 or later/);
  expect(made.command).not.toHaveBeenCalledWith("id_offer_sign", expect.anything());
  expect(made.command).toHaveBeenCalledWith("id_draft_release", { draft: 7 });

  // Prepare for expiry 43 at liveHeight 41, then advance props.height to 42 -> aged review auto-invalidates without clicking Sign.
  fireEvent.change(screen.getByLabelText("Expiry block"), { target: { value: "43" } });
  fireEvent.click(screen.getByRole("button", { name: "Review the offer" }));
  await screen.findByRole("button", { name: "Sign the offer" });
  rerender(<SwapPage {...made.props} height={42n} />);
  expect((await screen.findByRole("alert")).textContent).toMatch(/block 44 or later/);
  expect(screen.queryByRole("button", { name: "Sign the offer" })).toBeNull();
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

test("the list of assets a wallet made is labeled Issuance history, falls back clearly when authority discovery is unsupported, and supports known-ID opening", async () => {
  const otherId = "f".repeat(64);
  const reader = {
    networkName: "devnet", target: { relay: "relay", indexer: "indexer" }, configuration: async () => undefined,
    post: async (_base: string, route: string, body: Record<string, unknown>) => {
      if (route === "/asset/list" && "creator" in body) return { assets: [], total_count: 0 };
      if (route === "/asset/list" && ("holder" in body || "pending" in body)) {
        throw new ChainError("refused", "unknown_field", { status: 400, nodeCode: "unknown_field" });
      }
      throw new Error(route);
    },
  };
  const onOpen = vi.fn();
  const { props } = account({}, { reader });
  render(<MyAssets {...props} onOpen={onOpen} />);
  expect(screen.getByRole("heading", { name: "Issuance history & authority" })).toBeTruthy();
  expect(screen.getByRole("heading", { name: "Issuance history" })).toBeTruthy();
  expect(screen.getByText(/issuance history of assets created by this wallet, including assets whose authority it has since handed on/i)).toBeTruthy();
  expect(await screen.findByText(/does not yet list authorities held by or offered to an account/i)).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Asset id"), { target: { value: otherId } });
  fireEvent.click(screen.getByRole("button", { name: "Open" }));
  expect(onOpen).toHaveBeenCalledWith(otherId);
});

test("when a node supports /asset/list holder and pending filters, MyAssets pages non-issuer offers and tracks held authority transitions", async () => {
  const alphaId = "8679a91578e23f57583edff436f6cf87057e42d91679b7d5ced41e4ed54142ba";
  const bravoId = "a969de43e9b39e51a50880ae515211bc56e605f4e578e640d9b6bcf9fd1ad812";
  const wireAsset = (id: string, symbol: string, name: string, holder: string, pending: string | null, creator: string) => ({
    currency: { symbol, decimals: 6, metadata: { asset_id: id } },
    name,
    supply: "1000000",
    authorities: { asset: { holder, pending } },
    metadata: null,
    created: { creator },
  });
  let phase: "before" | "accepted" | "transferred" = "before";
  const reader = {
    networkName: "devnet", target: { relay: "relay", indexer: "indexer" }, configuration: async () => undefined,
    post: async (_base: string, route: string, body: Record<string, unknown>) => {
      if (route !== "/asset/list") throw new Error(route);
      if ("creator" in body) return { assets: [], total_count: 0 };
      if (body["holder"] === FUNDED_ADDRESS) {
        if (phase === "accepted") {
          return { assets: [wireAsset(alphaId, "AAA", "Alpha", FUNDED_ADDRESS, null, "tice1creator1")], total_count: 1 };
        }
        return { assets: [], total_count: 0 };
      }
      if (body["pending"] === FUNDED_ADDRESS) {
        if (phase === "before") {
          const offset = Number(body["offset"] ?? 0);
          if (offset === 0) {
            return { assets: [wireAsset(alphaId, "AAA", "Alpha", "tice1creator1", FUNDED_ADDRESS, "tice1creator1")], total_count: 2, next_offset: 1 };
          }
          return { assets: [wireAsset(bravoId, "BBB", "Bravo", "tice1creator2", FUNDED_ADDRESS, "tice1creator2")], total_count: 2 };
        }
        if (phase === "accepted") {
          return { assets: [wireAsset(bravoId, "BBB", "Bravo", "tice1creator2", FUNDED_ADDRESS, "tice1creator2")], total_count: 1 };
        }
        return { assets: [], total_count: 0 };
      }
      throw new Error(`unexpected filter: ${JSON.stringify(body)}`);
    },
  };
  const onOpen = vi.fn();
  const { props } = account({}, { reader });
  render(<MyAssets {...props} onOpen={onOpen} />);
  expect(await screen.findByText("AAA · Alpha")).toBeTruthy();
  expect(await screen.findByText("BBB · Bravo")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Manage AAA" }));
  expect(onOpen).toHaveBeenCalledWith(alphaId);
  fireEvent.click(screen.getByRole("button", { name: "Manage BBB" }));
  expect(onOpen).toHaveBeenCalledWith(bravoId);

  phase = "accepted";
  cleanup();
  render(<MyAssets {...props} onOpen={onOpen} />);
  expect(await screen.findByText("AAA · Alpha")).toBeTruthy();
  expect(await screen.findByText("BBB · Bravo")).toBeTruthy();

  phase = "transferred";
  cleanup();
  render(<MyAssets {...props} onOpen={onOpen} />);
  expect(await screen.findByText("No pending authority offers for this wallet.")).toBeTruthy();
  expect(await screen.findByText("This wallet holds no discovered asset authorities.")).toBeTruthy();
});

test("creating an asset offers direct Manage asset authority navigation on the sent receipt", async () => {
  const newAssetId = "a1".repeat(32);
  const { props, command } = account({
    kind: "asset-create",
    operation: { name: "Bronze", symbol: "BRZ", decimals: 2, supply: "10000", metadata: null, distribution: [], creatorRemainder: "10000" },
  });
  const orig = command.getMockImplementation();
  command.mockImplementation((async (name: string, args: Record<string, unknown>) => {
    const res = orig ? await orig(name, args) : undefined;
    if (name === "id_draft_asset_create" && res && typeof res === "object") return { ...res, createdAsset: newAssetId };
    return res;
  }) as never);
  const onManageAsset = vi.fn();
  render(<CreateAsset {...props} onManageAsset={onManageAsset} />);
  fireEvent.change(screen.getByLabelText("Asset name"), { target: { value: "Bronze" } });
  fireEvent.change(screen.getByLabelText("Symbol"), { target: { value: "BRZ" } });
  fireEvent.change(screen.getByLabelText("Decimals"), { target: { value: "2" } });
  fireEvent.change(screen.getByLabelText("Whole supply"), { target: { value: "100" } });
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  fireEvent.click(await screen.findByRole("button", { name: "Sign and send" }));
  fireEvent.click(await screen.findByRole("button", { name: "Manage asset authority" }));
  expect(onManageAsset).toHaveBeenCalledWith(newAssetId);
});

test("changing the document of an asset to the one it has is stopped on the Details step, before any review", async () => {
  const id = "c3".repeat(32);
  const current = { uri: "https://example.org/gold.json", content_hash: "ab".repeat(32) };
  const reader = {
    networkName: "devnet", target: { relay: "relay", indexer: "indexer" }, configuration: async () => undefined,
    post: async (_base: string, route: string) => {
      if (route !== "/asset") throw new Error(route);
      return { asset: { currency: { symbol: "GOLD", decimals: 2, metadata: { asset_id: id } }, name: "Gold", supply: "1000",
        authorities: { asset: { holder: FUNDED_ADDRESS, pending: null } }, metadata: current, created: { creator: FUNDED_ADDRESS } } };
    },
  };
  const { props, command } = account({ kind: "asset-metadata-update", operation: { asset: id, metadata: { uri: "https://example.org/gold-2.json", contentHash: "ab".repeat(32) } } }, { reader });
  render(<ManageAsset {...props} id={id} />);
  fireEvent.click(await screen.findByRole("button", { name: "Change the document" }));
  const review = screen.getByRole<HTMLButtonElement>("button", { name: "Review transaction" });
  const sentence = "The document of this asset is already the one entered.";
  // Opened with the document it has: nothing to change yet, said as a hint, not as an error.
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.queryByText(sentence)).toBeNull();
  expect(screen.getByText("Enter a new address or hash.")).toBeTruthy();
  expect(review.disabled).toBe(true);
  // The same address with the hash in capitals is the same document: an edit that leaves both parts as they were is the error sentence.
  fireEvent.change(screen.getByLabelText("Document content hash"), { target: { value: "AB".repeat(32) } });
  expect(screen.queryByText("Enter a new address or hash.")).toBeNull();
  expect(screen.getByRole("alert").textContent).toBe(sentence);
  expect(review.disabled).toBe(true);
  // Spaces around the address do not make it another one.
  fireEvent.change(screen.getByLabelText("Document address"), { target: { value: "  https://example.org/gold.json " } });
  expect(review.disabled).toBe(true);
  // Either part differing is a change.
  fireEvent.change(screen.getByLabelText("Document content hash"), { target: { value: "cd".repeat(32) } });
  expect(screen.queryByRole("alert")).toBeNull();
  expect(review.disabled).toBe(false);
  fireEvent.change(screen.getByLabelText("Document content hash"), { target: { value: "ab".repeat(32) } });
  fireEvent.change(screen.getByLabelText("Document address"), { target: { value: "https://example.org/gold-2.json" } });
  expect(screen.queryByRole("alert")).toBeNull();
  expect(review.disabled).toBe(false);
  fireEvent.click(review);
  await screen.findByRole("button", { name: "Sign and send" });
  expect(command).toHaveBeenCalledWith("id_draft_asset_metadata_update", expect.objectContaining({ asset: id }));
});

test("making a swap offer waits while the account has a transaction in the pool", async () => {
  // The offer names the confirmed nonce (1); a transaction still in the pool (mempool nonce 2) would make it void once it is in a block.
  const reader = {
    ...lockReader([]),
    post: async (_base: string, route: string, body: Record<string, unknown>) => {
      if (route === "/network/configuration") return { epoch_unix: 1_700_000_000, seedbed: { assets: true, time_locks: true, htlc: true, swaps: true }, milestone: { blockTime: 8 } };
      if (route === "/account/details") return { address: FUNDED_ADDRESS, nonce: "1", mempool_nonce: "2", block_identifier: { index: 40, hash: "b".repeat(64) }, authentication: { state: "none" } };
      if (route === "/account/locks") return { locks: [] };
      throw new Error(`${route}:${JSON.stringify(body)}`);
    },
  };
  const made = account({}, { reader });
  vi.spyOn(made.props.operations, "pin").mockReturnValue(pin);
  render(<SwapPage {...made.props} />);
  fireEvent.click(screen.getByRole("button", { name: "Make an offer" }));
  await within(screen.getByLabelText("You want")).findByRole("option", { name: /GOLD/ });
  fireEvent.change(screen.getByLabelText("Amount you give in ROOT"), { target: { value: "1" } });
  fireEvent.change(screen.getByLabelText("You want"), { target: { value: GOLD.id } });
  fireEvent.change(screen.getByLabelText("Amount you want"), { target: { value: "2" } });
  fireEvent.change(screen.getByLabelText("Expiry block"), { target: { value: "42" } });
  fireEvent.click(screen.getByRole("button", { name: "Review the offer" }));
  expect((await screen.findByRole("alert")).textContent).toMatch(/transaction that is not in a block yet/);
  expect(made.command).not.toHaveBeenCalledWith("id_draft_offer", expect.anything());
  expect(screen.queryByRole("button", { name: "Sign the offer" })).toBeNull();
});

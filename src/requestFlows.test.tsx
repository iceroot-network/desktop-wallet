// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, onTestFinished, test, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { BurnAsset, CreateAsset, ExitAsset, ManageAsset, MyAssets } from "./AssetTools";
import { ChainError } from "./heartwood";
import { TransferSession } from "./shared/wallet-ops/transferSession";
import { AccountKeysPage } from "./AccountKeysPage";
import * as keys from "./pqKeys";
import { lockAll } from "./keys";
import { askedOnLock } from "./onLock";
import { LocksPage } from "./LocksPage";
import { SwapPage } from "./SwapPage";
import { ShareDeclareFlow, ValidatorUpdateFlow } from "./ValidatorKeyFlows";
import { addressFor } from "./test/addresses";
import { declared, loadSheet } from "./test/stylesheets";
import { FUNDED_ADDRESS } from "./test/heartwoodReplay";
import { pin, testOperationScreen, transactionId } from "./test/operationScreen";
import type { AccountOperations } from "./walletOperations";
import type { DataProps } from "./requestKit";

vi.mock("@tauri-apps/api/core", async original => ({
  ...await original<typeof import("@tauri-apps/api/core")>(), invoke: vi.fn(),
}));

afterEach(cleanup);

const GOLD = { id: "a".repeat(64), symbol: "GOLD", decimals: 2, balance: 1205n };
const LOCK = "1b".repeat(32);
const ROOT_BALANCE = 5_000_000_000_000_000_000n;

type Fake = { reader: Record<string, unknown>; peers: { wallet: Record<string, unknown>; open: boolean }[] };

/** The operations of the page of a request: the basic ones of the test screen, and the reads and the wallet of an account. */
function account(details: Record<string, unknown>, fake: Partial<Fake> = {}, chain: "devnet" | "testnet" = "devnet") {
  const base = testOperationScreen(details, chain);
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

test("long wallet names wrap on the sender line without changing the name", () => {
  const name = "W".repeat(78);
  const { props, command } = account({});
  render(<BurnAsset {...props} asset={GOLD} walletName={name} />);
  const from = screen.getByText("From " + name);
  expect(declared(loadSheet("wallet-flows.css"), from, "overflow-wrap")).toContain("anywhere");
  expect(command.mock.calls.some(([method]) => method === "id_draft_sign")).toBe(false);
});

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

test.each([
  [false, "In block 12. Not final yet."],
  [true, "In block 12, and final."],
  [null, "In block 12. Not final: this network has no finality."],
] as const)("a reviewed asset burn only reads as completed once included (%s)", async (finalized, status) => {
  const { props, command } = account({ kind: "burn", operation: { asset: GOLD.id, amount: "50" } });
  let include!: () => void;
  const inBlock = new Promise<void>(resolve => { include = resolve; });
  const history = async () => {
    await inBlock;
    return { entries: [{ id: transactionId, height: 12, finalized }], nextOffset: null };
  };
  vi.spyOn(props.operations, "session").mockImplementation(onSent => new TransferSession({
    platform: props.operations.platform, pin, profileId: "profile", wallet: { address: FUNDED_ADDRESS },
    keyHandle: () => 2, addressCheck: () => null, reader: { history }, onSent,
  }));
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
  const pending = "If included, 0.5 GOLD will be burned. Network fee: 0.000000000000001 ROOT.";
  const included = "0.5 GOLD burned. Network fee: 0.000000000000001 ROOT.";
  expect(await screen.findByText("Sent to the network. Waiting for a block to include it.")).toBeTruthy();
  expect(screen.getByText(pending)).toBeTruthy();
  expect(screen.queryByText(included)).toBeNull();
  include();
  expect(await screen.findByText(status)).toBeTruthy();
  expect(screen.getByText(included)).toBeTruthy();
  expect(screen.queryByText(pending)).toBeNull();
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
  expect(await screen.findByText("If included, 1 GOLD will be taken out of this network. Network fee: 0.000000000000001 ROOT.")).toBeTruthy();
});

test("asset creation explains invalid fields before review and clears each error on correction", () => {
  const { props, command } = account({});
  render(<CreateAsset {...props} />);
  const name = screen.getByLabelText("Asset name") as HTMLInputElement;
  const symbol = screen.getByLabelText("Symbol") as HTMLInputElement;
  const review = screen.getByRole("button", { name: "Review transaction" }) as HTMLButtonElement;
  const type = (input: HTMLElement, value: string) => fireEvent.change(input, { target: { value } });
  type(screen.getByLabelText("Whole supply"), "100");
  expect(screen.queryByRole("alert")).toBeNull();
  type(name, "\u00e9".repeat(16));
  for (const value of ["gold", "GO-LD", "G\u00d6LD", "ABCDEFGHIJKLM"]) {
    type(symbol, value);
    expect(symbol.value).toBe(value);
    expect(symbol.getAttribute("aria-invalid")).toBe("true");
    expect(symbol.getAttribute("aria-describedby")).toBe(screen.getByText(/1 to 12.*A-Z.*0-9/).id);
    expect(review.disabled).toBe(true);
  }
  type(name, "\u00e9".repeat(17));
  expect(name.getAttribute("aria-describedby")).toBe(screen.getByText(/1 to 32 UTF-8 bytes/).id);
  expect(screen.getAllByRole("alert")).toHaveLength(2);
  type(symbol, "A0123456789Z");
  expect(symbol.hasAttribute("aria-invalid")).toBe(false);
  expect(screen.getAllByRole("alert")).toHaveLength(1);
  expect(review.disabled).toBe(true);
  fireEvent.click(review);
  expect(command).not.toHaveBeenCalledWith("id_draft_asset_create", expect.anything());
  type(name, "\u00e9".repeat(16));
  expect(screen.queryByRole("alert")).toBeNull();
  expect(name.hasAttribute("aria-describedby")).toBe(false);
  expect(review.disabled).toBe(false);
  type(name, "A".repeat(33));
  expect(review.disabled).toBe(true);
  type(name, "A".repeat(32));
  type(symbol, "0");
  expect(review.disabled).toBe(false);
  type(symbol, "");
  expect(review.disabled).toBe(true);
});

function pasteFullHex(label: string, value: string) {
  const field = screen.getByLabelText<HTMLInputElement>(label);
  field.select();
  fireEvent.paste(field, { clipboardData: { getData: () => " " + value + "\n" } });
  expect(field.value).toBe(value);
}

test("pasting a full field keeps all decimal and document digits before review", () => {
  const { props } = account({ kind: "asset-create" });
  render(<CreateAsset {...props} />);
  const decimals = screen.getByLabelText<HTMLInputElement>("Decimals");
  const hash = screen.getByLabelText<HTMLInputElement>("Document content hash");
  for (const [label, value] of [["Asset name", "Bronze"], ["Symbol", "BRZ"], ["Whole supply", "1"]]) {
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  }
  const review = screen.getByRole<HTMLButtonElement>("button", { name: "Review transaction" });
  function paste(field: HTMLInputElement, text: string) {
    field.select();
    if (fireEvent.paste(field, { clipboardData: { getData: () => text } })) {
      fireEvent.change(field, { target: { value: field.maxLength < 0 ? text : text.slice(0, field.maxLength) } });
    }
  }
  paste(decimals, " 18 ");
  expect(decimals.value).toBe("18");
  expect(review.disabled).toBe(false);
  const digest = "ac".repeat(32);
  paste(hash, digest + "b");
  expect(hash.value).toBe("");
  expect(review.disabled).toBe(true);
  fireEvent.change(screen.getByLabelText("Document address"), { target: { value: "https://example.org/asset.json" } });
  paste(hash, "\t" + digest + "  ");
  expect(hash.value).toBe(digest);
  expect(review.disabled).toBe(false);
  paste(decimals, " 180");
  expect(decimals.getAttribute("aria-invalid")).toBe("true");
  expect(screen.getByRole("alert").textContent).toMatch(/pasted value/i);
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Review transaction" }).disabled).toBe(true);
  paste(decimals, " 12 ");
  expect(decimals.value).toBe("12");
  expect(review.disabled).toBe(false);
  expect(decimals.getAttribute("aria-invalid")).not.toBe("true");
  expect(screen.queryByRole("alert")).toBeNull();
});

test.each(["create", "change"])("document address reaches review intact or blocks the draft on %s", async flow => {
  const id = "c3".repeat(32);
  const uri = "https://example.invalid/".padEnd(255, "a") + "z";
  const metadata = { uri, contentHash: "ab".repeat(32) };
  const reader = {
    networkName: "devnet", target: { relay: "relay", indexer: "indexer" }, configuration: async () => undefined,
    post: async (_base: string, route: string) => {
      if (route !== "/asset") throw new Error("Unexpected read");
      return { asset: {
        currency: { symbol: "GOLD", decimals: 2, metadata: { asset_id: id } }, name: "Gold", supply: "1000",
        authorities: { asset: { holder: FUNDED_ADDRESS, pending: null } }, created: { creator: FUNDED_ADDRESS },
        metadata: { uri: "ipfs://original", content_hash: metadata.contentHash },
      } };
    },
  };
  const creating = flow === "create";
  const { props, command } = account(creating
    ? { kind: "asset-create", operation: { name: "Bronze", symbol: "BRZ", decimals: 2, supply: "10000", metadata, distribution: [], creatorRemainder: "10000" } }
    : { kind: "asset-metadata-update", operation: { asset: id, metadata } }, { reader });
  const fill = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
  if (creating) {
    const original = command.getMockImplementation()!;
    command.mockImplementation(async (key, args) => {
      const result = await original(key, args);
      return key === "id_draft_asset_create" && result && typeof result === "object" ? { ...result, createdAsset: GOLD.id } : result;
    });
    render(<CreateAsset {...props} />);
    fill("Asset name", "Bronze");
    fill("Symbol", "BRZ");
    fill("Decimals", "2");
    fill("Whole supply", "100");
    fill("Document content hash", metadata.contentHash);
  } else {
    render(<ManageAsset {...props} id={id} />);
    fireEvent.click(await screen.findByRole("button", { name: "Change the document" }));
  }

  const field = screen.getByLabelText("Document address") as HTMLInputElement;
  pasteFullHex("Document content hash", metadata.contentHash);
  const review = screen.getByRole("button", { name: "Review transaction" }) as HTMLButtonElement;
  const draft = creating ? "id_draft_asset_create" : "id_draft_asset_metadata_update";
  // A browser enforces maxlength before React receives a paste. Simulate that step here.
  const paste = (value: string) => fill("Document address", field.hasAttribute("maxlength") ? value.slice(0, field.maxLength) : value);
  paste(uri + "x");
  expect(field.value).toHaveLength(257);
  expect(screen.getByRole("alert").textContent).toContain("at most 256");
  expect(review.disabled).toBe(true);
  expect(command.mock.calls.some(([name]) => name === draft)).toBe(false);

  paste(uri);
  expect(review.disabled).toBe(false);
  fireEvent.click(review);
  expect((await screen.findByLabelText("What you sign")).textContent).toContain(uri);
  const args = command.mock.calls.find(([name]) => name === draft)![1];
  expect(creating ? JSON.parse(String(args["spec"])).metadata.uri : JSON.parse(String(args["metadata"])).uri).toBe(uri);
  expect(command.mock.calls.some(([name]) => name === "id_draft_sign")).toBe(false);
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

test("initial distribution keeps the visible row number and clears corrected field errors", () => {
  const { props, command } = account({});
  props.operations.addressCheck = text => text === "sample-two" ? null : "That address is not valid.";
  render(<CreateAsset {...props} />);
  const fill = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
  fill("Asset name", "Gold");
  fill("Symbol", "GLD");
  fill("Whole supply", "100");
  fill("Decimals", "2");
  const add = screen.getByRole("button", { name: "Add recipient" });
  fireEvent.click(add);
  fireEvent.click(add);
  const review = screen.getByRole<HTMLButtonElement>("button", { name: "Review transaction" });
  fill("Recipient 2 address", "bad-address");
  fill("Amount for recipient 2", "1");
  expect(screen.getByRole("alert").textContent).toBe("Recipient 2: That address is not valid.");
  expect(review.disabled).toBe(true);
  fill("Recipient 2 address", "sample-two");
  fill("Amount for recipient 2", "1.234");
  expect(screen.getByRole("alert").textContent).toBe("Recipient 2: Enter an amount with up to 2 decimal places.");
  expect(screen.getByLabelText("Amount for recipient 2").getAttribute("aria-describedby")).toBe(screen.getByRole("alert").id);
  expect(review.disabled).toBe(true);
  fill("Decimals", "3");
  expect(screen.queryByRole("alert")).toBeNull();
  expect(review.disabled).toBe(false);
  expect(command.mock.calls.some(([key]) => key === "id_draft_asset_create")).toBe(false);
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
  lock_id: LOCK, kind: "time-lock", role: "recipient", amount: "500",
  ...(over["kind"] === "htlc"
    ? { hash_lock: "cc".repeat(32), expiry_height: 90 }
    : { unlock_slot: 100 }),
  sender: over["role"] === "sender" ? FUNDED_ADDRESS : "tice1sender",
  recipient: over["role"] === "sender" ? "tice1recipient" : FUNDED_ADDRESS,
  currency: { symbol: "GOLD", decimals: 2, metadata: { asset_id: GOLD.id } }, claimable_now: false, ...over,
});

function lockReader(locks: Record<string, unknown>[], detail: Record<string, unknown> = {}, statusHeight = 40, milestone: Record<string, unknown> = { blockTime: 8 }) {
  const relay = { epoch_unix: 1_700_000_000, seedbed: { assets: true, time_locks: true, htlc: true, swaps: true }, milestone };
  return {
    networkName: "devnet", target: { relay: "relay", indexer: "indexer" }, configuration: async () => undefined,
    status: async () => ({ height: statusHeight, hash: "b".repeat(64), timestampMs: 1_700_000_000_000, synced: true, chainId: 27668, genesisHash: "a".repeat(64), finalizedHeight: statusHeight }),
    account: async () => ({ balance: ROOT_BALANCE }), assetBalances: async () => [GOLD],
    post: async (_base: string, route: string, body: Record<string, unknown>) => {
      if (route === "/network/configuration") return relay;
      if (route === "/account/locks") return { locks: locks.filter(lock => lock["role"] === body["role"]) };
      if (route === "/lock") return { lock: { ...locks.find(row => row["lock_id"] === body["lock_id"]), lock_id: LOCK, kind: "htlc", state: "open", ...detail } };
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

test.each([
  [{ blockTime: 8, "timeLocks.minEntryWholeUnits": 1 }, "Each amount must be at least 1 ROOT."],
  [{ blockTime: 8, "timeLocks.minEntryWholeUnits": "25" }, "Each amount must be at least 25 ROOT."],
  [{ blockTime: 8 }, "This network states no smallest amount."],
])("the time lock form states the smallest amount before anything is filled in (%j)", async (milestone, sentence) => {
  const reader = lockReader([], {}, 40, milestone);
  const made = account({}, { reader });
  vi.spyOn(made.props.operations, "read").mockImplementation((async (query: (r: never) => Promise<unknown>) => query(reader as never)) as never);
  render(<LocksPage {...made.props} />);
  fireEvent.click(await screen.findByRole("button", { name: "Lock until a time" }));
  expect(await screen.findByText(sentence)).toBeTruthy();
  expect((screen.getByLabelText("Amount in ROOT") as HTMLInputElement).value).toBe("");
});

test("a hash lock suggests an expiry in the same digits that the field accepts", async () => {
  const reader = lockReader([], {}, 145400, { blockTime: 8, "htlc.minLockBlocks": 900 });
  const { props } = account({}, { reader });
  render(<LocksPage {...props} height={145400n} />);
  fireEvent.click(await screen.findByRole("button", { name: "Lock with a hash" }));
  expect(await screen.findByText(/Current block: 145400\. Earliest expiry: block 146301\./)).toBeTruthy();
});

test("a hash lock explains invalid expiry input without changing it or preparing a draft", async () => {
  const { command } = await fillAssetForm("hash");
  const field = screen.getByLabelText<HTMLInputElement>("Expiry block");
  const review = screen.getByRole<HTMLButtonElement>("button", { name: "Review transaction" });
  expect(review.disabled).toBe(false);
  expect(field.maxLength).toBeGreaterThan(10);
  for (const value of ["146,500", "146.500", "146 500", " 146500", "146500 ", "+146500", "1e5", "0", "4294967296", "10000000001"]) {
    fireEvent.change(field, { target: { value } });
    const text = /^\d+$/.test(value) ? "Enter a valid expiry block." : "Enter the block number using digits only.";
    const problem = screen.getByText(text);
    expect(problem.getAttribute("role")).toBe("alert");
    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect(field.getAttribute("aria-describedby")).toBe(problem.id);
    expect(field.value).toBe(value);
    expect(review.disabled).toBe(true);
  }
  for (const value of ["", "146500", "4294967295"]) {
    fireEvent.change(field, { target: { value } });
    expect(field.hasAttribute("aria-invalid")).toBe(false);
    expect(review.disabled).toBe(!value);
  }
  expect(command).not.toHaveBeenCalled();
});

test.each(["hash", "time", "offer", "share"] as const)("a later block restores missed settings for %s", async kind => {
  const reader = lockReader([], {}, 40, {
    blockTime: 9, "htlc.minLockBlocks": 900,
    "dynamicFees.minFee": "31250000000000", "dynamicFees.addonBytes": { shareDeclare: 800_000 },
  });
  const post = reader.post;
  let editing = kind === "share";
  let lookups = 0;
  reader.post = async (base, route, body) => {
    if (editing && route === "/network/configuration" && ++lookups <= 2) throw new Error("offline");
    return post(base, route, body);
  };
  const { props, command } = account({}, { reader });
  const Page = kind === "offer" ? SwapPage : kind === "share" ? ShareDeclareFlow : LocksPage;
  const view = (height: bigint) => <Page {...props} height={height} />;
  const name = kind === "hash" ? "Lock with a hash" : kind === "time" ? "Lock until a time" : "Make an offer";
  vi.useFakeTimers();
  try {
    const page = render(view(40n));
    await act(async () => {});
    editing = true;
    if (kind !== "share") await act(async () => { fireEvent.click(screen.getByRole("button", { name })); });
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(lookups).toBe(2);
    await act(async () => { page.rerender(view(41n)); });
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(lookups).toBe(3);
    if (kind === "hash") expect(screen.getByText(/Earliest expiry: block 942/)).toBeTruthy();
    if (kind === "time") expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    if (kind === "offer") expect(screen.getByText(/A block takes 9 seconds/)).toBeTruthy();
    if (kind === "share") expect(screen.getByText(/declaration surcharge of 25 ROOT/)).toBeTruthy();
    await act(async () => { page.rerender(view(42n)); });
    expect(lookups).toBe(3);
    expect(command).not.toHaveBeenCalledWith("id_draft_sign", expect.anything());
  } finally { vi.useRealTimers(); }
});

test.each(["hash", "offer"] as const)("settings retry restores the missing %s hint", async kind => {
  const reader = lockReader([], {}, 40, { blockTime: 9, "htlc.minLockBlocks": 900 });
  const original = reader.post;
  let editing = false;
  let lookups = 0;
  reader.post = async (base, route, body) => {
    if (editing && route === "/network/configuration" && ++lookups === 1) throw new Error("offline");
    return original(base, route, body);
  };
  const { props, command } = account({}, { reader });
  const Page = kind === "hash" ? LocksPage : SwapPage;
  const name = kind === "hash" ? "Lock with a hash" : "Make an offer";
  const hint = kind === "hash" ? /Earliest expiry: block 941\./ : /A block takes 9 seconds\./;
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    render(<Page {...props} />);
    await act(async () => {});
    editing = true;
    await act(async () => { fireEvent.click(screen.getByRole("button", { name })); });
    expect(screen.queryByText(hint)).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    expect(screen.getByText(hint)).toBeTruthy();
    expect(lookups).toBe(2);
    expect(command).not.toHaveBeenCalledWith("id_draft_sign", expect.anything());
  } finally { vi.useRealTimers(); }
});

test("hash lock expiry hint includes the next block and tracks changes to the tip", async () => {
  const reader = lockReader([], {}, 40, { blockTime: 8, "htlc.minLockBlocks": 900 });
  const { props } = account({}, { reader });
  vi.spyOn(props.operations, "read").mockImplementation((async (query: (r: never) => Promise<unknown>) => query(reader as never)) as never);
  const view = render(<LocksPage {...props} height={40n} />);
  fireEvent.click(await screen.findByRole("button", { name: "Lock with a hash", description: /secret/ }));
  await screen.findByText(/Earliest expiry: block 941\./);
  view.rerender(<LocksPage {...props} height={41n} />);
  expect(screen.getByText(/Earliest expiry: block 942\./)).toBeTruthy();
  view.rerender(<LocksPage {...props} height={undefined} />);
  expect(screen.queryByText(/Earliest expiry:/)).toBeNull();
  expect(screen.getByText(/Choose a block well in the future/)).toBeTruthy();
});

test.each(["Lock until a time", "Lock with a hash", "Make an offer"])(
  "%s finishes a slow asset read across blocks", async action => {
    const pending: ((rows: typeof GOLD[]) => void)[] = [];
    const assetBalances = vi.fn(() => new Promise<typeof GOLD[]>(resolve => pending.push(resolve)));
    const { props } = account({}, { reader: { ...lockReader([]), assetBalances } });
    const Page = action === "Make an offer" ? SwapPage : LocksPage;
    const view = render(<Page {...props} />);
    fireEvent.click(await screen.findByRole("button", { name: action }));
    const select = screen.getByLabelText<HTMLSelectElement>(action === "Make an offer" ? "You give" : "Asset");
    view.rerender(<Page {...props} height={41n} />);
    view.rerender(<Page {...props} height={42n} />);
    expect(assetBalances).toHaveBeenCalledTimes(1);
    await act(async () => pending.shift()!([GOLD]));
    expect(within(select).getByRole("option", { name: /GOLD/ })).toBeTruthy();
    expect(assetBalances).toHaveBeenCalledTimes(2);
    await act(async () => pending.shift()!([]));
    expect(within(select).queryByRole("option", { name: /GOLD/ })).toBeNull();
  },
);

test("asset details finish a slow read and drop a late reply for a different selection", async () => {
  const pending: (() => void)[] = [];
  const reader = {
    networkName: "devnet", target: { relay: "relay" }, configuration: async () => undefined,
    post: async () => {
      await new Promise<void>(resolve => pending.push(resolve));
      return { asset: { currency: { symbol: GOLD.symbol, decimals: 2, metadata: { asset_id: GOLD.id } },
        name: "Gold", supply: "1000", authorities: { asset: { holder: FUNDED_ADDRESS, pending: null } },
        metadata: null, created: { creator: FUNDED_ADDRESS } } };
    },
  };
  const { props } = account({}, { reader });
  const view = render(<ManageAsset {...props} id={GOLD.id} />);
  const control = () => screen.queryByRole("button", { name: "Change the document" });
  await waitFor(() => expect(pending).toHaveLength(1));
  view.rerender(<ManageAsset {...props} id={GOLD.id} height={41n} />);
  await act(async () => pending.shift()!());
  expect(control()).toBeTruthy();
  await waitFor(() => expect(pending).toHaveLength(1));
  view.rerender(<ManageAsset {...props} id={"b".repeat(64)} height={41n} />);
  expect(control()).toBeNull();
  await act(async () => pending.shift()!());
  expect(control()).toBeNull();
});

test("a failed refresh keeps the open document form only for the same asset", async () => {
  const post = vi.fn().mockResolvedValueOnce({ asset: {
    currency: { symbol: GOLD.symbol, decimals: 2, metadata: { asset_id: GOLD.id } },
    name: "Gold", supply: "1000", authorities: { asset: { holder: FUNDED_ADDRESS, pending: null } },
    metadata: null, created: { creator: FUNDED_ADDRESS },
  } }).mockRejectedValue(new Error("offline"));
  const { props, command } = account({}, { reader: {
    networkName: "devnet", target: { relay: "relay" }, configuration: async () => undefined, post,
  } });
  const view = render(<ManageAsset {...props} id={GOLD.id} />);
  fireEvent.click(await screen.findByRole("button", { name: "Change the document" }));
  const field = screen.getByLabelText<HTMLInputElement>("Document address");
  fireEvent.change(field, { target: { value: "draft" } });
  await act(async () => view.rerender(<ManageAsset {...props} id={GOLD.id} height={41n} />));
  expect(post).toHaveBeenCalledTimes(2);
  expect(screen.getByLabelText<HTMLInputElement>("Document address").value).toBe("draft");
  await act(async () => view.rerender(<ManageAsset {...props} id={"b".repeat(64)} height={41n} />));
  expect(screen.queryByLabelText("Document address")).toBeNull();
  expect(command).not.toHaveBeenCalled();
});

test("multisig choices finish a slow read while new blocks arrive", async () => {
  let hold = false;
  const pending: (() => void)[] = [];
  const reader = { networkName: "devnet", target: { relay: "relay" }, post: async () => {
    if (hold) await new Promise<void>(resolve => pending.push(resolve));
    return { address: FUNDED_ADDRESS, nonce: "0", mempool_nonce: "0", block_identifier: { index: 40 }, authentication: { state: "none" } };
  } };
  const wallet = { id: "peer", name: "Peer", address: "other" };
  const { props, command } = account({}, { reader, peers: [{ wallet, open: false }] });
  const view = render(<AccountKeysPage {...props} />);
  const choose = await screen.findByRole("button", { name: "Make this account multisig" });
  hold = true;
  fireEvent.click(choose);
  await waitFor(() => expect(pending).toHaveLength(1));
  view.rerender(<AccountKeysPage {...props} height={41n} />);
  view.rerender(<AccountKeysPage {...props} height={42n} />);
  await act(async () => pending.shift()!());
  expect(screen.getByRole<HTMLInputElement>("checkbox", { name: "Member Peer" }).disabled).toBe(true);
  expect(pending).toHaveLength(1);
  await act(async () => pending.shift()!());
  expect(command).not.toHaveBeenCalled();
});

async function fillAssetForm(flow: "time" | "hash" | "offer") {
  const assetBalances = vi.fn(async () => [GOLD]);
  const base = lockReader([]);
  const post = vi.fn(async (...args: Parameters<typeof base.post>): Promise<unknown> => base.post(...args));
  const reader = { ...base, assetBalances, post };
  const hash = "b".repeat(64);
  const details = { kind: "htlc-lock", operation: { asset: GOLD.id, recipient: FUNDED_ADDRESS, amount: "125", hashLock: hash, expiryHeight: 941 } };
  const { props, command } = account(details, { reader });
  vi.spyOn(props.operations, "pin").mockReturnValue(pin);
  const Page = flow === "offer" ? SwapPage : LocksPage;
  const { rerender, unmount } = render(<Page {...props} />);
  const name = flow === "offer" ? "Make an offer" : flow === "hash" ? "Lock with a hash" : "Lock until a time";
  fireEvent.click(await screen.findByRole("button", { name }));
  const selector = screen.getByLabelText<HTMLSelectElement>(flow === "offer" ? "You give" : "Asset");
  await within(selector).findByRole("option", { name: /GOLD/ });
  fireEvent.change(selector, { target: { value: GOLD.id } });
  const fill = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
  const amount = flow === "offer" ? "Amount you give in GOLD" : "Amount in GOLD";
  fill(amount, "1.25");
  if (flow === "offer") {
    fill("You want", "0".repeat(64));
    fill("Amount you want", "2");
    fill("Expiry block", "60");
  } else {
    fill("Recipient address", FUNDED_ADDRESS);
    if (flow === "hash") {
      fireEvent.click(screen.getByRole("button", { name: "I have a hash" }));
      fill("Hash lock", hash);
      fill("Expiry block", "941");
    } else {
      fireEvent.click(screen.getByRole("button", { name: "UTC" }));
      fill("Opens at (UTC)", new Date(Date.now() + 86400000).toISOString().slice(0, 16));
    }
  }
  const review = () => fireEvent.click(screen.getByRole("button", { name: flow === "offer" ? "Review the offer" : "Review transaction" }));
  return { assetBalances, command, selector, amount, review, unmount, post, operations: props.operations, refresh: (height: bigint) => rerender(<Page {...props} height={height} />) };
}

test.each(["time", "hash", "offer"] as const)("%s keeps the selected asset when the holding disappears", async flow => {
  const { assetBalances, command, selector, amount, review, refresh } = await fillAssetForm(flow);
  const next = { ...GOLD, id: "c".repeat(64), symbol: "SILVER" };
  assetBalances.mockResolvedValue([next]);
  refresh(41n);
  await within(selector).findByRole("option", { name: /SILVER/ });
  expect(selector.value).toBe(GOLD.id);
  expect(screen.getByLabelText<HTMLInputElement>(amount).value).toBe("1.25");
  review();
  expect(await screen.findByText(/holds 0 GOLD.*1\.25 GOLD.*Nothing was signed/)).toBeTruthy();
  expect(command.mock.calls.some(([name]) => name.startsWith("id_draft_") || name === "id_offer_sign")).toBe(false);

  assetBalances.mockResolvedValue([GOLD]);
  refresh(42n);
  await waitFor(() => expect(within(selector).queryByRole("option", { name: /SILVER/ })).toBeNull());
  expect(within(selector).getAllByRole("option", { name: /GOLD/ })).toHaveLength(1);
  expect(selector.value).toBe(GOLD.id);
  fireEvent.change(selector, { target: { value: "0".repeat(64) } });
  expect(screen.getByLabelText<HTMLInputElement>(amount.replace("GOLD", "ROOT")).value).toBe("1.25");
  if (flow === "offer") expect(screen.getByLabelText("Asset id you want")).toBeTruthy();
});

test("an older active wallet needs a local update before making an offer", async () => {
  const { props, command } = account({}, { reader: lockReader([]) });
  vi.spyOn(props.operations, "pin").mockReturnValue(pin);
  vi.spyOn(props.operations, "isUnlocked").mockReturnValue(false);
  const unlock = vi.spyOn(props.operations, "unlock").mockRejectedValue(keys.toPqError({ code: "LegacyWalletPasswordRequired" }));
  const view = render(<SwapPage {...props} />);
  fireEvent.click(screen.getByRole("button", { name: "Make an offer" }));
  await within(screen.getByLabelText("You want")).findByRole("option", { name: /GOLD/ });
  fireEvent.change(screen.getByLabelText("Amount you give in ROOT"), { target: { value: "1" } });
  fireEvent.change(screen.getByLabelText("You want"), { target: { value: GOLD.id } });
  fireEvent.change(screen.getByLabelText("Amount you want"), { target: { value: "3" } });
  fireEvent.change(screen.getByLabelText("Expiry block"), { target: { value: "50" } });
  fireEvent.click(screen.getByRole("button", { name: "Review the offer" }));
  expect((await screen.findByRole("alert")).textContent).toBe(
    "Open the selected wallet in Wallets and choose Update this wallet. Then return here and try again.",
  );
  expect(unlock).toHaveBeenCalledTimes(1);
  expect(command).not.toHaveBeenCalled();
  expect(view.container.querySelector('input[type="password"]')).toBeNull();
});

test("an offer keeps the wanted asset even when the maker no longer holds it", async () => {
  const assetBalances = vi.fn(async () => [GOLD]);
  const { props } = account({}, { reader: { ...lockReader([]), assetBalances } });
  const { rerender } = render(<SwapPage {...props} />);
  fireEvent.click(screen.getByRole("button", { name: "Make an offer" }));
  const want = screen.getByLabelText<HTMLSelectElement>("You want");
  await within(want).findByRole("option", { name: /GOLD/ });
  fireEvent.change(want, { target: { value: GOLD.id } });
  assetBalances.mockResolvedValue([]);
  rerender(<SwapPage {...props} height={41n} />);
  await waitFor(() => expect(within(screen.getByLabelText("You give")).queryByRole("option", { name: /GOLD/ })).toBeNull());
  expect(want.value).toBe(GOLD.id);
  expect(screen.queryByLabelText("Asset id you want")).toBeNull();
  fireEvent.change(want, { target: { value: "other" } });
  expect(screen.getByLabelText("Asset id you want")).toBeTruthy();
});

test.each([{ decimals: 3 }, { symbol: "PINE" }])("an offer refuses a changed requested denomination %o", async change => {
  const assetBalances = vi.fn(async () => [GOLD]);
  const { props, command } = account({}, { reader: { ...lockReader([]), assetBalances } });
  vi.spyOn(props.operations, "pin").mockReturnValue(pin);
  const { rerender } = render(<SwapPage {...props} />);
  fireEvent.click(screen.getByRole("button", { name: "Make an offer" }));
  const want = screen.getByLabelText<HTMLSelectElement>("You want");
  await within(want).findByRole("option", { name: /GOLD/ });
  fireEvent.change(want, { target: { value: GOLD.id } });
  fireEvent.change(screen.getByLabelText("Amount you give in ROOT"), { target: { value: "1" } });
  fireEvent.change(screen.getByLabelText("Amount you want"), { target: { value: "1.25" } });
  fireEvent.change(screen.getByLabelText("Expiry block"), { target: { value: "60" } });
  const marker = { ...GOLD, id: "d".repeat(64), symbol: "ELM" };
  assetBalances.mockResolvedValue([{ ...GOLD, ...change }, marker]);
  rerender(<SwapPage {...props} height={41n} />);
  await within(want).findByRole("option", { name: /ELM/ });
  expect(want.selectedOptions[0]!.textContent).toContain("GOLD");
  fireEvent.click(screen.getByRole("button", { name: "Review the offer" }));
  expect(await screen.findByText(/Could not read the asset balances\. Nothing was signed\./)).toBeTruthy();
  expect(command).not.toHaveBeenCalled();
});

test.each(["hash", "offer"] as const)("%s stops if the selected asset cannot be checked before review", async flow => {
  const { assetBalances, command, review } = await fillAssetForm(flow);
  assetBalances.mockRejectedValue(new Error("offline"));
  review();
  expect(await screen.findByText(/Could not read the asset balances\. Nothing was signed\./)).toBeTruthy();
  if (flow === "offer") expect(screen.getByLabelText("Amount you want").matches(":disabled")).toBe(false);
  expect(command.mock.calls.some(([name]) => name.startsWith("id_draft_"))).toBe(false);
});

test.each(["hash", "offer"] as const)("%s rechecks the reviewed asset before signing", async flow => {
  const { command, assetBalances, review } = await fillAssetForm(flow);
  const original = command.getMockImplementation()!;
  command.mockImplementation(async (name, args) => {
    if (name !== "id_draft_offer") return original(name, args);
    return { draft: 7, preview: JSON.stringify({
      ...JSON.parse(String(args["terms"])), kind: "offer", id: transactionId, maker: FUNDED_ADDRESS,
      chainId: pin.chainId, genesisHash: pin.genesisHash, network: "devnet",
    }) };
  });
  review();
  const sign = await screen.findByRole("button", { name: flow === "offer" ? "Sign the offer" : "Sign and send" });
  assetBalances.mockResolvedValue([{ ...GOLD, balance: 124n }]);
  fireEvent.click(sign);
  expect(await screen.findByText(/holds 1\.24 GOLD.*1\.25 GOLD.*Nothing was signed/)).toBeTruthy();
  expect(command.mock.calls.some(([name]) => name === "id_offer_sign" || name === "id_draft_sign")).toBe(false);
});

test.each(["nonce", "pending", "keys", "unavailable", "earlier", "expired"] as const)(
  "maker rechecks account before signing after a change in %s", async change => {
    const { command, review, post } = await fillAssetForm("offer");
    const original = command.getMockImplementation()!;
    command.mockImplementation(async (name, args) => {
      if (name !== "id_draft_offer") return original(name, args);
      return { draft: 7, preview: JSON.stringify({
        ...JSON.parse(String(args["terms"])), kind: "offer", id: transactionId, maker: FUNDED_ADDRESS,
        chainId: pin.chainId, genesisHash: pin.genesisHash, network: "devnet",
      }) };
    });
    review();
    const sign = await screen.findByRole("button", { name: "Sign the offer" });
    const read = post.getMockImplementation()!;
    post.mockImplementation(async (...args) => {
      if (args[1] !== "/account/details") return read(...args);
      if (change === "unavailable") throw new Error("Sample read failure");
      return { address: FUNDED_ADDRESS, nonce: change === "nonce" ? "2" : "1",
        mempool_nonce: change === "nonce" || change === "pending" ? "2" : "1",
        block_identifier: { index: change === "earlier" ? 39 : change === "expired" ? 59 : 41, hash: "b".repeat(64) },
        authentication: change === "keys" ? { state: "key", key_id: "a".repeat(64) } : { state: "none" } };
    });
    fireEvent.click(sign);
    const alert = await screen.findByRole("alert");
    const expected = change === "pending" ? /transaction waiting/ : change === "unavailable" ? /Could not verify the offer/
      : change === "expired" ? /expiry|block/i : /The offer is out of date/;
    expect(alert.textContent).toMatch(expected);
    expect(command.mock.calls.some(([key]) => key === "id_offer_sign")).toBe(false);
    expect(screen.getByRole("button", { name: "Review the offer" })).toBeTruthy();
  },
);

async function delayedOffer(stage: "key" | "link" | "settle" | "draft" | "sign") {
  const form = await fillAssetForm("offer");
  const { command, operations } = form;
  let resume!: () => void;
  const pending = new Promise<void>(resolve => { resume = resolve; });
  const pause = vi.fn(() => pending);
  if (stage === "key") vi.spyOn(operations, "signingKey").mockImplementationOnce(async () => { await pause(); return 2; });
  if (stage === "settle") vi.mocked(operations.platform.lockSettled).mockImplementationOnce(pause);
  const original = command.getMockImplementation()!;
  let links = 0;
  command.mockImplementation(async (name, args) => {
    if (name === "id_link_open") {
      const link = ++links;
      if (stage === "link" && link === 1) await pause();
      const opened = await original(name, args);
      if (!opened || typeof opened !== "object" || !("link" in opened)) throw new Error("Expected a test link.");
      return { ...opened, link };
    }
    if (name === "id_draft_offer") {
      if (stage === "draft" && args["link"] === 1) await pause();
      return { draft: 10 + Number(args["link"]), preview: JSON.stringify({
        ...pin, network: "devnet", ...JSON.parse(String(args["terms"])), kind: "offer", id: transactionId, maker: FUNDED_ADDRESS,
      }) };
    }
    if (name === "id_offer_sign") {
      await pause();
      throw new Error("Earlier offer failed");
    }
    return original(name, args);
  });
  form.review();
  if (stage === "sign") fireEvent.click(await screen.findByRole("button", { name: "Sign the offer" }));
  await waitFor(() => expect(pause).toHaveBeenCalledTimes(1));
  const calls = (type: string) => command.mock.calls.filter(([name]) => name === type).map(([, args]) => args);
  return { ...form, calls, finish: () => act(async () => { resume(); await pending; }) };
}

test.each(["link", "draft"] as const)("the offer review heading receives focus once after a delayed %s", async stage => {
  const { calls, finish, refresh } = await delayedOffer(stage);
  await finish();
  const title = await screen.findByRole("heading", { name: "Review the offer" });
  await waitFor(() => expect(document.activeElement).toBe(title));
  expect(title.tabIndex).toBe(-1);
  const edit = screen.getByRole("button", { name: "Edit details" });
  edit.focus();
  refresh(41n);
  expect(document.activeElement).toBe(edit);
  expect(calls("id_offer_sign")).toHaveLength(0);
});

test.each(["link", "draft"] as const)("offer fields stay fixed until the %s is ready", async stage => {
  const { amount, calls, finish } = await delayedOffer(stage);
  const labels = ["You give", amount, "You want", "Amount you want", "Expiry block"];
  for (const label of labels) expect(screen.getByLabelText(label).matches(":disabled")).toBe(true);
  expect(screen.getByRole("button", { name: "Back" }).matches(":disabled")).toBe(false);
  expect(screen.getByRole("button", { name: "Working…" }).matches(":disabled")).toBe(true);
  await finish();
  const review = within(await screen.findByLabelText("What you sign"));
  expect(review.getByText("You want").nextElementSibling?.textContent).toContain("2 ROOT");
  fireEvent.click(screen.getByRole("button", { name: "Edit details" }));
  for (const label of labels) expect(screen.getByLabelText(label).matches(":disabled")).toBe(false);
  const want = screen.getByLabelText<HTMLInputElement>("Amount you want");
  expect(want.value).toBe("2");
  fireEvent.change(want, { target: { value: "3" } });
  expect(want.value).toBe("3");
  expect(calls("id_offer_sign")).toHaveLength(0);
});

test("leaving during offer preparation keeps the form closed", async () => {
  const { calls, finish } = await delayedOffer("draft");
  fireEvent.click(screen.getByRole("button", { name: "Back" }));
  await finish();
  expect(screen.getByRole("button", { name: "Make an offer" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Sign the offer" })).toBeNull();
  expect(calls("id_draft_release")).toEqual([{ draft: 11 }]);
  expect(calls("id_link_close")).toEqual([{ link: 1 }]);
});

test.each(["key", "link", "settle", "draft"] as const)("leaving an offer during %s releases only the resources it opened", async stage => {
  const { calls, unmount, finish } = await delayedOffer(stage);
  unmount();
  await finish();
  expect(calls("id_link_open")).toHaveLength(stage === "key" ? 0 : 1);
  expect(calls("id_link_close")).toEqual(stage === "key" ? [] : [{ link: 1 }]);
  expect(calls("id_draft_offer")).toHaveLength(stage === "draft" ? 1 : 0);
  expect(calls("id_draft_release")).toEqual(stage === "draft" ? [{ draft: 11 }] : []);
  expect(calls("id_offer_sign")).toEqual([]);
});

test.each(["sign", "draft"] as const)("offer retention starts only at signing and stops after a failed %s", async stage => {
  const { finish, unmount } = await delayedOffer(stage);
  try {
    expect(askedOnLock("keep")).toBe(stage === "sign");
    await finish();
    expect(askedOnLock("keep")).toBe(false);
    expect(screen.queryByLabelText("Offer file")).toBeNull();
  } finally { unmount(); }
});

test.each(["lock", "chain", "wallet", "exit", "mismatch"] as const)("the signed offer is confined to its original session (%s)", async change => {
  const { operations, refresh, review } = await fillAssetForm("offer");
  const command = operations.platform.command;
  let terms: Record<string, unknown> = {};
  vi.spyOn(operations.platform, "command").mockImplementation(async (name, args) => {
    if (name === "id_draft_offer") {
      terms = JSON.parse(String(args["terms"]));
      return { draft: 11, preview: JSON.stringify({
        ...pin, network: "devnet", ...terms, kind: "offer", id: transactionId, maker: FUNDED_ADDRESS,
      }) };
    }
    if (name === "id_offer_sign") return { offer: "Sample offer" };
    if (name === "id_offer_read") return JSON.stringify({
      ...terms, id: change === "mismatch" ? "a".repeat(64) : transactionId, maker: FUNDED_ADDRESS, signers: [0], carriedKey: false,
    });
    return command(name, args);
  });
  review();
  const sign = await screen.findByRole("button", { name: "Sign the offer" });
  expect(askedOnLock("keep")).toBe(false);
  fireEvent.click(sign);
  if (change === "mismatch") {
    await screen.findByText(/The signed offer is not the one that was shown/);
  } else {
    expect((await screen.findByLabelText<HTMLTextAreaElement>("Offer file")).value).toBe("Sample offer");
    expect(askedOnLock("keep")).toBe(true);
    refresh(42n);
    expect(screen.getByLabelText("Offer file")).toBeTruthy();
    if (change === "lock") act(() => lockAll());
    if (change === "exit") fireEvent.click(screen.getByRole("button", { name: "Done" }));
    if (change === "chain") {
      vi.mocked(operations.pin).mockReturnValue({ ...pin, genesisHash: "a".repeat(64) });
      refresh(43n);
    }
    if (change === "wallet") {
      const wallet = operations.wallet();
      vi.spyOn(operations, "wallet").mockReturnValue({ ...wallet, id: "different" });
      refresh(43n);
    }
  }
  expect(screen.queryByLabelText("Offer file")).toBeNull();
  expect(askedOnLock("keep")).toBe(false);
});

test.each(["link", "draft", "sign"] as const)("a late offer %s cannot replace or dispose of a new review after a lock", async stage => {
  const { calls, review, finish, unmount } = await delayedOffer(stage);
  act(() => lockAll());
  expect(screen.queryByRole("button", { name: "Sign the offer" })).toBeNull();
  review();
  await screen.findByRole("button", { name: "Sign the offer" });
  await finish();
  expect(screen.getByRole("button", { name: "Sign the offer" })).toBeTruthy();
  expect(screen.queryByText(/Earlier offer failed/)).toBeNull();
  expect(calls("id_link_close")).toEqual([{ link: 1 }]);
  expect(calls("id_draft_release")).toEqual(stage === "link" ? [] : [{ draft: 11 }]);
  unmount();
  expect(calls("id_draft_release").at(-1)).toEqual({ draft: 12 });
  await waitFor(() => expect(calls("id_link_close")).toEqual([{ link: 1 }, { link: 2 }]));
  expect(calls("id_offer_sign")).toHaveLength(stage === "sign" ? 1 : 0);
});

test.each(["recover", "fail twice", "manual", "leave"] as const)("time lock settings retry only once without losing the draft (%s)", async mode => {
  const reader = lockReader([]);
  const post = reader.post;
  let attempts = 0;
  let editing = false;
  reader.post = async (base, route, body) => {
    if (editing && route === "/network/configuration" && (++attempts === 1 || mode === "fail twice")) throw new Error("offline");
    return post(base, route, body);
  };
  const { props, command } = account({}, { reader });
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const page = render(<LocksPage {...props} />);
    await act(async () => {});
    editing = true;
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Lock until a time" })); });
    expect(attempts).toBe(1);
    const review = screen.getByRole<HTMLButtonElement>("button", { name: "Review transaction" });
    const when = screen.getByLabelText<HTMLInputElement>("Opens at");
    const initial = when.value;
    fireEvent.change(screen.getByLabelText("Recipient address"), { target: { value: FUNDED_ADDRESS } });
    fireEvent.change(screen.getByLabelText("Amount in ROOT"), { target: { value: "1" } });
    expect(review.disabled).toBe(true);
    const retry = screen.getByRole("button", { name: "Retry" });
    if (mode === "leave") page.unmount();
    if (mode === "manual") await act(async () => { fireEvent.click(retry); });
    await act(async () => { await vi.advanceTimersByTimeAsync(4999); });
    expect(attempts).toBe(mode === "manual" ? 2 : 1);
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(attempts).toBe(mode === "leave" ? 1 : 2);
    if (mode !== "leave") {
      expect(when.value).toBe(initial);
      expect(review.disabled).toBe(mode === "fail twice");
      expect(!!screen.queryByRole("button", { name: "Retry" })).toBe(mode === "fail twice");
    }
    expect(command).not.toHaveBeenCalledWith("id_draft_time_lock_transfer", expect.anything());
    expect(command).not.toHaveBeenCalledWith("id_draft_sign", expect.anything());
  } finally { vi.useRealTimers(); }
});

test("a fast device clock leaves the selected time intact without preparing a lock", async () => {
  const reader = lockReader([], {}, 40, { blockTime: 8 });
  const status = reader.status;
  reader.status = async () => ({ ...await status(), timestampMs: Date.now() - 3_600_000 });
  const { props, command } = account({}, { reader });
  render(<LocksPage {...props} />);
  fireEvent.click(await screen.findByRole("button", { name: "Lock until a time" }));
  await screen.findByText(/latest block is more than two minutes old/i);
  fireEvent.change(screen.getByLabelText("Recipient address"), { target: { value: FUNDED_ADDRESS } });
  fireEvent.change(screen.getByLabelText("Amount in ROOT"), { target: { value: "1" } });
  fireEvent.click(screen.getByRole("button", { name: "UTC" }));
  const input = screen.getByLabelText<HTMLInputElement>("Opens at (UTC)");
  const when = new Date(Date.now() - 1_200_000).toISOString().slice(0, 16);
  fireEvent.change(input, { target: { value: when } });
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  await screen.findByText("This time has passed on your device clock. Check your clock and choose a future time.", { exact: false });
  expect(input.value).toBe(when);
  expect(command).not.toHaveBeenCalledWith("id_draft_time_lock_transfer", expect.anything());
});

test.each(["ahead", "unavailable", "missing interval", "old"] as const)("time lock form preserves the chosen time while checking the block (%s)", async state => {
  const milestone = { blockTime: state === "missing interval" ? 0 : 8 };
  const reader = lockReader([], {}, 40, milestone);
  const original = reader.status;
  let fixed = false;
  reader.status = async () => {
    if (!fixed && state === "unavailable") throw new Error("offline");
    return { ...await original(), timestampMs: Date.now() + (fixed ? 0 : state === "old" ? -3_600_000 : 3_300_000) };
  };
  const { props, command } = account({}, { reader });
  render(<LocksPage {...props} />);
  fireEvent.click(await screen.findByRole("button", { name: "Lock until a time" }));
  const error = "Could not verify the time. Check your device clock and network connection.";
  const warning = "The latest block is more than two minutes old, or your device clock is ahead. Check both before signing.";
  const notice = await screen.findByText(state === "old" ? warning : error, { exact: false });
  expect(notice.closest(state === "old" ? '[role="status"]' : '[role="alert"]')).toBeTruthy();
  const review = screen.getByRole<HTMLButtonElement>("button", { name: "Review transaction" });
  fireEvent.change(screen.getByLabelText("Recipient address"), { target: { value: FUNDED_ADDRESS } });
  fireEvent.change(screen.getByLabelText("Amount in ROOT"), { target: { value: "1" } });
  fireEvent.click(screen.getByRole("button", { name: "UTC" }));
  const input = screen.getByLabelText<HTMLInputElement>("Opens at (UTC)");
  const time = new Date(Date.now() + 86_400_000).toISOString().slice(0, 16);
  fireEvent.change(input, { target: { value: time } });
  expect(review.disabled).toBe(state !== "old");
  expect(command).not.toHaveBeenCalledWith("id_draft_time_lock_transfer", expect.anything());
  if (state !== "old") {
    fixed = true;
    milestone.blockTime = 8;
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(review.disabled).toBe(false));
    expect(screen.queryByText(error, { exact: false })).toBeNull();
  }
  expect(input.value).toBe(time);
  expect(command).not.toHaveBeenCalledWith("id_draft_sign", expect.anything());
});

test("the smallest time lock amount follows the chosen asset", async () => {
  const reader = lockReader([], {}, 40, { blockTime: 8, "timeLocks.minEntryWholeUnits": 3 });
  const made = account({}, { reader });
  vi.spyOn(made.props.operations, "read").mockImplementation((async (query: (r: never) => Promise<unknown>) => query(reader as never)) as never);
  render(<LocksPage {...made.props} />);
  fireEvent.click(await screen.findByRole("button", { name: "Lock until a time" }));
  expect(await screen.findByText("Each amount must be at least 3 ROOT.")).toBeTruthy();
  fireEvent.change(screen.getByRole("combobox"), { target: { value: GOLD.id } });
  expect(await screen.findByText("Each amount must be at least 3 GOLD.")).toBeTruthy();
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

function makerDetails(maker: string, asset: { id: string; symbol: string; decimals: number }, value: string, height = 40) {
  const balance = (id: string, symbol: string, decimals: number, units: string) => ({
    currency: { symbol, decimals, metadata: { asset_id: id } }, value: units,
  });
  return {
    address: maker, exists: true, nonce: "3", mempool_nonce: "3",
    authentication: { state: "key", key_id: "c".repeat(64) },
    block_identifier: { index: height, hash: "b".repeat(64) },
    balances: [balance("0".repeat(64), "ROOT", 18, "0"), balance(asset.id, asset.symbol, asset.decimals, value)],
  };
}

async function reviewManualSwap(mode: "receive native" | "pay native" | "tokens", balance = ROOT_BALANCE) {
  const maker = addressFor("swap maker");
  const root = { id: "0".repeat(64), symbol: "ROOT", decimals: 18 };
  const gold = { ...GOLD, balance: 70_000n };
  const silver = { id: "c".repeat(64), symbol: "SILVER", decimals: 1 };
  const incoming = mode === "receive native" ? root : silver;
  const outgoing = mode === "pay native" ? root : gold;
  const offer = {
    id: "d".repeat(64), maker,
    give: { asset: incoming.id, amount: incoming === root ? "100000000000000000000" : "230" },
    want: { asset: outgoing.id, amount: outgoing === root ? "2000000000000000000" : "50000" },
    expiryHeight: 50, makerNonce: "3", signers: [0], carriedKey: false,
  };
  const base = lockReader([]);
  const reader = {
    ...base, account: async () => ({ balance }), assetBalances: async () => [gold],
    post: async (host: string, route: string, body: Record<string, unknown>) => {
      if (route === "/asset") {
        const asset = body["asset_id"] === silver.id ? silver : gold;
        return { asset: { currency: { symbol: asset.symbol, decimals: asset.decimals, metadata: { asset_id: asset.id } }, supply: "5000000" } };
      }
      if (route === "/account/details") {
        const record = makerDetails(maker, incoming, offer.give.amount);
        return incoming === root ? { ...record, balances: record.balances.slice(1) } : record;
      }
      return base.post(host, route, body);
    },
  };
  const fee = "40375000000000000";
  const { props, command } = account({ kind: "swap", operation: { offer }, fee, feeFloor: fee }, { reader });
  vi.spyOn(props.operations, "pin").mockReturnValue(pin);
  const original = command.getMockImplementation()!;
  command.mockImplementation(async (name, args) => name === "id_offer_read" ? JSON.stringify(offer) : original(name, args));
  let include!: () => void;
  const inBlock = new Promise<void>(resolve => { include = resolve; });
  const history = async () => {
    await inBlock;
    return { entries: [{ id: transactionId, height: 42, finalized: false }], nextOffset: null };
  };
  vi.spyOn(props.operations, "session").mockImplementation(onSent => new TransferSession({
    platform: props.operations.platform, pin, profileId: "profile", wallet: { address: FUNDED_ADDRESS },
    keyHandle: () => 2, addressCheck: () => null, reader: { history }, onSent,
  }));
  const { rerender } = render(<SwapPage {...props} />);
  fireEvent.click(screen.getByRole("button", { name: "Take an offer" }));
  fireEvent.change(await screen.findByLabelText("Offer file"), { target: { value: "local fixture" } });
  fireEvent.click(screen.getByRole("button", { name: "Read the offer" }));
  await screen.findByLabelText("The offer");
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  return { command, offer, include, hide: () => rerender(<SwapPage {...props} privateMode />) };
}

test.each([
  ["receive native", "500 GOLD", "100 ROOT", "500 GOLD + 0.040375 ROOT", "104.959625 ROOT"],
  ["pay native", "2 ROOT", "23 SILVER", "2.040375 ROOT", "2.959625 ROOT"],
  ["tokens", "500 GOLD", "23 SILVER", "500 GOLD + 0.040375 ROOT", "4.959625 ROOT"],
] as const)("manual swap shows both legs and the native fee through inclusion: %s", async (mode, pay, receive, total, after) => {
  const { command, offer, include, hide } = await reviewManualSwap(mode);
  const details = within(await screen.findByLabelText("What you sign"));
  const item = (label: string) => details.getByText(label).nextElementSibling?.textContent;
  expect(item("You get")).toContain(receive);
  expect(item("You pay")).toContain(pay);
  expect(item("Fee")).toBe("0.040375 ROOT");
  expect(item("Total leaving the account")).toBe(total);
  expect(item("ROOT balance after")).toBe(after);
  expect(command.mock.calls.some(([name]) => name === "id_draft_sign")).toBe(false);
  hide();
  expect(screen.queryByText("ROOT balance after")).toBeNull();
  expect(screen.queryByText(after)).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "Sign and send" }));
  const pending = `If included, you will pay ${pay} and receive ${receive}. Network fee: 0.040375 ROOT.`;
  const included = `You paid ${pay} and received ${receive}. Network fee: 0.040375 ROOT.`;
  expect(await screen.findByText(pending)).toBeTruthy();
  expect(screen.queryByText(included)).toBeNull();
  const receipt = screen.getByText(pending).closest('[role="status"]');
  expect(receipt?.textContent).toContain(transactionId);
  expect(receipt?.textContent).toContain(offer.give.asset);
  expect(receipt?.textContent).toContain(offer.want.asset);
  include();
  expect(await screen.findByText(included)).toBeTruthy();
  expect(screen.queryByText(pending)).toBeNull();
});

test("a future manual swap credit cannot pay the current network fee", async () => {
  const { command } = await reviewManualSwap("receive native", 0n);
  expect((await screen.findByRole("alert")).textContent).toContain("does not cover the network fee");
  expect(screen.queryByLabelText("What you sign")).toBeNull();
  expect(command.mock.calls.some(([name]) => name === "id_draft_sign")).toBe(false);
});

async function manualOffer() {
  const maker = addressFor("offer maker");
  const offer = {
    id: "d".repeat(64), maker, give: { asset: GOLD.id, amount: "500" }, want: { asset: "0".repeat(64), amount: "1000" },
    expiryHeight: 50, makerNonce: "3", signers: [0], carriedKey: false,
  };
  const live = { height: 40, synced: true, nonce: "3", units: "500", unavailable: false };
  const base = lockReader([]);
  const reader = {
    ...base,
    status: async () => ({ ...await base.status(), height: live.height, synced: live.synced }),
    post: async (host: string, route: string, body: Record<string, unknown>) => {
      if (route === "/asset") return { asset: {
        currency: { symbol: GOLD.symbol, decimals: GOLD.decimals, metadata: { asset_id: GOLD.id } }, supply: "5000",
      } };
      if (route === "/account/details") {
        if (live.unavailable) throw new Error("Unavailable");
        expect(body["account_identifier"]).toEqual({ address: maker });
        return { ...makerDetails(maker, GOLD, live.units, live.height), nonce: live.nonce, mempool_nonce: live.nonce };
      }
      return base.post(host, route, body);
    },
  };
  const { props, command } = account({ kind: "swap", operation: { offer } }, { reader });
  vi.spyOn(props.operations, "pin").mockReturnValue(pin);
  const mock = command.getMockImplementation();
  command.mockImplementation((async (name: string, args: Record<string, unknown>) =>
    name === "id_offer_read" ? JSON.stringify(offer) : mock?.(name, args)) as never);
  const view = render(<SwapPage {...props} />);
  fireEvent.click(screen.getByRole("button", { name: "Take an offer" }));
  fireEvent.change(await screen.findByLabelText("Offer file"), { target: { value: "test offer" } });
  fireEvent.click(screen.getByRole("button", { name: "Read the offer" }));
  await screen.findByLabelText("The offer");
  const review = () => fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  const calls = () => command.mock.calls.map(([name]) => name);
  return { live, review, calls, view, props };
}

for (const phase of ["review", "signing"]) {
  test.each([
    [{ nonce: "4" }, "The maker nonce has changed. Ask for a new offer."],
    [{ units: "499" }, "The maker no longer has enough funds for this offer."],
    [{ unavailable: true }, "Could not verify the offer. Please try again."],
  ] as const)("manual offer stops before " + phase + " when the maker changes (%j)", async (update, warning) => {
    const { live, review, calls } = await manualOffer();
    if (phase === "signing") {
      review();
      await screen.findByRole("button", { name: "Sign and send" });
    }
    Object.assign(live, update);
    if (phase === "review") review();
    else fireEvent.click(screen.getByRole("button", { name: "Sign and send" }));
    const message = await screen.findByRole("alert");
    expect(message.textContent).toContain(warning);
    expect(message.textContent).toContain("Nothing was signed.");
    if (phase === "review") expect(calls()).not.toContain("id_draft_swap");
    expect(calls()).not.toContain("id_draft_sign");
    expect(calls()).not.toContain("id_signed_submit");
  });
}

test.each(["reader", "page", "both"] as const)("manual offer expiry at confirmation uses the latest height from the %s", async source => {
  const { live, review, calls, view, props } = await manualOffer();
  live.height = 48;
  review();
  const sign = await screen.findByRole("button", { name: "Sign and send" });
  if (source !== "page") live.height = 49;
  if (source !== "reader") view.rerender(<SwapPage {...props} height={49n} />);
  fireEvent.click(sign);
  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toContain("This offer has expired.");
  expect(alert.textContent).toContain("Nothing was signed.");
  expect(calls()).not.toContain("id_draft_sign");
  expect(calls()).not.toContain("id_signed_submit");
});

test("manual offer expiry allows the last eligible block and refuses an unverified tip", async () => {
  const { live, review, calls } = await manualOffer();
  review();
  const sign = await screen.findByRole("button", { name: "Sign and send" });
  live.synced = false;
  fireEvent.click(sign);
  expect((await screen.findByRole("alert")).textContent).toContain("Could not verify the offer.");
  expect(calls()).not.toContain("id_draft_sign");
  live.synced = true;
  live.height = 48;
  fireEvent.click(sign);
  await waitFor(() => expect(calls()).toContain("id_draft_sign"));
  expect(calls().filter(name => name === "id_draft_sign")).toHaveLength(1);
});

test("taking an offer for an asset named like the coin tells it from the coin and waits for the holder's tick before signing", async () => {
  const FAKE = { id: "cc".repeat(32), symbol: "ROOT", decimals: 18 };
  const MAKER = "tice1t570a4fs7epum2rqszxp76xtpuza7s6xsv433rgyt787mg7qw5aspxxkr5";
  const offer = { id: "dc".repeat(32), maker: MAKER, give: { asset: FAKE.id, amount: "1000000000000000000000" }, want: { asset: GOLD.id, amount: "500" }, expiryHeight: 99, makerNonce: "3", signers: [0], carriedKey: false };
  const reader = {
    ...lockReader([]),
    post: async (base: string, route: string, body: Record<string, unknown>) => {
      if (route === "/account/details") return makerDetails(MAKER, FAKE, offer.give.amount);
      if (route === "/asset") {
        const asset = body["asset_id"] === FAKE.id ? FAKE : GOLD;
        return { asset: { currency: { symbol: asset.symbol, decimals: asset.decimals, metadata: { asset_id: asset.id } }, supply: "1" } };
      }
      return lockReader([]).post(base, route, body);
    },
  };
  const made = account({ kind: "swap", operation: { offer } }, { reader });
  vi.spyOn(made.props.operations, "pin").mockReturnValue(pin);
  const origCmd = made.command.getMockImplementation();
  made.command.mockImplementation((async (name: string, args: Record<string, unknown>) => name === "id_offer_read" ? JSON.stringify(offer) : origCmd?.(name, args)) as never);
  render(<SwapPage {...made.props} />);
  fireEvent.click(screen.getByRole("button", { name: "Take an offer" }));
  fireEvent.change(await screen.findByLabelText("Offer file"), { target: { value: JSON.stringify(offer) } });
  fireEvent.click(screen.getByRole("button", { name: "Read the offer" }));
  const facts = within(await screen.findByLabelText("The offer"));
  expect(facts.getByText("You get").nextElementSibling?.textContent).toContain("1000 ROOT (asset cccc\u2026cccc, named by its creator)");
  expect(facts.getByText("Check the asset").nextElementSibling?.textContent).toContain("This is not the network's coin");
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  const sign = await screen.findByRole("button", { name: "Sign and send" }) as HTMLButtonElement;
  const review = within(screen.getByLabelText("What you sign"));
  expect(review.getByText("You get").nextElementSibling?.textContent).toContain("1000 ROOT (asset cccc\u2026cccc, named by its creator)");
  expect(review.getByText("ROOT balance after").nextElementSibling?.textContent).toBe("4.999999999999999 ROOT");
  expect(review.getByText("Check the asset")).toBeTruthy();
  expect(sign.disabled).toBe(true);
  fireEvent.click(sign);
  expect(made.command).not.toHaveBeenCalledWith("id_draft_sign", expect.anything());
  fireEvent.click(screen.getByRole("checkbox", { name: /I checked the asset ids/ }));
  expect(sign.disabled).toBe(false);
  fireEvent.click(sign);
  expect(await screen.findByText(/If included, you will pay .* and receive 1000 ROOT \(asset cccc\u2026cccc, named by its creator\)/)).toBeTruthy();
});

test.each([
  ["no response", new Error("private details"), "Could not verify the current block height. Please try again."],
  ["invalid height", { height: -1 }, "Could not verify the current block height. Please try again."],
  ["unknown response", { height: "41" }, "Could not verify the current block height. Please try again."],
  ["limit", new ChainError("rate-limited", "private details", { status: 429, retryAfterSeconds: 7 }), "The node is limiting requests. Try again in 7 seconds."],
  ["timeout", new ChainError("unavailable", "private details", { reason: "timeout" }), "The node did not answer in time. Try again in a moment."],
  ["unconfirmed cause", new ChainError("unavailable", "private details", {}), "Could not verify the current block height. Please try again."],
] as const)("an offer with no verified height explains only a known reason (%s)", async (_, response, expected) => {
  const offlineReader = { ...lockReader([]), status: async () => {
    if (response instanceof Error) throw response;
    return response;
  } };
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
  expect((await screen.findByRole("alert")).textContent).toBe(expected);
  expect(offline.command).not.toHaveBeenCalled();
});

test("making a swap offer refreshes before review and signing and invalidates aged drafts", async () => {
  // Tip+1 is refused on live refresh even when props.height was stale.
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

test("giving the selected want asset restores an empty asset id field", async () => {
  const made = account({}, { reader: lockReader([]) });
  vi.spyOn(made.props.operations, "pin").mockReturnValue(pin);
  render(<SwapPage {...made.props} height={40n} />);
  fireEvent.click(screen.getByRole("button", { name: "Make an offer" }));
  const want = screen.getByLabelText<HTMLSelectElement>("You want");
  await within(want).findByRole("option", { name: /GOLD/ });
  pasteFullHex("Asset id you want", "ab".repeat(32));
  fireEvent.change(want, { target: { value: GOLD.id } });
  fireEvent.change(screen.getByLabelText("You give"), { target: { value: GOLD.id } });
  expect(want.selectedOptions[0].textContent).toContain("Another asset");
  expect(screen.getByLabelText<HTMLInputElement>("Asset id you want").value).toBe("");
  fireEvent.change(screen.getByLabelText("Amount you give in GOLD"), { target: { value: "1" } });
  fireEvent.change(screen.getByLabelText("Amount you want"), { target: { value: "2" } });
  fireEvent.change(screen.getByLabelText("Expiry block"), { target: { value: "50" } });
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Review the offer" }).disabled).toBe(true);
});

test("making a swap offer is refused while the account has a transaction waiting, and drafts nothing", async () => {
  let pending = "2";
  const reader = {
    ...lockReader([]),
    post: async (base: string, route: string, body: Record<string, unknown>) => {
      if (route === "/account/details") return { address: FUNDED_ADDRESS, nonce: "1", mempool_nonce: pending, block_identifier: { index: 40, hash: "b".repeat(64) }, authentication: { state: "none" } };
      return lockReader([]).post(base, route, body);
    },
  };
  const made = account({}, { reader });
  vi.spyOn(made.props.operations, "pin").mockReturnValue(pin);
  const origCmd = made.command.getMockImplementation();
  made.command.mockImplementation((async (name: string, args: Record<string, unknown>) => {
    if (name === "id_draft_offer") {
      const terms = JSON.parse(String(args["terms"]));
      return { draft: 7, preview: JSON.stringify({ kind: "offer", id: "ef".repeat(32), maker: FUNDED_ADDRESS, give: terms.give, want: terms.want, expiryHeight: terms.expiryHeight, makerNonce: terms.makerNonce, chainId: pin.chainId, genesisHash: pin.genesisHash, network: "devnet" }) };
    }
    return origCmd ? origCmd(name, args) : undefined;
  }) as never);
  render(<SwapPage {...made.props} height={40n} />);
  fireEvent.click(screen.getByRole("button", { name: "Make an offer" }));
  await within(screen.getByLabelText("You want")).findByRole("option", { name: /GOLD/ });
  fireEvent.change(screen.getByLabelText("Amount you give in ROOT"), { target: { value: "1" } });
  fireEvent.change(screen.getByLabelText("You want"), { target: { value: GOLD.id } });
  fireEvent.change(screen.getByLabelText("Amount you want"), { target: { value: "2" } });
  fireEvent.change(screen.getByLabelText("Expiry block"), { target: { value: "50" } });
  fireEvent.click(screen.getByRole("button", { name: "Review the offer" }));
  expect((await screen.findByRole("alert")).textContent).toMatch(/transaction waiting to confirm\. Make the offer once it is in a block/);
  expect(made.command).not.toHaveBeenCalledWith("id_draft_offer", expect.anything());
  expect(screen.queryByRole("button", { name: "Sign the offer" })).toBeNull();
  // Once the pending transaction is in a block, the same form reaches the review.
  pending = "1";
  fireEvent.click(screen.getByRole("button", { name: "Review the offer" }));
  await screen.findByRole("button", { name: "Sign the offer" });
  expect(made.command).toHaveBeenCalledWith("id_draft_offer", expect.anything());
});

test("incoming opening time is shared with the claim page without deciding eligibility", async () => {
  const row = wireLock({});
  const reader = lockReader([row], { kind: "time-lock", unlock_slot: 120, unlock_time: 960 });
  const post = vi.spyOn(reader, "post");
  const { props, command } = account({}, { reader });
  render(<LocksPage {...props} />);
  const opens = "Opens 2023-11-14 22:29 UTC";
  expect(await screen.findByText(opens)).toBeTruthy();
  fireEvent.click(screen.getByLabelText(`Claim 5 GOLD from lock ${LOCK.slice(0, 8)}`));
  fireEvent.click(screen.getByRole("button", { name: "Claim the chosen locks" }));
  expect(within(screen.getByLabelText("Locks to claim")).getByText(opens)).toBeTruthy();
  expect((screen.getByRole("button", { name: "Review transaction" }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(await screen.findByText(opens)).toBeTruthy();
  expect(post.mock.calls.filter(([, path]) => path === "/lock")).toHaveLength(1);
  expect(command).not.toHaveBeenCalled();
});

test.each(["sender", "recipient"] as const)("opening time pages are ordered and verified for the %s", async role => {
  const rows = Array.from({ length: 105 }, (_, index) => ({
    ...wireLock({ role }), lock_id: index.toString(16).padStart(64, "0"),
  }));
  const times = rows.map(row => ({ ...row, kind: "time-lock", state: "open", unlock_slot: 120, unlock_time: 960 })).reverse();
  const base = lockReader([]);
  const requests: number[] = [];
  let active = 0, peak = 0, individual = 0;
  const post = async (host: string, path: string, body: Record<string, unknown>) => {
    if (path === "/lock") { individual++; return base.post(host, path, body); }
    if (path !== "/account/locks" && path !== "/lock/list") return base.post(host, path, body);
    const offset = Number(body["offset"]), end = offset + 100;
    const indexing = path === "/lock/list";
    peak = Math.max(peak, ++active);
    try {
      await Promise.resolve();
      if (indexing) {
        expect(host).toBe("indexer");
        expect(body).toMatchObject({ kind: "time-lock", state: "open", [role]: FUNDED_ADDRESS, limit: 100 });
        requests.push(offset);
      }
      const source = indexing ? times : body["role"] === role ? rows : [];
      return { locks: source.slice(offset, end), total_count: source.length, next_offset: end < source.length ? end : null };
    } finally { active--; }
  };
  const { props } = account({}, { reader: { ...base, post } });
  const view = render(<LocksPage {...props} />);
  await waitFor(() => expect(screen.queryAllByText("Opens 2023-11-14 22:29 UTC")).toHaveLength(rows.length));
  expect(peak).toBe(1);
  expect(individual).toBe(0);
  expect(requests).toEqual([0, 100]);
  view.rerender(<LocksPage {...props} height={41n} />);
  await act(async () => {});
  expect(requests).toEqual([0, 100]);
});

test("opening time disappears on a mismatch and a later block can supply a verified slot", async () => {
  const row = wireLock({});
  let fail = true;
  const base = lockReader([row]);
  const post = async (host: string, route: string, body: Record<string, unknown>) => route !== "/lock" ? base.post(host, route, body)
    : { lock: { ...row, state: "open", unlock_slot: 120, amount: fail ? "501" : "500" } };
  const { props } = account({}, { reader: { ...base, post } });
  const view = render(<LocksPage {...props} height={40n} />);
  await screen.findByText(/not open yet/);
  await act(async () => {});
  expect(screen.queryByText(/^Opens /)).toBeNull();
  fail = false;
  view.rerender(<LocksPage {...props} height={41n} />);
  expect(await screen.findByText("Opens 2023-11-14 22:29 UTC")).toBeTruthy();
});

test("the selected time locks mature independently without changing the memo or row order", async () => {
  const second = "2b".repeat(32);
  const firstLock = wireLock({});
  const secondLock = wireLock({ lock_id: second });
  const rows = [firstLock, secondLock];
  const reader = lockReader(rows);
  const { props, command } = account({}, { reader });
  const view = render(<LocksPage {...props} />);
  for (const id of [LOCK, second]) fireEvent.click(await screen.findByLabelText(`Claim 5 GOLD from lock ${id.slice(0, 8)}`));
  fireEvent.click(screen.getByRole("button", { name: "Claim the chosen locks" }));
  const memo = screen.getByLabelText<HTMLTextAreaElement>("Memo (optional)");
  fireEvent.change(memo, { target: { value: "keep this note" } });
  const review = screen.getByRole<HTMLButtonElement>("button", { name: "Review transaction" });
  const status = (id: string) => screen.getByText(id).closest("dd")!.textContent;
  expect(review.disabled).toBe(true);
  rows.reverse();
  secondLock.claimable_now = true;
  view.rerender(<LocksPage {...props} height={41n} />);
  await waitFor(() => expect(status(second)).toContain("Ready to claim"));
  expect(status(LOCK)).not.toContain("Ready to claim");
  expect(review.disabled).toBe(true);
  firstLock.claimable_now = true;
  view.rerender(<LocksPage {...props} height={42n} />);
  await waitFor(() => expect(review.disabled).toBe(false));
  expect(status(LOCK)).toContain("Ready to claim");
  expect(memo.value).toBe("keep this note");
  expect(screen.getByText(LOCK).compareDocumentPosition(screen.getByText(second)) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(command).not.toHaveBeenCalled();
});

test.each(["missing", "changed", "offline"] as const)("the selected time locks require matching verified rows after a refresh (%s)", async scenario => {
  const rows = [wireLock({})];
  const reader = lockReader(rows);
  const post = reader.post;
  let offline = false;
  reader.post = async (base, route, body) => {
    if (offline && route === "/account/locks") throw new Error("offline");
    return post(base, route, body);
  };
  const { props, command } = account({}, { reader });
  const view = render(<LocksPage {...props} />);
  fireEvent.click(await screen.findByLabelText(/Claim 5 GOLD from lock/));
  fireEvent.click(screen.getByRole("button", { name: "Claim the chosen locks" }));
  await act(async () => {});
  const review = screen.getByRole<HTMLButtonElement>("button", { name: "Review transaction" });
  if (scenario === "missing") rows.pop();
  if (scenario === "changed") rows[0] = wireLock({ claimable_now: true, amount: "900" });
  offline = scenario === "offline";
  view.rerender(<LocksPage {...props} height={41n} />);
  expect(await screen.findByText(/Could not verify this lock/)).toBeTruthy();
  expect(review.disabled).toBe(true);
  expect(screen.queryByText("Ready to claim")).toBeNull();
  offline = false;
  rows[0] = wireLock({ claimable_now: true });
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  await waitFor(() => expect(review.disabled).toBe(false));
  expect(command).not.toHaveBeenCalled();
});

test("the selected time locks identify equal payments by lock rather than amount", async () => {
  const second = "2b".repeat(32);
  lockPage([wireLock({}), wireLock({ lock_id: second })]);
  for (const id of [LOCK, second]) fireEvent.click(await screen.findByLabelText(`Claim 5 GOLD from lock ${id.slice(0, 8)}`));
  const errors = vi.spyOn(console, "error");
  try {
    fireEvent.click(screen.getByRole("button", { name: "Claim the chosen locks" }));
    expect(screen.getByText(LOCK)).toBeTruthy();
    expect(screen.getByText(second)).toBeTruthy();
    expect(errors.mock.calls.some(([line]) => String(line).includes("same key"))).toBe(false);
  } finally { errors.mockRestore(); }
});

test("the selected time locks stop polling once open and still verify the claim before signing", async () => {
  const rows = [wireLock({})];
  const reader = lockReader(rows);
  const post = vi.spyOn(reader, "post");
  const { props, command } = account({ kind: "time-lock-claim", operation: { asset: GOLD.id, ids: [LOCK] } }, { reader });
  const view = render(<LocksPage {...props} />);
  fireEvent.click(await screen.findByLabelText(/Claim 5 GOLD from lock/));
  fireEvent.click(screen.getByRole("button", { name: "Claim the chosen locks" }));
  await act(async () => {});
  rows[0].claimable_now = true;
  view.rerender(<LocksPage {...props} height={41n} />);
  const review = screen.getByRole<HTMLButtonElement>("button", { name: "Review transaction" });
  await waitFor(() => expect(review.disabled).toBe(false));
  const calls = () => post.mock.calls.filter(([, route]) => route === "/account/locks").length;
  const afterOpening = calls();
  await act(async () => { view.rerender(<LocksPage {...props} height={42n} />); });
  expect(calls()).toBe(afterOpening);
  fireEvent.click(review);
  const sign = await screen.findByRole("button", { name: "Sign and send" });
  expect(calls()).toBe(afterOpening + 1);
  rows[0].claimable_now = false;
  fireEvent.click(sign);
  expect(await screen.findByText(/Could not verify this lock/)).toBeTruthy();
  expect(calls()).toBe(afterOpening + 2);
  expect(command.mock.calls.some(([name]) => name === "id_draft_sign" || name === "id_signed_submit")).toBe(false);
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

test.each(["locks", "assets"] as const)("heavy lists for %s run one at a time, including after a failure", async kind => {
  for (const failFirst of [false, true]) {
    let active = 0, peak = 0, requests = 0;
    const reader = lockReader([]);
    const base = reader.post;
    const post = async (target: string, route: string, body: Record<string, unknown>) => {
      if (route !== "/account/locks" && route !== "/asset/list") return base(target, route, body);
      const first = ++requests === 1;
      peak = Math.max(peak, ++active);
      try {
        await Promise.resolve();
        if (first && failFirst) throw new Error("Read failed");
        return route === "/account/locks" ? { locks: [], total_count: 0 } : { assets: [], total_count: 0 };
      } finally { active -= 1; }
    };
    const { props } = account({}, { reader: { ...reader, post } });
    const view = render(kind === "locks" ? <LocksPage {...props} /> : <MyAssets {...props} onOpen={vi.fn()} />);
    await act(async () => {});
    expect(requests).toBe(kind === "locks" ? 2 : 3);
    expect(peak).toBe(1);
    expect(active).toBe(0);
    expect(screen.queryAllByRole("alert")).toHaveLength(failFirst ? 1 : 0);
    view.unmount();
  }
});

test("heavy lists still waiting for their turn are cancelled when the page closes", async () => {
  const reader = lockReader([]);
  const base = reader.post;
  let reads = 0;
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  reader.post = async (target, route, body) => {
    if (route === "/account/locks") { reads += 1; await pending; }
    return base(target, route, body);
  };
  const { props } = account({}, { reader });
  const view = render(<LocksPage {...props} />);
  await act(async () => {});
  view.unmount();
  await act(async () => { release(); });
  expect(reads).toBe(1);
});

test.each(["locks", "assets"] as const)("expanded %s retain their depth and never append an obsolete page", async kind => {
  for (const delayed of [false, true]) {
    const reader = lockReader([]);
    const base = reader.post;
    let replaced = false;
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    const post = async (target: string, route: string, body: Record<string, unknown>) => {
      if (route !== "/account/locks" && route !== "/asset/list") return base(target, route, body);
      const locks = route === "/account/locks";
      if (locks ? body["role"] !== "recipient" : !("creator" in body)) return locks ? { locks: [] } : { assets: [] };
      const start = Number(body["offset"]);
      const total = replaced && delayed ? 2 : 4;
      const id = String(start + (replaced ? 5 : 1)).repeat(64);
      if (delayed && !replaced && start === 3) await pending;
      const row = locks
        ? wireLock({ lock_id: id, kind: "time-lock", role: "recipient", claimable_now: true })
        : { currency: { symbol: "AAA", decimals: 0, metadata: { asset_id: id } }, supply: "1" };
      return { [locks ? "locks" : "assets"]: [row], total_count: total, next_offset: start + 1 < total ? start + 1 : null };
    };
    const { props } = account({}, { reader: { ...reader, post } });
    const renderAt = (height: bigint) => kind === "locks"
      ? <LocksPage {...props} height={height} /> : <MyAssets {...props} height={height} onOpen={vi.fn()} />;
    const view = render(renderAt(40n));
    const name = kind === "locks" ? "Show more locks" : "Show more issued assets";
    const more = await screen.findByRole("button", { name });
    const rows = () => [...view.container.querySelectorAll("ul.operation-assets li")].map(row => row.textContent);
    expect(rows()).toHaveLength(3);
    fireEvent.click(more);
    await act(async () => {});
    expect(rows()).toHaveLength(delayed ? 3 : 4);
    replaced = true;
    view.rerender(renderAt(41n));
    await act(async () => { release(); });
    expect(rows()).toHaveLength(delayed ? 2 : 4);
    expect(rows().every((row, index) => row?.includes(String(5 + index).repeat(64)))).toBe(true);
    expect(screen.queryByRole("button", { name })).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    view.unmount();
  }
});

test.each(["keys", "locks", "assets"] as const)("slow %s lists show the first reply and coalesce later blocks", async kind => {
  const reader = lockReader([]);
  const base = reader.post;
  const counts = new Map<string, number>();
  let first!: () => void, second!: () => void;
  const start = new Promise<void>(resolve => { first = resolve; });
  const finish = new Promise<void>(resolve => { second = resolve; });
  const post = async (target: string, route: string, body: Record<string, unknown>) => {
    if (route === "/network/configuration") return base(target, route, body);
    const group = route === "/asset/list"
      ? ("creator" in body ? "created" : "holder" in body ? "held" : "pending")
      : String(body["role"] ?? "keys");
    const count = (counts.get(group) ?? 0) + 1;
    counts.set(group, count);
    await (count === 1 ? start : finish);
    return route === "/asset/list" ? { assets: [], total_count: 0 } : base(target, route, body);
  };
  const { props } = account({}, { reader: { ...reader, post } });
  const element = (height: bigint) => kind === "locks" ? <LocksPage {...props} height={height} />
    : kind === "assets" ? <MyAssets {...props} height={height} onOpen={vi.fn()} />
    : <AccountKeysPage {...props} height={height} />;
  const view = render(element(40n));
  for (const height of [41n, 42n, 43n]) view.rerender(element(height));
  const ready = { keys: "Single-key signing", locks: "No open locks yet", assets: "This wallet has not made an asset." };
  try {
    await act(async () => { first(); });
    expect(screen.getByText(ready[kind])).toBeTruthy();
  } finally { await act(async () => { second(); }); }
  const lists = kind === "keys" ? 1 : kind === "locks" ? 2 : 3;
  expect([...counts.values()]).toEqual(Array(lists).fill(2));
  expect(screen.queryByRole("alert")).toBeNull();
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

test.each(["time", "hash", "refund"] as const)("lock projection uses only verified amounts for a %s lock", async action => {
  for (const native of [true, false]) {
    const time = action === "time";
    const refund = action === "refund";
    const asset = native ? { id: "0".repeat(64), symbol: "ROOT", decimals: 18 } : GOLD;
    const lock = wireLock({
      claimable_now: !refund, kind: time ? "time-lock" : "htlc", role: refund ? "sender" : "recipient",
      currency: { symbol: asset.symbol, decimals: asset.decimals, metadata: { asset_id: asset.id } },
      amount: native ? ROOT_BALANCE.toString() : "500",
    });
    const reader = lockReader([lock], { ...lock, expiry_height: 36, expiry_final: refund });
    const secret = "a5".repeat(32);
    const operation = time ? { asset: asset.id, ids: [LOCK] } : { asset: asset.id, lockId: LOCK, ...(refund ? {} : { secret }) };
    const { props, command } = account({ kind: time ? "time-lock-claim" : refund ? "htlc-refund" : "htlc-claim", operation }, { reader });
    render(<LocksPage {...props} />);
    if (time) {
      fireEvent.click(await screen.findByLabelText(/Claim .* from lock/));
      fireEvent.click(screen.getByRole("button", { name: "Claim the chosen locks" }));
    } else {
      fireEvent.click(await screen.findByRole("button", { name: refund ? /^Take back hash lock/ : /^Claim hash lock/ }));
      if (!refund) pasteFullHex("Secret", secret);
    }
    const review = await screen.findByRole<HTMLButtonElement>("button", { name: "Review transaction" });
    await waitFor(() => expect(review.disabled).toBe(false));
    fireEvent.click(review);
    const details = within(await screen.findByLabelText("What you sign"));
    expect(details.getByText("Fee").nextElementSibling?.textContent).toBe("0.000000000000001 ROOT");
    if (native) expect(details.queryByText("ROOT balance after")).toBeNull();
    else expect(details.getByText("ROOT balance after").nextElementSibling?.textContent).toBe("4.999999999999999 ROOT");
    expect(command.mock.calls.some(([name]) => name === "id_draft_sign")).toBe(false);
    cleanup();
  }
});

test("a hash lock with final expiry cannot be opened for a claim", async () => {
  const { command } = lockPage([wireLock({ kind: "htlc", claimable_now: false })]);
  const claim = await screen.findByRole("button", { name: `Claim hash lock ${LOCK.slice(0, 8)}` });
  expect((claim as HTMLButtonElement).disabled).toBe(true);
  expect(screen.getByText("This hash lock has expired.")).toBeTruthy();
  fireEvent.click(claim);
  expect(screen.queryByLabelText("Secret")).toBeNull();
  expect(command).not.toHaveBeenCalled();
});

test("a hash lock with final expiry stops an open claim, but the tip alone does not", async () => {
  const detail = { expiry_height: 36, expiry_final: false };
  const claimable = wireLock({ kind: "htlc", claimable_now: true });
  const reader = lockReader([claimable], { ...claimable, ...detail });
  const base = reader.post;
  reader.post = async (target, route, body) => {
    const result = await base(target, route, body);
    if ("lock" in result && result.lock) return { lock: { ...result.lock, ...detail } };
    return result;
  };
  const { props, command } = account({}, { reader });
  const view = render(<LocksPage {...props} height={40n} />);
  fireEvent.click(await screen.findByRole("button", { name: `Claim hash lock ${LOCK.slice(0, 8)}` }));
  fireEvent.change(screen.getByLabelText("Secret"), { target: { value: "a5".repeat(32) } });
  const button = () => screen.getByRole("button", { name: "Review transaction" }) as HTMLButtonElement;
  await waitFor(() => expect(button().disabled).toBe(false));
  detail.expiry_final = true;
  view.rerender(<LocksPage {...props} height={41n} />);
  expect(await screen.findByText("This hash lock has expired.")).toBeTruthy();
  expect(button().disabled).toBe(true);
  expect(command).not.toHaveBeenCalled();
});

test.each(["sender", "recipient"] as const)("a changed lock cannot authorize a %s action", async role => {
  const row = wireLock({ kind: "htlc", role, claimable_now: true });
  const { command } = lockPage([row], { amount: "501", expiry_height: 90, expiry_final: role === "sender" });
  const action = role === "sender" ? "Take back" : "Claim";
  fireEvent.click(await screen.findByRole("button", { name: `${action} hash lock ${LOCK.slice(0, 8)}` }));
  if (role === "recipient") fireEvent.change(screen.getByLabelText("Secret"), { target: { value: "a5".repeat(32) } });
  expect(await screen.findByText("Could not verify this lock. Please try again.")).toBeTruthy();
  expect((screen.getByRole("button", { name: "Review transaction" }) as HTMLButtonElement).disabled).toBe(true);
  expect(command).not.toHaveBeenCalled();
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

const KEY_CHANGE_CASES = [
  { action: "Add a second key", kind: "second-key-register", command: "id_draft_second_key_register", target: "" },
  { action: "Replace the account key", kind: "key-rotate", command: "id_draft_key_rotate", target: "account" },
  { action: "Replace the second key", kind: "key-rotate", command: "id_draft_key_rotate", target: "second" },
  { action: "Change the consensus key", kind: "validator-update", command: "id_draft_validator_update", target: "consensus" },
  { action: "Change the node key", kind: "validator-update", command: "id_draft_validator_update", target: "node" },
] as const;

const holderId = "5c".repeat(32);
const held = { handle: 12, address: "tice1holder", publicKey: "ab".repeat(1952) };

async function chooseKey(change: typeof KEY_CHANGE_CASES[number], shownId = holderId, savedKey: string | null = held.publicKey, opened = held) {
  const { action, kind, target } = change;
  const operation = kind === "second-key-register" ? { keyId: shownId }
    : kind === "key-rotate" ? { target, newKeyId: shownId } : { slot: target, keyId: shownId };
  const authentication = target === "second"
    ? { state: "key_and_second", key_id: "bb".repeat(32), second_key_id: "cc".repeat(32) }
    : { state: "key", key_id: "bb".repeat(32) };
  const record = {
    address: FUNDED_ADDRESS, nonce: "3", mempool_nonce: "3", block_identifier: { index: 40 }, authentication,
  };
  const reader = { networkName: "devnet", target: { relay: "relay" }, post: async () => record };
  const wallet = { id: "w2", name: "Key holder", address: held.address, publicKey: savedKey ?? undefined };
  const { props, command } = account({ kind, operation }, { reader, peers: [{ wallet, open: true }] });
  const open = vi.spyOn(keys, "pqKeyFor").mockImplementation(id => id === wallet.id ? opened : undefined);
  vi.mocked(invoke).mockReset().mockResolvedValue(holderId);
  onTestFinished(() => { open.mockRestore(); vi.mocked(invoke).mockReset(); });
  const { rerender } = render(kind === "validator-update" ? <ValidatorUpdateFlow {...props} /> : <AccountKeysPage {...props} />);
  if (kind === "validator-update") {
    fireEvent.change(screen.getByLabelText("Key to change"), { target: { value: target } });
  } else {
    fireEvent.click(await screen.findByRole("button", { name: action }));
  }
  fireEvent.change(screen.getByLabelText(/Wallet that holds/), { target: { value: wallet.id } });
  fireEvent.click(screen.getByRole("checkbox", { name: /I understand/ }));
  const review = () => fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  return { command, review, open, wallet, rerender, props, authentication, record };
}

test.each([
  [0, "authentication"], [1, "authentication"], [2, "authentication"],
  [1, "nonce"], [1, "pending"], [1, "height"],
] as const)("a changed account is distinct from an unreadable key for action %i and %s", async (index, field) => {
  const { command, review, record } = await chooseKey(KEY_CHANGE_CASES[index]);
  review();
  const sign = await screen.findByRole("button", { name: "Sign and send" });
  if (field === "authentication") record.authentication.key_id = "dd".repeat(32);
  if (field === "nonce") record.nonce = record.mempool_nonce = "4";
  if (field === "pending") record.mempool_nonce = "4";
  if (field === "height") record.block_identifier.index = 39;
  fireEvent.click(sign);
  const message = (await screen.findByRole("alert")).textContent;
  expect(message).toContain("The details changed after the preview.");
  expect(message).not.toContain("This wallet’s key could not be checked.");
  expect(command).not.toHaveBeenCalledWith("id_draft_sign", expect.anything());
});

test.each([
  [0, "key_id", false], [1, "key_id", false], [1, "second_key_id", false],
  [2, "key_id", false], [2, "second_key_id", false],
  [0, "key_id", true], [1, "second_key_id", true], [2, "key_id", true],
] as const)("occupied signing role stops key choice %i for %s after review %s", async (index, role, late) => {
  const change = KEY_CHANGE_CASES[index];
  const { command, review, authentication } = await chooseKey(change);
  if (late) {
    review();
    await screen.findByRole("button", { name: "Sign and send" });
  }
  Object.assign(authentication, role === "second_key_id" ? { state: "key_and_second", second_key_id: holderId } : { key_id: holderId });
  if (late) fireEvent.click(screen.getByRole("button", { name: "Sign and send" }));
  else review();
  expect((await screen.findByRole("alert")).textContent).toContain("Choose a wallet that does not already hold a key of this account.");
  if (!late) expect(command).not.toHaveBeenCalledWith(change.command, expect.anything());
  expect(command).not.toHaveBeenCalledWith("id_draft_sign", expect.anything());
});

test.each(["missing", "changed", "incomplete", "released"] as const)("occupied signing role requires a fresh account and selection (%s)", async condition => {
  const { command, review, authentication, open } = await chooseKey(KEY_CHANGE_CASES[1]);
  review();
  const sign = await screen.findByRole("button", { name: "Sign and send" });
  if (condition === "missing") Object.assign(authentication, { state: "unavailable" });
  if (condition === "changed") Object.assign(authentication, { key_id: "dd".repeat(32) });
  if (condition === "incomplete") Object.assign(authentication, { state: "key_and_second" });
  if (condition === "released") open.mockReturnValue(undefined);
  fireEvent.click(sign);
  const message = (await screen.findByRole("alert")).textContent;
  if (condition === "changed") expect(message).toContain("The details changed after the preview.");
  else {
    expect(message).not.toContain("The details changed after the preview.");
    expect(message).toMatch(/key|signing|review/i);
  }
  expect(command).not.toHaveBeenCalledWith("id_draft_sign", expect.anything());
});

test.each(["key_unchanged", "key_equals_other_key", "key_equals_account_key"])(
  "occupied signing role refused after confirmation requires editing (%s)", async refusal => {
    const { command, review } = await chooseKey(KEY_CHANGE_CASES[1]);
    const answer = command.getMockImplementation()!;
    command.mockImplementation(async (key, args) => {
      if (key === "id_signed_submit") throw keys.toPqError({ code: "NotSent", details: { refusal } }, "send");
      return answer(key, args);
    });
    review();
    fireEvent.click(await screen.findByRole("button", { name: "Sign and send" }));
    const feedback = (await screen.findByRole("alert")).textContent;
    expect(feedback).not.toContain(refusal);
    expect(feedback).toContain("Nothing was sent.");
    expect(screen.queryByRole("button", { name: "Send again" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Edit details" }));
    expect(await screen.findByLabelText(/Wallet that holds/)).toBeTruthy();
  },
);

test.each(KEY_CHANGE_CASES.slice(0, 3))("$action accepts an eligible key after two consistent account reads", async change => {
  const { command, review } = await chooseKey(change);
  review();
  fireEvent.click(await screen.findByRole("button", { name: "Sign and send" }));
  await waitFor(() => expect(command).toHaveBeenCalledWith("id_signed_submit", expect.anything()));
  expect(command.mock.calls.filter(([key]) => key === "id_draft_sign")).toHaveLength(1);
});

test.each(KEY_CHANGE_CASES)("$action refuses a different key ID and releases the draft", async change => {
  const { command, review } = await chooseKey(change, "6d".repeat(32));
  review();
  expect((await screen.findByRole("alert")).textContent).toContain("The preview shows different transaction details. Nothing was signed.");
  expect(command).toHaveBeenCalledWith(change.command, expect.anything());
  expect(command).toHaveBeenCalledWith("id_draft_release", expect.anything());
  expect(screen.queryByRole("button", { name: "Sign and send" })).toBeNull();
  expect(command).not.toHaveBeenCalledWith("id_draft_sign", expect.anything());
});

test.each(KEY_CHANGE_CASES)("$action reviews only the key of the selected wallet", async change => {
  const { command, review, wallet } = await chooseKey(change);
  review();
  await screen.findByRole("button", { name: "Sign and send" });
  const details = within(screen.getByLabelText("What you sign"));
  expect(details.getByText(holderId)).toBeTruthy();
  expect(details.getByText(wallet.name)).toBeTruthy();
  expect(details.getByText(wallet.address)).toBeTruthy();
  expect(invoke).toHaveBeenCalledWith("account_key_id", { publicKey: held.publicKey });
  const fields = change.kind === "second-key-register" ? { secondKey: held.handle }
    : change.kind === "key-rotate" ? { target: change.target, newKey: held.handle } : { slot: change.target, newKey: held.handle };
  expect(command).toHaveBeenCalledWith(change.command, { ...fields, link: 3, key: 2, memo: null });
  expect(command).not.toHaveBeenCalledWith("id_draft_sign", expect.anything());
});

test("a key choice can be checked again after the local ID lookup failed", async () => {
  const { command, review } = await chooseKey(KEY_CHANGE_CASES[0]);
  vi.mocked(invoke).mockRejectedValueOnce(new Error("internal failure"));
  review();
  expect((await screen.findByRole("alert")).textContent).toContain("This wallet’s key could not be checked.");
  expect(command).not.toHaveBeenCalledWith("id_draft_second_key_register", expect.anything());
  expect(screen.queryByRole("button", { name: "Sign and send" })).toBeNull();
  review();
  expect(await screen.findByRole("button", { name: "Sign and send" })).toBeTruthy();
  expect(invoke).toHaveBeenCalledTimes(2);
  expect(command).not.toHaveBeenCalledWith("id_draft_sign", expect.anything());
});

test("a key choice with only a saved address uses the matching open key", async () => {
  const { review } = await chooseKey(KEY_CHANGE_CASES[1], holderId, null);
  review();
  await screen.findByRole("button", { name: "Sign and send" });
  expect(invoke).toHaveBeenCalledWith("account_key_id", { publicKey: held.publicKey });
  expect(within(screen.getByLabelText("What you sign")).getByText(holderId)).toBeTruthy();
});

test.each([
  { name: "different public key", opened: { ...held, publicKey: "dc".repeat(1952) }, saved: held.publicKey },
  { name: "different address", opened: { ...held, address: "tice1other" }, saved: null },
])("a key choice refuses an open wallet with a $name", async ({ opened, saved }) => {
  const { command, review } = await chooseKey(KEY_CHANGE_CASES[0], holderId, saved, opened);
  review();
  expect((await screen.findByRole("alert")).textContent).toContain("This wallet’s key could not be checked.");
  expect(invoke).not.toHaveBeenCalled();
  expect(command).not.toHaveBeenCalledWith("id_draft_second_key_register", expect.anything());
  expect(command).not.toHaveBeenCalledWith("id_draft_sign", expect.anything());
});

test("a key choice released during the identity lookup cannot start a draft", async () => {
  const { command, review, open } = await chooseKey(KEY_CHANGE_CASES[3]);
  vi.mocked(invoke).mockImplementationOnce(async () => {
    open.mockReturnValue(undefined);
    return holderId;
  });
  review();
  expect((await screen.findByRole("alert")).textContent).toContain("This wallet’s key could not be checked.");
  expect(command).not.toHaveBeenCalledWith("id_draft_validator_update", expect.anything());
  expect(command).not.toHaveBeenCalledWith("id_draft_sign", expect.anything());
});

test("a key choice changed under the same wallet ID requires a new review", async () => {
  const { command, review, wallet, rerender, props } = await chooseKey(KEY_CHANGE_CASES[2]);
  review();
  const sign = await screen.findByRole("button", { name: "Sign and send" });
  wallet.publicKey = "cd".repeat(1952);
  rerender(<AccountKeysPage {...props} />);
  fireEvent.click(sign);
  expect((await screen.findByRole("alert")).textContent).toContain("The details changed after the preview.");
  expect(command).toHaveBeenCalledWith("id_draft_release", expect.anything());
  expect(command).not.toHaveBeenCalledWith("id_draft_sign", expect.anything());
});

test.each(["success", "failure"])("peer unlock refresh keeps the current key actions until the same account answers (%s)", async result => {
  const reader = lockReader([]);
  const original = reader.post;
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  let reads = 0;
  reader.post = async (target, route, body) => {
    if (route === "/account/details" && ++reads === 2) {
      await pending;
      if (result === "failure") throw new Error("Read failed");
    }
    return original(target, route, body);
  };
  const peer = { id: "second", name: "Other wallet", kind: "phrase", address: "tice1peer" };
  const { props, command } = account({}, { reader, peers: [{ wallet: peer, open: false }] });
  render(<AccountKeysPage {...props} />);
  const action = { name: "Make this account multisig" };
  await screen.findByRole("button", action);
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Unlock Other wallet" })); });
  expect(reads).toBe(2);
  const available = screen.queryByRole("button", action) !== null;
  await act(async () => { release(); });
  expect(!!screen.queryByRole("button", action)).toBe(result === "success");
  expect(!!screen.queryByRole("alert")).toBe(result === "failure");
  expect(available).toBe(true);
  expect(command).not.toHaveBeenCalledWith("id_draft_sign", expect.anything());
});

test("missing signing members receive key guidance only for the matching refusal", async () => {
  const reader = { networkName: "devnet", target: { relay: "relay" }, post: async () => ({
    address: FUNDED_ADDRESS, nonce: "1", mempool_nonce: "1", block_identifier: { index: 40 },
    authentication: { state: "key", key_id: "ab".repeat(32) },
  }) };
  const { props, command } = account({}, { reader });
  vi.spyOn(props.operations, "makeSigner")
    .mockRejectedValueOnce(keys.toPqError({ code: "BuildRefused", details: { problem: "missing-signers" } }))
    .mockRejectedValueOnce(keys.toPqError({ code: "BuildRefused", details: { problem: "unknown" } }));
  render(<AccountKeysPage {...props} />);
  const sign = await screen.findByRole("button", { name: "Sign with the keys held" });
  fireEvent.click(sign);
  const message = "The keys held do not sign this account. Unlock the wallets that hold them.";
  await screen.findByText(message);
  fireEvent.click(sign);
  await screen.findByText("The transfer could not be put together.");
  expect(screen.queryByText(message)).toBeNull();
  expect(command).not.toHaveBeenCalled();
});

test("Account keys wraps a long wallet name beside its unlock button", async () => {
  const name = "W".repeat(80);
  const peer = { id: "peer", kind: "phrase", name, address: "other" };
  const { props, command } = account({}, { peers: [{ wallet: peer, open: false }] });
  render(<AccountKeysPage {...props} />);
  const button = screen.getByRole("button", { name: "Unlock " + name });
  const label = within(button.closest("li")!).getByText(name);
  expect(declared(loadSheet("wallet-operations.css"), label, "overflow-wrap")).toContain("anywhere");
  expect(command).not.toHaveBeenCalled();
});

test("Account keys directs only the affected peer to the local wallet update", async () => {
  const reader = { networkName: "devnet", target: { relay: "relay" }, post: async () => ({
    address: FUNDED_ADDRESS, nonce: "0", mempool_nonce: "0", block_identifier: { index: 40 }, authentication: { state: "none" },
  }) };
  const peer = { id: "w2", kind: "phrase", name: "Other", address: "other" };
  const another = { ...peer, id: "w3", name: "Third", address: "third" };
  const { props, command } = account({}, { reader, peers: [{ wallet: peer, open: false }, { wallet: another, open: false }] });
  const attempt = vi.spyOn(props.operations, "unlockPeer")
    .mockRejectedValueOnce(keys.toPqError({ code: "LegacyWalletPasswordRequired" }))
    .mockRejectedValueOnce(keys.toPqError({ code: "KeystoreMissing" }));
  const view = render(<AccountKeysPage {...props} />);
  const row = (name: string) => within(screen.getByText(name).closest("li")!);
  fireEvent.click(row("Other").getByRole("button"));
  expect((await row("Other").findByRole("alert")).textContent).toBe(
    "Open this wallet in Wallets and choose Update this wallet. Then return to Account keys.",
  );
  expect(row("Third").queryByRole("alert")).toBeNull();
  fireEvent.click(row("Third").getByRole("button"));
  expect((await row("Third").findByRole("alert")).textContent).toBe(keys.toPqError({ code: "KeystoreMissing" }).message);
  expect(attempt).toHaveBeenCalledTimes(2);
  expect(view.container.querySelector('input[type="password"]')).toBeNull();
  expect(command).not.toHaveBeenCalled();
});

test("the key pages offer a second key, a new key and a multisig, and ask to unlock the other wallets first", async () => {
  const reader = { networkName: "devnet", target: { relay: "relay", indexer: "indexer" }, configuration: async () => undefined,
    post: async () => ({ address: FUNDED_ADDRESS, nonce: "1", mempool_nonce: "1", block_identifier: { index: 5, hash: "c".repeat(64) }, authentication: { state: "none" } }) };
  vi.mocked(invoke).mockResolvedValueOnce("ab".repeat(32)).mockResolvedValueOnce("cd".repeat(32));
  onTestFinished(() => { vi.mocked(invoke).mockReset(); });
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
  const own = await screen.findByRole<HTMLInputElement>("checkbox", { name: "Member Devnet wallet" });
  expect(own.checked).toBe(false);
  expect(own.disabled).toBe(true);
  expect(invoke).toHaveBeenCalledWith("account_key_id", { publicKey: other.publicKey });
  expect(screen.getByText("This is already a key of this account.")).toBeTruthy();
  expect(screen.getByDisplayValue("Choose members first")).toBeTruthy();
  fireEvent.click(screen.getByLabelText("Member Second wallet"));
  fireEvent.click(screen.getByLabelText(/I understand that with fewer/));
  expect(review.disabled).toBe(true);
});

test.each([true, false])("a wallet without a saved public key stays visible but unavailable as a member (open %s)", async open => {
  const reader = { networkName: "devnet", target: { relay: "relay" }, post: async () => ({
    address: FUNDED_ADDRESS, nonce: "0", mempool_nonce: "0", block_identifier: { index: 40 }, authentication: { state: "none" },
  }) };
  const available = { id: "first", name: "Available", address: "first", publicKey: "ca".repeat(8) };
  const older = { id: "old", name: "Older wallet", address: "older" };
  const peers = [{ wallet: available, open: true }, { wallet: older, open }];
  vi.mocked(invoke).mockReset().mockResolvedValueOnce("af".repeat(32));
  onTestFinished(() => { vi.mocked(invoke).mockReset(); });
  const { props, command } = account({}, { peers, reader });
  render(<AccountKeysPage {...props} />);
  fireEvent.click(await screen.findByRole("button", { name: "Make this account multisig" }));

  const option = await screen.findByRole<HTMLInputElement>("checkbox", { name: "Member Older wallet" });
  expect(option.disabled).toBe(true);
  expect(option.checked).toBe(false);
  const reason = document.getElementById(option.getAttribute("aria-describedby")!);
  expect(reason?.textContent).toBe("This wallet has no saved public key. It cannot be selected as a member.");
  const eligible = screen.getByLabelText<HTMLInputElement>("Member Available");
  expect(eligible.disabled).toBe(false);
  expect(eligible.checked).toBe(false);
  fireEvent.click(eligible);
  fireEvent.click(screen.getByLabelText(/I understand that with fewer/));
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Review transaction" }).disabled).toBe(true);
  expect(invoke).toHaveBeenCalledTimes(1);
  expect(invoke).toHaveBeenCalledWith("account_key_id", { publicKey: available.publicKey });
  expect(command).not.toHaveBeenCalled();
});

test("a fresh account cannot choose a member whose key ID could not be read", async () => {
  const peers = ["Missing", "Malformed", "Available"].map((name, index) => ({
    wallet: { id: name, name, address: name, publicKey: String(index + 1).repeat(3904) }, open: true,
  }));
  vi.mocked(invoke).mockRejectedValueOnce(new Error("Unavailable")).mockResolvedValueOnce("bad").mockResolvedValueOnce("cd".repeat(32));
  onTestFinished(() => { vi.mocked(invoke).mockReset(); });
  const reader = { networkName: "devnet", target: { relay: "relay" }, post: async () => ({
    address: FUNDED_ADDRESS, nonce: "0", mempool_nonce: "0", block_identifier: { index: 40 }, authentication: { state: "none" },
  }) };
  const { props, command } = account({}, { peers, reader });
  render(<AccountKeysPage {...props} />);
  fireEvent.click(await screen.findByRole("button", { name: "Make this account multisig" }));
  for (const { wallet } of peers) {
    const option = await screen.findByRole<HTMLInputElement>("checkbox", { name: `Member ${wallet.name}` });
    expect(option.disabled).toBe(wallet.name !== "Available");
  }
  expect(screen.getAllByText("This wallet’s key could not be checked.")).toHaveLength(2);
  expect(command.mock.calls.map(([name]) => name)).not.toContain("id_draft_multisig_register");
});

async function chooseMembers(reads: Fake["reader"] = {}, reversePreview = false) {
  const authentication = { state: "key_and_second", key_id: "bb".repeat(32), second_key_id: "cc".repeat(32) };
  const reader = { networkName: "devnet", target: { relay: "relay" }, post: async () => ({
    address: FUNDED_ADDRESS, nonce: "3", mempool_nonce: "3", block_identifier: { index: 40 }, authentication,
  }) };
  const peers = ["Original", "Current", "Second", "Spare"].map((name, index) => {
    const byte = ["aa", "bb", "cc", "dd"][index];
    vi.mocked(invoke).mockResolvedValueOnce(byte.repeat(32));
    return { wallet: { id: `w${index + 1}`, name, address: index === 0 ? FUNDED_ADDRESS : `tice1${name}`, publicKey: byte.repeat(1952) }, open: true };
  });
  onTestFinished(() => { vi.mocked(invoke).mockReset(); });
  const operation = { threshold: 2, memberCount: 2, members: ["aa".repeat(32), "dd".repeat(32)] };
  if (reversePreview) operation.members.reverse();
  const post = vi.fn(reader.post);
  const { props, command } = account({ kind: "multisig-register", operation }, { reader: { ...reader, post, ...reads }, peers });
  const view = render(<AccountKeysPage {...props} />);
  fireEvent.click(await screen.findByRole("button", { name: "Make this account multisig" }));
  const original = await screen.findByRole<HTMLInputElement>("checkbox", { name: "Member Original" });
  expect(original.checked).toBe(false);
  expect(original.disabled).toBe(false);
  for (const name of ["Current", "Second"]) {
    expect(screen.getByRole<HTMLInputElement>("checkbox", { name: `Member ${name}` }).disabled).toBe(true);
  }
  for (const { wallet } of peers) expect(invoke).toHaveBeenCalledWith("account_key_id", { publicKey: wallet.publicKey });
  fireEvent.click(original);
  fireEvent.click(screen.getByLabelText("Member Spare"));
  fireEvent.click(screen.getByLabelText(/I understand that with fewer/));
  return { command, authentication, peers, post, refresh: (height = 41n) => view.rerender(<AccountKeysPage {...props} height={height} />) };
}

test("a multisig refresh failure keeps the selected members visible but blocks a new review", async () => {
  const { command, post, refresh } = await chooseMembers();
  const memo = screen.getByLabelText<HTMLTextAreaElement>("Memo (optional)");
  fireEvent.change(memo, { target: { value: "member selection" } });
  post.mockRejectedValueOnce(new Error("offline"));
  await act(async () => { refresh(); });
  expect(screen.getByRole("alert")).toBeTruthy();
  for (const name of ["Original", "Spare"]) {
    const box = screen.getByRole<HTMLInputElement>("checkbox", { name: `Member ${name}` });
    expect(box.checked).toBe(true);
    expect(box.disabled).toBe(true);
  }
  expect(memo.value).toBe("member selection");
  expect(screen.getByLabelText<HTMLSelectElement>("Signatures needed").value).toBe("2");
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Review transaction" }).disabled).toBe(true);
  for (const byte of ["aa", "bb", "cc", "dd"]) vi.mocked(invoke).mockResolvedValueOnce(byte.repeat(32));
  await act(async () => { refresh(42n); });
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByRole<HTMLInputElement>("checkbox", { name: "Member Original" }).checked).toBe(true);
  expect(screen.getByRole<HTMLInputElement>("checkbox", { name: "Member Spare" }).checked).toBe(true);
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Review transaction" }).disabled).toBe(false);
  expect(command).not.toHaveBeenCalled();
});

test.each(["recovered", "offline", "occupied", "other keys", "missing member", "changed member"] as const)(
  "a multisig refresh failure needs current evidence before a signature (%s)", async mode => {
    const { command, post, refresh, authentication, peers } = await chooseMembers();
    fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
    const sign = await screen.findByRole("button", { name: "Sign and send" });
    post.mockRejectedValueOnce(new Error("offline"));
    await act(async () => { refresh(); });
    expect(screen.getByText("Member 2").nextElementSibling?.textContent).toContain("Spare");
    if (mode === "offline") post.mockRejectedValueOnce(new Error("offline"));
    if (mode === "occupied") authentication.second_key_id = "dd".repeat(32);
    if (mode === "other keys") authentication.key_id = "ee".repeat(32);
    if (mode === "missing member") peers.pop();
    if (mode === "changed member") peers[3].wallet.publicKey = "ee".repeat(1952);
    const before = post.mock.calls.length;
    await act(async () => { fireEvent.click(sign); });
    if (mode === "recovered") {
      await waitFor(() => expect(command.mock.calls.some(([name]) => name === "id_draft_sign")).toBe(true));
      expect(command.mock.calls.filter(([name]) => name === "id_signed_submit")).toHaveLength(1);
    } else {
      expect(await screen.findByText(/signing requirements|already holds a key|details changed|key could not be checked/i)).toBeTruthy();
      expect(command.mock.calls.some(([name]) => name === "id_draft_sign" || name === "id_signed_submit")).toBe(false);
    }
    expect(post.mock.calls.length).toBeGreaterThan(before);
  },
);

test("the multisig form refuses a preview whose member order differs from the chosen keys", async () => {
  const { command } = await chooseMembers({}, true);
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  expect((await screen.findByRole("alert")).textContent).toMatch(/preview shows different transaction details/);
  expect(command).toHaveBeenCalledWith("id_draft_release", expect.anything());
  expect(screen.queryByRole("button", { name: "Sign and send" })).toBeNull();
  expect(command.mock.calls.some(([name]) => name === "id_draft_sign" || name === "id_signed_submit")).toBe(false);
});

test("the multisig form stops when the fresh second key identity is missing", async () => {
  const { command, authentication } = await chooseMembers();
  Reflect.deleteProperty(authentication, "second_key_id");
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  expect((await screen.findByRole("alert")).textContent).toMatch(/full signing requirements/);
  expect(screen.queryByRole("button", { name: "Sign and send" })).toBeNull();
  expect(command.mock.calls.some(([name]) => name === "id_draft_sign")).toBe(false);
});

test.each(["available", "unavailable"])("a multisig review checks member IDs against the latest account keys with the balance %s", async balance => {
  const reads = balance === "unavailable" ? { account: async () => { throw new Error("Balance unavailable"); } } : {};
  const { command, authentication } = await chooseMembers(reads);
  authentication.second_key_id = "dd".repeat(32);
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  expect((await screen.findByRole("alert")).textContent).toMatch(/already holds a key of this account/);
  expect(command).toHaveBeenCalledWith("id_draft_release", expect.anything());
  expect(screen.queryByRole("button", { name: "Sign and send" })).toBeNull();
});

test.each([
  ["key_equals_account_key", "This is already a key of this account."],
  ["key_in_use", "The network already knows this key."],
  ["key_is_validator_key", "A validator already uses this key."],
])("a replaced key can join a multisig and a refused member gets a new review (%s)", async (refusal, reason) => {
  const { command } = await chooseMembers();
  const answer = command.getMockImplementation();
  command.mockImplementation(async (name, args) => {
    if (name === "id_signed_submit") throw keys.toPqError({ code: "NotSent", details: { refusal } }, "send");
    return answer?.(name, args);
  });
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  const sign = await screen.findByRole("button", { name: "Sign and send" });
  expect(screen.getByText("Member 1").nextElementSibling?.textContent).toContain("Original");
  expect(screen.getByText("Member 2").nextElementSibling?.textContent).toContain("Spare");
  fireEvent.click(sign);
  const message = (await screen.findByRole("alert")).textContent;
  expect(message).toContain(reason);
  expect(message).toContain("review again");
  expect(screen.queryByRole("button", { name: "Send again" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Edit members" }));
  expect(await screen.findByLabelText("Member Spare")).toBeTruthy();
});

test.each(["standard", "testnet", "changed", "fractional", "zero", "missing", "malformed", "unavailable", "too high"])(
  "the declaration surcharge is part of the reviewed network fee (%s)", async mode => {
    const ticker = mode === "testnet" ? "tROOT" : "ROOT";
    const fee = mode === "too high" ? "20000000000000000000" : "25100000000000000000";
    let reads = 0;
    const post = vi.fn(async (_base: unknown, route: string) => {
      if (route !== "/network/configuration") throw new Error("Unexpected read");
      const fresh = reads++ > 0;
      if (mode === "unavailable" && fresh) throw new Error("offline");
      const bytes = mode === "malformed" ? -3 : mode === "changed" && fresh ? 640_000
        : mode === "zero" ? 0 : mode === "fractional" ? 1 : 800_000;
      return { epoch_unix: 1_767_225_600, milestone: mode === "missing" ? {} : {
        "dynamicFees.minFee": "31250000000000", "dynamicFees.addonBytes": { shareDeclare: bytes },
      } };
    });
    const reader = { networkName: mode === "testnet" ? "testnet" : "devnet", target: { relay: "relay" }, post, account: async () => ({ balance: 50n * 10n ** 18n }) };
    const operation = { shareBasisPoints: 2550, intervalDays: 7, payout: FUNDED_ADDRESS };
    const { props, command } = account({ kind: "share-declare", operation, fee, feeFloor: fee }, { reader },
      mode === "testnet" ? "testnet" : "devnet");
    render(<ShareDeclareFlow {...props} />);
    const unknown = "The declaration surcharge could not be verified. Check the total fee before signing.";
    const amount = mode === "fractional" ? "0.00003125" : "25";
    await act(async () => fireEvent.change(screen.getByLabelText("Share for voters (percent)"), { target: { value: "25.5" } }));
    const absent = mode === "missing" || mode === "malformed";
    if (mode === "zero") expect(screen.queryByText(/surcharge/)).toBeNull();
    else expect(await screen.findByText(absent ? unknown : `The network fee includes a declaration surcharge of ${amount} ${ticker}.`)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
    await screen.findByRole("button", { name: "Sign and send" });
    const review = within(screen.getByLabelText("What you sign"));
    const label = "Declaration surcharge included in the fee";
    if (absent || mode === "too high" || mode === "unavailable") {
      expect(review.getByText(unknown)).toBeTruthy();
      expect(review.queryByText(label)).toBeNull();
    } else if (mode === "zero") expect(review.queryByText(/surcharge/i)).toBeNull();
    else expect(review.getByText(label).nextElementSibling?.textContent).toBe(`${mode === "changed" ? "20" : amount} ${ticker}`);
    const total = `${mode === "too high" ? "20" : "25.1"} ${ticker}`;
    expect(review.getByText("Fee").nextElementSibling?.textContent).toBe(total);
    expect(review.getByText("Total leaving the account").nextElementSibling?.textContent).toBe(total);
    expect(command.mock.calls.filter(([name]) => name === "id_draft_share_declare")).toHaveLength(1);
    expect(command.mock.calls.map(([name]) => name)).not.toContain("id_draft_sign");
  },
);

test("the voter share uses the entire pasted percentage before review", async () => {
  const { props, command } = account({ kind: "share-declare", operation: { shareBasisPoints: 2475, intervalDays: 7, payout: FUNDED_ADDRESS } });
  render(<ShareDeclareFlow {...props} />);
  const field = screen.getByLabelText<HTMLInputElement>("Share for voters (percent)");
  const review = screen.getByRole<HTMLButtonElement>("button", { name: "Review transaction" });
  const paste = (text: string) => {
    field.select();
    fireEvent.paste(field, { clipboardData: { getData: () => text } });
  };
  paste("  24.75  ");
  expect(field.value).toBe("24.75");
  paste("100.001");
  expect(field.value).toBe("");
  expect(field.getAttribute("aria-invalid")).toBe("true");
  expect(screen.getByText("The pasted value is too long. Check the full value.")).toBeTruthy();
  expect(review.disabled).toBe(true);
  paste("2\n5");
  fireEvent.click(review);
  await screen.findByRole("alert");
  expect(command).not.toHaveBeenCalledWith("id_draft_share_declare", expect.anything());
  paste("  24.75  ");
  fireEvent.click(review);
  await screen.findByRole("button", { name: "Sign and send" });
  expect(command).toHaveBeenCalledWith("id_draft_share_declare", expect.objectContaining({ shareBasisPoints: 2475 }));
  expect(within(screen.getByLabelText("What you sign")).getByText("Share for voters").nextElementSibling?.textContent).toContain("24.75 percent");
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

test("the reward share review says when the terms take effect, with an estimate from the network's epoch, and that the validator pays the voters", async () => {
  const post = async (_base: string, route: string) => { if (route === "/network/configuration") return { epoch_unix: 1_767_225_600, milestone: {}, seedbed: {} }; throw new Error(route); };
  const reader = { networkName: "devnet", target: { relay: "relay", indexer: "indexer" }, configuration: async () => undefined, post };
  vi.spyOn(Date, "now").mockReturnValue(Date.UTC(2026, 11, 18, 12));
  const { props } = account({ kind: "share-declare", operation: { shareBasisPoints: 2550, intervalDays: 7, payout: FUNDED_ADDRESS } }, { reader });
  render(<ShareDeclareFlow {...props} />);
  expect(screen.getByText(/Declaring only records the terms\..*you must send the voters' payments yourself/)).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Share for voters (percent)"), { target: { value: "25.5" } });
  // The epoch is read once the page shows: the review waits for it only by the time it is asked for.
  await new Promise(resolve => setTimeout(resolve, 0));
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  await screen.findByRole("button", { name: "Sign and send" });
  const meaning = within(screen.getByLabelText("What you sign")).getByText("What it means").nextElementSibling?.textContent ?? "";
  expect(meaning).toContain("(estimated: 2026-12-24 00:00:00 UTC)");
  expect(meaning).toContain("7-day schedule");
  expect(meaning).toContain("The network does not pay the voters");
  expect(meaning).not.toContain("From the next payout round");
  vi.restoreAllMocks();
});

const PAYOUT_ELSEWHERE = "tice1" + "p".repeat(38);
const VOTING_WARNING = /This address votes for your validator\. If it earns a voter share, payments to itself won.t count toward distribution\. Consider choosing a different payout address\./;

/** A reader whose accounts answer as the given table says: the validator's own name and who votes for it. */
function payoutReader(votes: Record<string, string[]>, fail = false) {
  const accountIdentity = vi.fn(async (address: string) => {
    if (fail) throw new Error("node unreachable");
    return { name: address === FUNDED_ADDRESS ? "alder" : null, validator: false, nonce: 0n, vote: (votes[address] ?? []).map(validator => ({ validator, basisPoints: 10_000 })) };
  });
  return { accountIdentity };
}

async function declareTo(payout: string, reader: Record<string, unknown>) {
  const made = account({ kind: "share-declare", operation: { shareBasisPoints: 2550, intervalDays: 7, payout } }, { reader });
  render(<ShareDeclareFlow {...made.props} />);
  fireEvent.change(screen.getByLabelText("Share for voters (percent)"), { target: { value: "25.5" } });
  fireEvent.change(screen.getByLabelText("Paid from address"), { target: { value: payout } });
  return made;
}

const paidFromRow = () => within(screen.getByLabelText("What you sign")).getByText("Paid from").parentElement!;

test("a payout address that votes for the validator is warned about near the field and on the review, and the declaration stays available", async () => {
  const reader = payoutReader({ [PAYOUT_ELSEWHERE]: ["alder"] });
  const { command } = await declareTo(PAYOUT_ELSEWHERE, reader);
  expect((await screen.findByRole("status")).textContent).toMatch(VOTING_WARNING);
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  const send = await screen.findByRole<HTMLButtonElement>("button", { name: "Sign and send" });
  expect(send.disabled).toBe(false);
  expect(paidFromRow().textContent).toMatch(VOTING_WARNING);
  expect(command).toHaveBeenCalledWith("id_draft_share_declare", expect.objectContaining({ payout: PAYOUT_ELSEWHERE }));
});

test("a payout address that votes for another validator, or for none, gets no warning", async () => {
  const reader = payoutReader({ [PAYOUT_ELSEWHERE]: ["maple"] });
  await declareTo(PAYOUT_ELSEWHERE, reader);
  await waitFor(() => expect(reader.accountIdentity).toHaveBeenCalledWith(PAYOUT_ELSEWHERE));
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(screen.queryByText(VOTING_WARNING)).toBeNull();
  expect(screen.queryByText(/could not be checked/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  await screen.findByRole("button", { name: "Sign and send" });
  expect(paidFromRow().textContent).not.toMatch(/votes for your validator|could not be checked/);
});

test("the warning follows the address typed: it goes away when a voting address is replaced by one that does not vote", async () => {
  const reader = payoutReader({ [PAYOUT_ELSEWHERE]: ["alder"] });
  await declareTo(PAYOUT_ELSEWHERE, reader);
  expect((await screen.findByRole("status")).textContent).toMatch(VOTING_WARNING);
  const reads = reader.accountIdentity.mock.calls.length;
  fireEvent.change(screen.getByLabelText("Paid from address"), { target: { value: FUNDED_ADDRESS } });
  expect(screen.queryByText(VOTING_WARNING)).toBeNull();
  // The validator's own account does not vote, so it is not read for a vote.
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(reader.accountIdentity.mock.calls.length).toBe(reads);
});

test("when the vote of the payout address cannot be read, the page says so and keeps the declaration available", async () => {
  const reader = payoutReader({}, true);
  await declareTo(PAYOUT_ELSEWHERE, reader);
  expect((await screen.findByRole("status")).textContent).toMatch(/could not be checked/);
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  const send = await screen.findByRole<HTMLButtonElement>("button", { name: "Sign and send" });
  expect(send.disabled).toBe(false);
  expect(paidFromRow().textContent).toMatch(/could not be checked/);
});

test("the default payout address (the validator's own account) shows no warning and reads no vote", async () => {
  const reader = payoutReader({});
  const made = account({ kind: "share-declare", operation: { shareBasisPoints: 2550, intervalDays: 7, payout: FUNDED_ADDRESS } }, { reader });
  render(<ShareDeclareFlow {...made.props} />);
  fireEvent.change(screen.getByLabelText("Share for voters (percent)"), { target: { value: "25.5" } });
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  await screen.findByRole("button", { name: "Sign and send" });
  expect(reader.accountIdentity).not.toHaveBeenCalled();
  expect(screen.queryByText(/votes for your validator|could not be checked/)).toBeNull();
});

test("issuance history keeps the previous rows and offers a retry after a stalled page", async () => {
  let stalled = true;
  const reader = {
    networkName: "devnet", target: { relay: "relay", indexer: "indexer" },
    post: async (_base: string, route: string, body: Record<string, unknown>) => {
      if (route !== "/asset/list") throw new Error(route);
      if (!("creator" in body)) return { assets: [], total_count: 0 };
      const offset = Number(body["offset"]);
      if (offset === 3 && stalled) return { assets: [], total_count: 4, next_offset: 3 };
      const currency = { symbol: "AAA", decimals: 0, metadata: { asset_id: String(offset + 1).repeat(64) } };
      return { assets: [{ currency, supply: "1" }], total_count: 4, next_offset: offset < 3 ? offset + 1 : null };
    },
  };
  const { props } = account({}, { reader });
  render(<MyAssets {...props} onOpen={vi.fn()} />);
  const more = await screen.findByRole("button", { name: "Show more issued assets" });
  fireEvent.click(more);
  expect(await screen.findByRole("alert")).toBeTruthy();
  expect(screen.getAllByRole("button", { name: "Manage AAA" })).toHaveLength(3);
  stalled = false;
  fireEvent.click(more);
  await vi.waitFor(() => expect(screen.getAllByRole("button", { name: "Manage AAA" })).toHaveLength(4));
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.queryByRole("button", { name: "Show more issued assets" })).toBeNull();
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
  pasteFullHex("Asset id", otherId);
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

test("asset distribution rechecks names, matches the sorted review and blocks a changed holder before signing", async () => {
  const first = "sample-first", last = "sample-last";
  const { props, command } = account({
    kind: "asset-create",
    operation: { name: "Gold", symbol: "GLD", decimals: 2, supply: "10000", metadata: null,
      distribution: [{ address: first, amount: "300" }, { address: last, amount: "200" }], creatorRemainder: "9500" },
  });
  const original = command.getMockImplementation()!;
  command.mockImplementation(async (key, args) => {
    const result = await original(key, args);
    return key === "id_draft_asset_create" && result && typeof result === "object" ? { ...result, createdAsset: GOLD.id } : result;
  });
  const resolveName = vi.fn(async () => last);
  Object.assign(props.operations, { resolveName, addressCheck: (value: string) => value.startsWith("sample-") ? null : "Invalid address." });
  render(<CreateAsset {...props} />);
  const fill = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
  fill("Asset name", "Gold"); fill("Symbol", "GLD"); fill("Decimals", "2"); fill("Whole supply", "100");
  const add = screen.getByRole("button", { name: "Add recipient" });
  fireEvent.click(add); fireEvent.click(add); fireEvent.click(add);
  fill("Recipient 2 address", "Orchard"); fill("Amount for recipient 2", "2");
  fill("Recipient 3 address", first); fill("Amount for recipient 3", "3");
  const review = screen.getByRole("button", { name: "Review transaction" }) as HTMLButtonElement;
  expect(review.disabled).toBe(true);
  await screen.findByText(last);
  fireEvent.click(review);
  const facts = await screen.findByLabelText("What you sign");
  expect(within(facts).getByText(last).closest("dd")?.textContent).toContain("orchard");
  expect(within(facts).getByText(first).closest("dd")?.textContent).not.toContain("orchard");
  const args = command.mock.calls.find(call => call[0] === "id_draft_asset_create")![1];
  expect(JSON.parse(String(args["spec"])).distribution).toEqual([{ address: last, amount: "200" }, { address: first, amount: "300" }]);
  expect(resolveName).toHaveBeenCalledTimes(2);
  resolveName.mockResolvedValue("sample-moved");
  fireEvent.click(screen.getByRole("button", { name: "Sign and send" }));
  expect(await screen.findByText("The registered owner of orchard has changed.")).toBeTruthy();
  expect(command).not.toHaveBeenCalledWith("id_draft_sign", expect.anything());
  expect((screen.getByRole("button", { name: "Sign and send" }) as HTMLButtonElement).disabled).toBe(true);
});

test.each(["hash", "time", "authority"])("%s resolves a name again for review and requires acknowledgement if it moved", async mode => {
  const first = "sample-first", holder = "sample-last", asset = "0".repeat(64);
  const authority = mode === "authority";
  const reader = authority ? {
    networkName: "devnet", target: { relay: "relay", indexer: "indexer" }, configuration: async () => undefined,
    post: async () => ({ asset: { currency: { symbol: "GOLD", decimals: 2, metadata: { asset_id: GOLD.id } }, name: "Gold", supply: "1000",
      authorities: { asset: { holder: FUNDED_ADDRESS, pending: null } }, created: { creator: FUNDED_ADDRESS } } }),
  } : lockReader([]);
  const details = authority ? { kind: "authority-propose", operation: { asset: GOLD.id, role: 0, holder } }
    : mode === "hash" ? { kind: "htlc-lock", operation: { asset, recipient: holder, amount: "1000000000000000000", hashLock: "b".repeat(64), expiryHeight: 941 } }
    : { kind: "time-lock-transfer", operation: { asset, entries: [] } };
  const { props, command } = account(details, { reader });
  const original = command.getMockImplementation()!;
  command.mockImplementation(async (key, args) => {
    if (key === "id_draft_time_lock_transfer") {
      const entries = JSON.parse(String(args["entries"]));
      return { draft: 9, escrowIds: ["dd".repeat(32)], preview: JSON.stringify({
        id: "cc".repeat(32), kind: "time-lock-transfer", sender: FUNDED_ADDRESS, fee: "1000", feeFloor: "1000", nonce: "1",
        memo: "", chainId: pin.chainId, genesisHash: pin.genesisHash, network: "devnet", operation: { asset, entries },
      }) };
    }
    return original(key, args);
  });
  const resolveName = vi.fn(async () => holder).mockResolvedValueOnce(first);
  Object.assign(props.operations, { resolveName, addressCheck: (text: string) => text.startsWith("sample-") ? null : "Invalid address." });
  render(authority ? <ManageAsset {...props} id={GOLD.id} /> : <LocksPage {...props} />);
  const name = authority ? "Offer the authority to another account" : mode === "hash" ? "Lock with a hash" : "Lock until a time";
  fireEvent.click(await screen.findByRole("button", { name }));
  const fill = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
  fill(authority ? "New holder address" : "Recipient address", "Orchard");
  if (!authority) fill("Amount in ROOT", "1");
  if (mode === "hash") {
    fireEvent.click(screen.getByRole("button", { name: "I have a hash" }));
    pasteFullHex("Hash lock", "b".repeat(64));
    fill("Expiry block", "941");
  } else if (mode === "time") {
    fireEvent.click(screen.getByRole("button", { name: "UTC" }));
    fill("Opens at (UTC)", new Date(Date.now() + 86400000).toISOString().slice(0, 16));
  }
  await screen.findByText(first);
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  const facts = await screen.findByLabelText("What you sign");
  expect(within(facts).getByText(holder).closest("dd")?.textContent).toContain("orchard");
  expect(resolveName).toHaveBeenCalledTimes(2);
  expect(screen.getByText("The registered owner of orchard has changed.")).toBeTruthy();
  const sign = screen.getByRole<HTMLButtonElement>("button", { name: "Sign and send" });
  expect(sign.disabled).toBe(true);
  fireEvent.click(screen.getByRole("checkbox", { name: /I checked the new address/ }));
  expect(sign.disabled).toBe(false);
  expect(command.mock.calls.some(([key]) => key === "id_draft_sign")).toBe(false);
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

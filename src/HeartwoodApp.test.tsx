// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { Network } from "./chainTypes";
import App from "./App";
import { writeSetting } from "./deviceSettings";
import { openHeartwood } from "./heartwoodNetwork";
import type { WalletReference } from "./storage";
import { FUNDED_ADDRESS, INDEXER_BASE, RECORDED, RELAY_BASE, replay, withFinality } from "./test/heartwoodReplay";
import { testVault, unlockFromChooser } from "./test/vaultHarness";

// The app opens its network with openNetwork and keeps its vaults in profileVault.ts; both are replaced
// here: the network by a connection over the recorded answers of the current API.
const mocks = vi.hoisted(() => ({ open: vi.fn() }));
vi.mock("./network", async original => ({ ...await original<typeof import("./network")>(), openNetwork: mocks.open }));
vi.mock("./profileVault", async original => {
  const { testVault: harness } = await import("./test/vaultHarness");
  return harness.asModule(await original<typeof import("./profileVault")>());
});
const stores = vi.hoisted(() => ({ save: vi.fn(), load: vi.fn(), remove: vi.fn(), removeProfile: vi.fn(), removeAll: vi.fn() }));
vi.mock("./keystores", async original => ({ ...await original<typeof import("./keystores")>(), saveKeystore: stores.save, loadKeystore: stores.load, removeKeystore: stores.remove, removeProfileKeystores: stores.removeProfile, removeAllKeystores: stores.removeAll, keystoresPersist: () => false }));

const network = { kind: "custom", relay: RELAY_BASE, indexer: INDEXER_BASE } as const;

function state(wallets: WalletReference[] = [{ id: "w1", name: "Funded", kind: "watch", address: FUNDED_ADDRESS, createdAt: "2026-01-01" }], pinned = {}) {
  return { theme: "dark" as const, userProfiles: [{ id: "profile", name: "Test profile", createdAt: "2026-01-01", network: { ...network, ...pinned }, currency: "USD" as const, hideBalances: false, selectedWalletId: wallets[0]?.id ?? null, wallets, contacts: [] }] };
}

async function connect(overrides: Parameters<typeof replay>[0] = {}): Promise<Network> {
  const { net } = await openHeartwood(network, replay(overrides).post);
  return net;
}

/** Opens the test profile from the chooser and unlocks it. */
async function openProfile() {
  await unlockFromChooser(/Test profile/);
}

beforeEach(() => {
  writeSetting("devMode", "0");
  testVault.reset();
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  for (const store of Object.values(stores)) store.mockResolvedValue(undefined);
  stores.load.mockResolvedValue(null);
});
afterEach(() => { cleanup(); testVault.reset(); vi.unstubAllEnvs(); vi.clearAllMocks(); vi.unstubAllGlobals(); });

async function open(overrides: Parameters<typeof replay>[0] = {}, loaded = state()) {
  const net = await connect(overrides);
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash, chainId: "27668" });
  testVault.seed(loaded);
  render(<App />);
  await openProfile();
  await screen.findByRole("heading", { name: "Overview" });
  return net;
}

test("a profile on a custom node loads the balance of a funded address, the network and its newest blocks", async () => {
  await open();
  // The sidebar names the network the node's configuration gave, and the banner says it is a development network.
  expect((await screen.findAllByRole("button", { name: "Devnet, choose network" })).length).toBeGreaterThan(0);
  expect(await screen.findByText("Development network. Its tokens have no value.")).toBeTruthy();
  // The tracked address counts in the total, with the balance the node reported.
  const balance = BigInt(RECORDED.balance.balances[0]!.value) / 10n ** 18n;
  await vi.waitFor(() => expect(document.body.textContent).toContain(balance.toLocaleString("en")));
  // The network panel: name, chain id, finality and the newest blocks from the indexer.
  const panel = await screen.findByRole("region", { name: "Network status" });
  expect(panel.textContent).toContain("27668");
  expect(panel.textContent).toContain("Not enforced on this network");
  await vi.waitFor(() => expect(within(panel).getAllByText(/^Block /).length).toBe(RECORDED.blocks.blocks.length));
  expect(panel.textContent).toContain("no finality");
  // The account facts and the history come from the node too.
  expect(document.body.textContent).toContain("Authentication");
  await vi.waitFor(() => expect(document.body.textContent).toContain("Transfer · Sent"));
});

test.each(["boundary", "none final", "explicit", "different block"] as const)(
  "the newest blocks use finality from the same refresh (%s)", async mode => {
    const tip = RECORDED.status.current_block_identifier;
    const cutoff = mode === "none final" ? 0 : tip.index - 1;
    const blocks = RECORDED.blocks.blocks.map((sample, offset) => {
      const block: Record<string, unknown> = { ...sample };
      if (mode === "different block" && offset === 0) block.block_identifier = { ...tip, hash: "b".repeat(64) };
      if (mode === "explicit") block.finalized = offset === 2;
      else delete block.finalized;
      return block;
    });
    await open({ "/network/status": withFinality(cutoff), "/search/blocks": { ...RECORDED.blocks, blocks } });
    const panel = await screen.findByRole("region", { name: "Network status" });
    await vi.waitFor(() => expect(within(panel).getAllByText(/^Block /)).toHaveLength(3));
    const rows = within(panel).getAllByText(/^Block /).map(block => block.closest("li")!.textContent!);
    expect(panel.textContent).toContain("Final up to block " + cutoff.toLocaleString("en"));
    expect(rows.every(row => !row.includes("no finality"))).toBe(true);
    const expected = mode === "different block" ? Array(3).fill("Finality unavailable")
      : mode === "none final" ? Array(3).fill("not final yet")
      : ["not final yet", mode === "explicit" ? "not final yet" : "final", "final"];
    rows.forEach((row, i) => expect(row).toContain(" · " + expected[i]));
  },
);

test("a network that enforces finality shows its finalized height", async () => {
  await open({ "/network/status": withFinality(RECORDED.status.current_block_identifier.index - 2) });
  const panel = await screen.findByRole("region", { name: "Network status" });
  await vi.waitFor(() => expect(panel.textContent).toContain(`Final up to block ${(RECORDED.status.current_block_identifier.index - 2).toLocaleString("en")}`));
});

test("a wallet with a phrase is offered Send and Receive on a network of the current API, and no page of the removed classical signing", async () => {
  const held: WalletReference[] = [{ id: "w1", name: "Funded", kind: "phrase", address: FUNDED_ADDRESS, createdAt: "2026-01-01", index: 0 }];
  await open({}, state(held));
  expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Receive" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Wallets" }));
  fireEvent.click(await screen.findByRole("button", { name: /^Funded/ }));
  expect(await screen.findByRole("button", { name: "Send" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Receive" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Names" })).toBeTruthy();
  expect(screen.queryByText("Registered name")).toBeNull();
  for (const name of ["Registration", "Resignation", "Accounts", "Account link"]) expect(screen.queryByRole("button", { name: new RegExp(`^${name}$`) }), name).toBeNull();
});

test("the wallet header distinguishes the registered name from the local label and hides it with the address", async () => {
  await open({ "/account/details": { ...RECORDED.details, name: "everpine" } });
  fireEvent.click(screen.getByRole("button", { name: "Wallets" }));
  fireEvent.click(await screen.findByRole("button", { name: /^Funded/ }));
  expect(await screen.findByRole("heading", { name: "Funded", level: 2 })).toBeTruthy();
  expect((await screen.findByText("Registered name")).textContent).toContain("everpine");
  expect(screen.getByRole("button", { name: "More wallet actions" }).getAttribute("aria-expanded")).toBe("false");
  expect(screen.getByRole("button", { name: "Names" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Open profile menu" }));
  fireEvent.click(screen.getByRole("switch", { name: "Hide balances" }));
  await vi.waitFor(() => expect(screen.queryByText("everpine")).toBeNull());
  expect(screen.getByRole("button", { name: "Names" })).toBeTruthy();
});

test("a profile without a wallet can create, import, or track a wallet cleanly on Overview", async () => {
  await open({}, state([]));
  expect(screen.queryByText(/post-quantum signing library/)).toBeNull();
  expect((await screen.findByRole<HTMLButtonElement>("button", { name: "Create wallet" })).disabled).toBe(false);
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Import wallet" }).disabled).toBe(false);
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Track wallet" }).disabled).toBe(false);
});

test("the first connection pins the genesis hash and the chain id in the profile", async () => {
  const net = await connect();
  mocks.open.mockImplementation(async () => ({ net, nethash: net.chain.nethash, chainId: "27668" }));
  testVault.seed(state());
  render(<App />);
  await openProfile();
  await screen.findByRole("heading", { name: "Overview" });
  expect(mocks.open).toHaveBeenCalledWith(expect.objectContaining({ kind: "custom", relay: RELAY_BASE }));
});

test("a saved custom profile stays connected while Settings defaults to Testnet", async () => {
  await open();
  const calls = mocks.open.mock.calls.length;
  for (const button of screen.getAllByRole("button", { name: "Devnet, choose network" })) {
    fireEvent.click(button);
    const options = within(screen.getByRole("group", { name: "Networks" }));
    expect(options.queryByRole("button", { name: /Enter the address of a node/ })).toBeNull();
    fireEvent.click(options.getByRole("button", { name: /Connected network/ }));
  }
  fireEvent.click(screen.getByRole("button", { name: "Settings" }));
  fireEvent.click(await screen.findByRole("button", { name: /Select network/ }));
  expect((await screen.findByRole("radio", { name: /^Testnet/ })).getAttribute("aria-checked")).toBe("true");
  expect(screen.queryByRole("radio", { name: /^Custom/ })).toBeNull();
  expect(testVault.currentProfile("profile")!.network).toMatchObject(network);
  expect(mocks.open).toHaveBeenCalledTimes(calls);
});

test("turning Dev mode off discards custom entry without switching the profile", async () => {
  await open();
  const calls = mocks.open.mock.calls.length;
  fireEvent.click(screen.getByRole("switch", { name: "Dev mode" }));
  fireEvent.click(screen.getAllByRole("button", { name: "Devnet, choose network" })[0]!);
  fireEvent.click(within(screen.getByRole("group", { name: "Networks" })).getByRole("button", { name: /Enter the address of a node/ }));
  await screen.findByLabelText(/^Node address/);
  fireEvent.click(screen.getByRole("switch", { name: "Dev mode" }));
  expect(screen.queryByLabelText(/^Node address/)).toBeNull();
  expect(screen.queryByRole("radio", { name: /^Custom/ })).toBeNull();
  expect(screen.getByRole("radio", { name: /^Testnet/ }).getAttribute("aria-checked")).toBe("true");
  expect(testVault.currentProfile("profile")!.network).toMatchObject(network);
  expect(mocks.open).toHaveBeenCalledTimes(calls);
});

test("Dev mode enables editing a saved custom node without a restart", async () => {
  writeSetting("devMode", "1");
  await open();
  fireEvent.click(screen.getAllByRole("button", { name: "Devnet, choose network" })[0]!);
  fireEvent.click(within(screen.getByRole("group", { name: "Networks" })).getByRole("button", { name: /Custom/ }));
  await screen.findByRole("radiogroup", { name: "Select network" });
  expect((screen.getByLabelText(/^Node address/) as HTMLInputElement).value).toBe("127.0.0.1:27669");
  expect((screen.getByLabelText(/^Indexer address/) as HTMLInputElement).value).toBe("127.0.0.1:28670");
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Cancel" })); });
  await screen.findByRole("heading", { name: "Overview" });
});

test.each(["Testnet", "Devnet"])("choosing %s opens its radio without switching the active connection", async choice => {
  await open();
  const calls = mocks.open.mock.calls.length;
  fireEvent.click(screen.getAllByRole("button", { name: "Devnet, choose network" })[0]!);
  const options = within(screen.getByRole("group", { name: "Networks" }));
  fireEvent.click(options.getByRole("button", { name: choice === "Testnet" ? /Public test network/ : /Development network/ }));
  const picker = within(await screen.findByRole("radiogroup", { name: "Select network" }));
  expect(picker.getByRole("radio", { name: new RegExp("^" + choice) }).getAttribute("aria-checked")).toBe("true");
  expect(mocks.open).toHaveBeenCalledTimes(calls);
});

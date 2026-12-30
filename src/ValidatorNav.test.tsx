// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { WatchEvent } from "./chainTypes";
import App from "./App";
import { openHeartwood } from "./heartwoodNetwork";
import type { WalletReference } from "./storage";
import { FUNDED_ADDRESS, INDEXER_BASE, RECORDED, RELAY_BASE, replay } from "./test/heartwoodReplay";
import recorded from "./test/validator-answers.json";
import { testVault, unlockFromChooser } from "./test/vaultHarness";

// Only the registered validator wallet offers a dashboard. All network answers use the recording.
const mocks = vi.hoisted(() => ({ open: vi.fn() }));
vi.mock("./network", async original => ({ ...await original<typeof import("./network")>(), openNetwork: mocks.open }));
vi.mock("./profileVault", async original => {
  const { testVault: harness } = await import("./test/vaultHarness");
  return harness.asModule(await original<typeof import("./profileVault")>());
});
const stores = vi.hoisted(() => ({ save: vi.fn(), load: vi.fn(), remove: vi.fn(), removeProfile: vi.fn(), removeAll: vi.fn() }));
vi.mock("./keystores", async original => ({ ...await original<typeof import("./keystores")>(), saveKeystore: stores.save, loadKeystore: stores.load, removeKeystore: stores.remove, removeProfileKeystores: stores.removeProfile, removeAllKeystores: stores.removeAll, keystoresPersist: () => false }));

const network = { kind: "custom", relay: RELAY_BASE, indexer: INDEXER_BASE } as const;
const listed = RECORDED.validators.validators[1]!;
const VALIDATOR_ADDRESS = listed.address;

const wallets: WalletReference[] = [
  { id: "v", name: "Validator wallet", kind: "watch", address: VALIDATOR_ADDRESS, createdAt: "2026-01-01" },
  { id: "p", name: "Plain wallet", kind: "watch", address: FUNDED_ADDRESS, createdAt: "2026-01-01" },
];
const state = (list: WalletReference[]) => ({ theme: "dark" as const, userProfiles: [{ id: "profile", name: "Test profile", createdAt: "2026-01-01", network, currency: "USD" as const, hideBalances: false, selectedWalletId: list[0]?.id ?? null, wallets: list, contacts: [] }] });

/** The recorded answers, with the account of VALIDATOR_ADDRESS a validator under its listed name. */
function answers(extra: Parameters<typeof replay>[0] = {}): Parameters<typeof replay>[0] {
  return {
    "/account/details": (call: { body: Record<string, unknown> }) => {
      const asked = (call.body["account_identifier"] as { address: string }).address;
      return asked === VALIDATOR_ADDRESS ? { ...RECORDED.details, address: asked, validator: { name: listed.name, status: "active" }, ever_validator: true } : { ...RECORDED.details, address: asked };
    },
    "/validator": { ...recorded.seated.record, validator: { ...recorded.seated.record.validator, name: listed.name, address: VALIDATOR_ADDRESS } },
    "/finality/validator": recorded.seated.seat,
    ...extra,
  };
}

async function open(list: WalletReference[], overrides: Parameters<typeof replay>[0] = answers()) {
  const { net } = await openHeartwood(network, replay(overrides).post);
  let report: (event: WatchEvent) => void;
  vi.spyOn(net, "watch").mockImplementation((_filter, handler) => { report = handler; return () => {}; });
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash, chainId: "27668" });
  testVault.seed(state(list));
  render(<App />);
  await unlockFromChooser(/Test profile/);
  await screen.findByRole("heading", { name: "Overview" });
  await screen.findByText(/^Read at block/, { selector: ".connection-note" });
  return { net, nextBlock: () => act(() => report({ type: "block", block: { id: "ab".repeat(32), height: net.height + 1n } })) };
}

beforeEach(() => {
  testVault.reset();
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  for (const store of Object.values(stores)) store.mockResolvedValue(undefined);
  stores.load.mockResolvedValue(null);
});
afterEach(() => { cleanup(); testVault.reset(); vi.clearAllMocks(); vi.unstubAllGlobals(); });

async function showActions(name: string) {
  const heading = await screen.findByRole("heading", { name, level: 2 });
  const wallet = within(heading.closest<HTMLElement>(".wallet-detail-shell")!);
  const more = wallet.getByRole("button", { name: "More wallet actions" });
  if (more.getAttribute("aria-expanded") !== "true") fireEvent.click(more);
  return wallet;
}

async function choose(name: string) {
  const nav = within(screen.getByRole("navigation", { name: "Main navigation" }));
  fireEvent.click(nav.getByRole("button", { name: "Wallets" }));
  fireEvent.click((await screen.findByText(name, { selector: ".wallet-card strong" })).closest("button")!);
  return showActions(name);
}

test("permanent resignation restores voting on the wallet without losing the validator identity", async () => {
  let status = "resigned_temporary";
  const { nextBlock } = await open([{ ...wallets[0]!, kind: "phrase", index: 0 }], answers({
    "/validator/list": { ...RECORDED.validators, next_offset: null, total_count: RECORDED.validators.validators.length },
    "/network/configuration": {
      ...RECORDED.configuration,
      milestone: { ...RECORDED.configuration.milestone, vote: { minEntries: 2, maxEntries: 3, maxBasisPointsPerValidator: 5000 } },
    },
    "/account/details": () => ({
      ...RECORDED.details, address: VALIDATOR_ADDRESS, name: listed.name,
      validator: { name: listed.name, status }, ever_validator: true, vote: [],
    }),
  }));
  const detail = await choose("Validator wallet");
  expect(detail.queryByRole("button", { name: "Start voting" })).toBeNull();
  status = "resigned_permanent";
  nextBlock();
  const vote = await detail.findByRole("button", { name: "Start voting" });
  expect(detail.getByRole("button", { name: "Validator dashboard" })).toBeTruthy();
  fireEvent.click(vote);
  expect(await screen.findByRole("button", { name: "Vote for validators" })).toBeTruthy();
  expect(screen.queryByText("Validator accounts cannot vote.")).toBeNull();
});

test("only the registered wallet's actions open its validator dashboard", async () => {
  await open(wallets);
  expect(screen.queryByRole("group", { name: "My validator" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Validator dashboard" })).toBeNull();
  const detail = await choose("Validator wallet");
  expect(detail.queryByRole("button", { name: /^(Proposal|Start voting|Change Vote)$/ })).toBeNull();
  expect(detail.getByRole("button", { name: "Validator profile" })).toBeTruthy();
  fireEvent.click(detail.getByRole("button", { name: "Validator dashboard" }));
  expect(await screen.findByRole("heading", { name: "Validator", level: 1 })).toBeTruthy();
  const back = within(screen.getByRole("main")).getByRole("button", { name: "Back to wallet" });
  expect(back.textContent).toContain("Back to wallet");
  expect(back.parentElement?.textContent).toContain("Validator wallet");
  expect(screen.queryByRole("combobox", { name: "Wallet" })).toBeNull();
  await waitFor(() => expect(document.body.textContent).toContain(listed.name));
  await screen.findByText("Holds a seat");
});

test("a wallet that is no validator has no Validator page", async () => {
  await open([wallets[1]!]);
  const detail = await choose("Plain wallet");
  expect(detail.queryByRole("button", { name: /^(Proposal|Start voting|Change Vote)$/ })).toBeNull();
  expect(detail.getByRole("button", { name: "Validator profile" })).toBeTruthy();
  expect(detail.queryByRole("button", { name: "Validator dashboard" })).toBeNull();
});

test("switching wallets after leaving a dashboard removes access to the previous wallet's validator", async () => {
  await open(wallets);
  const detail = await choose("Validator wallet");
  fireEvent.click(detail.getByRole("button", { name: "Validator dashboard" }));
  await screen.findByText("Holds a seat");
  fireEvent.click(screen.getByRole("button", { name: "Back to wallet" }));
  const side = within(await screen.findByRole("complementary", { name: "Your wallets" }));
  fireEvent.click(side.getByText("Plain wallet").closest("button")!);
  const plain = await showActions("Plain wallet");
  expect(plain.queryByRole("button", { name: "Validator dashboard" })).toBeNull();
  fireEvent.click(plain.getByRole("button", { name: "Validator profile" }));
  await screen.findByText("Not registered");
});

test("the dashboard falls back to the profile if a fresh network read no longer reports this validator", async () => {
  const { net, nextBlock } = await open(wallets);
  const detail = await choose("Validator wallet");
  fireEvent.click(detail.getByRole("button", { name: "Validator dashboard" }));
  await screen.findByText("Holds a seat");
  const get = net.accounts.get.bind(net.accounts);
  vi.spyOn(net.accounts, "get").mockImplementation(async address => ({ ...await get(address), validatorName: undefined }));
  nextBlock();
  expect(await screen.findByRole("heading", { name: "Validator profile", level: 1 })).toBeTruthy();
  expect(screen.queryByRole("heading", { name: "Validator", level: 1 })).toBeNull();
  await screen.findByText("Not registered");
});

test("the wallet's validator profile is separate from the personal profile and opens the dashboard", async () => {
  await open(wallets);
  expect(screen.getByRole("button", { name: "Profile" })).toBeTruthy();
  const detail = await choose("Validator wallet");
  fireEvent.click(detail.getByRole("button", { name: "Validator profile" }));
  await screen.findByRole("heading", { name: "Validator profile", level: 1 });
  fireEvent.click(await screen.findByRole("button", { name: "Open the Validator page" }));
  expect(await screen.findByRole("heading", { name: "Validator", level: 1 })).toBeTruthy();
});

test("Back and Alt+Left walk the same wallet and page history without leaving the app", async () => {
  await open(wallets);
  const back = screen.getByRole<HTMLButtonElement>("button", { name: "Back to previous page" });
  expect(back.disabled).toBe(true);
  const altLeft = () => fireEvent.keyDown(window, { altKey: true, key: "ArrowLeft" });
  expect(altLeft()).toBe(false);

  await choose("Validator wallet");
  const side = within(screen.getByRole("complementary", { name: "Your wallets" }));
  fireEvent.click(side.getByText("Plain wallet").closest("button")!);
  const detail = await showActions("Plain wallet");
  fireEvent.click(detail.getByRole("button", { name: "Validator profile" }));
  await screen.findByText("Not registered");
  fireEvent.click(screen.getByRole("button", { name: "Contacts" }));
  fireEvent.click(screen.getByRole("button", { name: "Contacts" }));
  expect(back.disabled).toBe(false);
  fireEvent.keyDown(window, { key: "ArrowLeft" });
  fireEvent.keyDown(window, { altKey: true, ctrlKey: true, key: "ArrowLeft" });
  fireEvent.keyDown(window, { altKey: true, key: "ArrowLeft", repeat: true });
  expect(screen.getByRole("heading", { level: 1, name: "Contacts" })).toBeTruthy();

  fireEvent.click(back);
  await screen.findByText("Not registered");
  expect(screen.getByText("Plain wallet", { selector: ".wallet-trail-identity strong" })).toBeTruthy();
  expect(altLeft()).toBe(false);
  expect(await screen.findByRole("heading", { name: "Plain wallet", level: 2 })).toBeTruthy();
  fireEvent.click(back);
  const validator = await showActions("Validator wallet");
  expect(validator.getByRole("button", { name: "Validator dashboard" })).toBeTruthy();
  expect(altLeft()).toBe(false);
  expect(await screen.findByRole("heading", { name: "Wallets", level: 1 })).toBeTruthy();
  fireEvent.click(back);
  await screen.findByRole("heading", { name: "Overview", level: 1 });
  expect(back.disabled).toBe(true);
  expect(altLeft()).toBe(false);
  expect(screen.getByRole("heading", { name: "Overview", level: 1 })).toBeTruthy();
});

test("Back exits a wallet action first without saving or adding the action to history", async () => {
  await open(wallets);
  const detail = await choose("Validator wallet");
  fireEvent.click(detail.getByRole("button", { name: "Rename wallet" }));
  fireEvent.change(await screen.findByLabelText(/^Wallet name/), { target: { value: "Unsaved" } });
  fireEvent.keyDown(window, { key: "ArrowLeft", altKey: true });
  await screen.findByRole("heading", { name: "Validator wallet", level: 2 });
  expect(screen.queryByDisplayValue("Unsaved")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Back to previous page" }));
  await screen.findByRole("heading", { name: "Wallets", level: 1 });
});

test("wallet setup offers Back and Lock now without adding the import form to history", async () => {
  await open(wallets);
  fireEvent.click(screen.getByRole("button", { name: "Wallets" }));
  const startImport = async () => {
    fireEvent.click(screen.getByRole("button", { name: "Add wallet" }));
    fireEvent.click(await screen.findByRole("button", { name: /^Import/ }));
    await screen.findByLabelText("Word 1 of 24");
  };
  await startImport();
  fireEvent.keyDown(window, { altKey: true, key: "ArrowLeft" });
  await screen.findByRole("heading", { name: "Wallets", level: 1 });
  await startImport();
  fireEvent.click(screen.getByRole("button", { name: "Lock now" }));
  await screen.findByRole("button", { name: "Unlock profile" });
  expect(screen.queryByRole("button", { name: "Back to previous page" })).toBeNull();
  expect(screen.queryByLabelText("Word 1 of 24")).toBeNull();
  expect(testVault.isUnlocked()).toBe(false);
});

test("returning from the directory restores the selected wallet tab", async () => {
  await open(wallets);
  const wallet = await choose("Plain wallet");
  fireEvent.click(wallet.getByRole("button", { name: "Validators" }));
  fireEvent.click(wallet.getByRole("button", { name: "Open Validators" }));
  await screen.findByRole("heading", { name: "Validators", level: 1 });
  fireEvent.click(screen.getByRole("button", { name: "Back to previous page" }));
  await screen.findByRole("heading", { name: "This wallet's vote" });
  const tabs = within(screen.getByRole("navigation", { name: "Wallet sections" }));
  expect(tabs.getByRole("button", { name: "Validators" }).getAttribute("aria-pressed")).toBe("true");
});

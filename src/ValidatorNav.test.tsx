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
  await screen.findByText("This wallet's account is not a validator.");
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
  await screen.findByText("This wallet's account is not a validator.");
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

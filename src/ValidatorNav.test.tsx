// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { Network } from "./chainTypes";
import App from "./App";
import { openHeartwood } from "./heartwoodNetwork";
import type { WalletReference } from "./storage";
import { FUNDED_ADDRESS, INDEXER_BASE, RECORDED, RELAY_BASE, replay } from "./test/heartwoodReplay";
import recorded from "./test/validator-answers.json";
import { testVault, unlockFromChooser } from "./test/vaultHarness";

// The Validator page is in the sidebar for a wallet whose account is a registered validator and for no other, and it
// stays only while the selected wallet is one. The network is the recorded one, with one account made a validator.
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

async function open(list: WalletReference[], overrides: Parameters<typeof replay>[0] = answers()): Promise<Network> {
  const { net } = await openHeartwood(network, replay(overrides).post);
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash, chainId: "27668" });
  testVault.seed(state(list));
  render(<App />);
  await unlockFromChooser(/Test profile/);
  await screen.findByRole("heading", { name: "Overview" });
  return net;
}

beforeEach(() => {
  testVault.reset();
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  for (const store of Object.values(stores)) store.mockResolvedValue(undefined);
  stores.load.mockResolvedValue(null);
});
afterEach(() => { cleanup(); testVault.reset(); vi.clearAllMocks(); vi.unstubAllGlobals(); });

const myValidator = () => within(screen.getByRole("group", { name: "My validator" }));
const items = () => myValidator().getAllByRole("button").map(button => button.getAttribute("aria-label") ?? button.textContent);

test("the Validator page is in the sidebar for a wallet whose account is a validator, and opens", async () => {
  await open(wallets);
  await waitFor(() => expect(myValidator().getByRole("button", { name: "Validator" })).toBeTruthy());
  expect(items().map(item => item?.replace(/^My validator: /, ""))).toEqual(["Validator", "Proposal", "Profile"]);
  fireEvent.click(myValidator().getByRole("button", { name: "Validator" }));
  expect(await screen.findByRole("heading", { name: "Validator", level: 1 })).toBeTruthy();
  expect([...document.querySelectorAll(".breadcrumb > span")].map(span => span.textContent).slice(-2)).toEqual(["My validator", "Validator"]);
  await waitFor(() => expect(document.body.textContent).toContain(listed.name));
  await screen.findByText("Holds a seat");
});

test("a wallet that is no validator has no Validator page", async () => {
  await open([wallets[1]!]);
  await screen.findByText(/^Read at block/, { selector: ".connection-note" });
  expect(items()).toEqual(["Proposal", "Profile"]);
});

test("choosing a wallet that is no validator while the page is open takes the holder to the Profile page", async () => {
  await open(wallets);
  await waitFor(() => expect(myValidator().getByRole("button", { name: "Validator" })).toBeTruthy());
  fireEvent.click(myValidator().getByRole("button", { name: "Validator" }));
  await screen.findByText("Holds a seat");
  fireEvent.change(within(document.querySelector(".validator-panel") as HTMLElement).getByLabelText("Wallet"), { target: { value: "p" } });
  expect(await screen.findByRole("heading", { name: "Profile", level: 1 })).toBeTruthy();
  expect(screen.queryByRole("heading", { name: "Validator", level: 1 })).toBeNull();
  await waitFor(() => expect(items().map(item => item?.replace(/^My validator: /, ""))).toEqual(["Proposal", "Profile"]));
});

test("the Profile page offers the Validator page for a validator", async () => {
  await open(wallets);
  await waitFor(() => expect(myValidator().getByRole("button", { name: "Profile" })).toBeTruthy());
  fireEvent.click(myValidator().getByRole("button", { name: "Profile" }));
  fireEvent.click(await screen.findByRole("button", { name: "Open the Validator page" }));
  expect(await screen.findByRole("heading", { name: "Validator", level: 1 })).toBeTruthy();
});

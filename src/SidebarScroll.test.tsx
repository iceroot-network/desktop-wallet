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

// The sidebar's list scrolls on its own: it says when items are hidden above and below, the arrow keys, Home and End move
// between its items, and a page opens at its top. jsdom lays nothing out, so the list's size is given to it here.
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


const LIST = { client: 300, scroll: 700 };
beforeEach(() => {
  const isList = (element: Element) => element.tagName === "NAV" && element.getAttribute("aria-label") === "Main navigation";
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(function (this: HTMLElement) { return isList(this) ? LIST.client : 0; });
  vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockImplementation(function (this: HTMLElement) { return isList(this) ? LIST.scroll : 0; });
});
const wrap = () => document.querySelector(".sidebar-nav") as HTMLElement;
const list = () => screen.getByRole("navigation", { name: "Main navigation" });

test("the list says that items follow while it is at its top, and what is hidden above once it is scrolled", async () => {
  await open(wallets);
  await waitFor(() => expect(wrap().hasAttribute("data-more-below")).toBe(true));
  expect(wrap().hasAttribute("data-more-above")).toBe(false);
  list().scrollTop = 150;
  fireEvent.scroll(list());
  await waitFor(() => expect(wrap().hasAttribute("data-more-above")).toBe(true));
  expect(wrap().hasAttribute("data-more-below")).toBe(true);
  list().scrollTop = 400;
  fireEvent.scroll(list());
  await waitFor(() => expect(wrap().hasAttribute("data-more-below")).toBe(false));
  expect(wrap().hasAttribute("data-more-above")).toBe(true);
  // The fades are decoration: they are out of the accessibility tree and take no focus.
  for (const fade of Array.from(document.querySelectorAll(".nav-fade"))) expect(fade.getAttribute("aria-hidden")).toBe("true");
});

test("the arrow keys, Home and End move the focus between the items of the list", async () => {
  await open(wallets);
  const buttons = within(list()).getAllByRole("button");
  expect(buttons.map(button => button.getAttribute("aria-label"))).toEqual(["Overview", "Wallets", "Contacts", "Validators"]);
  buttons[0]!.focus();
  fireEvent.keyDown(buttons[0]!, { key: "ArrowDown" });
  expect(document.activeElement).toBe(buttons[1]);
  fireEvent.keyDown(buttons[1]!, { key: "ArrowUp" });
  expect(document.activeElement).toBe(buttons[0]);
  fireEvent.keyDown(buttons[0]!, { key: "End" });
  expect(document.activeElement).toBe(buttons[buttons.length - 1]);
  fireEvent.keyDown(buttons[buttons.length - 1]!, { key: "ArrowDown" });
  expect(document.activeElement).toBe(buttons[buttons.length - 1]);
  fireEvent.keyDown(buttons[buttons.length - 1]!, { key: "Home" });
  expect(document.activeElement).toBe(buttons[0]);
  // A key with a modifier is the browser's or the system's.
  fireEvent.keyDown(buttons[0]!, { key: "ArrowDown", altKey: true });
  expect(document.activeElement).toBe(buttons[0]);
});

test("a page opens at its top, and the open item is scrolled into view in the list", async () => {
  await open(wallets);
  const content = document.querySelector("main.content") as HTMLElement;
  content.scrollTop = 240;
  const item = within(list()).getByRole("button", { name: "Contacts" });
  const rect = (top: number, height: number) => () => ({ top, bottom: top + height, height, left: 0, right: 0, width: 0, x: 0, y: top, toJSON: () => ({}) }) as DOMRect;
  list().getBoundingClientRect = rect(100, 300);
  item.getBoundingClientRect = rect(520, 40);
  fireEvent.click(item);
  await screen.findByRole("heading", { name: "Contacts", level: 1 });
  expect(content.scrollTop).toBe(0);
  await waitFor(() => expect(list().scrollTop).toBeGreaterThan(0));
});

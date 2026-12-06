// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import axe from "axe-core";
import type { Network } from "./chainTypes";
import App from "./App";
import { markReminded } from "./NoWallet";
import { Onboarding } from "./ProfileScreens";
import { recordedAddresses, recordedNetwork } from "./test/replay";

// The app opens its network with openNetwork and keeps its state with storage.ts; both are replaced
// here, the network by the recorded devnet and the state file by a stub.
const mocks = vi.hoisted(() => ({ open: vi.fn(), load: vi.fn(), save: vi.fn() }));
vi.mock("./network", async original => ({ ...await original<typeof import("./network")>(), openNetwork: mocks.open }));
vi.mock("./storage", async original => ({ ...await original<typeof import("./storage")>(), loadAppState: mocks.load, saveAppState: mocks.save }));

let net: Network;
beforeEach(async () => {
  markReminded();
  ({ net } = await recordedNetwork());
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  const [address] = recordedAddresses();
  mocks.load.mockResolvedValue({ version: 2, theme: "light", userProfiles: [{ id: "profile", name: "Test profile", createdAt: "2026-01-01", network: { kind: "custom", relay: "http://127.0.0.1:27669/api" }, currency: "USD", hideBalances: false, selectedWalletId: "wallet", wallets: [{ id: "wallet", name: "Watched", kind: "watch", address, createdAt: "2026-01-01" }], contacts: [] }] });
  mocks.save.mockResolvedValue(undefined);
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
});
afterEach(() => { cleanup(); vi.clearAllMocks(); vi.unstubAllGlobals(); });

/**
 * The accessibility violations axe finds on what is on the page now, as readable lines. Colour contrast is not
 * checked here, since jsdom computes no layout or cascade: designContrast.test.ts holds the token pairs to 4.5:1.
 * The `region` rule is left out as well, since a test renders a screen without the page around it.
 */
async function violations(): Promise<string[]> {
  const result = await axe.run(document.body, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } });
  return result.violations.map(item => `${item.id} (${item.impact}): ${item.nodes.map(node => node.target.join(" ")).join("; ")}`);
}

test("the profile chooser has no accessibility violations", async () => {
  render(<App />);
  await screen.findByText("Test profile");
  expect(await violations()).toEqual([]);
});

test("the first steps of a new profile, and a consent dialog, have none", async () => {
  render(<Onboarding theme="light" onFinish={async () => {}} onBack={() => {}} />);
  expect(await violations()).toEqual([]);
  fireEvent.click(screen.getByRole("button", { name: "Terms of Use" }));
  expect(await violations()).toEqual([]);
  fireEvent.click(screen.getByRole("button", { name: "I agree" }));
  fireEvent.change(screen.getByLabelText("Profile name"), { target: { value: "Savings" } });
  fireEvent.click(screen.getByRole("button", { name: /^Continue$/ }));
  await screen.findByRole("heading", { name: "Make it yours." });
  expect(await violations()).toEqual([]);
});

test("the connected overview, wallets, settings and network pages have none", async () => {
  render(<App />);
  fireEvent.click((await screen.findByText("Test profile")).closest("button")!);
  await screen.findByRole("button", { name: /^Connection status: ?Live$/ });
  expect(await violations()).toEqual([]);
  for (const name of ["Wallets", "Assets", "Settings"]) {
    fireEvent.click(screen.getAllByRole("button", { name })[0]!);
    await screen.findByRole("heading", { level: 1, name: new RegExp(name === "Settings" ? "Settings" : name) });
    expect(await violations(), name).toEqual([]);
  }
  fireEvent.click(screen.getByRole("button", { name: /Select network/ }));
  await screen.findByRole("heading", { name: "Select network" });
  expect(await violations()).toEqual([]);
});

test("the check itself finds a violation", async () => {
  render(<img src="/x.png" />);
  expect((await violations()).join()).toContain("image-alt");
});

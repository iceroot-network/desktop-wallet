// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import axe from "axe-core";
import type { Network } from "./chainTypes";
import App from "./App";
import { Onboarding } from "./ProfileScreens";
import { recordedAddresses, recordedNetwork } from "./test/replay";
import { testVault, unlockFromChooser } from "./test/vaultHarness";

// The app opens its network with openNetwork and keeps its profiles in profileVault.ts; both are
// replaced here, the network by the recorded devnet and the vaults by the in-memory harness.
const mocks = vi.hoisted(() => ({ open: vi.fn() }));
vi.mock("./network", async original => ({ ...await original<typeof import("./network")>(), openNetwork: mocks.open }));
vi.mock("./profileVault", async original => {
  const { testVault: harness } = await import("./test/vaultHarness");
  return harness.asModule(await original<typeof import("./profileVault")>());
});

let net: Network;
beforeEach(async () => {
  testVault.reset();
  ({ net } = await recordedNetwork());
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  const [address] = recordedAddresses();
  testVault.seed({
    theme: "light",
    userProfiles: [{
      id: "profile",
      name: "Test profile",
      createdAt: "2026-01-01",
      network: { kind: "custom", relay: "http://127.0.0.1:27669/api" },
      currency: "USD",
      hideBalances: false,
      selectedWalletId: "wallet",
      wallets: [{ id: "wallet", name: "Watched", kind: "watch", address, createdAt: "2026-01-01" }],
      contacts: [],
    }],
  });
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
});
afterEach(() => { cleanup(); testVault.reset(); vi.clearAllMocks(); vi.unstubAllGlobals(); });

/**
 * The accessibility violations axe finds on what is on the page now, as readable lines. Colour contrast is not
 * checked here, since jsdom computes no layout or cascade: designContrast.test.ts holds the token pairs to 4.5:1.
 * The `region` rule is left out as well, since a test renders a screen without the page around it.
 */
async function violations(): Promise<string[]> {
  const result = await axe.run(document.body, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } });
  return result.violations.map(item => `${item.id} (${item.impact}): ${item.nodes.map(node => node.target.join(" ")).join("; ")}`);
}

test("the profile chooser and unlock screen have no accessibility violations", async () => {
  render(<App />);
  const tile = (await screen.findByText("Test profile")).closest("button")!;
  expect(await violations()).toEqual([]);
  fireEvent.click(tile);
  await screen.findByRole("button", { name: "Unlock profile" });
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
  await unlockFromChooser("Test profile");
  await screen.findByRole("button", { name: /^Connection status: ?Live$/ });
  expect(await violations()).toEqual([]);
  for (const name of ["Wallets", "Assets", "Profile", "Settings"]) {
    if (name === "Assets") {
      fireEvent.click(await screen.findByRole("button", { name: /^Watched/ }));
      expect(await violations(), "Wallet detail").toEqual([]);
    }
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

// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { Network } from "./chainTypes";
import App from "./App";
import { APP_VERSION } from "./appVersion";
import { NodeUnavailable } from "./test/chainErrors";
import { TEST_ROOT_URL, isTestNetwork } from "./testRoot";
import { recordedAddresses, recordedNetwork } from "./test/replay";
import type { WalletView } from "./walletData";
import { ZeroBalanceNote } from "./WalletPages";
import { testVault, unlockFromChooser } from "./test/vaultHarness";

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
    theme: "dark",
    userProfiles: [{
      id: "profile",
      name: "Test profile",
      createdAt: "2026-01-01",
      network: { kind: "custom", relay: "http://127.0.0.1:27669/api" },
      currency: "EUR",
      hideBalances: false,
      selectedWalletId: "wallet",
      wallets: [{ id: "wallet", name: "Watched", kind: "watch", address, createdAt: "2026-01-01" }],
      contacts: [],
    }],
  });
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
});
afterEach(() => { cleanup(); testVault.reset(); vi.clearAllMocks(); vi.unstubAllGlobals(); });

async function openProfile() {
  render(<App />);
  await unlockFromChooser("Test profile");
}

test("Settings offers no display currency, keeps the stored one, and shows the version", async () => {
  await openProfile();
  await screen.findByRole("button", { name: /^Connection status: ?Live$/ });
  fireEvent.click(screen.getByRole("button", { name: "Settings" }));
  await screen.findByRole("heading", { name: "Display & privacy" });
  expect(screen.queryByText("Display currency")).toBeNull();
  expect(screen.queryByRole("combobox", { name: "Display currency" })).toBeNull();
  expect(screen.getByRole("heading", { name: "About" })).toBeTruthy();
  expect(screen.getByText(`Version ${APP_VERSION}`)).toBeTruthy();
  // The field stays in the saved profile: a save from this page writes it as it was.
  fireEvent.click(screen.getByRole("switch", { name: "Hide balances" }));
  await vi.waitFor(() => expect(testVault.mocks.save).toHaveBeenCalledWith(expect.objectContaining({ currency: "EUR", hideBalances: true })));
});

test("with no connection the overview shows no dash and no currency in place of a balance", async () => {
  mocks.open.mockRejectedValue(new NodeUnavailable("no relay answered"));
  await openProfile();
  await screen.findByText("Network connection unavailable");
  expect(document.querySelector(".portfolio-copy h2")).toBeNull();
  expect(document.querySelector(".portfolio-copy")!.textContent).not.toMatch(/USD|EUR/);
});

test("with no connection, opening Send shows a clear offline state instead of a blank screen", async () => {
  const [address] = recordedAddresses();
  const base = testVault.currentProfile("profile")!;
  testVault.seed({ theme: "dark", userProfiles: [{ ...base, wallets: [{ id: "wallet", name: "Main", kind: "phrase", address, index: 0, createdAt: "2026-01-01" }] }] });
  mocks.open.mockRejectedValue(new NodeUnavailable("no relay answered"));
  await openProfile();
  await screen.findByText("Network connection unavailable");
  fireEvent.click(screen.getByRole("button", { name: "Wallets" }));
  fireEvent.click(await screen.findByRole("button", { name: /^Main/ }));
  fireEvent.click(await screen.findByRole("button", { name: "Send" }));
  expect(await screen.findByRole("heading", { name: "Send unavailable" })).toBeTruthy();
  expect(screen.getByText("Connect to the confirmed network to send a transfer.")).toBeTruthy();
});

test("the assets page says that creating assets is not in this version", async () => {
  await openProfile();
  await screen.findByRole("button", { name: /^Connection status: ?Live$/ });
  fireEvent.click(screen.getByRole("button", { name: "Wallets" }));
  fireEvent.click(await screen.findByRole("button", { name: /^Watched/ }));
  fireEvent.click(await screen.findByRole("button", { name: "Assets" }));
  expect((await screen.findAllByText("Native assets are made and managed from a wallet that can sign.")).length).toBeGreaterThan(0);
});

const wallet = (balance: bigint) => ({ balance } as unknown as WalletView);
const chain = (name: string): Network => ({ ...net, chain: { ...net.chain, name } });

test("the zero-balance line shows on a test network for an empty wallet only, and gives no address until one is set", () => {
  expect(TEST_ROOT_URL).toBeNull();
  const { container, rerender } = render(<ZeroBalanceNote net={chain("devnet")} wallet={wallet(0n)} />);
  expect(container.textContent).toBe("This wallet holds no test ROOT yet.");
  expect(container.querySelector("code")).toBeNull();
  rerender(<ZeroBalanceNote net={chain("testnet")} wallet={wallet(0n)} />);
  expect(container.textContent).toBe("This wallet holds no test ROOT yet.");
  rerender(<ZeroBalanceNote net={chain("devnet")} wallet={wallet(1n)} />);
  expect(container.textContent).toBe("");
  rerender(<ZeroBalanceNote net={chain("mainnet")} wallet={wallet(0n)} />);
  expect(container.textContent).toBe("");
  rerender(<ZeroBalanceNote net={chain("devnet")} wallet={wallet(0n)} hidden />);
  expect(container.textContent).toBe("");
  expect(isTestNetwork("devnet-3")).toBe(true);
  expect(isTestNetwork(undefined)).toBe(false);
});

test("once the address is set, the zero-balance line names it", () => {
  const { container } = render(<ZeroBalanceNote net={chain("testnet")} wallet={wallet(0n)} url="https://iceroot.example/test-root" />);
  expect(container.textContent).toBe("This wallet holds no test ROOT yet. How to get some is explained at https://iceroot.example/test-root.");
  expect(container.querySelector("code")!.textContent).toBe("https://iceroot.example/test-root");
});

test("an empty wallet on the connected devnet shows the line on the assets page", async () => {
  // An address the chain has never seen: no balance.
  const [, unseen] = recordedAddresses();
  const base = testVault.currentProfile("profile")!;
  testVault.seed({ theme: "dark", userProfiles: [{ ...base, wallets: [{ ...base.wallets[0], address: unseen }] }] });
  await openProfile();
  await screen.findByRole("button", { name: /^Connection status: ?Live$/ });
  fireEvent.click(screen.getByRole("button", { name: "Wallets" }));
  fireEvent.click(await screen.findByRole("button", { name: /^Watched/ }));
  fireEvent.click(await screen.findByRole("button", { name: "Assets" }));
  await screen.findAllByText("Native assets are made and managed from a wallet that can sign.");
  expect(screen.getAllByText(/This wallet holds no test ROOT yet\./).length).toBeGreaterThan(0);
});

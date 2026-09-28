// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { NodeUnavailable, type Network } from "@iceroot-network/sdk";
import App from "./App";
import { defaultNetwork } from "./network";
import { formatAmount } from "./walletData";
import { recordedAddresses, recordedNetwork } from "./test/replay";

// The app opens its network with openNetwork and keeps its state with storage.ts; both are
// replaced here: the network by the recorded devnet, the state file by a stub.
const mocks = vi.hoisted(() => ({ open: vi.fn(), load: vi.fn(), save: vi.fn() }));
vi.mock("./network", async original => ({ ...await original<typeof import("./network")>(), openNetwork: mocks.open }));
vi.mock("./storage", async original => ({ ...await original<typeof import("./storage")>(), loadAppState: mocks.load, saveAppState: mocks.save }));

let net: Network;
beforeEach(async () => {
  ({ net } = await recordedNetwork());
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  const [address] = recordedAddresses();
  mocks.load.mockResolvedValue({ version: 2, theme: "dark", userProfiles: [{ id: "profile", name: "Test profile", createdAt: "2026-01-01", network: defaultNetwork, currency: "USD", hideBalances: false, selectedWalletId: "wallet", wallets: [{ id: "wallet", name: "Watched", kind: "watch", address, createdAt: "2026-01-01" }], contacts: [] }] });
  mocks.save.mockResolvedValue(undefined);
});
afterEach(() => { cleanup(); vi.clearAllMocks(); vi.unstubAllGlobals(); });

test("opens a profile, pins the devnet identity and shows the balance the node reports", async () => {
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  render(<App />);
  fireEvent.click((await screen.findByText("Test profile")).closest("button")!);
  await screen.findByRole("button", { name: /^Connection status: ?Live$/ });

  const [address] = recordedAddresses();
  const balance = formatAmount(net, (await net.accounts.get(address)).balances[0]?.amount ?? 0n);
  expect((await screen.findAllByText(balance)).length).toBeGreaterThan(0);
  // First contact: the node's identity is kept with the profile.
  expect(mocks.save).toHaveBeenCalledWith(expect.objectContaining({ userProfiles: [expect.objectContaining({ network: { ...defaultNetwork, nethash: net.chain.nethash } })] }));

  // A watch-only wallet can be read but never signs.
  fireEvent.click(within(screen.getByRole("navigation", { name: "Main navigation" })).getByRole("button", { name: "Send" }));
  await screen.findByText("Watched cannot send");
});

test("a node that does not answer shows an error and a retry, never a balance", async () => {
  mocks.open.mockRejectedValue(new NodeUnavailable("no relay answered"));
  render(<App />);
  fireEvent.click((await screen.findByText("Test profile")).closest("button")!);
  await screen.findByText("The network is unavailable. Try again in a moment.");
  expect(screen.queryByRole("button", { name: /^Connection status: ?Live$/ })).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  await screen.findByText("The network is unavailable. Try again in a moment.");
  expect(mocks.open).toHaveBeenCalledTimes(2);
});

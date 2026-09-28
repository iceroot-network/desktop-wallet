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

/** The value of one fact on the Connection page. */
function fact(label: string): string {
  return screen.getByText(label, { selector: "dt" }).closest("div")?.querySelector("dd")?.textContent ?? "";
}

test("the connection chip opens the relay, the pinned identity, the height and the last error", async () => {
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  render(<App />);
  fireEvent.click((await screen.findByText("Test profile")).closest("button")!);
  fireEvent.click(await screen.findByRole("button", { name: /^Connection status: ?Live$/ }));

  await screen.findByRole("heading", { name: "Live" });
  expect(fact("Relay")).toBe(defaultNetwork.relay);
  expect(fact("Chain identity")).toBe(net.chain.nethash);
  // The height of the last read, which the app made through this same network.
  await vi.waitFor(() => expect(fact("Block height")).toBe(Number(net.height).toLocaleString("en")));
  expect(fact("Last error")).toBe("None");
});

test("a failed connection reads as offline, with its error on the connection page", async () => {
  mocks.open.mockRejectedValue(new NodeUnavailable("no relay answered"));
  render(<App />);
  fireEvent.click((await screen.findByText("Test profile")).closest("button")!);
  fireEvent.click(await screen.findByRole("button", { name: /^Connection status: ?Offline$/ }));

  await screen.findByRole("heading", { name: "Offline" });
  expect(fact("Relay")).toBe(defaultNetwork.relay);
  expect(fact("Chain identity")).toBe("Pinned on first connection");
  expect(fact("Block height")).toBe("Not read yet");
  expect(fact("Last error")).toContain("The network is unavailable. Try again in a moment.");
});

test("a profile without a wallet opens the welcome step, whose import leads to the wallet import", async () => {
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  mocks.load.mockResolvedValue({ version: 2, theme: "dark", userProfiles: [{ id: "empty", name: "Empty profile", createdAt: "2026-01-01", network: defaultNetwork, currency: "USD", hideBalances: false, selectedWalletId: null, wallets: [], contacts: [] }] });
  render(<App />);
  fireEvent.click((await screen.findByText("Empty profile")).closest("button")!);
  await screen.findByRole("heading", { name: /Welcome to IceRoot, Empty profile/ });
  expect(screen.getByRole("button", { name: /Import an existing wallet/ })).toHaveProperty("disabled", false);

  fireEvent.click(screen.getByRole("button", { name: /Import an existing wallet/ }));
  await screen.findByLabelText(/^Recovery phrase/);
});

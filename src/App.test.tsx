// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { StrictMode } from "react";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { Keys, Link, Mnemonic, NetworkMismatch, NodeUnavailable, type Network, type VoteEntry, type WatchEvent } from "@iceroot-network/sdk";
import { armor, encrypt } from "@iceroot-network/sdk/keystore";
import { VoteSnapshot } from "@iceroot-network/sdk/vote";
import App, { DESCRIPTION_GAP_PX } from "./App";
import { LOCK_MINUTES, lockMs } from "./autoLock";
import { DESCRIPTION_DELAY_MS } from "./DescribedButton";
import { anyOpen, lockAll, openNewWallet, subscribeLocks } from "./keys";
import { defaultNetwork } from "./network";
import { STATUS_WORDS, formatAmount, loadWalletData } from "./walletData";
import { markReminded } from "./NoWallet";
import { choose, keepSelection } from "./voteModes";
import { blockEvent, recordedAddresses, recordedNetwork, switchableNetwork } from "./test/replay";
import { loadSheet, reachable, reaches } from "./test/stylesheets";

// The app opens its network with openNetwork and keeps its state with storage.ts; both are
// replaced here: the network by the recorded devnet, the state file by a stub.
const mocks = vi.hoisted(() => ({ open: vi.fn(), load: vi.fn(), save: vi.fn() }));
vi.mock("./network", async original => ({ ...await original<typeof import("./network")>(), openNetwork: mocks.open }));
vi.mock("./storage", async original => ({ ...await original<typeof import("./storage")>(), loadAppState: mocks.load, saveAppState: mocks.save }));
// Keystore files are replaced too, so each test can see which were written or removed, and when.
const stores = vi.hoisted(() => ({ save: vi.fn(), load: vi.fn(), remove: vi.fn(), removeProfile: vi.fn(), removeAll: vi.fn() }));
// Whether keystores outlive the page, as in the desktop app (keystores.ts, `keystoresPersist`): off
// unless a test turns it on. Kept apart from `stores`, whose members all resolve to a promise.
const persist = vi.hoisted(() => ({ on: false }));
vi.mock("./keystores", async original => ({ ...await original<typeof import("./keystores")>(), saveKeystore: stores.save, loadKeystore: stores.load, removeKeystore: stores.remove, removeProfileKeystores: stores.removeProfile, removeAllKeystores: stores.removeAll, keystoresPersist: () => persist.on }));
// `readSnapshot` (VoteSnapshot.fromNode) looks up each validator's first block, which the
// recording does not hold. It reads the node as it is, unless a test gives the snapshot instead.
const votes = vi.hoisted(() => ({ readSnapshot: vi.fn() }));
vi.mock("./voteModes", async original => ({ ...await original<typeof import("./voteModes")>(), readSnapshot: votes.readSnapshot }));

let net: Network;
beforeEach(async () => {
  // These tests sign on the legacy devnet, which only a build with the classical signing flag does.
  vi.stubEnv("VITE_CLASSICAL_SIGNING", "1");
  // The daily reminder to add a wallet counts as shown, so only its own test sees it.
  markReminded();
  ({ net } = await recordedNetwork());
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  const [address] = recordedAddresses();
  mocks.load.mockResolvedValue({ version: 2, theme: "dark", userProfiles: [{ id: "profile", name: "Test profile", createdAt: "2026-01-01", network: defaultNetwork, currency: "USD", hideBalances: false, selectedWalletId: "wallet", wallets: [{ id: "wallet", name: "Watched", kind: "watch", address, createdAt: "2026-01-01" }], contacts: [] }] });
  mocks.save.mockResolvedValue(undefined);
  for (const store of Object.values(stores)) store.mockResolvedValue(undefined);
  stores.load.mockResolvedValue(null);
  votes.readSnapshot.mockImplementation((await vi.importActual<typeof import("./voteModes")>("./voteModes")).readSnapshot);
});
afterEach(() => { cleanup(); vi.unstubAllEnvs(); vi.clearAllMocks(); vi.unstubAllGlobals(); persist.on = false; });

test("shows only the load error when the local wallet data is refused", async () => {
  mocks.load.mockRejectedValue(new Error("Invalid wallet reference. Existing data was not changed."));
  render(<App />);
  await screen.findByText("Wallet data could not be opened.");
  // The profile chooser, whose controls save and remove, stays closed.
  expect(screen.queryByRole("button", { name: /Create profile/ })).toBeNull();
  expect(screen.getByText(/Invalid wallet reference/)).toBeTruthy();
});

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

  // A tracked address alone signs nothing: Send and Receive stay out of the navigation.
  const main = within(screen.getByRole("navigation", { name: "Main navigation" }));
  expect(main.queryByRole("button", { name: "Send" })).toBeNull();
  expect(main.queryByRole("button", { name: "Receive" })).toBeNull();
  expect(main.getByRole("button", { name: "Contacts" })).toBeTruthy();
});

/** The connection banner's text while the wallet waits for the node. */
const NOT_CONNECTED = "The wallet couldn't connect to the IceRoot network. Check that the IceRoot node is running and your network connection is active. The wallet reconnects automatically when it responds.";

/** Loads the test profile with `nethash` pinned, as after its first connection. */
function loadPinnedProfile(nethash: string) {
  const [address] = recordedAddresses();
  mocks.load.mockResolvedValue({ version: 2, theme: "dark", userProfiles: [{ id: "profile", name: "Test profile", createdAt: "2026-01-01", network: { ...defaultNetwork, nethash }, currency: "USD", hideBalances: false, selectedWalletId: "wallet", wallets: [{ id: "wallet", name: "Watched", kind: "watch", address, createdAt: "2026-01-01" }], contacts: [] }] });
}

/** A node serving another chain than the pinned one, as `connect` refuses it. */
function anotherChain(pinned: string): NetworkMismatch {
  return new NetworkMismatch(`another network: network hash ${net.chain.nethash}, expected ${pinned}`, { reason: "nethash", expected: pinned, actual: net.chain.nethash });
}

/** The danger button of Delete this wallet's confirmation. */
const deleteButton = async () => (await screen.findAllByRole("button", { name: "Delete this wallet" })).find(button => button.classList.contains("button-danger"))!;

/** On a wallet's page: Delete this wallet, Continue past its review, then the confirmation's danger button. */
async function deleteFromPage() {
  fireEvent.click(await screen.findByRole("button", { name: "Delete this wallet" }));
  fireEvent.click(await screen.findByRole("button", { name: /Continue/ }));
  fireEvent.click(await deleteButton());
}

test("a node that does not answer shows Not connected without a Retry, never a balance, and the wallet connects by itself once it answers", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    mocks.open.mockRejectedValueOnce(new NodeUnavailable("no relay answered")).mockResolvedValue({ net, nethash: net.chain.nethash });
    render(<App />);
    fireEvent.click((await screen.findByText("Test profile")).closest("button")!);
    const banner = (await screen.findByText(NOT_CONNECTED)).closest<HTMLElement>("[role=alert]")!;
    expect(within(banner).getByText("Not connected")).toBeTruthy();
    expect(within(banner).queryByRole("button")).toBeNull();
    // The shared sentence stays the Connection page's last error, not the banner's text.
    expect(within(banner).queryByText(/Try again in a moment/)).toBeNull();
    expect(screen.queryByRole("button", { name: /^Connection status: ?Live$/ })).toBeNull();
    expect(mocks.open).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(2_500);
    await screen.findByRole("button", { name: /^Connection status: ?Live$/ });
    expect(mocks.open).toHaveBeenCalledTimes(2);
    expect(screen.queryByText("Not connected")).toBeNull();
  } finally { vi.useRealTimers(); }
});

test("the banner and the Offline chip stay as they are while the wallet tries again, and each wait is longer", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    // The second connect waits as long as the node leaves it waiting; the others fail at once.
    let failSecond!: (error: unknown) => void;
    mocks.open.mockRejectedValueOnce(new NodeUnavailable("no relay answered"))
      .mockImplementationOnce(() => new Promise((_resolve, reject) => { failSecond = reject; }))
      .mockRejectedValue(new NodeUnavailable("no relay answered"));
    render(<App />);
    fireEvent.click((await screen.findByText("Test profile")).closest("button")!);
    const banner = (await screen.findByText(NOT_CONNECTED)).closest<HTMLElement>("[role=alert]")!;
    const text = banner.textContent;
    // The same element with the same text, and the Offline chip: nothing new for a screen reader
    // to announce, and no flicker.
    const unchanged = () => {
      expect(screen.getByText(NOT_CONNECTED).closest("[role=alert]")).toBe(banner);
      expect(banner.textContent).toBe(text);
      expect(screen.getByRole("button", { name: /^Connection status: ?Offline$/ })).toBeTruthy();
    };
    // 2 s after the first failure, the second connect, checked while it runs and once it fails.
    // Inside act, every update the timers cause is rendered before the checks.
    await act(() => vi.advanceTimersByTimeAsync(2_500));
    expect(mocks.open).toHaveBeenCalledTimes(2);
    unchanged();
    await act(async () => failSecond(new NodeUnavailable("no relay answered")));
    unchanged();
    // 4 s after the second failure, the third.
    await act(() => vi.advanceTimersByTimeAsync(3_500));
    expect(mocks.open).toHaveBeenCalledTimes(2);
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(mocks.open).toHaveBeenCalledTimes(3);
    unchanged();
  } finally { vi.useRealTimers(); }
});

test("a node that serves another chain is never asked again by itself, so its approval step stays", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    const pinned = "00".repeat(32);
    loadPinnedProfile(pinned);
    mocks.open.mockRejectedValue(anotherChain(pinned));
    render(<App />);
    fireEvent.click((await screen.findByText("Test profile")).closest("button")!);
    fireEvent.click(await screen.findByRole("button", { name: "Review the new identity" }));
    await screen.findByRole("button", { name: "Pin the new identity" });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(mocks.open).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Pin the new identity" })).toBeTruthy();
    expect(screen.getByText(pinned)).toBeTruthy();
    expect(screen.getByText(net.chain.nethash)).toBeTruthy();
  } finally { vi.useRealTimers(); }
});

test("a node that comes back serving another chain asks the holder, and the wallet stops trying", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    const pinned = "00".repeat(32);
    loadPinnedProfile(pinned);
    mocks.open.mockRejectedValueOnce(new NodeUnavailable("no relay answered")).mockRejectedValue(anotherChain(pinned));
    render(<App />);
    fireEvent.click((await screen.findByText("Test profile")).closest("button")!);
    await screen.findByText(NOT_CONNECTED);
    await vi.advanceTimersByTimeAsync(2_500);
    const banner = (await screen.findByText("The devnet identity changed: the node now serves another chain.")).closest<HTMLElement>("[role=alert]")!;
    expect(within(banner).getByRole("button", { name: "Review the new identity" })).toBeTruthy();
    expect(screen.queryByText(NOT_CONNECTED)).toBeNull();
    expect(screen.getByRole("button", { name: /^Connection status: ?Untrusted RPC$/ })).toBeTruthy();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(mocks.open).toHaveBeenCalledTimes(2);
  } finally { vi.useRealTimers(); }
});

test("switching profile or closing the window stops the attempts", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    mocks.open.mockRejectedValue(new NodeUnavailable("no relay answered"));
    render(<App />);
    fireEvent.click((await screen.findByText("Test profile")).closest("button")!);
    await screen.findByText(NOT_CONNECTED);
    fireEvent.click(screen.getByRole("button", { name: "Open profile and wallets" }));
    fireEvent.click(screen.getByRole("button", { name: /Switch profile/ }));
    await screen.findByText("Test profile");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(mocks.open).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByText("Test profile").closest("button")!);
    await screen.findByText(NOT_CONNECTED);
    expect(mocks.open).toHaveBeenCalledTimes(2);
    cleanup();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(mocks.open).toHaveBeenCalledTimes(2);
  } finally { vi.useRealTimers(); }
});

test("a failed read on a live connection shows Not connected without a Retry", async () => {
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  // The wallet read and every poll of the block watch read the node's status, so all of them fail.
  const refresh = vi.spyOn(net, "refresh").mockRejectedValue(new NodeUnavailable("no relay answered"));
  try {
    render(<App />);
    fireEvent.click((await screen.findByText("Test profile")).closest("button")!);
    const banner = (await screen.findByText(NOT_CONNECTED)).closest<HTMLElement>("[role=alert]")!;
    expect(within(banner).getByText("Not connected")).toBeTruthy();
    expect(within(banner).queryByRole("button")).toBeNull();
    await screen.findByRole("button", { name: /^Connection status: ?Reconnecting$/ });
    expect(mocks.open).toHaveBeenCalledTimes(1);
  } finally { refresh.mockRestore(); }
});

test("a read the only relay fails with a server error on a live connection shows Not connected without a Retry", async () => {
  // The node answers the watched wallet's account with its API's HTTP 500, which the SDK raises as
  // a refusal with that status.
  const [address] = recordedAddresses();
  const { net: failing } = await recordedNetwork({ serverError: `/wallets/${address}` });
  mocks.open.mockResolvedValue({ net: failing, nethash: failing.chain.nethash });
  render(<App />);
  fireEvent.click((await screen.findByText("Test profile")).closest("button")!);
  const banner = (await screen.findByText(NOT_CONNECTED)).closest<HTMLElement>("[role=alert]")!;
  expect(within(banner).getByText("Not connected")).toBeTruthy();
  expect(within(banner).queryByRole("button")).toBeNull();
  expect(screen.queryByText(/HTTP 500/)).toBeNull();
  await screen.findByRole("button", { name: /^Connection status: ?Reconnecting$/ });
  expect(mocks.open).toHaveBeenCalledTimes(1);
});

test("a failed read on a live connection that is not the node's keeps its own sentence and says the wallet keeps trying, without a Retry", async () => {
  // The node refuses the watched wallet's account as its API refuses a wallet id it cannot read.
  const [address] = recordedAddresses();
  const { net: refusing } = await recordedNetwork({ unprocessable: `/wallets/${address}` });
  mocks.open.mockResolvedValue({ net: refusing, nethash: refusing.chain.nethash });
  render(<App />);
  fireEvent.click((await screen.findByText("Test profile")).closest("button")!);
  // The failure's sentence has no final period, so the banner adds one before its own.
  const banner = (await screen.findByText("Could not read the wallets: the node refused the request with HTTP 422. The wallet keeps trying.")).closest<HTMLElement>("[role=alert]")!;
  expect(within(banner).queryByRole("button")).toBeNull();
  expect(screen.queryByText("Not connected")).toBeNull();
  expect(mocks.open).toHaveBeenCalledTimes(1);
});

test("a connect that fails for another reason keeps its own sentence and says the wallet keeps trying, without a Retry, and is tried again", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
    // The first contact's pin cannot be saved: the desktop's metadata command rejects with its
    // error text as a plain string, as Tauri does.
    mocks.save.mockRejectedValueOnce("Wallet metadata is too large.");
    render(<App />);
    fireEvent.click((await screen.findByText("Test profile")).closest("button")!);
    // The failure's sentence ends with a period already: none is added.
    const banner = (await screen.findByText("Could not connect to the devnet. The wallet keeps trying.")).closest<HTMLElement>("[role=alert]")!;
    expect(within(banner).queryByRole("button")).toBeNull();
    expect(screen.queryByText("Not connected")).toBeNull();
    await vi.advanceTimersByTimeAsync(2_500);
    await screen.findByRole("button", { name: /^Connection status: ?Live$/ });
    expect(mocks.open).toHaveBeenCalledTimes(2);
    expect(mocks.save).toHaveBeenCalledWith(expect.objectContaining({ userProfiles: [expect.objectContaining({ network: { ...defaultNetwork, nethash: net.chain.nethash } })] }));
  } finally { vi.useRealTimers(); }
});

test.each(["Is the disk full?", "The disk is full!"])("a failure's sentence that ends with its own mark gets no period before the wallet keeps trying: %s", async sentence => {
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  // An Error's message is the failure's sentence as it is (network.ts, `errorText`).
  mocks.save.mockRejectedValueOnce(new Error(sentence));
  render(<App />);
  fireEvent.click((await screen.findByText("Test profile")).closest("button")!);
  const banner = (await screen.findByText(`${sentence} The wallet keeps trying.`)).closest<HTMLElement>("[role=alert]")!;
  expect(within(banner).queryByRole("button")).toBeNull();
});

test("a live connection whose node comes back serving another chain is dropped, every key released, and the holder asked", async () => {
  const { net: live, node, served } = await switchableNetwork();
  // The block watch, driven here with the events the SDK reports; `unwatch` ends each one.
  let report: ((event: WatchEvent) => void) | undefined;
  const unwatch = vi.fn();
  vi.spyOn(live, "watch").mockImplementation((_filter, handler) => { report = handler; return unwatch; });
  mocks.open.mockResolvedValue({ net: live, nethash: live.chain.nethash });
  render(<App />);
  fireEvent.click((await screen.findByText("Test profile")).closest("button")!);
  await screen.findByRole("button", { name: /^Connection status: ?Live$/ });
  await vi.waitFor(() => expect(report).toBeDefined());
  // A key held open, as a signing flow holds one.
  openNewWallet(live, "held", Mnemonic.generate(), { index: 0 });

  node.state = "down";
  const failure = await live.refresh().catch((error: unknown) => error);
  act(() => report!({ type: "error", error: failure }));
  await screen.findByText(NOT_CONNECTED);
  expect(anyOpen()).toBe(true);

  node.state = "reset";
  act(() => report!(blockEvent()));
  const banner = (await screen.findByText("The devnet identity changed: the node now serves another chain.")).closest<HTMLElement>("[role=alert]")!;
  expect(screen.getByRole("button", { name: /^Connection status: ?Untrusted RPC$/ })).toBeTruthy();
  expect(anyOpen()).toBe(false);
  // The connection is dropped: its watch ends.
  expect(unwatch).toHaveBeenCalled();
  fireEvent.click(within(banner).getByRole("button", { name: "Review the new identity" }));
  expect(screen.getByText(live.chain.nethash)).toBeTruthy();
  expect(screen.getByText(served)).toBeTruthy();
});

/**
 * Opens the profile with a recovery-phrase wallet on a node that can go down or be reset, with the
 * block watch driven by the test, and opens Send at its details step.
 */
async function sendOnSwitchableNode() {
  const switchable = await switchableNetwork();
  let handler: ((event: WatchEvent) => void) | undefined;
  vi.spyOn(switchable.net, "watch").mockImplementation((_filter, next) => { handler = next; return () => {}; });
  loadHeldProfile();
  mocks.open.mockResolvedValue({ net: switchable.net, nethash: switchable.net.chain.nethash });
  render(<App />);
  fireEvent.click((await screen.findByText("Test profile")).closest("button")!);
  await screen.findByRole("button", { name: /^Connection status: ?Live$/ });
  await vi.waitFor(() => expect(handler).toBeDefined());
  fireEvent.click(within(screen.getByRole("navigation", { name: "Main navigation" })).getByRole("button", { name: "Send" }));
  await screen.findByRole("button", { name: "Review transaction" });
  const configurationReads = () => switchable.requests.filter(request => request === "GET /node/configuration").length;
  return { ...switchable, configurationReads, report: (event: WatchEvent) => act(() => handler!(event)) };
}

test("after a failed read, Send is not offered until a read checked against the pinned identity succeeds", async () => {
  const { net: live, node, report, configurationReads } = await sendOnSwitchableNode();
  const checks = configurationReads();
  node.state = "down";
  report({ type: "error", error: await live.refresh().catch((error: unknown) => error) });
  await screen.findByText(NOT_CONNECTED);
  expect(screen.queryByRole("button", { name: "Review transaction" })).toBeNull();
  expect(screen.queryByText("Send a transfer")).toBeNull();

  node.state = "up";
  report(blockEvent());
  await screen.findByRole("button", { name: "Review transaction" });
  // It returned once the node's configuration was read again and named the pinned chain.
  expect(configurationReads()).toBe(checks + 1);
  expect(screen.queryByText(NOT_CONNECTED)).toBeNull();
});

test("after a failed read, Send never returns once the node serves another chain", async () => {
  const { net: live, node, report } = await sendOnSwitchableNode();
  node.state = "down";
  report({ type: "error", error: await live.refresh().catch((error: unknown) => error) });
  await screen.findByText(NOT_CONNECTED);
  node.state = "reset";
  report(blockEvent());
  await screen.findByText("The devnet identity changed: the node now serves another chain.");
  node.state = "up";
  report(blockEvent());
  await act(() => new Promise(resolve => setTimeout(resolve, 50)));
  expect(screen.queryByRole("button", { name: "Review transaction" })).toBeNull();
  expect(screen.queryByText("Send a transfer")).toBeNull();
});

test("without a failed read, a new block leaves Send open as it is and checks nothing", async () => {
  const { report, requests, configurationReads } = await sendOnSwitchableNode();
  const recipient = screen.getByLabelText<HTMLInputElement>("Recipient address");
  fireEvent.change(recipient, { target: { value: "typed before the block" } });
  const checks = configurationReads();
  const before = requests.length;
  report(blockEvent());
  await vi.waitFor(() => expect(requests.length).toBeGreaterThan(before));
  await act(() => new Promise(resolve => setTimeout(resolve, 50)));
  // The same field with what was typed: Send was never closed meanwhile.
  expect(screen.getByLabelText<HTMLInputElement>("Recipient address")).toBe(recipient);
  expect(recipient.value).toBe("typed before the block");
  expect(configurationReads()).toBe(checks);
});

test("a node back at the same height clears Not connected without a new block, and Send returns", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    const { net: live, node, report } = await sendOnSwitchableNode();
    node.state = "down";
    report({ type: "error", error: await live.refresh().catch((error: unknown) => error) });
    await screen.findByText(NOT_CONNECTED);
    // Back at the same height: the watch reports no block.
    node.state = "up";
    await act(() => vi.advanceTimersByTimeAsync(2_500));
    await screen.findByRole("button", { name: "Review transaction" });
    expect(screen.queryByText(NOT_CONNECTED)).toBeNull();
    expect(screen.queryByRole("button", { name: /^Connection status: ?Reconnecting$/ })).toBeNull();
  } finally { vi.useRealTimers(); }
});

test("a devnet reset at a lower height is caught without a new block: the connection is dropped and every key released", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    const { net: live, node, report } = await sendOnSwitchableNode();
    openNewWallet(live, "held", Mnemonic.generate(), { index: 0 });
    node.state = "down";
    report({ type: "error", error: await live.refresh().catch((error: unknown) => error) });
    await screen.findByText(NOT_CONNECTED);
    // The reset chain starts again below the last height the watch saw: no block is reported.
    node.state = "reset";
    await act(() => vi.advanceTimersByTimeAsync(2_500));
    await screen.findByText("The devnet identity changed: the node now serves another chain.");
    expect(screen.getByRole("button", { name: /^Connection status: ?Untrusted RPC$/ })).toBeTruthy();
    expect(anyOpen()).toBe(false);
    expect(screen.queryByRole("button", { name: "Review transaction" })).toBeNull();
  } finally { lockAll(); vi.useRealTimers(); }
});

test("a read after a confirmed transfer that fails keeps the result on screen, and clears without a new block once the node is back", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    const phrase = Mnemonic.generate();
    loadSender(phrase);
    const { net: live, node } = await switchableNetwork();
    // The watch reports nothing: the node comes back at the height it had.
    vi.spyOn(live, "watch").mockImplementation(() => () => {});
    // The node goes away once the transfer is found in its block, so the read that follows fails.
    const wait = live.transactions.wait.bind(live.transactions);
    vi.spyOn(live.transactions, "wait").mockImplementation(async (id, options) => { const found = await wait(id, options); node.state = "down"; return found; });
    mocks.open.mockResolvedValue({ net: live, nethash: live.chain.nethash });
    render(<App />);
    fireEvent.click((await screen.findByText("Test profile")).closest("button")!);
    await screen.findByRole("button", { name: /^Connection status: ?Live$/ });
    openNewWallet(live, "sender", phrase, { index: 0 });
    await reviewTransfer();
    fireEvent.click(await screen.findByRole("button", { name: "Sign and submit" }));
    await screen.findByText(NOT_CONNECTED);
    expect(screen.queryByRole("button", { name: "Review transaction" })).toBeNull();
    // The result stays on screen while the identity check waits.
    expect(screen.getByText(/^Confirmed in block \d+\./)).toBeTruthy();

    node.state = "up";
    await act(() => vi.advanceTimersByTimeAsync(2_500));
    await vi.waitFor(() => expect(screen.queryByText(NOT_CONNECTED)).toBeNull());
    expect(screen.getByText(/^Confirmed in block \d+\./)).toBeTruthy();
    // Once the holder leaves the result, Send opens again.
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    fireEvent.click(within(screen.getByRole("navigation", { name: "Main navigation" })).getByRole("button", { name: "Send" }));
    await screen.findByRole("button", { name: "Review transaction" });
  } finally { lockAll(); vi.useRealTimers(); }
});

/**
 * Opens the profile of `loadSender` on a node that can go down or be reset, with the block watch
 * driven by the test, and submits a transfer. Its wait for a block goes on once the test calls
 * `include`, and `found` tells whether that wait found it.
 */
async function submitOnSwitchableNode() {
  const phrase = Mnemonic.generate();
  loadSender(phrase);
  const switchable = await switchableNetwork();
  const { net: live } = switchable;
  let handler: ((event: WatchEvent) => void) | undefined;
  vi.spyOn(live, "watch").mockImplementation((_filter, next) => { handler = next; return () => {}; });
  let include!: () => void;
  const included = new Promise<void>(resolve => { include = resolve; });
  let found = false;
  const wait = live.transactions.wait.bind(live.transactions);
  const waiting = vi.spyOn(live.transactions, "wait").mockImplementation(async (id, options) => { await included; const outcome = await wait(id, options); found = true; return outcome; });
  mocks.open.mockResolvedValue({ net: live, nethash: live.chain.nethash });
  render(<App />);
  fireEvent.click((await screen.findByText("Test profile")).closest("button")!);
  await screen.findByRole("button", { name: /^Connection status: ?Live$/ });
  await vi.waitFor(() => expect(handler).toBeDefined());
  openNewWallet(live, "sender", phrase, { index: 0 });
  await reviewTransfer();
  fireEvent.click(await screen.findByRole("button", { name: "Sign and submit" }));
  await vi.waitFor(() => expect(waiting).toHaveBeenCalled());
  // The Details step's pane, which showed its own status, folds away.
  await act(() => new Promise(resolve => setTimeout(resolve, 500)));
  return { ...switchable, include, found: () => found, report: (event: WatchEvent) => act(() => handler!(event)) };
}

/**
 * Makes every identity check of `live` fail as a node that does not answer would, from the moment
 * the test calls `failChecks`: a check made before then waits for it.
 */
function failingChecks(live: Network) {
  let failChecks!: () => void;
  const failing = new Promise<void>(resolve => { failChecks = resolve; });
  const checks = vi.spyOn(live.node, "configuration").mockImplementation(async () => { await failing; throw new NodeUnavailable("no relay answered"); });
  return { checks, failChecks };
}

test("a failed read while a submitted transfer waits for its block keeps the wait on screen, and the result shows once the identity check passes", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    const { net: live, node, report, include, found } = await submitOnSwitchableNode();
    const { checks, failChecks } = failingChecks(live);
    node.state = "down";
    report({ type: "error", error: await live.refresh().catch((error: unknown) => error) });
    await screen.findByText(NOT_CONNECTED);
    expect(screen.getByText("Working with the network…")).toBeTruthy();

    // The node answers again, and the transfer is found in its block. The first identity check,
    // 2 s after the failed poll, fails only after that.
    node.state = "up";
    include();
    await vi.waitFor(() => expect(found()).toBe(true));
    await act(() => vi.advanceTimersByTimeAsync(2_000));
    expect(checks).toHaveBeenCalledTimes(1);
    await act(async () => failChecks());
    expect(screen.queryByText(/^Confirmed in block/)).toBeNull();
    expect(screen.getByText("Working with the network…")).toBeTruthy();

    // The next check passes: it comes at most 30 s after the last one.
    checks.mockRestore();
    await act(() => vi.advanceTimersByTimeAsync(31_000));
    await screen.findByText(/^Confirmed in block \d+\./);
    await vi.waitFor(() => expect(screen.queryByText(NOT_CONNECTED)).toBeNull());
  } finally { lockAll(); vi.useRealTimers(); }
});

test("a submitted transfer whose identity check finds another chain shows no result, says to check the history, and builds nothing more", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    const { net: live, node, report, include, found, requests } = await submitOnSwitchableNode();
    const { checks, failChecks } = failingChecks(live);
    node.state = "down";
    report({ type: "error", error: await live.refresh().catch((error: unknown) => error) });
    await screen.findByText(NOT_CONNECTED);
    node.state = "up";
    include();
    await vi.waitFor(() => expect(found()).toBe(true));
    await act(() => vi.advanceTimersByTimeAsync(2_000));
    expect(checks).toHaveBeenCalledTimes(1);
    await act(async () => failChecks());
    expect(screen.queryByText(/^Confirmed in block/)).toBeNull();

    // The node serves a reset devnet by the time a check gets an answer.
    node.state = "reset";
    checks.mockRestore();
    await act(() => vi.advanceTimersByTimeAsync(31_000));
    await screen.findByText("The devnet identity changed: the node now serves another chain.");
    expect(await screen.findByText("The devnet was reset: it now has another identity. Check the history before sending it again.")).toBeTruthy();
    expect(screen.queryByText(/^Confirmed in block/)).toBeNull();
    expect(anyOpen()).toBe(false);

    // Leaving that screen closes Send, and nothing is built through the dropped connection.
    const before = requests.length;
    fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
    await act(() => new Promise(resolve => setTimeout(resolve, 50)));
    expect(requests.length).toBe(before);
    expect(screen.queryByText("Send a transfer")).toBeNull();
  } finally { lockAll(); vi.useRealTimers(); }
});

test("a submitted transfer whose identity check is refused with a NetworkMismatch that names no other chain shows no result, says to check the history, and builds nothing more", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    const { net: live, node, report, include, found, requests } = await submitOnSwitchableNode();
    // Every identity check is refused with a NetworkMismatch that isNetworkChanged does not count
    // as another chain.
    const checks = vi.spyOn(live.node, "configuration").mockRejectedValue(new NetworkMismatch("the node serves another network configuration", { reason: "configuration" }));
    node.state = "down";
    report({ type: "error", error: await live.refresh().catch((error: unknown) => error) });
    await screen.findByText(NOT_CONNECTED);
    node.state = "up";
    include();
    await vi.waitFor(() => expect(found()).toBe(true));
    await act(() => vi.advanceTimersByTimeAsync(2_000));
    expect(checks).toHaveBeenCalledTimes(1);
    expect(await screen.findByText("This transaction was prepared under other network rules than the connected network's. Prepare it again. Check the history before sending it again.")).toBeTruthy();
    expect(screen.queryByText(/^Confirmed in block/)).toBeNull();

    // Leaving that screen closes Send, and nothing is built through the unchecked connection.
    const before = requests.length;
    fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
    await act(() => new Promise(resolve => setTimeout(resolve, 50)));
    expect(requests.length).toBe(before);
    expect(screen.queryByText("Send a transfer")).toBeNull();
  } finally { lockAll(); vi.useRealTimers(); }
});

test("a kept transfer screen closes once the holder pins a new identity, and Send opens fresh at its first step", async () => {
  try {
    const { net: live, served, report, include, found } = await submitOnSwitchableNode();
    // The connect after the pin opens a new connection.
    const { net: next } = await recordedNetwork();
    mocks.open.mockResolvedValue({ net: next, nethash: next.chain.nethash });
    // A poll finds the node serving another chain while the transfer waits for its block, as the
    // SDK's relay check refuses it.
    report({ type: "error", error: new NetworkMismatch(`another network: network hash ${served}, expected ${live.chain.nethash}`, { reason: "nethash", expected: live.chain.nethash, actual: served }) });
    await screen.findByText("The devnet identity changed: the node now serves another chain.");
    include();
    await vi.waitFor(() => expect(found()).toBe(true));
    const unknown = "The devnet was reset: it now has another identity. Check the history before sending it again.";
    await screen.findByText(unknown);

    fireEvent.click(screen.getByRole("button", { name: "Review the new identity" }));
    fireEvent.click(screen.getByRole("button", { name: "Pin the new identity" }));
    await screen.findByRole("button", { name: /^Connection status: ?Live$/ });
    // Nothing of the old chain's transfer is left: Send is at its first step, with empty details.
    expect((await screen.findByLabelText<HTMLInputElement>("Recipient address")).value).toBe("");
    expect(screen.queryByText(unknown)).toBeNull();
    expect(screen.getByRole("button", { name: "Review transaction" })).toBeTruthy();
  } finally { lockAll(); }
});

test("a submission refused for its nonce once the identity check passed shows the new draft and says why, before the next read answers", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    const phrase = Mnemonic.generate();
    loadSender(phrase);
    const { net: live, node } = await switchableNetwork({ submit: "nonce" });
    let handler: ((event: WatchEvent) => void) | undefined;
    vi.spyOn(live, "watch").mockImplementation((_filter, next) => { handler = next; return () => {}; });
    // The submission reaches the node once the test lets it.
    const submit = live.submit.bind(live);
    let reach!: () => void;
    const reached = new Promise<void>(resolve => { reach = resolve; });
    const submitting = vi.spyOn(live, "submit").mockImplementation(async signed => { await reached; return submit(signed); });
    mocks.open.mockResolvedValue({ net: live, nethash: live.chain.nethash });
    render(<App />);
    fireEvent.click((await screen.findByText("Test profile")).closest("button")!);
    await screen.findByRole("button", { name: /^Connection status: ?Live$/ });
    await vi.waitFor(() => expect(handler).toBeDefined());
    openNewWallet(live, "sender", phrase, { index: 0 });
    await reviewTransfer();
    fireEvent.click(await screen.findByRole("button", { name: "Sign and submit" }));
    await vi.waitFor(() => expect(submitting).toHaveBeenCalled());

    // A poll fails while the submission is on its way.
    node.state = "down";
    const failure = await live.refresh().catch((error: unknown) => error);
    act(() => handler!({ type: "error", error: failure }));
    await screen.findByText(NOT_CONNECTED);
    // The node answers again and refuses the transaction's nonce. The wallet read that follows the
    // identity check waits until the test lets it answer.
    const read = live.refresh.bind(live);
    let answer!: () => void;
    const answered = new Promise<void>(resolve => { answer = resolve; });
    vi.spyOn(live, "refresh").mockImplementation(async () => { await answered; return read(); });
    node.state = "up";
    reach();
    await act(() => submitting.mock.results[0]!.value);
    expect(screen.getByRole("heading", { name: "Send a transfer" })).toBeTruthy();

    // The check passes 2 s after the failed poll. Send stays open while that read waits.
    await act(() => vi.advanceTimersByTimeAsync(2_000));
    expect(screen.getByRole("heading", { name: "Send a transfer" })).toBeTruthy();
    const notice = "The account sent another transaction since this was prepared. This is a new draft: review it again.";
    await screen.findByText(notice);
    expect(screen.getByRole("button", { name: "Sign and submit" })).toBeTruthy();
    expect(screen.getByText(NOT_CONNECTED)).toBeTruthy();

    answer();
    await vi.waitFor(() => expect(screen.queryByText(NOT_CONNECTED)).toBeNull());
    expect(screen.getByText(notice)).toBeTruthy();
  } finally { lockAll(); vi.useRealTimers(); }
});

test("a signed link record stays on screen while a failed read waits for its identity check", async () => {
  const phrase = Mnemonic.generate();
  const { publicKey } = loadSender(phrase);
  const message = Link.build({ githubId: 9999999001, publicKey, issuedAt: new Date(Math.floor(Date.now() / 1000) * 1000 - 60_000) }, net);
  const { net: live, node } = await switchableNetwork();
  let handler: ((event: WatchEvent) => void) | undefined;
  vi.spyOn(live, "watch").mockImplementation((_filter, next) => { handler = next; return () => {}; });
  mocks.open.mockResolvedValue({ net: live, nethash: live.chain.nethash });
  try {
    render(<App />);
    fireEvent.click((await screen.findByText("Test profile")).closest("button")!);
    await screen.findByRole("button", { name: /^Connection status: ?Live$/ });
    await vi.waitFor(() => expect(handler).toBeDefined());
    openNewWallet(live, "sender", phrase, { index: 0 });
    fireEvent.click(within(screen.getByRole("navigation", { name: "Main navigation" })).getByRole("button", { name: "Account link" }));
    fireEvent.change(await screen.findByLabelText("Link message"), { target: { value: message } });
    fireEvent.click(screen.getByRole("button", { name: "Check the message" }));
    fireEvent.click(screen.getByRole("checkbox", { name: /I read every line, and I want to sign this link\./ }));
    fireEvent.click(screen.getByRole("button", { name: "Sign the link" }));
    const record = (await screen.findByLabelText("Signed record")).textContent;

    node.state = "down";
    const failure = await live.refresh().catch((error: unknown) => error);
    act(() => handler!({ type: "error", error: failure }));
    await screen.findByText(NOT_CONNECTED);
    expect(screen.getByLabelText("Signed record").textContent).toBe(record);
  } finally { lockAll(); }
});

test("a signed link record stays on screen through a Retry that finds the pinned identity again, also before the new connection's first read", async () => {
  const phrase = Mnemonic.generate();
  const { publicKey } = loadSender(phrase);
  const message = Link.build({ githubId: 9999999001, publicKey, issuedAt: new Date(Math.floor(Date.now() / 1000) * 1000 - 60_000) }, net);
  const { net: live, node } = await switchableNetwork();
  let handler: ((event: WatchEvent) => void) | undefined;
  vi.spyOn(live, "watch").mockImplementation((_filter, next) => { handler = next; return () => {}; });
  // The connect after the Retry opens a new connection to the pinned chain, whose first read the
  // test holds.
  const { net: pinned, requests } = await recordedNetwork();
  const firstRead = pinned.refresh.bind(pinned);
  let answer!: () => void;
  const answered = new Promise<void>(resolve => { answer = resolve; });
  vi.spyOn(pinned, "refresh").mockImplementationOnce(async () => { await answered; return firstRead(); });
  mocks.open.mockResolvedValueOnce({ net: live, nethash: live.chain.nethash }).mockResolvedValue({ net: pinned, nethash: pinned.chain.nethash });
  try {
    render(<App />);
    fireEvent.click((await screen.findByText("Test profile")).closest("button")!);
    await screen.findByRole("button", { name: /^Connection status: ?Live$/ });
    await vi.waitFor(() => expect(handler).toBeDefined());
    openNewWallet(live, "sender", phrase, { index: 0 });
    fireEvent.click(within(screen.getByRole("navigation", { name: "Main navigation" })).getByRole("button", { name: "Account link" }));
    fireEvent.change(await screen.findByLabelText("Link message"), { target: { value: message } });
    fireEvent.click(screen.getByRole("button", { name: "Check the message" }));
    fireEvent.click(screen.getByRole("checkbox", { name: /I read every line, and I want to sign this link\./ }));
    fireEvent.click(screen.getByRole("button", { name: "Sign the link" }));
    const record = (await screen.findByLabelText("Signed record")).textContent;

    // A read finds another chain, and the holder retries without pinning it.
    node.state = "down";
    const failure = await live.refresh().catch((error: unknown) => error);
    act(() => handler!({ type: "error", error: failure }));
    await screen.findByText(NOT_CONNECTED);
    node.state = "reset";
    act(() => handler!(blockEvent()));
    const banner = (await screen.findByText("The devnet identity changed: the node now serves another chain.")).closest<HTMLElement>("[role=alert]")!;
    fireEvent.click(within(banner).getByRole("button", { name: "Retry" }));
    await screen.findByRole("button", { name: /^Connection status: ?Live$/ });
    expect(screen.getByLabelText("Signed record").textContent).toBe(record);

    // Once that read answers, the record stays, now on the new connection.
    const before = requests.length;
    act(() => answer());
    await vi.waitFor(() => expect(requests.length).toBeGreaterThan(before));
    await act(() => new Promise(resolve => setTimeout(resolve, 50)));
    expect(screen.getByLabelText("Signed record").textContent).toBe(record);
  } finally { lockAll(); }
});

test("a signed link record closes once the holder pins a new identity, and Account link opens fresh", async () => {
  const phrase = Mnemonic.generate();
  const { publicKey } = loadSender(phrase);
  const message = Link.build({ githubId: 9999999001, publicKey, issuedAt: new Date(Math.floor(Date.now() / 1000) * 1000 - 60_000) }, net);
  const { net: live, node } = await switchableNetwork();
  let handler: ((event: WatchEvent) => void) | undefined;
  vi.spyOn(live, "watch").mockImplementation((_filter, next) => { handler = next; return () => {}; });
  // The connect after the pin opens a new connection, whose first read the test holds.
  const { net: next } = await recordedNetwork();
  const firstRead = next.refresh.bind(next);
  let answer!: () => void;
  const answered = new Promise<void>(resolve => { answer = resolve; });
  vi.spyOn(next, "refresh").mockImplementationOnce(async () => { await answered; return firstRead(); });
  mocks.open.mockResolvedValueOnce({ net: live, nethash: live.chain.nethash }).mockResolvedValue({ net: next, nethash: next.chain.nethash });
  try {
    render(<App />);
    fireEvent.click((await screen.findByText("Test profile")).closest("button")!);
    await screen.findByRole("button", { name: /^Connection status: ?Live$/ });
    await vi.waitFor(() => expect(handler).toBeDefined());
    openNewWallet(live, "sender", phrase, { index: 0 });
    fireEvent.click(within(screen.getByRole("navigation", { name: "Main navigation" })).getByRole("button", { name: "Account link" }));
    fireEvent.change(await screen.findByLabelText("Link message"), { target: { value: message } });
    fireEvent.click(screen.getByRole("button", { name: "Check the message" }));
    fireEvent.click(screen.getByRole("checkbox", { name: /I read every line, and I want to sign this link\./ }));
    fireEvent.click(screen.getByRole("button", { name: "Sign the link" }));
    await screen.findByLabelText("Signed record");

    // A read finds another chain, and the holder pins its identity.
    node.state = "down";
    const failure = await live.refresh().catch((error: unknown) => error);
    act(() => handler!({ type: "error", error: failure }));
    await screen.findByText(NOT_CONNECTED);
    node.state = "reset";
    act(() => handler!(blockEvent()));
    fireEvent.click(await screen.findByRole("button", { name: "Review the new identity" }));
    fireEvent.click(screen.getByRole("button", { name: "Pin the new identity" }));
    await screen.findByRole("button", { name: /^Connection status: ?Live$/ });
    // The record is gone before the new connection's first read answers.
    expect(screen.queryByLabelText("Signed record")).toBeNull();

    // Once that read answers, Account link opens at its first step, with no message.
    act(() => answer());
    expect((await screen.findByLabelText<HTMLTextAreaElement>("Link message")).value).toBe("");
    expect(screen.queryByLabelText("Signed record")).toBeNull();
  } finally { lockAll(); }
});

test("a confirmed vote's result stays on screen while a failed read waits for its identity check, and leaving it closes Voting", async () => {
  const phrase = Mnemonic.generate();
  loadSender(phrase);
  const { net: live, node } = await switchableNetwork();
  votes.readSnapshot.mockResolvedValue(VoteSnapshot.fromValidators(live.chain, live.height, [...(await loadWalletData(live, [])).validators]));
  let handler: ((event: WatchEvent) => void) | undefined;
  vi.spyOn(live, "watch").mockImplementation((_filter, next) => { handler = next; return () => {}; });
  mocks.open.mockResolvedValue({ net: live, nethash: live.chain.nethash });
  try {
    render(<App />);
    fireEvent.click((await screen.findByText("Test profile")).closest("button")!);
    await screen.findByRole("button", { name: /^Connection status: ?Live$/ });
    await vi.waitFor(() => expect(handler).toBeDefined());
    openNewWallet(live, "sender", phrase, { index: 0 });
    fireEvent.click(within(screen.getByRole("navigation", { name: "Main navigation" })).getByRole("button", { name: "Voting" }));
    fireEvent.click(await screen.findByRole("button", { name: "Choose a vote" }));
    fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
    await screen.findByText("Diversity: 20 validators");
    fireEvent.click(screen.getByRole("button", { name: "Sign and submit" }));
    await screen.findByText(/^Confirmed in block \d+\./);
    const reads = votes.readSnapshot.mock.calls.length;

    node.state = "down";
    const failure = await live.refresh().catch((error: unknown) => error);
    act(() => handler!({ type: "error", error: failure }));
    await screen.findByText(NOT_CONNECTED);
    expect(screen.getByText(/^Confirmed in block \d+\./)).toBeTruthy();

    // Leaving the result closes the page, which reads nothing through the unchecked connection.
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(screen.queryByText(/^Confirmed in block/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Read validators again" })).toBeNull();
    expect(votes.readSnapshot).toHaveBeenCalledTimes(reads);
  } finally { lockAll(); }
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

test("outside dev mode the sidebar groups its pages under Wallet, Operations, Governance and My validator", async () => {
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  render(<App />);
  fireEvent.click((await screen.findByText("Test profile")).closest("button")!);
  const nav = await screen.findByRole("navigation", { name: "Main navigation" });
  const groups = () => within(nav).getAllByRole("group").map(group => group.getAttribute("aria-label"));
  // Network holds only the planned Peers, so it shows in dev mode alone. A tracked address alone has
  // nothing to register or resign: My validator holds Proposal and Profile only, before and after
  // the read.
  expect(groups()).toEqual(["Wallet", "Operations", "Governance", "My validator"]);
  expect(groupItems("My validator")).toEqual(["Proposal", "Profile"]);
  await screen.findByText(/^Read at block/);
  expect(groups()).toEqual(["Wallet", "Operations", "Governance", "My validator"]);
  expect(groupItems("My validator")).toEqual(["Proposal", "Profile"]);
});

test("outside dev mode Proposal is shown disabled and Profile opens its page, each with its icon and its group's name in its hint", async () => {
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  render(<App />);
  fireEvent.click((await screen.findByText("Test profile")).closest("button")!);
  await screen.findByText(/^Read at block/);
  const group = within(screen.getByRole("group", { name: "My validator" }));
  const hint = () => document.querySelector(".nav-hint")?.textContent;
  const crumbs = () => [...document.querySelectorAll(".breadcrumb > span")].map(span => span.textContent);
  for (const [name, icon] of [["Proposal", "svg.lucide-megaphone"], ["Profile", "svg.lucide-id-card"]]) {
    const item = group.getByRole("button", { name });
    expect([name, item.querySelector(icon) !== null]).toEqual([name, true]);
    fireEvent.mouseEnter(item);
    expect(hint()).toBe(`My validator: ${name}`);
    fireEvent.mouseLeave(item);
  }
  const proposal = group.getByRole("button", { name: "Proposal" });
  expect(proposal.getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(proposal);
  expect(screen.getByRole("heading", { name: "Overview", level: 1 })).toBeTruthy();
  expect(crumbs()).toEqual(["Test profile", "Overview"]);

  const profile = group.getByRole("button", { name: "Profile" });
  expect(profile.getAttribute("aria-disabled")).toBeNull();
  fireEvent.click(profile);
  expect(await screen.findByRole("heading", { name: "Profile", level: 1 })).toBeTruthy();
  expect(screen.getByText("What the network holds about this wallet's validator.")).toBeTruthy();
  expect(crumbs()).toEqual(["Test profile", "My validator", "Profile"]);
  // The tracked address of this profile is no validator.
  expect(screen.getByRole("heading", { name: "This wallet's validator", level: 2 })).toBeTruthy();
  expect(screen.getByText("This wallet's account is not a validator.")).toBeTruthy();
  expect(group.getByRole("button", { name: "Proposal" }).getAttribute("aria-disabled")).toBe("true");
});

const PROPOSAL_DESCRIPTION = "Validator proposals are made in the validator portal.";
/** The engine's own `Element.prototype.matches`, which each Proposal test starts from and leaves in place. */
const MATCHES = Element.prototype.matches;

/**
 * Opens the default profile and returns its Proposal item, then runs the rest of the test on fake
 * timers, with `:focus-visible` matching as `focus` says: "keyboard" for keyboard focus, "mouse"
 * for the focus a click gives. `end` restores the engine's `matches` and real timers; every test
 * calls it in a `finally`, so no patched prototype outlives the test.
 */
async function proposalItem(focus: "keyboard" | "mouse" = "keyboard") {
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  render(<App />);
  fireEvent.click((await screen.findByText("Test profile")).closest("button")!);
  await screen.findByText(/^Read at block/);
  const item = within(screen.getByRole("group", { name: "My validator" })).getByRole("button", { name: "Proposal" });
  expect(Element.prototype.matches).toBe(MATCHES);
  const matches = vi.spyOn(Element.prototype, "matches").mockImplementation(function (this: Element, selector: string) {
    return selector === ":focus-visible" ? focus === "keyboard" : MATCHES.call(this, selector);
  });
  vi.useFakeTimers();
  const advance = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
  const shown = () => screen.queryByRole("tooltip");
  const end = () => { matches.mockRestore(); vi.useRealTimers(); };
  return { item, advance, shown, end };
}

test("the disabled Proposal item is described in a box below it, 500 ms after a resting mouse pointer, without changing anything", async () => {
  const proposal = await proposalItem();
  try {
    const { item, advance, shown } = proposal;
    // The description is the item's accessible description at all times, and hidden until it shows.
    const tooltip = document.getElementById(item.getAttribute("aria-describedby") ?? "");
    expect([tooltip?.getAttribute("role"), tooltip?.textContent, tooltip?.hidden]).toEqual(["tooltip", PROPOSAL_DESCRIPTION, true]);
    expect(DESCRIPTION_DELAY_MS).toBe(500);

    // A mouse fires both kinds of events: the hint follows the mouse events, the description the pointer events.
    fireEvent.mouseEnter(item);
    fireEvent.pointerEnter(item, { pointerType: "mouse" });
    expect(document.querySelector(".nav-hint")?.textContent).toBe("My validator: Proposal");
    advance(DESCRIPTION_DELAY_MS - 1);
    expect(shown()).toBeNull();
    advance(1);
    expect(shown()?.textContent).toBe(PROPOSAL_DESCRIPTION);
    // Its own box, apart from the hint.
    expect(shown()?.closest(".nav-hint")).toBeNull();
    fireEvent.pointerLeave(item, { pointerType: "mouse" });
    expect(shown()).toBeNull();

    // Escape hides it; touch never shows it.
    fireEvent.pointerEnter(item, { pointerType: "mouse" });
    advance(DESCRIPTION_DELAY_MS);
    expect(shown()).not.toBeNull();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(shown()).toBeNull();
    fireEvent.pointerLeave(item, { pointerType: "mouse" });
    fireEvent.pointerEnter(item, { pointerType: "touch" });
    advance(DESCRIPTION_DELAY_MS * 2);
    expect(shown()).toBeNull();

    // The item stays disabled: a click opens nothing.
    expect(item.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(item);
    expect(screen.getByRole("heading", { name: "Overview", level: 1 })).toBeTruthy();
    // No other item has a description.
    const described = [...document.querySelectorAll("#wallet-navigation button[aria-describedby]")].map(button => button.getAttribute("aria-label"));
    expect(described).toEqual(["Proposal"]);
  } finally { proposal.end(); }
});

test("keyboard focus on Proposal shows its description after 500 ms, the focus of a click does not", async () => {
  const keyboard = await proposalItem("keyboard");
  try {
    const { item, advance, shown } = keyboard;
    fireEvent.focus(item);
    advance(DESCRIPTION_DELAY_MS - 1);
    expect(shown()).toBeNull();
    advance(1);
    expect(shown()?.textContent).toBe(PROPOSAL_DESCRIPTION);
    fireEvent.blur(item);
    expect(shown()).toBeNull();
  } finally { keyboard.end(); }
  cleanup();
  const mouse = await proposalItem("mouse");
  try {
    const { item, advance, shown } = mouse;
    fireEvent.focus(item);
    advance(DESCRIPTION_DELAY_MS * 2);
    expect(shown()).toBeNull();
  } finally { mouse.end(); }
});

/** An element's box, 48 px wide and 46 px high like a nav item, with its top left corner at `top` and `left`. */
function boxAt(top: number, left: number, height = 46): DOMRect {
  return { x: left, y: top, top, left, width: 48, height, right: left + 48, bottom: top + height, toJSON: () => ({}) };
}

test("Proposal's description sits 8 px below the item, never shows once the pointer left early, stays on a blur while the pointer rests, and hides on a press outside", async () => {
  const proposal = await proposalItem("keyboard");
  const { item, advance, shown } = proposal;
  const placed = vi.spyOn(item, "getBoundingClientRect").mockReturnValue(boxAt(200, 16));
  try {
    // Below the item, from its left edge.
    fireEvent.pointerEnter(item, { pointerType: "mouse" });
    advance(DESCRIPTION_DELAY_MS);
    expect([shown()?.style.top, shown()?.style.left]).toEqual(["254px", "16px"]);
    fireEvent.pointerLeave(item, { pointerType: "mouse" });

    // A pointer that leaves during the delay shows nothing, then or later.
    fireEvent.pointerEnter(item, { pointerType: "mouse" });
    advance(300);
    fireEvent.pointerLeave(item, { pointerType: "mouse" });
    advance(DESCRIPTION_DELAY_MS);
    expect(shown()).toBeNull();

    // Focus that leaves while the pointer rests on the item keeps it; the pointer leaving hides it.
    fireEvent.pointerEnter(item, { pointerType: "mouse" });
    fireEvent.focus(item);
    advance(DESCRIPTION_DELAY_MS);
    expect(shown()).not.toBeNull();
    fireEvent.blur(item);
    expect(shown()).not.toBeNull();
    fireEvent.pointerLeave(item, { pointerType: "mouse" });
    expect(shown()).toBeNull();

    // A press on the item keeps it; a press outside hides it.
    fireEvent.pointerEnter(item, { pointerType: "mouse" });
    advance(DESCRIPTION_DELAY_MS);
    fireEvent.pointerDown(item);
    expect(shown()).not.toBeNull();
    fireEvent.pointerDown(document.body);
    expect(shown()).toBeNull();
  } finally { placed.mockRestore(); proposal.end(); }
});

test("Proposal's description follows the focused item as the nav scrolls, and hides once the item leaves the nav, when no focus holds it, or on a resize", async () => {
  const proposal = await proposalItem("keyboard");
  const { item, advance, shown } = proposal;
  const nav = screen.getByRole("navigation", { name: "Main navigation" });
  let top = 200;
  const placed = vi.spyOn(item, "getBoundingClientRect").mockImplementation(() => boxAt(top, 16));
  const visible = vi.spyOn(nav, "getBoundingClientRect").mockReturnValue(boxAt(100, 0, 500));
  try {
    // Keyboard focus: a scroll during the delay neither shows the box early nor cancels it, and the
    // box stays 8 px below the item while the item stays in the nav's visible area.
    act(() => { item.focus(); });
    advance(200);
    fireEvent.scroll(nav);
    expect(shown()).toBeNull();
    advance(DESCRIPTION_DELAY_MS - 200);
    expect(shown()?.style.top).toBe("254px");
    top = 120;
    fireEvent.scroll(nav);
    expect([shown()?.style.top, shown()?.style.left]).toEqual(["174px", "16px"]);
    // Scrolled out of the nav's visible area, it hides, and stays hidden when the item comes back.
    top = 40;
    fireEvent.scroll(nav);
    expect(shown()).toBeNull();
    top = 200;
    fireEvent.scroll(nav);
    expect(shown()).toBeNull();
    act(() => { item.blur(); });

    // Shown by a resting pointer, without focus, a scroll hides it, as it ends the hover hint.
    fireEvent.pointerEnter(item, { pointerType: "mouse" });
    advance(DESCRIPTION_DELAY_MS);
    expect(shown()).not.toBeNull();
    fireEvent.scroll(nav);
    expect(shown()).toBeNull();
    fireEvent.pointerLeave(item, { pointerType: "mouse" });

    // A resize hides it, as it clears the hint.
    act(() => { item.focus(); });
    advance(DESCRIPTION_DELAY_MS);
    expect(shown()).not.toBeNull();
    fireEvent(window, new Event("resize"));
    expect(shown()).toBeNull();
  } finally { placed.mockRestore(); visible.mockRestore(); proposal.end(); }
});

test("Proposal's description can be hovered: it stays while the pointer moves between the item and the box, and hides once the pointer has left both, or on Escape", async () => {
  const proposal = await proposalItem("keyboard");
  try {
    const { item, advance, shown } = proposal;
    const box = document.getElementById(item.getAttribute("aria-describedby") ?? "")!;
    /** The pointer moves from `from` onto `to`. */
    const move = (from: Element, to: Element) => {
      fireEvent.pointerOut(from, { pointerType: "mouse", relatedTarget: to });
      fireEvent.pointerOver(to, { pointerType: "mouse", relatedTarget: from });
    };
    fireEvent.pointerEnter(item, { pointerType: "mouse" });
    advance(DESCRIPTION_DELAY_MS);
    move(item, box);
    expect(shown()?.textContent).toBe(PROPOSAL_DESCRIPTION);
    move(box, item);
    expect(shown()).not.toBeNull();
    move(item, box);
    expect(shown()).not.toBeNull();
    move(box, document.body);
    expect(shown()).toBeNull();

    // Escape hides it while the pointer rests on the box. The pointer then rests on neither, so a
    // description that keyboard focus shows hides when focus leaves.
    fireEvent.pointerEnter(item, { pointerType: "mouse" });
    advance(DESCRIPTION_DELAY_MS);
    move(item, box);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(shown()).toBeNull();
    fireEvent.focus(item);
    advance(DESCRIPTION_DELAY_MS);
    expect(shown()).not.toBeNull();
    fireEvent.blur(item);
    expect(shown()).toBeNull();

    // Shown by keyboard focus, it stays when focus leaves while the pointer rests on the box, and
    // hides once the pointer leaves the box.
    fireEvent.focus(item);
    advance(DESCRIPTION_DELAY_MS);
    expect(shown()).not.toBeNull();
    fireEvent.pointerEnter(item, { pointerType: "mouse" });
    move(item, box);
    fireEvent.blur(item);
    expect(shown()).not.toBeNull();
    move(box, document.body);
    expect(shown()).toBeNull();
  } finally { proposal.end(); }
});

test("a press inside Proposal's description keeps it shown, while a press elsewhere and Escape hide it", async () => {
  const proposal = await proposalItem("keyboard");
  try {
    const { item, advance, shown } = proposal;
    const box = document.getElementById(item.getAttribute("aria-describedby") ?? "")!;
    fireEvent.pointerEnter(item, { pointerType: "mouse" });
    advance(DESCRIPTION_DELAY_MS);
    fireEvent.pointerOut(item, { pointerType: "mouse", relatedTarget: box });
    fireEvent.pointerOver(box, { pointerType: "mouse", relatedTarget: item });
    fireEvent.pointerDown(box);
    expect(shown()?.textContent).toBe(PROPOSAL_DESCRIPTION);
    fireEvent.pointerDown(document.body);
    expect(shown()).toBeNull();

    // Shown again by keyboard focus: a press inside keeps it, Escape hides it.
    fireEvent.focus(item);
    advance(DESCRIPTION_DELAY_MS);
    fireEvent.pointerDown(box);
    expect(shown()).not.toBeNull();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(shown()).toBeNull();
  } finally { proposal.end(); }
});

/** The selectors of the list `list`, split at its commas outside brackets and parentheses. */
function selectorsOf(list: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let at = 0; at < list.length; at += 1) {
    const char = list[at];
    if (char === "(" || char === "[") depth += 1;
    else if (char === ")" || char === "]") depth -= 1;
    else if (char === "," && depth === 0) { parts.push(list.slice(start, at)); start = at + 1; }
  }
  return [...parts, list.slice(start)].map(part => part.trim());
}

/**
 * The values that every rule of `sheet` that can apply on screen declares for `property` on the
 * `::before` pseudo-element of `element`: rules with a selector that ends in `::before` (or
 * `:before`) and whose rest matches `element`, at the top level, in `@media` rules that reach the
 * screen, and in other conditional groups.
 */
function declaredBefore(sheet: CSSStyleSheet, element: Element, property: string): string[] {
  const values: string[] = [];
  const targets = (selector: string) => {
    const rest = /^(.*?)::?before$/i.exec(selector)?.[1];
    return rest !== undefined && element.matches(rest || "*");
  };
  const visit = (rules: CSSRuleList) => {
    for (const rule of Array.from(rules)) {
      if (rule instanceof CSSStyleRule) { if (selectorsOf(rule.selectorText).some(targets)) values.push(rule.style.getPropertyValue(property)); }
      else if (rule instanceof CSSMediaRule) { if (reaches(rule.media, "screen")) visit(rule.cssRules); }
      else if (rule instanceof CSSGroupingRule) visit(rule.cssRules);
    }
  };
  visit(sheet.cssRules);
  return values.filter(Boolean);
}

test("Proposal's description takes the pointer, and a strip above it covers the gap from the item", () => {
  const sheet = loadSheet("styles.css");
  const box = document.createElement("span");
  box.className = "nav-description";
  document.body.append(box);
  try {
    // Control: the reader finds a value styles.css declares on the box.
    expect(reachable([sheet], box, "position", "screen")).toEqual(["fixed"]);
    expect(reachable([sheet], box, "pointer-events", "screen")).not.toContain("none");
    // Control: the strip's reader finds a value that a rule for every element's `::before` declares
    // inside an `@media` rule.
    expect(declaredBefore(sheet, box, "animation-iteration-count")).toEqual(["1"]);
    // The strip ends at the box's top edge inside its top border, and reaches the gap above the
    // box, to the item's bottom edge.
    const border = reachable([sheet], box, "border-top-width", "screen");
    expect(border).toEqual([expect.stringMatching(/^\d+px$/)]);
    expect(["content", "position", "bottom", "left", "right", "height"].map(property => declaredBefore(sheet, box, property)))
      .toEqual([["\"\""], ["absolute"], ["100%"], ["-1px"], ["-1px"], [`${DESCRIPTION_GAP_PX + Number.parseInt(border[0], 10)}px`]]);
    // The strip takes the pointer as the box does.
    expect(declaredBefore(sheet, box, "pointer-events")).not.toContain("none");
  } finally { box.remove(); sheet.ownerNode?.remove(); }
});

test("Profile shows the selected wallet's validator, and nothing while a failed read waits for its check", async () => {
  const { net: live, node, report, fail, nav } = await heldProfileOnSwitchableNode();
  const [validator] = (await loadWalletData(live, [])).validators;
  heldIsValidator(live, validator.name);
  report(blockEvent());
  fireEvent.click(nav.getByRole("button", { name: "Profile" }));
  await screen.findByRole("heading", { name: "Profile", level: 1 });
  const [held] = recordedAddresses();
  expect(await screen.findByText(held, { selector: "dl.flow-facts code" })).toBeTruthy();
  expect(screen.getByRole("combobox")).toBeTruthy();

  await fail();
  expect(document.querySelector("dl.flow-facts")).toBeNull();
  expect(screen.queryByRole("combobox")).toBeNull();
  expect(screen.queryByText("This wallet's account is not a validator.")).toBeNull();
  expect(screen.queryByRole("heading", { name: "This wallet's validator", level: 2 })).toBeNull();
  node.state = "up";
  report(blockEvent());
  expect(await screen.findByText(held, { selector: "dl.flow-facts code" })).toBeTruthy();
});

/** Loads one profile holding a recovery-phrase wallet and a tracked address. */
function loadHeldProfile(selectedWalletId = "held") {
  const [held, tracked] = recordedAddresses();
  mocks.load.mockResolvedValue({ version: 2, theme: "dark", userProfiles: [{ id: "profile", name: "Test profile", createdAt: "2026-01-01", network: defaultNetwork, currency: "USD", hideBalances: false, selectedWalletId, wallets: [{ id: "held", name: "Main", kind: "phrase", address: held, index: 0, createdAt: "2026-01-01" }, { id: "tracked", name: "Tracked", kind: "watch", address: tracked, createdAt: "2026-01-01" }], contacts: [] }] });
}

test("a wallet with a recovery phrase brings Send and Receive back, and a tracked one still cannot send", async () => {
  loadHeldProfile("tracked");
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  render(<App />);
  fireEvent.click((await screen.findByText("Test profile")).closest("button")!);
  const main = within(await screen.findByRole("navigation", { name: "Main navigation" }));
  expect(main.getByRole("button", { name: "Receive" })).toBeTruthy();
  fireEvent.click(main.getByRole("button", { name: "Send" }));
  await screen.findByText("Tracked cannot send");
  expect(screen.getByText("This wallet tracks an address without its key. To send from it, delete it and import its recovery phrase as a wallet.")).toBeTruthy();
});

test("offline, Receive shows no saved address of a tracked wallet", async () => {
  mocks.open.mockRejectedValue(new NodeUnavailable("no relay answered"));
  loadHeldProfile("tracked");
  render(<App />);
  fireEvent.click((await screen.findByText("Test profile")).closest("button")!);
  await screen.findByRole("button", { name: /^Connection status: ?Offline$/ });
  fireEvent.click(within(screen.getByRole("navigation", { name: "Main navigation" })).getByRole("button", { name: "Receive" }));
  await screen.findByText("Receive address unavailable");
  const [, tracked] = recordedAddresses();
  expect(screen.queryByText(tracked)).toBeNull();
  expect(screen.queryByRole("button", { name: "Copy saved reference" })).toBeNull();
});

test("a tracked address alone shows Send and Receive nowhere: overview, wallet band, offline overview", async () => {
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  render(<App />);
  fireEvent.click((await screen.findByText("Test profile")).closest("button")!);
  await screen.findByRole("button", { name: /^Connection status: ?Live$/ });
  await screen.findByText("TOTAL PORTFOLIO");
  expect(screen.queryAllByRole("button", { name: /^(Send|Receive)$/ })).toEqual([]);
  // Account link signs too, so it is not offered either.
  expect(within(screen.getByRole("navigation", { name: "Main navigation" })).queryByRole("button", { name: "Account link" })).toBeNull();

  fireEvent.click(within(screen.getByRole("navigation", { name: "Main navigation" })).getByRole("button", { name: "Wallets" }));
  fireEvent.click((await screen.findByText("Watched", { selector: ".wallet-card strong" })).closest("button")!);
  await screen.findByRole("button", { name: "Delete this wallet" });
  expect(screen.queryAllByRole("button", { name: /^(Send|Receive)$/ })).toEqual([]);
  cleanup();

  mocks.open.mockRejectedValue(new NodeUnavailable("no relay answered"));
  render(<App />);
  fireEvent.click((await screen.findByText("Test profile")).closest("button")!);
  await screen.findByRole("button", { name: /^Connection status: ?Offline$/ });
  await screen.findByText("TOTAL PORTFOLIO");
  expect(screen.queryAllByRole("button", { name: /^(Send|Receive)$/ })).toEqual([]);
});

test("offline, Overview and Activity make no claim about the wallet's history", async () => {
  mocks.open.mockRejectedValue(new NodeUnavailable("no relay answered"));
  render(<App />);
  fireEvent.click((await screen.findByText("Test profile")).closest("button")!);
  await screen.findByRole("button", { name: /^Connection status: ?Offline$/ });
  await screen.findByText("TOTAL PORTFOLIO");
  // A section without data is not shown.
  expect(screen.queryByText("Recent activity")).toBeNull();
  expect(screen.queryByText("A fresh start")).toBeNull();
  fireEvent.click(within(screen.getByRole("navigation", { name: "Main navigation" })).getByRole("button", { name: "Activity" }));
  await screen.findByText("Connect to read account history.");
  for (const claim of ["Your story starts here.", "No activity yet"]) expect(screen.queryByText(claim)).toBeNull();
  expect(screen.queryByRole("img", { name: "An empty transaction timeline" })).toBeNull();
  expect(screen.getByRole("heading", { name: "History appears once the wallet connects." })).toBeTruthy();
  expect(screen.getByRole("img", { name: "Transaction timeline illustration" })).toBeTruthy();
  expect(screen.getByText("History not read yet")).toBeTruthy();
});

test("even in dev mode, a tracked address alone shows neither Accounts nor Voting", async () => {
  window.localStorage.setItem("iceroot.wallet.preview.dev-mode", "1");
  try {
    mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
    render(<App />);
    fireEvent.click((await screen.findByText("Test profile")).closest("button")!);
    const nav = within(await screen.findByRole("navigation", { name: "Main navigation" }));
    expect(nav.getByRole("button", { name: "Multisig" })).toBeTruthy();
    await screen.findByText(/^Read at block/);
    for (const name of ["Accounts", "Voting", "Staking", "Registration", "Resignation"]) expect(nav.queryByRole("button", { name })).toBeNull();
    expect(groupItems("My validator")).toEqual(["Proposal", "Profile"]);
  } finally { window.localStorage.clear(); markReminded(); }
});

test("the wallet band shows the full address, never a shortened one", async () => {
  // A saved reference may hold an address longer than this network's, kept from another network.
  const [recorded] = recordedAddresses();
  const address = recorded + recorded.slice(0, 12);
  mocks.load.mockResolvedValue({ version: 2, theme: "dark", userProfiles: [{ id: "profile", name: "Test profile", createdAt: "2026-01-01", network: defaultNetwork, currency: "USD", hideBalances: false, selectedWalletId: "wallet", wallets: [{ id: "wallet", name: "Watched", kind: "watch", address, createdAt: "2026-01-01" }], contacts: [] }] });
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  render(<App />);
  fireEvent.click((await screen.findByText("Test profile")).closest("button")!);
  fireEvent.click(within(await screen.findByRole("navigation", { name: "Main navigation" })).getByRole("button", { name: "Wallets" }));
  fireEvent.click((await screen.findByText("Watched", { selector: ".wallet-card strong" })).closest("button")!);
  await screen.findByRole("button", { name: "Copy address reference" });
  expect(document.querySelector(".wallet-band-address code")?.textContent).toBe(address);
});

test("a contact card shows the contact's full address", async () => {
  const [address] = recordedAddresses();
  mocks.load.mockResolvedValue({ version: 2, theme: "dark", userProfiles: [{ id: "profile", name: "Test profile", createdAt: "2026-01-01", network: defaultNetwork, currency: "USD", hideBalances: false, selectedWalletId: null, wallets: [], contacts: [{ id: "contact", name: "Friend", address, note: "" }] }] });
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  render(<App />);
  fireEvent.click((await screen.findByText("Test profile")).closest("button")!);
  fireEvent.click(within(await screen.findByRole("navigation", { name: "Main navigation" })).getByRole("button", { name: "Contacts" }));
  await screen.findByText("Friend");
  expect(document.querySelector(".contact-card-main code")?.textContent).toBe(address);
});

test("dev mode lists the planned Multisig page in the Wallet section, disabled", async () => {
  window.localStorage.setItem("iceroot.wallet.preview.dev-mode", "1");
  try {
    loadHeldProfile();
    mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
    render(<App />);
    fireEvent.click((await screen.findByText("Test profile")).closest("button")!);
    const wallet = within(await screen.findByRole("group", { name: "Wallet" }));
    expect(wallet.getByRole("button", { name: "Multisig" }).getAttribute("aria-disabled")).toBe("true");
  } finally { window.localStorage.clear(); }
});

test("outside dev mode the Wallet section opens Accounts, which lists phrase wallets and no tracked address", async () => {
  loadHeldProfile();
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  render(<App />);
  fireEvent.click((await screen.findByText("Test profile")).closest("button")!);
  const wallet = within(await screen.findByRole("group", { name: "Wallet" }));
  const item = wallet.getByRole("button", { name: "Accounts" });
  expect(item.getAttribute("aria-disabled")).toBeNull();
  expect(wallet.queryByRole("button", { name: "HD accounts" })).toBeNull();
  fireEvent.click(item);
  expect(await screen.findByRole("heading", { name: "Accounts", level: 1 })).toBeTruthy();
  expect(screen.getByText("The addresses your recovery phrases hold, and the next one to add.")).toBeTruthy();
  const [held, tracked] = recordedAddresses();
  const group = within(screen.getByRole("region", { name: "Main's recovery phrase" }));
  expect(group.getByText("Address index 0")).toBeTruthy();
  expect(group.getByText(held)).toBeTruthy();
  expect(screen.queryByText(tracked)).toBeNull();
});

/** The address and public key of `phrase` at `index`, at account 0. */
function keyOf(phrase: string, index: number): { address: string; publicKey: string } {
  const account = net.keys.fromPhrase(phrase, { account: 0, index });
  const { address, publicKey } = account;
  account.release();
  return { address, publicKey };
}

/** Loads one profile holding `wallets`, with Main selected, in privacy mode when `hideBalances` is true. */
function loadProfileWallets(wallets: object[], hideBalances = false) {
  mocks.load.mockResolvedValue({ version: 2, theme: "dark", userProfiles: [{ id: "profile", name: "Test profile", createdAt: "2026-01-01", network: defaultNetwork, currency: "USD", hideBalances, selectedWalletId: "main", wallets, contacts: [] }] });
}

/** Loads one profile whose only wallet is Main, a recovery-phrase wallet at `index` of `phrase` saved without a first address. */
function loadPhraseProfile(phrase: string, index: number) {
  loadProfileWallets([{ id: "main", name: "Main", kind: "phrase", ...keyOf(phrase, index), index, createdAt: "2026-01-01" }]);
}

/**
 * Opens the profile's Accounts page and returns Main's phrase group once its add button is enabled,
 * which it is once the network is connected. Nothing here depends on what the wallet read.
 */
async function openAccounts() {
  render(<App />);
  fireEvent.click((await screen.findByText("Test profile")).closest("button")!);
  fireEvent.click(within(await screen.findByRole("navigation", { name: "Main navigation" })).getByRole("button", { name: "Accounts" }));
  const group = within(await screen.findByRole("region", { name: "Main's recovery phrase" }));
  const add = group.getByRole<HTMLButtonElement>("button", { name: /Add the next address/ });
  await vi.waitFor(() => expect(add.disabled).toBe(false));
  return group;
}

/** Opens the add flow of Main's phrase from Accounts, enters `phrase` and checks it. */
async function checkNextAddress(phrase: string) {
  const group = await openAccounts();
  fireEvent.click(group.getByRole("button", { name: /Add the next address/ }));
  enterPhrase(phrase);
}
function enterPhrase(phrase: string) {
  fireEvent.change(screen.getByLabelText(/^Recovery phrase/, { selector: "textarea" }), { target: { value: phrase } });
  fireEvent.click(screen.getByRole("button", { name: /Check the phrase/ }));
}
/** Every wallet in every state saved so far, by its index. */
const savedIndices = () => mocks.save.mock.calls.flatMap(([state]) => state.userProfiles.flatMap((profile: { wallets: { index?: number }[] }) => profile.wallets.map(wallet => wallet.index)));
const OPEN_NOTE = "The wallet is open for this session. Next time, enter its recovery phrase when you sign.";

test("an address added on Accounts is saved with its first address, and links the wallet it was checked against", async () => {
  const phrase = Mnemonic.generate();
  // Saved at index 2 before wallets kept their phrase's first address.
  loadPhraseProfile(phrase, 2);
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  const group = await openAccounts();
  expect(group.getByText("Saved before addresses were grouped by phrase. Adding its next address groups it.")).toBeTruthy();
  fireEvent.click(group.getByRole("button", { name: /Add the next address/ }));

  // A phrase of another wallet: nothing at index 3 is saved.
  enterPhrase(Mnemonic.generate());
  await screen.findByText("This recovery phrase belongs to another wallet.");
  expect(savedIndices()).not.toContain(3);

  enterPhrase(phrase);
  fireEvent.click(await screen.findByRole("button", { name: /Save address/ }));
  await screen.findByText("Wallet ready.");
  const firstAddress = keyOf(phrase, 0).address;
  const state = mocks.save.mock.calls.at(-1)![0];
  const [main, next] = state.userProfiles[0].wallets;
  expect(main).toMatchObject({ id: "main", index: 2, firstAddress });
  expect(next).toMatchObject({ name: "Main 3", kind: "phrase", ...keyOf(phrase, 3), index: 3, firstAddress });
  expect(state.userProfiles[0].selectedWalletId).toBe(next.id);
  // The state passes the metadata file's own checks, and no save holds the phrase.
  const storage = await vi.importActual<typeof import("./storage")>("./storage");
  try { await storage.saveAppState(state); } finally { window.localStorage.clear(); }
  expect(JSON.stringify(mocks.save.mock.calls)).not.toContain(phrase.split(" ").slice(0, 2).join(" "));

  // Back on the page, both wallets are one phrase.
  fireEvent.click(screen.getByRole("button", { name: /Done/ }));
  const linked = within(await screen.findByRole("region", { name: "Main's recovery phrase" }));
  expect(Array.from(linked.getAllByText(/^Address index \d+$/), term => term.textContent)).toEqual(["Address index 2", "Address index 3"]);
  expect(linked.queryByText("Saved before addresses were grouped by phrase. Adding its next address groups it.")).toBeNull();
});

test("an address added on Accounts passes over the addresses the profile holds, and links their wallets only when it is saved", async () => {
  const phrase = Mnemonic.generate();
  const createdAt = "2026-01-01";
  // Indices 1 and 3 were saved before wallets kept their phrase's first address; index 2 is tracked.
  const tracked = { id: "tracked", name: "Tracked", kind: "watch", address: keyOf(phrase, 2).address, createdAt };
  loadProfileWallets([{ id: "main", name: "Main", kind: "phrase", ...keyOf(phrase, 0), index: 0, createdAt }, { id: "one", name: "One", kind: "phrase", ...keyOf(phrase, 1), index: 1, createdAt }, tracked,
    { id: "three", name: "Three", kind: "phrase", ...keyOf(phrase, 3), index: 3, createdAt }]);
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  await checkNextAddress(phrase);
  await screen.findByRole("button", { name: /Save address/ });
  expect(screen.getByText(keyOf(phrase, 4).address)).toBeTruthy();

  // Leaving before Save saves nothing: no new wallet, and One and Three keep no first address. The
  // saves are read once the page is back, which waits past any save the leaving queued.
  fireEvent.click(screen.getByRole("button", { name: /Cancel/ }));
  const group = within(await screen.findByRole("region", { name: "Main's recovery phrase" }));
  const savedWallets = () => mocks.save.mock.calls.flatMap(([state]) => state.userProfiles.flatMap((profile: { wallets: { index?: number; firstAddress?: string }[] }) => profile.wallets));
  expect(savedWallets().filter(wallet => wallet.index === 4 || wallet.firstAddress !== undefined)).toEqual([]);
  fireEvent.click(group.getByRole("button", { name: /Add the next address/ }));
  enterPhrase(phrase);
  fireEvent.click(await screen.findByRole("button", { name: /Save address/ }));
  await screen.findByText("Wallet ready.");
  const firstAddress = keyOf(phrase, 0).address;
  const state = mocks.save.mock.calls.at(-1)![0];
  const [main, one, kept, three, next] = state.userProfiles[0].wallets;
  expect(main).not.toHaveProperty("firstAddress");
  expect(one).toMatchObject({ id: "one", index: 1, firstAddress });
  expect(kept).toEqual(tracked);
  expect(three).toMatchObject({ id: "three", index: 3, firstAddress });
  expect(next).toMatchObject({ name: "Main 4", kind: "phrase", ...keyOf(phrase, 4), index: 4, firstAddress });
  const storage = await vi.importActual<typeof import("./storage")>("./storage");
  try { await storage.saveAppState(state); } finally { window.localStorage.clear(); }

  // Back on the page, one phrase holds indices 0, 1, 3 and 4, and the tracked address is not listed.
  fireEvent.click(screen.getByRole("button", { name: /Done/ }));
  const linked = within(await screen.findByRole("region", { name: "Main's recovery phrase" }));
  expect(Array.from(linked.getAllByText(/^Address index \d+$/), term => term.textContent)).toEqual(["Address index 0", "Address index 1", "Address index 3", "Address index 4"]);
  for (const name of ["One", "Three"]) expect(screen.queryByRole("region", { name: `${name}'s recovery phrase` })).toBeNull();
});

test("an address added on Accounts passes over the wallets of its phrase that an earlier add grouped", async () => {
  const phrase = Mnemonic.generate();
  const createdAt = "2026-01-01";
  // Indices 1 and 2 were saved before wallets kept their phrase's first address.
  loadProfileWallets([{ id: "one", name: "One", kind: "phrase", ...keyOf(phrase, 1), index: 1, createdAt }, { id: "main", name: "Main", kind: "phrase", ...keyOf(phrase, 2), index: 2, createdAt }]);
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  // The wallet at index 2 is added to first: it is linked, and index 3 is saved with it.
  await checkNextAddress(phrase);
  fireEvent.click(await screen.findByRole("button", { name: /Save address/ }));
  await screen.findByText("Wallet ready.");
  fireEvent.click(screen.getByRole("button", { name: /Done/ }));

  // One still stands alone. Its next index, 2, and index 3 are wallets of its phrase already.
  const one = within(await screen.findByRole("region", { name: "One's recovery phrase" }));
  expect(Array.from(one.getAllByText(/^Address index \d+$/), term => term.textContent)).toEqual(["Address index 1"]);
  expect(one.getByText("Saved before addresses were grouped by phrase. Adding its next address groups it.")).toBeTruthy();
  fireEvent.click(one.getByRole("button", { name: /Add the next address/ }));
  enterPhrase(phrase);
  await screen.findByRole("button", { name: /Save address/ });
  const next = keyOf(phrase, 4);
  expect(screen.getByText("Address", { selector: "dt" }).nextElementSibling?.textContent).toBe(next.address);
  expect(screen.getByText("This is address 4 of the same phrase. Name it, then save it to this profile.")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: /Save address/ }));
  await screen.findByText("Wallet ready.");
  const firstAddress = keyOf(phrase, 0).address;
  const state = mocks.save.mock.calls.at(-1)![0];
  const [savedOne, main, three, four] = state.userProfiles[0].wallets;
  expect(savedOne).toMatchObject({ id: "one", index: 1, firstAddress });
  expect(main).toMatchObject({ id: "main", index: 2, firstAddress });
  expect(three).toMatchObject({ name: "Main 3", ...keyOf(phrase, 3), index: 3, firstAddress });
  expect(four).toMatchObject({ name: "One 4", kind: "phrase", ...next, index: 4, firstAddress });
  expect(state.userProfiles[0].wallets).toHaveLength(4);
  const storage = await vi.importActual<typeof import("./storage")>("./storage");
  try { await storage.saveAppState(state); } finally { window.localStorage.clear(); }

  // Back on the page, one phrase holds indices 1 to 4.
  fireEvent.click(screen.getByRole("button", { name: /Done/ }));
  const linked = within(await screen.findByRole("region", { name: "One's recovery phrase" }));
  expect(Array.from(linked.getAllByText(/^Address index \d+$/), term => term.textContent)).toEqual(["Address index 1", "Address index 2", "Address index 3", "Address index 4"]);
  expect(screen.queryByRole("region", { name: "Main's recovery phrase" })).toBeNull();
});

const HELD = "This address is already a wallet of this profile.";

/**
 * Loads Main, at index 0 of a new phrase, with Holder, a phrase wallet whose edited metadata gives
 * it the address at index 1 of that phrase at `place`; then adds Main's next address and saves it.
 * The review must offer the held address: it is not passed over.
 */
async function saveHeldAddress(place: { index: number; firstAddress?: string }) {
  const phrase = Mnemonic.generate();
  const held = keyOf(phrase, 1);
  loadProfileWallets([{ id: "main", name: "Main", kind: "phrase", ...keyOf(phrase, 0), index: 0, createdAt: "2026-01-01" }, { id: "holder", name: "Holder", kind: "phrase", ...held, ...place, createdAt: "2026-01-01" }]);
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  await checkNextAddress(phrase);
  await screen.findByRole("button", { name: /Save address/ });
  expect(screen.getByText("Address", { selector: "dt" }).nextElementSibling?.textContent).toBe(held.address);
  fireEvent.click(screen.getByRole("button", { name: /Save address/ }));
}

/** Expects the save refused as an address the profile holds: nothing saved at index 1, no key open, the phrase asked again. */
async function expectHeldRefused() {
  expect((await screen.findByText(HELD)).getAttribute("role")).toBe("alert");
  expect(savedIndices()).not.toContain(1);
  expect(anyOpen()).toBe(false);
  expect(screen.queryByRole("button", { name: /Save address/ })).toBeNull();
  expect(screen.getByRole("button", { name: /Check the phrase/ })).toBeTruthy();
}

test("an address added on Accounts that a wallet grouped under another first address holds is not passed over, and the save refuses it", async () => {
  await saveHeldAddress({ index: 2, firstAddress: keyOf(Mnemonic.generate(), 0).address });
  await expectHeldRefused();
});

test("an address added on Accounts that a wallet at index 0 holds is not passed over, and the save refuses it", async () => {
  await saveHeldAddress({ index: 0 });
  await expectHeldRefused();
});

test("in privacy mode the page hides its addresses, and the add flow's review shows the full address it saves", async () => {
  const phrase = Mnemonic.generate();
  const main = keyOf(phrase, 0);
  loadProfileWallets([{ id: "main", name: "Main", kind: "phrase", ...main, index: 0, createdAt: "2026-01-01" }], true);
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  const group = await openAccounts();
  expect(group.queryByText(main.address)).toBeNull();
  expect(group.getByText("••••••••••••")).toBeTruthy();
  fireEvent.click(group.getByRole("button", { name: /Add the next address/ }));
  enterPhrase(phrase);
  await screen.findByRole("button", { name: /Save address/ });
  // What is shown is what is saved.
  const next = keyOf(phrase, 1).address;
  const shown = screen.getByText("Address", { selector: "dt" }).nextElementSibling;
  expect(shown?.textContent).toBe(next);
  fireEvent.click(screen.getByRole("button", { name: /Save address/ }));
  await screen.findByText("Wallet ready.");
  expect(mocks.save.mock.calls.at(-1)![0].userProfiles[0].wallets[1]).toMatchObject({ address: next, index: 1 });
});

test("even in dev mode the sidebar has no Security section and no risk legend", async () => {
  window.localStorage.setItem("iceroot.wallet.preview.dev-mode", "1");
  try {
    loadHeldProfile();
    mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
    render(<App />);
    fireEvent.click((await screen.findByText("Test profile")).closest("button")!);
    const nav = await screen.findByRole("navigation", { name: "Main navigation" });
    await within(nav).findByRole("group", { name: "My validator" });
    expect(within(nav).getAllByRole("group").map(group => group.getAttribute("aria-label"))).toEqual(["Wallet", "Operations", "Governance", "My validator", "Network"]);
    expect(screen.queryByText(/risk legend/i)).toBeNull();
  } finally { window.localStorage.clear(); }
});

test("a wallet from a recovery phrase brings Voting into the Governance group, without dev mode", async () => {
  try {
    loadHeldProfile();
    mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
    render(<App />);
    fireEvent.click((await screen.findByText("Test profile")).closest("button")!);
    const group = (name: string) => within(screen.getByRole("group", { name }));
    const items = (name: string) => group(name).getAllByRole("button").map(button => button.getAttribute("aria-label"));
    await screen.findByRole("group", { name: "Governance" });
    expect(items("Operations")).toEqual(["Send", "Receive", "Contacts", "Account link"]);
    expect(items("Governance")).toEqual(["Voting", "Validators"]);
    expect(group("Governance").getByRole("button", { name: "Voting" }).getAttribute("aria-disabled")).toBeNull();
    // The group's name is a label, like the other groups' names: no button and no focus stop.
    for (const name of ["Operations", "Governance"]) {
      const label = group(name).getByText(name, { selector: ".nav-label" });
      expect([label.tagName, label.getAttribute("aria-hidden"), label.tabIndex, label.closest("button")]).toEqual(["SPAN", "true", -1, null]);
    }
    // Dev mode adds the planned features, and Staking is not one of them any more.
    fireEvent.click(screen.getByRole("switch", { name: "Dev mode" }));
    expect(screen.getByRole("switch", { name: "Dev mode" }).getAttribute("aria-checked")).toBe("true");
    expect(group("Wallet").getByRole("button", { name: "Multisig" }).getAttribute("aria-disabled")).toBe("true");
    expect(items("Operations")).toEqual(["Send", "Receive", "Contacts", "Account link"]);
    expect(items("Governance")).toEqual(["Voting", "Validators"]);
    expect(items("Network")).toEqual(["Peers"]);
    expect(screen.queryByRole("button", { name: "Staking" })).toBeNull();
  } finally { window.localStorage.clear(); markReminded(); }
});

/** The accessible names of the items of the sidebar group `name`, in order. */
function groupItems(name: string): (string | null)[] {
  return within(screen.getByRole("group", { name })).getAllByRole("button").map(button => button.getAttribute("aria-label"));
}

/**
 * Makes the held wallet's account, as `on` reads it, the validator `name`: the account carries
 * that validator name, and the list's entry of that name holds the held wallet's address.
 */
function heldIsValidator(on: Network, name: string) {
  const [held] = recordedAddresses();
  const get = on.accounts.get.bind(on.accounts);
  vi.spyOn(on.accounts, "get").mockImplementation(async address => { const info = await get(address); return address === held ? { ...info, validatorName: name } : info; });
  const list = on.validators.list.bind(on.validators);
  vi.spyOn(on.validators, "list").mockImplementation(async options => { const page = await list(options); return { ...page, items: page.items.map(each => each.name === name ? { ...each, address: held } : each) }; });
}

/**
 * Opens the profile of `loadHeldProfile` on a node that can go down, with the block watch driven
 * by the test. Given `hold`, the first wallet read waits for it.
 */
async function heldProfileOnSwitchableNode(hold?: Promise<void>) {
  const switchable = await switchableNetwork();
  const { net: live } = switchable;
  let handler: ((event: WatchEvent) => void) | undefined;
  vi.spyOn(live, "watch").mockImplementation((_filter, next) => { handler = next; return () => {}; });
  if (hold) {
    const refresh = live.refresh.bind(live);
    vi.spyOn(live, "refresh").mockImplementationOnce(async () => { await hold; return refresh(); });
  }
  loadHeldProfile();
  mocks.open.mockResolvedValue({ net: live, nethash: live.chain.nethash });
  render(<App />);
  fireEvent.click((await screen.findByText("Test profile")).closest("button")!);
  await screen.findByRole("button", { name: /^Connection status: ?Live$/ });
  await vi.waitFor(() => expect(handler).toBeDefined());
  const report = (event: WatchEvent) => act(() => handler!(event));
  /** A read fails as one through a node that does not answer. */
  const fail = async () => {
    switchable.node.state = "down";
    report({ type: "error", error: await live.refresh().catch((error: unknown) => error) });
    await screen.findByText(NOT_CONNECTED);
  };
  return { ...switchable, report, fail, nav: within(screen.getByRole("navigation", { name: "Main navigation" })) };
}

test("a wallet from a recovery phrase that is no validator brings Registration into the My validator group", async () => {
  loadHeldProfile();
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  render(<App />);
  fireEvent.click((await screen.findByText("Test profile")).closest("button")!);
  const group = await screen.findByRole("group", { name: "My validator" });
  expect(within(screen.getByRole("navigation", { name: "Main navigation" })).getAllByRole("group").map(each => each.getAttribute("aria-label"))).toEqual(["Wallet", "Operations", "Governance", "My validator"]);
  expect(groupItems("My validator")).toEqual(["Registration", "Proposal", "Profile"]);
  const label = within(group).getByText("My validator", { selector: ".nav-label" });
  expect([label.tagName, label.getAttribute("aria-hidden"), label.closest("button")]).toEqual(["SPAN", "true", null]);
  const item = within(group).getByRole("button", { name: "Registration" });
  expect(item.querySelector("svg.lucide-user-plus")).not.toBeNull();
  fireEvent.click(item);
  expect(await screen.findByRole("heading", { name: "Registration", level: 1 })).toBeTruthy();
  expect(screen.getByText("Register a wallet's account as a validator, reviewed before you sign.")).toBeTruthy();
  expect(screen.getByRole("heading", { name: "This wallet's validator", level: 2 })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Register as a validator" })).toBeTruthy();
});

test("the My validator items name their group in their hints and in the breadcrumb of their pages; other items keep their label alone", async () => {
  loadHeldProfile();
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  render(<App />);
  fireEvent.click((await screen.findByText("Test profile")).closest("button")!);
  const item = within(await screen.findByRole("group", { name: "My validator" })).getByRole("button", { name: "Registration" });
  const voting = within(screen.getByRole("group", { name: "Governance" })).getByRole("button", { name: "Voting" });
  const hint = () => document.querySelector(".nav-hint")?.textContent;
  // Labels are hidden, so a resting pointer or keyboard focus shows the hint.
  fireEvent.mouseEnter(item);
  expect(hint()).toBe("My validator: Registration");
  fireEvent.mouseLeave(item);
  expect(hint()).toBeUndefined();
  fireEvent.focus(item);
  expect(hint()).toBe("My validator: Registration");
  fireEvent.blur(item);
  fireEvent.mouseEnter(voting);
  expect(hint()).toBe("Voting");
  fireEvent.mouseLeave(voting);
  expect(item.getAttribute("aria-label")).toBe("Registration");

  const crumbs = () => [...document.querySelectorAll(".breadcrumb > span")].map(span => span.textContent);
  fireEvent.click(item);
  await screen.findByRole("heading", { name: "Registration", level: 1 });
  expect(crumbs()).toEqual(["Test profile", "My validator", "Registration"]);
  fireEvent.click(within(screen.getByRole("group", { name: "Governance" })).getByRole("button", { name: "Validators" }));
  await screen.findByRole("heading", { name: "Validators", level: 1 });
  expect(crumbs()).toEqual(["Test profile", "Validators"]);
});

test("Registration opens on a tracked selection with why it cannot register, and offers it once a wallet from a recovery phrase is chosen", async () => {
  loadHeldProfile("tracked");
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  render(<App />);
  fireEvent.click((await screen.findByText("Test profile")).closest("button")!);
  fireEvent.click(within(await screen.findByRole("group", { name: "My validator" })).getByRole("button", { name: "Registration" }));
  expect(await screen.findByText("This wallet holds no key. Select a wallet from a recovery phrase to register.")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Register as a validator" })).toBeNull();
  fireEvent.change(screen.getByRole("combobox"), { target: { value: "held" } });
  expect(await screen.findByRole("button", { name: "Register as a validator" })).toBeTruthy();
});

test("Registration shows only once a read checked against the pinned identity answers, and leaves while a failed read waits for its check", async () => {
  let answer!: () => void;
  const answered = new Promise<void>(resolve => { answer = resolve; });
  const { node, report, fail, nav } = await heldProfileOnSwitchableNode(answered);
  // The first read has not answered: the group holds only the items every profile has.
  expect(nav.getByRole("group", { name: "Governance" })).toBeTruthy();
  expect(groupItems("My validator")).toEqual(["Proposal", "Profile"]);
  answer();
  await nav.findByRole("button", { name: "Registration" });
  expect(groupItems("My validator")).toEqual(["Registration", "Proposal", "Profile"]);

  await fail();
  expect(groupItems("My validator")).toEqual(["Proposal", "Profile"]);
  node.state = "up";
  report(blockEvent());
  await nav.findByRole("button", { name: "Registration" });
  expect(groupItems("My validator")).toEqual(["Registration", "Proposal", "Profile"]);
});

test("an open Registration page keeps its item while a failed read waits for its check, and offers no registration until a checked read answers", async () => {
  const { node, report, fail, nav } = await heldProfileOnSwitchableNode();
  fireEvent.click(await nav.findByRole("button", { name: "Registration" }));
  await screen.findByRole("button", { name: "Register as a validator" });

  await fail();
  expect(groupItems("My validator")).toEqual(["Registration", "Proposal", "Profile"]);
  expect(screen.queryByRole("button", { name: "Register as a validator" })).toBeNull();
  node.state = "up";
  report(blockEvent());
  expect(await screen.findByRole("button", { name: "Register as a validator" })).toBeTruthy();
});

test("a validator's wallet brings Resignation into the My validator group instead of Registration", async () => {
  const [validator] = (await loadWalletData(net, [])).validators;
  heldIsValidator(net, validator.name);
  loadHeldProfile();
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  render(<App />);
  fireEvent.click((await screen.findByText("Test profile")).closest("button")!);
  const group = await screen.findByRole("group", { name: "My validator" });
  expect(groupItems("My validator")).toEqual(["Resignation", "Proposal", "Profile"]);
  const item = within(group).getByRole("button", { name: "Resignation" });
  expect(item.querySelector("svg.lucide-user-minus")).not.toBeNull();
  fireEvent.click(item);
  expect(await screen.findByRole("heading", { name: "Resignation", level: 1 })).toBeTruthy();
  expect(screen.getByText("Resign your validator for now or for good, or revoke a resignation, reviewed before you sign.")).toBeTruthy();
  expect(screen.getByText(/^This wallet's validator: /).textContent).toBe(`This wallet's validator: ${validator.name}, ${STATUS_WORDS[validator.status]}.`);
  expect(screen.getByRole("button", { name: "Resign for good" })).toBeTruthy();
});

test("an open validator page keeps its item when the next read no longer offers it, until another page opens", async () => {
  const { net: live, report, nav } = await heldProfileOnSwitchableNode();
  fireEvent.click(await nav.findByRole("button", { name: "Registration" }));
  await screen.findByRole("button", { name: "Register as a validator" });
  const [validator] = (await loadWalletData(live, [])).validators;
  heldIsValidator(live, validator.name);
  report(blockEvent());
  await screen.findByText(`This account is registered as the validator ${validator.name}.`);
  expect(groupItems("My validator")).toEqual(["Registration", "Resignation", "Proposal", "Profile"]);
  fireEvent.click(nav.getByRole("button", { name: "Overview" }));
  await screen.findByRole("heading", { name: "Overview", level: 1 });
  expect(groupItems("My validator")).toEqual(["Resignation", "Proposal", "Profile"]);
});

/**
 * Focuses the page's Wallet selector and selects the wallet `id` with it: the selector stays the
 * same element, keeps focus and shows that wallet.
 */
function selectKeepingFocus(id: string) {
  const select = screen.getByRole<HTMLSelectElement>("combobox");
  act(() => { select.focus(); });
  expect(document.activeElement).toBe(select);
  fireEvent.change(select, { target: { value: id } });
  expect([screen.getByRole("combobox") === select, document.activeElement === select, select.value]).toEqual([true, true, id]);
}

/** The button `name` once it is enabled. */
const enabledButton = (name: string) => vi.waitFor(() => {
  const button = screen.getByRole<HTMLButtonElement>("button", { name });
  expect(button.disabled).toBe(false);
  return button;
});

test("Registration's Wallet selector keeps focus when it selects another wallet, and a typed name stays with no other wallet", async () => {
  loadHeldProfile();
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  render(<App />);
  fireEvent.click((await screen.findByText("Test profile")).closest("button")!);
  fireEvent.click(await within(await screen.findByRole("group", { name: "My validator" })).findByRole("button", { name: "Registration" }));
  fireEvent.click(await screen.findByRole("button", { name: "Register as a validator" }));
  fireEvent.change(screen.getByLabelText(/^Validator name/), { target: { value: "carried" } });
  exitFlow();

  selectKeepingFocus("tracked");
  expect(screen.getByText("This wallet holds no key. Select a wallet from a recovery phrase to register.")).toBeTruthy();
  selectKeepingFocus("held");
  fireEvent.click(screen.getByRole("button", { name: "Register as a validator" }));
  expect(screen.getByLabelText<HTMLInputElement>(/^Validator name/).value).toBe("");
});

test("Resignation's Wallet selector keeps focus when it selects another wallet", async () => {
  const [validator] = (await loadWalletData(net, [])).validators;
  heldIsValidator(net, validator.name);
  loadHeldProfile();
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  render(<App />);
  fireEvent.click((await screen.findByText("Test profile")).closest("button")!);
  fireEvent.click(await within(await screen.findByRole("group", { name: "My validator" })).findByRole("button", { name: "Resignation" }));
  await screen.findByRole("button", { name: "Resign for good" });

  selectKeepingFocus("tracked");
  expect(screen.getByText("This wallet holds no key. Select a wallet from a recovery phrase to resign.")).toBeTruthy();
  selectKeepingFocus("held");
  expect(screen.getByRole("button", { name: "Resign for good" })).toBeTruthy();
});

test("Voting's Wallet selector keeps focus when it selects another wallet, and the vote's choices stay with no other wallet", async () => {
  loadHeldProfile();
  votes.readSnapshot.mockResolvedValue(VoteSnapshot.fromValidators(net.chain, net.height, [...(await loadWalletData(net, [])).validators]));
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  render(<App />);
  fireEvent.click((await screen.findByText("Test profile")).closest("button")!);
  fireEvent.click(within(await screen.findByRole("group", { name: "Governance" })).getByRole("button", { name: "Voting" }));
  fireEvent.click(await enabledButton("Choose a vote"));
  fireEvent.click(screen.getByRole("radio", { name: /^Manual/ }));
  exitFlow();

  selectKeepingFocus("tracked");
  expect(screen.getByText("This wallet holds no key. Select a wallet from a recovery phrase to vote.")).toBeTruthy();
  selectKeepingFocus("held");
  fireEvent.click(await enabledButton("Choose a vote"));
  expect(screen.getByRole<HTMLInputElement>("radio", { name: /^Diversity/ }).checked).toBe(true);
});

test.each(["Registration", "Resignation"])("%s is left for Overview once the profile holds no wallet that can sign", async name => {
  if (name === "Resignation") heldIsValidator(net, (await loadWalletData(net, [])).validators[0].name);
  loadHeldProfile();
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  render(<App />);
  fireEvent.click((await screen.findByText("Test profile")).closest("button")!);
  fireEvent.click(await within(await screen.findByRole("group", { name: "My validator" })).findByRole("button", { name }));
  await screen.findByRole("heading", { name, level: 1 });

  // No screen removes the last wallet that can sign while this page is open: a deletion starts on
  // Wallets or Settings, which open in its place. So the profile the app loaded is left with its
  // tracked address alone, in place, and the next render, which opening the wallet menu brings,
  // reads it.
  const loaded: { userProfiles: { wallets: { kind: string }[] }[] } = await mocks.load.mock.results[0].value;
  const wallets = loaded.userProfiles[0].wallets;
  wallets.splice(0, wallets.length, ...wallets.filter(wallet => wallet.kind !== "phrase"));
  fireEvent.click(screen.getByRole("button", { name: "Open profile and wallets" }));
  expect(await screen.findByRole("heading", { name: "Overview", level: 1 })).toBeTruthy();
});

test("Validators lists the validators and offers no vote or validator action", async () => {
  loadHeldProfile();
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  render(<App />);
  fireEvent.click((await screen.findByText("Test profile")).closest("button")!);
  fireEvent.click(within(await screen.findByRole("group", { name: "Governance" })).getByRole("button", { name: "Validators" }));
  await screen.findByRole("heading", { name: "Validator directory", level: 2 });
  expect(screen.getByRole("heading", { name: "Validators", level: 1 })).toBeTruthy();
  expect(screen.getByText("Follow the validators on the network.")).toBeTruthy();
  expect(document.querySelector(".breadcrumb")?.lastElementChild?.textContent).toBe("Validators");
  // No button names the page Governance any more; only the sidebar group keeps that word.
  expect(screen.queryByRole("button", { name: "Governance" })).toBeNull();
  for (const name of [/^Choose a vote$/, /^Register as a validator$/, /^Resign for/, /^Revoke the resignation$/]) expect(screen.queryByRole("button", { name })).toBeNull();
});

test("Validators shows the selected wallet's vote, and offers Voting only to a profile that can sign", async () => {
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  render(<App />);
  fireEvent.click((await screen.findByText("Test profile")).closest("button")!);
  fireEvent.click(within(await screen.findByRole("group", { name: "Governance" })).getByRole("button", { name: "Validators" }));
  // The tracked address alone: its vote, and no way to Voting.
  const tracked = within((await screen.findByRole("heading", { name: "This wallet's vote" })).closest("section")!);
  expect(tracked.getAllByRole("listitem").length).toBeGreaterThan(0);
  expect(screen.queryByRole("button", { name: "Open Voting" })).toBeNull();
  cleanup();

  loadHeldProfile();
  render(<App />);
  fireEvent.click((await screen.findByText("Test profile")).closest("button")!);
  fireEvent.click(within(await screen.findByRole("group", { name: "Governance" })).getByRole("button", { name: "Validators" }));
  fireEvent.click(await screen.findByRole("button", { name: "Open Voting" }));
  await screen.findByRole("heading", { name: "Voting", level: 1 });
});

test("the overview's Validators and your vote opens Validators", async () => {
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  render(<App />);
  fireEvent.click((await screen.findByText("Test profile")).closest("button")!);
  fireEvent.click(await screen.findByRole("button", { name: "Validators and your vote" }));
  await screen.findByRole("heading", { name: "Validators", level: 1 });
});

test("a wallet's Voting tab opens Voting for a wallet from a recovery phrase, and its Validators tab Validators for a tracked one", async () => {
  loadHeldProfile();
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  render(<App />);
  fireEvent.click((await screen.findByText("Test profile")).closest("button")!);
  // Voting has the ballot box icon and Validators a server icon, in the sidebar and on a wallet's tab.
  const governance = within(await screen.findByRole("group", { name: "Governance" }));
  expect([governance.getByRole("button", { name: "Voting" }), governance.getByRole("button", { name: "Validators" })].map(button => button.querySelector("svg")?.getAttribute("class")))
    .toEqual([expect.stringContaining("lucide-vote"), expect.stringContaining("lucide-server")]);
  const tabIcon = () => document.querySelector(".wallet-tab-empty svg")?.getAttribute("class");
  const openTab = async (wallet: string, tab: string) => {
    fireEvent.click(within(await screen.findByRole("navigation", { name: "Main navigation" })).getByRole("button", { name: "Wallets" }));
    fireEvent.click((await screen.findByText(wallet, { selector: ".wallet-card strong" })).closest("button")!);
    const tabs = within(await screen.findByRole("navigation", { name: "Wallet sections" }));
    expect(tabs.getAllByRole("button").map(button => button.textContent)).toEqual(["Activity", tab, "Assets"]);
    fireEvent.click(tabs.getByRole("button", { name: tab }));
  };

  await openTab("Main", "Voting");
  expect(screen.getByText("Review your vote.")).toBeTruthy();
  expect(tabIcon()).toEqual(expect.stringContaining("lucide-vote"));
  fireEvent.click(screen.getByRole("button", { name: "Open Voting" }));
  await screen.findByRole("heading", { name: "Voting", level: 1 });
  expect(screen.getByText("Choose the validators your vote supports, reviewed before you sign.")).toBeTruthy();

  await openTab("Tracked", "Validators");
  expect(screen.getByText("Review this wallet's vote. A tracked wallet cannot vote.")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Open Voting" })).toBeNull();
  expect(screen.getByText("Validators", { selector: ".wallet-tab-empty strong" })).toBeTruthy();
  expect(tabIcon()).toEqual(expect.stringContaining("lucide-server"));
  fireEvent.click(screen.getByRole("button", { name: "Open Validators" }));
  await screen.findByRole("heading", { name: "Validators", level: 1 });
});

const KEPT_VOTE = "Your vote stays as it is until you sign a new one.";
/**
 * The notes that hold the kept-vote banner's sentence. Voting's own check of a kept selection shows
 * the same sentence outside any note.
 */
const keptVoteNotes = () => screen.queryAllByText(KEPT_VOTE).flatMap(sentence => sentence.closest<HTMLElement>("[role=note]") ?? []);
/** The kept-vote banner: the one note that holds its sentence. */
function keptVoteBannerNow() {
  const notes = keptVoteNotes();
  expect(notes).toHaveLength(1);
  return within(notes[0]);
}
/** The kept-vote banner, once it shows. */
async function keptVoteBanner() {
  await screen.findAllByText(KEPT_VOTE);
  return keptVoteBannerNow();
}

/**
 * Loads a profile with the phrase wallet Main, whose kept vote selection has a pick that resigned
 * since, and the tracked wallet Tracked, with `selectedWalletId` in use. Main's account votes for
 * exactly the kept validators (`net` answers so). Returns the resigned pick.
 */
async function loadStaleSelection(selectedWalletId = "held"): Promise<string> {
  const [held, tracked] = recordedAddresses();
  const validators = [...(await loadWalletData(net, [])).validators];
  const selection = choose(net, VoteSnapshot.fromValidators(net.chain, net.height, validators), held, "diversity", 20, 0);
  const gone = selection.entries[0].validator;
  const later = validators.map(validator => validator.name === gone ? { ...validator, status: "resigned-temporary" as const, rank: undefined } : validator);
  votes.readSnapshot.mockResolvedValue(VoteSnapshot.fromValidators(net.chain, net.height, later));
  ({ net } = await recordedNetwork({ votes: { [held]: selection.vote } }));
  mocks.load.mockResolvedValue({ version: 2, theme: "dark", userProfiles: [{ id: "profile", name: "Test profile", createdAt: "2026-01-01", network: defaultNetwork, currency: "USD", hideBalances: false, selectedWalletId,
    wallets: [{ id: "held", name: "Main", kind: "phrase", address: held, index: 0, createdAt: "2026-01-01", selection: keepSelection(selection) }, { id: "tracked", name: "Tracked", kind: "watch", address: tracked, createdAt: "2026-01-01" }], contacts: [] }] });
  return gone;
}

test("a kept selection with a pick that no longer meets its criteria opens Voting to review a new one", async () => {
  const gone = await loadStaleSelection();
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  render(<App />);
  fireEvent.click((await screen.findByText("Test profile")).closest("button")!);

  const banner = await keptVoteBanner();
  expect(banner.getByText(new RegExp(`^Main: ${gone}: `))).toBeTruthy();
  fireEvent.click(banner.getByRole("button", { name: "Open Voting" }));
  await screen.findByRole("heading", { name: "Voting", level: 1 });
  // Voting's own check shows the same sentence; the banner is still the one note that holds it.
  await vi.waitFor(() => expect(screen.getAllByText(KEPT_VOTE)).toHaveLength(2));
  expect(keptVoteNotes()).toHaveLength(1);
});

/**
 * Loads a profile with the phrase wallets Main and Savings, each with a kept vote selection whose
 * first pick resigned since, with `selectedWalletId` in use. Each account votes for exactly its kept
 * validators, or Main's for `mainVote` when given (`net` answers so). Returns the validators as they
 * are now, which the check also reads.
 */
async function loadTwoStaleSelections(selectedWalletId = "main", mainVote?: readonly VoteEntry[]): Promise<VoteSnapshot> {
  const [main, savings] = recordedAddresses();
  const validators = [...(await loadWalletData(net, [])).validators];
  const snapshot = VoteSnapshot.fromValidators(net.chain, net.height, validators);
  const [mainKept, savingsKept] = [main, savings].map(address => choose(net, snapshot, address, "diversity", 20, 0));
  const gone = new Set([mainKept.entries[0].validator, savingsKept.entries[0].validator]);
  const later = VoteSnapshot.fromValidators(net.chain, net.height, validators.map(validator => gone.has(validator.name) ? { ...validator, status: "resigned-temporary" as const, rank: undefined } : validator));
  votes.readSnapshot.mockResolvedValue(later);
  ({ net } = await recordedNetwork({ votes: { [main]: mainVote ?? mainKept.vote, [savings]: savingsKept.vote } }));
  mocks.load.mockResolvedValue({ version: 2, theme: "dark", userProfiles: [{ id: "profile", name: "Test profile", createdAt: "2026-01-01", network: defaultNetwork, currency: "USD", hideBalances: false, selectedWalletId,
    wallets: [{ id: "main", name: "Main", kind: "phrase", address: main, index: 0, createdAt: "2026-01-01", selection: keepSelection(mainKept) }, { id: "savings", name: "Savings", kind: "phrase", address: savings, index: 0, createdAt: "2026-01-01", selection: keepSelection(savingsKept) }], contacts: [] }] });
  return later;
}

test("removing a wallet takes its kept-selection warnings off the banner, and leaves another wallet's", async () => {
  await loadTwoStaleSelections();
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  render(<App />);
  fireEvent.click((await screen.findByText("Test profile")).closest("button")!);
  await keptVoteBanner();
  const banner = keptVoteBannerNow;
  expect(banner().getAllByText(/^Main: /).length).toBeGreaterThan(0);
  expect(banner().getAllByText(/^Savings: /).length).toBeGreaterThan(0);

  fireEvent.click(within(screen.getByRole("navigation", { name: "Main navigation" })).getByRole("button", { name: "Wallets" }));
  fireEvent.click((await screen.findByText("Main", { selector: ".wallet-card strong" })).closest("button")!);
  await deleteFromPage();
  await screen.findByText("Wallet deleted.");
  // Before the next connection: Main's warnings are gone, and Savings, which can sign, keeps its own.
  expect(banner().queryAllByText(/^Main: /)).toEqual([]);
  expect(banner().getAllByText(/^Savings: /).length).toBeGreaterThan(0);
  expect(banner().getByRole("button", { name: "Open Voting" })).toBeTruthy();
  expect(mocks.open).toHaveBeenCalledTimes(1);
});

test("a removed wallet's kept-selection warnings stay off the banner when the check answers after it left", async () => {
  const later = await loadTwoStaleSelections();
  let answer!: (snapshot: VoteSnapshot) => void;
  votes.readSnapshot.mockImplementation(() => new Promise<VoteSnapshot>(resolve => { answer = resolve; }));
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  render(<App />);
  fireEvent.click((await screen.findByText("Test profile")).closest("button")!);
  // The check started with both wallets, and has not answered when Main is removed.
  await vi.waitFor(() => expect(votes.readSnapshot).toHaveBeenCalledTimes(1));

  fireEvent.click(within(await screen.findByRole("navigation", { name: "Main navigation" })).getByRole("button", { name: "Wallets" }));
  fireEvent.click((await screen.findByText("Main", { selector: ".wallet-card strong" })).closest("button")!);
  await deleteFromPage();
  await screen.findByText("Wallet deleted.");
  expect(keptVoteNotes()).toEqual([]);

  await act(async () => answer(later));
  const banner = await keptVoteBanner();
  expect(banner.queryAllByText(/^Main: /)).toEqual([]);
  expect(banner.getAllByText(/^Savings: /).length).toBeGreaterThan(0);
  expect(mocks.open).toHaveBeenCalledTimes(1);
});

test("the kept-selection warning offers no new selection once the profile holds no wallet that can sign", async () => {
  await loadStaleSelection();
  // A check that could not read the validators is no wallet's warning, so it stays on screen once
  // Main, the one wallet that can sign, is removed, with only the tracked wallet in the profile.
  votes.readSnapshot.mockRejectedValue(new NodeUnavailable("no relay answered"));
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  render(<App />);
  fireEvent.click((await screen.findByText("Test profile")).closest("button")!);
  expect((await keptVoteBanner()).getByRole("button", { name: "Open Voting" })).toBeTruthy();

  fireEvent.click(within(screen.getByRole("navigation", { name: "Main navigation" })).getByRole("button", { name: "Wallets" }));
  fireEvent.click((await screen.findByText("Main", { selector: ".wallet-card strong" })).closest("button")!);
  await deleteFromPage();
  await screen.findByText("Wallet deleted.");
  expect(within(screen.getByRole("navigation", { name: "Main navigation" })).queryByRole("button", { name: "Voting" })).toBeNull();
  const banner = keptVoteBannerNow();
  expect(banner.queryByRole("button", { name: "Open Voting" })).toBeNull();
});

/** The wallet the Wallet selector of the open page shows. */
const selectedInPage = () => document.querySelector<HTMLSelectElement>(".wallet-select select")?.value;

test("the kept-vote banner's Open Voting opens Voting on the one wallet its warnings name", async () => {
  await loadStaleSelection("tracked");
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  render(<App />);
  fireEvent.click((await screen.findByText("Test profile")).closest("button")!);
  fireEvent.click((await keptVoteBanner()).getByRole("button", { name: "Open Voting" }));
  await screen.findByRole("heading", { name: "Voting", level: 1 });
  expect(selectedInPage()).toBe("held");
  // Main's own check of its kept selection shows.
  expect(await screen.findByLabelText("Check of your kept selection")).toBeTruthy();
});

test("the kept-vote banner's Open Voting keeps the wallet in use when its warnings name two wallets, or a failed check names none", async () => {
  await loadTwoStaleSelections("savings");
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  render(<App />);
  fireEvent.click((await screen.findByText("Test profile")).closest("button")!);
  const banner = await keptVoteBanner();
  expect([banner.getAllByText(/^Main: /).length > 0, banner.getAllByText(/^Savings: /).length > 0]).toEqual([true, true]);
  fireEvent.click(banner.getByRole("button", { name: "Open Voting" }));
  await screen.findByRole("heading", { name: "Voting", level: 1 });
  expect(selectedInPage()).toBe("savings");
  cleanup();

  await loadStaleSelection("tracked");
  votes.readSnapshot.mockRejectedValue(new NodeUnavailable("no relay answered"));
  render(<App />);
  fireEvent.click((await screen.findByText("Test profile")).closest("button")!);
  fireEvent.click((await keptVoteBanner()).getByRole("button", { name: "Open Voting" }));
  await screen.findByRole("heading", { name: "Voting", level: 1 });
  expect(selectedInPage()).toBe("tracked");
  expect(screen.getByText("This wallet holds no key. Select a wallet from a recovery phrase to vote.")).toBeTruthy();
});

test("while a save runs, the kept-vote banner's Open Voting changes neither the wallet in use nor the page", async () => {
  await loadStaleSelection("tracked");
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  render(<App />);
  fireEvent.click((await screen.findByText("Test profile")).closest("button")!);
  await keptVoteBanner();
  // A rename of Tracked, the wallet in use, whose save waits.
  fireEvent.click(within(screen.getByRole("navigation", { name: "Main navigation" })).getByRole("button", { name: "Wallets" }));
  fireEvent.click((await screen.findByText("Tracked", { selector: ".wallet-card strong" })).closest("button")!);
  fireEvent.click(await screen.findByRole("button", { name: "Rename wallet" }));
  fireEvent.change(await screen.findByLabelText(/^Wallet name/), { target: { value: "Renamed" } });
  let finishRename: (() => void) | undefined;
  mocks.save.mockImplementation(state => !finishRename && state.userProfiles[0].wallets.some((wallet: { name: string }) => wallet.name === "Renamed") ? new Promise<void>(resolve => { finishRename = resolve; }) : Promise.resolve());
  fireEvent.click(screen.getByRole("button", { name: /Save name/ }));
  await vi.waitFor(() => expect(finishRename).toBeDefined());

  // The banner names Main alone; pressed while the rename's save runs, it changes nothing.
  fireEvent.click(keptVoteBannerNow().getByRole("button", { name: "Open Voting" }));
  expect(screen.queryByRole("heading", { name: "Voting", level: 1 })).toBeNull();
  finishRename!();
  await screen.findByText("Wallet renamed.");
  expect(screen.queryByRole("heading", { name: "Voting", level: 1 })).toBeNull();
  expect(savedSelection("held")).toBe(false);
});

test("on Voting the kept-vote banner keeps its sentence and offers no Open Voting, so a vote flow open for another wallet stays", async () => {
  // Main, in use, keeps no selection; Savings keeps one whose first pick resigned since, and its
  // account votes for exactly those validators, so the banner names Savings alone.
  const [main, savings] = recordedAddresses();
  const validators = [...(await loadWalletData(net, [])).validators];
  const savingsKept = choose(net, VoteSnapshot.fromValidators(net.chain, net.height, validators), savings, "diversity", 20, 0);
  const gone = savingsKept.entries[0].validator;
  votes.readSnapshot.mockResolvedValue(VoteSnapshot.fromValidators(net.chain, net.height, validators.map(validator => validator.name === gone ? { ...validator, status: "resigned-temporary" as const, rank: undefined } : validator)));
  ({ net } = await recordedNetwork({ votes: { [savings]: savingsKept.vote } }));
  mocks.load.mockResolvedValue({ version: 2, theme: "dark", userProfiles: [{ id: "profile", name: "Test profile", createdAt: "2026-01-01", network: defaultNetwork, currency: "USD", hideBalances: false, selectedWalletId: "main",
    wallets: [{ id: "main", name: "Main", kind: "phrase", address: main, index: 0, createdAt: "2026-01-01" }, { id: "savings", name: "Savings", kind: "phrase", address: savings, index: 0, createdAt: "2026-01-01", selection: keepSelection(savingsKept) }], contacts: [] }] });
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  render(<App />);
  fireEvent.click((await screen.findByText("Test profile")).closest("button")!);
  // Off Voting, the banner offers Open Voting on Savings.
  const banner = await keptVoteBanner();
  expect(banner.getByText(new RegExp(`^Savings: ${gone}: `))).toBeTruthy();
  expect(banner.queryAllByText(/^Main: /)).toEqual([]);
  expect(banner.getByRole("button", { name: "Open Voting" })).toBeTruthy();

  fireEvent.click(within(screen.getByRole("group", { name: "Governance" })).getByRole("button", { name: "Voting" }));
  fireEvent.click(await enabledButton("Choose a vote"));
  fireEvent.click(screen.getByRole("radio", { name: /^Manual/ }));
  // On Voting, Open Voting would select Savings and close Main's vote flow: the banner keeps its
  // warning and its sentence, without the button.
  const onVoting = keptVoteBannerNow();
  expect(onVoting.getByText(new RegExp(`^Savings: ${gone}: `))).toBeTruthy();
  expect(onVoting.getByText(KEPT_VOTE)).toBeTruthy();
  expect(onVoting.queryByRole("button", { name: "Open Voting" })).toBeNull();
  expect(screen.getByRole<HTMLInputElement>("radio", { name: /^Manual/ }).checked).toBe(true);
});

test("a kept selection its account no longer votes for, as after a devnet reset, gives no warning", async () => {
  // Main's account votes for nobody now; Savings's votes for exactly its kept selection, so the
  // banner shows once the check has read both accounts.
  await loadTwoStaleSelections("main", []);
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  render(<App />);
  fireEvent.click((await screen.findByText("Test profile")).closest("button")!);
  const banner = await keptVoteBanner();
  expect(banner.getAllByText(/^Savings: /).length).toBeGreaterThan(0);
  expect(banner.queryAllByText(/^Main: /)).toEqual([]);
  // Voting on Main, which it shows as voting for nobody, checks no kept selection either.
  fireEvent.click(within(screen.getByRole("group", { name: "Governance" })).getByRole("button", { name: "Voting" }));
  expect(await screen.findByText("This wallet does not vote.")).toBeTruthy();
  expect(screen.queryByLabelText("Check of your kept selection")).toBeNull();
});

test("Settings explains the connection states in its Security panel", async () => {
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  render(<App />);
  fireEvent.click((await screen.findByText("Test profile")).closest("button")!);
  fireEvent.click(await screen.findByRole("button", { name: "Settings" }));
  const security = within(await screen.findByRole("region", { name: "Security" }));
  expect(security.getByText("Connection states")).toBeTruthy();
  expect(security.getByText("What each connection status in the top bar means.")).toBeTruthy();
  for (const label of ["Live", "Offline"]) expect(security.getByText(label)).toBeTruthy();
});

const LOCK_KEY = "iceroot.wallet.preview.lock-minutes";
const LOCK_LABEL = "Lock wallet keys after";
const LOCKED_TOAST = "Wallet keys locked after inactivity";

/**
 * Opens the test profile while its connect never answers, so no network timer runs across long
 * fake waits, opens one key and starts the period with a press. A click in these tests dispatches
 * no pointerdown, so only this press starts it.
 */
async function idleWithOpenKey(strict = false) {
  mocks.open.mockReturnValue(new Promise(() => {}));
  render(strict ? <StrictMode><App /></StrictMode> : <App />);
  fireEvent.click((await screen.findByText("Test profile")).closest("button")!);
  await screen.findByRole("button", { name: "Settings" });
  openNewWallet(net, "wallet", Mnemonic.generate(), { index: 0 });
  window.dispatchEvent(new Event("pointerdown"));
}

/** The auto-lock choice in Settings > Security. */
async function lockChoice(): Promise<HTMLSelectElement> {
  fireEvent.click(screen.getByRole("button", { name: "Settings" }));
  return within(await screen.findByRole("region", { name: "Security" })).getByLabelText<HTMLSelectElement>(LOCK_LABEL);
}

test.each([...LOCK_MINUTES])("a stored %i-minute auto-lock releases the keys then, and not before", async minutes => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  window.localStorage.setItem(LOCK_KEY, String(minutes));
  try {
    await idleWithOpenKey();
    await vi.advanceTimersByTimeAsync(lockMs(minutes) - 1000);
    expect(anyOpen()).toBe(true);
    expect(screen.queryByText(LOCKED_TOAST)).toBeNull();
    await vi.advanceTimersByTimeAsync(2000);
    expect(anyOpen()).toBe(false);
    expect(await screen.findByText(LOCKED_TOAST)).toBeTruthy();
  } finally { lockAll(); window.localStorage.clear(); markReminded(); vi.useRealTimers(); }
});

test("an auto-lock period stored that is not offered gives five minutes, and Settings shows five", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  window.localStorage.setItem(LOCK_KEY, "60");
  try {
    await idleWithOpenKey();
    await vi.advanceTimersByTimeAsync(lockMs(5) - 1000);
    expect(anyOpen()).toBe(true);
    await vi.advanceTimersByTimeAsync(2000);
    expect(anyOpen()).toBe(false);
    expect((await lockChoice()).value).toBe("5");
  } finally { lockAll(); window.localStorage.clear(); markReminded(); vi.useRealTimers(); }
});

test("an auto-lock period that cannot be read gives five minutes", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const read = Storage.prototype.getItem;
  const blocked = vi.spyOn(Storage.prototype, "getItem").mockImplementation(function (this: Storage, key: string) {
    if (key === LOCK_KEY) throw new DOMException("The operation is insecure.", "SecurityError");
    return read.call(this, key);
  });
  try {
    await idleWithOpenKey();
    await vi.advanceTimersByTimeAsync(lockMs(5) - 1000);
    expect(anyOpen()).toBe(true);
    await vi.advanceTimersByTimeAsync(2000);
    expect(anyOpen()).toBe(false);
  } finally { blocked.mockRestore(); lockAll(); window.localStorage.clear(); markReminded(); vi.useRealTimers(); }
});

test("a period chosen in Settings counts from the choice, releases no key then, and is kept", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  window.localStorage.setItem(LOCK_KEY, "30");
  try {
    await idleWithOpenKey();
    const choice = await lockChoice();
    expect(choice.value).toBe("30");
    expect([...choice.options].map(option => option.text)).toEqual(["1 minute", "5 minutes", "15 minutes", "30 minutes"]);
    expect(document.getElementById(choice.getAttribute("aria-describedby")!)?.textContent).toBe("After this long without a click or key press, open wallet keys are released, any signing or wallet creation stops, and a shown recovery phrase is hidden. Addresses and balances stay visible. Applies to every profile on this device.");
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    fireEvent.change(choice, { target: { value: "1" } });
    expect(anyOpen()).toBe(true);
    expect(screen.queryByRole("status")).toBeNull();
    expect(window.localStorage.getItem(LOCK_KEY)).toBe("1");
    await vi.advanceTimersByTimeAsync(lockMs(1) - 1000);
    expect(anyOpen()).toBe(true);
    await vi.advanceTimersByTimeAsync(2000);
    expect(anyOpen()).toBe(false);
    expect(await screen.findByText(LOCKED_TOAST)).toBeTruthy();
  } finally { lockAll(); window.localStorage.clear(); markReminded(); vi.useRealTimers(); }
});

test("a press after a period chosen in Settings starts that period again, not the stored one", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  window.localStorage.setItem(LOCK_KEY, "30");
  try {
    await idleWithOpenKey();
    fireEvent.change(await lockChoice(), { target: { value: "1" } });
    await vi.advanceTimersByTimeAsync(30_000);
    window.dispatchEvent(new Event("pointerdown"));
    await vi.advanceTimersByTimeAsync(lockMs(1) - 1000);
    expect(anyOpen()).toBe(true);
    await vi.advanceTimersByTimeAsync(2000);
    expect(anyOpen()).toBe(false);
    expect(await screen.findByText(LOCKED_TOAST)).toBeTruthy();
  } finally { lockAll(); window.localStorage.clear(); markReminded(); vi.useRealTimers(); }
});

test("under StrictMode, a period chosen in Settings restarts the lock that runs", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  window.localStorage.setItem(LOCK_KEY, "30");
  try {
    await idleWithOpenKey(true);
    fireEvent.change(await lockChoice(), { target: { value: "1" } });
    expect(anyOpen()).toBe(true);
    await vi.advanceTimersByTimeAsync(lockMs(1) - 1000);
    expect(anyOpen()).toBe(true);
    await vi.advanceTimersByTimeAsync(2000);
    expect(anyOpen()).toBe(false);
  } finally { lockAll(); window.localStorage.clear(); markReminded(); vi.useRealTimers(); }
});

test("a period this device cannot store holds for the session, and the holder is told", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const write = Storage.prototype.setItem;
  const refused = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key: string, value: string) {
    if (key === LOCK_KEY) throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
    write.call(this, key, value);
  });
  try {
    await idleWithOpenKey();
    const choice = await lockChoice();
    fireEvent.change(choice, { target: { value: "1" } });
    expect(screen.getByRole("status").textContent).toBe("Auto-lock changed for this session only: this device could not save it");
    expect(choice.value).toBe("1");
    expect(window.localStorage.getItem(LOCK_KEY)).toBeNull();
    expect(anyOpen()).toBe(true);
    await vi.advanceTimersByTimeAsync(lockMs(1) - 1000);
    expect(anyOpen()).toBe(true);
    await vi.advanceTimersByTimeAsync(2000);
    expect(anyOpen()).toBe(false);
  } finally { refused.mockRestore(); lockAll(); window.localStorage.clear(); markReminded(); vi.useRealTimers(); }
});

/**
 * Loads a profile whose one wallet is the account of `phrase`, kept with its public key as a
 * created or imported wallet is, and returns that account's public fields. The key itself is
 * released when the profile opens; `openSender` opens it again.
 */
function loadSender(phrase: string): { address: string; publicKey: string } {
  const { address, publicKey } = openNewWallet(net, "sender", phrase, { index: 0 });
  mocks.load.mockResolvedValue({ version: 2, theme: "dark", userProfiles: [{ id: "profile", name: "Test profile", createdAt: "2026-01-01", network: defaultNetwork, currency: "USD", hideBalances: false, selectedWalletId: "sender", wallets: [{ id: "sender", name: "Sender", kind: "phrase", address, publicKey, index: 0, createdAt: "2026-01-01" }], contacts: [] }] });
  return { address, publicKey };
}
const openSender = (phrase: string) => openNewWallet(net, "sender", phrase, { index: 0 });

/** Fills Send's details with a transfer of 1 to a recorded address and asks for the review. */
async function reviewTransfer() {
  fireEvent.click(within(screen.getByRole("navigation", { name: "Main navigation" })).getByRole("button", { name: "Send" }));
  fireEvent.change(await screen.findByLabelText("Recipient address"), { target: { value: recordedAddresses()[0] } });
  fireEvent.change(screen.getByLabelText(/^Amount in /), { target: { value: "1" } });
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
}

test("a lock while a submitted transfer waits for its block releases the key, keeps its screen, and the result shows", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    const phrase = Mnemonic.generate();
    loadSender(phrase);
    mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
    // The transfer is found in a block once the test lets the wait go on.
    let include!: () => void;
    const included = new Promise<void>(resolve => { include = resolve; });
    const wait = net.transactions.wait.bind(net.transactions);
    const waiting = vi.spyOn(net.transactions, "wait").mockImplementation(async (id, options) => { await included; return wait(id, options); });
    render(<App />);
    fireEvent.click((await screen.findByText("Test profile")).closest("button")!);
    await screen.findByRole("button", { name: /^Connection status: ?Live$/ });
    openSender(phrase);
    await reviewTransfer();
    fireEvent.click(await screen.findByRole("button", { name: "Sign and submit" }));
    await vi.waitFor(() => expect(waiting).toHaveBeenCalled());

    // The lock runs while the transfer waits for its block.
    await act(() => vi.advanceTimersByTimeAsync(lockMs(5) + 1000));
    expect(anyOpen()).toBe(false);
    expect(screen.getByText("Working with the network…")).toBeTruthy();
    include();
    await screen.findByText(/^Confirmed in block \d+\./);

    // Signing again asks for the key.
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    await reviewTransfer();
    expect(await screen.findByLabelText(/^Recovery phrase of Sender/)).toBeTruthy();
  } finally { lockAll(); vi.useRealTimers(); }
});

test("a lock after a link was signed releases the key and leaves the signed record on screen", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    const phrase = Mnemonic.generate();
    const { publicKey } = loadSender(phrase);
    const message = Link.build({ githubId: 9999999001, publicKey, issuedAt: new Date(Math.floor(Date.now() / 1000) * 1000 - 60_000) }, net);
    mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
    render(<App />);
    fireEvent.click((await screen.findByText("Test profile")).closest("button")!);
    await screen.findByRole("button", { name: /^Connection status: ?Live$/ });
    openSender(phrase);
    fireEvent.click(within(screen.getByRole("navigation", { name: "Main navigation" })).getByRole("button", { name: "Account link" }));
    fireEvent.change(await screen.findByLabelText("Link message"), { target: { value: message } });
    fireEvent.click(screen.getByRole("button", { name: "Check the message" }));
    fireEvent.click(screen.getByRole("checkbox", { name: /I read every line, and I want to sign this link\./ }));
    fireEvent.click(screen.getByRole("button", { name: "Sign the link" }));
    const record = (await screen.findByLabelText("Signed record")).textContent;

    await act(() => vi.advanceTimersByTimeAsync(lockMs(5) + 1000));
    expect(anyOpen()).toBe(false);
    expect(screen.getByLabelText("Signed record").textContent).toBe(record);
  } finally { lockAll(); vi.useRealTimers(); }
});

/** Starts the five-minute period with a press and lets it run out. */
async function idleUntilLocked() {
  window.dispatchEvent(new Event("pointerdown"));
  await act(() => vi.advanceTimersByTimeAsync(lockMs(5) + 1000));
}

test("with no key open, the lock leaves read-only pages where they are and says nothing", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    // The connect never answers, so no network timer runs across the long waits.
    mocks.open.mockReturnValue(new Promise(() => {}));
    render(<App />);
    fireEvent.click((await screen.findByText("Test profile")).closest("button")!);
    const nav = within(await screen.findByRole("navigation", { name: "Main navigation" }));
    for (const name of ["Wallets", "Activity", "Contacts", "Validators", "Settings"]) {
      fireEvent.click(name === "Settings" ? screen.getByRole("button", { name }) : nav.getByRole("button", { name }));
      await screen.findByRole("heading", { name, level: 1 });
      await idleUntilLocked();
      expect(screen.getByRole("heading", { name, level: 1 })).toBeTruthy();
      expect(screen.queryByText(LOCKED_TOAST)).toBeNull();
    }
    expect(within(screen.getByRole("region", { name: "Security" })).getByLabelText(LOCK_LABEL)).toBeTruthy();
  } finally { lockAll(); vi.useRealTimers(); }
});

test("with a key open, the lock goes from a read-only page to Overview and says so", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    await idleWithOpenKey();
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    await screen.findByRole("heading", { name: "Settings", level: 1 });
    await idleUntilLocked();
    expect(anyOpen()).toBe(false);
    expect(await screen.findByRole("heading", { name: "Overview", level: 1 })).toBeTruthy();
    expect(screen.getByText(LOCKED_TOAST)).toBeTruthy();
  } finally { lockAll(); vi.useRealTimers(); }
});

const NOT_RELEASED = "Some wallet keys could not be released. Restart IceRoot to clear them from memory.";

test("a key that cannot be released still locks the wallets, and the holder is told to restart until then", async () => {
  mocks.open.mockReturnValue(new Promise(() => {}));
  render(<App />);
  fireEvent.click((await screen.findByText("Test profile")).closest("button")!);
  await screen.findByRole("button", { name: "Settings" });
  const held = openNewWallet(net, "held", Mnemonic.generate(), { index: 0 });
  const failure = new Error("the key could not be wiped");
  const release = vi.spyOn(held, "release").mockImplementation(() => { throw failure; });
  // Fake timers catch the release error that keys.ts throws again on a task of its own.
  vi.useFakeTimers();
  try {
    expect(screen.queryByText(NOT_RELEASED)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Open profile and wallets" }));
    fireEvent.click(screen.getByRole("button", { name: "Lock wallets" }));
    // The lock finished all the same: the key is forgotten, Overview shows and says so.
    expect(anyOpen()).toBe(false);
    expect(screen.getByRole("heading", { name: "Overview", level: 1 })).toBeTruthy();
    expect(screen.getByText("Wallet keys locked")).toBeTruthy();
    expect(screen.getByText(NOT_RELEASED).closest("[role=alert]")).not.toBeNull();
    expect(() => vi.advanceTimersByTime(0)).toThrow(failure);
  } finally { vi.useRealTimers(); release.mockRestore(); held.release(); }
  // It stays on every page: the key may stay in memory until the app restarts.
  fireEvent.click(screen.getByRole("button", { name: "Settings" }));
  await screen.findByRole("heading", { name: "Settings", level: 1 });
  expect(screen.getByText(NOT_RELEASED)).toBeTruthy();
});

test("a lock whose keys are all released says nothing about a restart", async () => {
  mocks.open.mockReturnValue(new Promise(() => {}));
  render(<App />);
  fireEvent.click((await screen.findByText("Test profile")).closest("button")!);
  await screen.findByRole("button", { name: "Settings" });
  openNewWallet(net, "held", Mnemonic.generate(), { index: 0 });
  fireEvent.click(screen.getByRole("button", { name: "Open profile and wallets" }));
  fireEvent.click(screen.getByRole("button", { name: "Lock wallets" }));
  expect(anyOpen()).toBe(false);
  expect(screen.getByText("Wallet keys locked")).toBeTruthy();
  expect(screen.queryByText(NOT_RELEASED)).toBeNull();
});

/**
 * Opens the test profile, never connected, holds a key and runs `leave`, which locks the wallets on
 * the way out of the profile. The key's release throws when `fails`: fake timers catch the error
 * keys.ts throws again on a task of its own.
 */
async function leaveWithHeldKey(fails: boolean, leave: () => Promise<() => void>) {
  mocks.open.mockReturnValue(new Promise(() => {}));
  render(<App />);
  fireEvent.click((await screen.findByText("Test profile")).closest("button")!);
  await screen.findByRole("button", { name: "Settings" });
  const lock = await leave();
  const held = openNewWallet(net, "held", Mnemonic.generate(), { index: 0 });
  const failure = new Error("the key could not be wiped");
  const release = vi.spyOn(held, "release");
  if (fails) release.mockImplementation(() => { throw failure; });
  vi.useFakeTimers();
  try {
    lock();
    expect(anyOpen()).toBe(false);
    if (fails) expect(() => vi.advanceTimersByTime(0)).toThrow(failure);
    else vi.advanceTimersByTime(0);
  } finally { vi.useRealTimers(); release.mockRestore(); held.release(); }
}

/** Switch profile, from the profile's menu. */
async function switchProfileStep() {
  return () => {
    fireEvent.click(screen.getByRole("button", { name: "Open profile and wallets" }));
    fireEvent.click(screen.getByRole("button", { name: /Switch profile/ }));
  };
}

/** Clear all data, from Settings, confirmed. */
async function clearAllDataStep() {
  fireEvent.click(screen.getByRole("button", { name: "Settings" }));
  fireEvent.click(await screen.findByRole("button", { name: /Clear all data/ }));
  const confirm = await screen.findByRole("button", { name: "Clear local data" });
  return () => fireEvent.click(confirm);
}

/** The restart notice, once and as an alert, on the screen shown when `shown`; otherwise none. */
function expectRestartNotice(shown: boolean) {
  const notices = screen.queryAllByText(NOT_RELEASED);
  expect(notices).toHaveLength(shown ? 1 : 0);
  if (shown) expect(notices[0].closest("[role=alert]")).not.toBeNull();
}

/**
 * From the profile chooser: Create profile (onboarding), back, then a new profile through to its
 * welcome step and the creation of its first wallet, expecting the restart notice on each screen
 * when `shown`.
 */
async function walkToFirstWallet(shown: boolean) {
  fireEvent.click(await screen.findByRole("button", { name: /Create profile/ }));
  await screen.findByLabelText(/^Profile name/);
  expectRestartNotice(shown);
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  await createProfile("New profile");
  await screen.findByRole("heading", { name: /Welcome to IceRoot, New profile/ });
  expectRestartNotice(shown);
  fireEvent.click(screen.getByRole("button", { name: /Create a new wallet/ }));
  await screen.findByRole("button", { name: COVER });
  expectRestartNotice(shown);
}

test("a key not released on Switch profile is told on the profile chooser and every screen after it", async () => {
  await leaveWithHeldKey(true, switchProfileStep);
  await screen.findByRole("heading", { name: "Welcome back" });
  expectRestartNotice(true);
  fireEvent.click(screen.getByRole("button", { name: "Rename Test profile" }));
  await screen.findByRole("heading", { name: "A new name." });
  expectRestartNotice(true);
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  await walkToFirstWallet(true);
});

test("a key not released on Clear all data is told on the welcome that follows", async () => {
  await leaveWithHeldKey(true, clearAllDataStep);
  await screen.findByRole("heading", { name: "Welcome to IceRoot" });
  expectRestartNotice(true);
  await walkToFirstWallet(true);
});

test("Switch profile with every key released says nothing about a restart", async () => {
  await leaveWithHeldKey(false, switchProfileStep);
  await screen.findByRole("heading", { name: "Welcome back" });
  expectRestartNotice(false);
  await walkToFirstWallet(false);
});

test("Clear all data with every key released says nothing about a restart", async () => {
  await leaveWithHeldKey(false, clearAllDataStep);
  await screen.findByRole("heading", { name: "Welcome to IceRoot" });
  expectRestartNotice(false);
});

test("with no key open, the lock leaves a flow that holds no secret as it is", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
    render(<App />);
    fireEvent.click((await screen.findByText("Test profile")).closest("button")!);
    await screen.findByRole("button", { name: /^Connection status: ?Live$/ });
    fireEvent.click(within(screen.getByRole("navigation", { name: "Main navigation" })).getByRole("button", { name: "Contacts" }));
    fireEvent.click(await screen.findByRole("button", { name: "Add contact" }));
    fireEvent.change(await screen.findByPlaceholderText("Contact name"), { target: { value: "Friend" } });
    await idleUntilLocked();
    expect(screen.getByPlaceholderText<HTMLInputElement>("Contact name").value).toBe("Friend");
    expect(screen.queryByText(LOCKED_TOAST)).toBeNull();
  } finally { lockAll(); vi.useRealTimers(); }
});

test("the lock closes an import and drops the typed phrase, and says so", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
    render(<App />);
    fireEvent.click((await screen.findByText("Test profile")).closest("button")!);
    await screen.findByRole("button", { name: /^Connection status: ?Live$/ });
    const rail = () => within(screen.getByRole("complementary", { name: "Wallet shortcuts" }));
    fireEvent.click(rail().getByRole("button", { name: "Import wallet" }));
    fireEvent.change(await screen.findByLabelText(/^Recovery phrase/), { target: { value: Mnemonic.generate() } });
    await idleUntilLocked();
    expect(screen.queryByLabelText(/^Recovery phrase/)).toBeNull();
    expect(screen.getByText(LOCKED_TOAST)).toBeTruthy();
    // The import opens again empty.
    fireEvent.click(rail().getByRole("button", { name: "Import wallet" }));
    expect((await screen.findByLabelText<HTMLTextAreaElement>(/^Recovery phrase/)).value).toBe("");
  } finally { lockAll(); vi.useRealTimers(); }
});

test("with no key open, the lock still closes Send before anything was submitted, and says so", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    loadHeldProfile();
    mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
    render(<App />);
    fireEvent.click((await screen.findByText("Test profile")).closest("button")!);
    await screen.findByRole("button", { name: /^Connection status: ?Live$/ });
    fireEvent.click(within(screen.getByRole("navigation", { name: "Main navigation" })).getByRole("button", { name: "Send" }));
    await screen.findByRole("button", { name: "Review transaction" });
    await idleUntilLocked();
    expect(screen.queryByRole("button", { name: "Review transaction" })).toBeNull();
    expect(screen.getByRole("heading", { name: "Overview", level: 1 })).toBeTruthy();
    expect(screen.getByText(LOCKED_TOAST)).toBeTruthy();
  } finally { lockAll(); vi.useRealTimers(); }
});

test("the inactivity lock closes the add flow on its review, releases its key and saves nothing", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    const phrase = Mnemonic.generate();
    loadPhraseProfile(phrase, 0);
    mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
    await checkNextAddress(phrase);
    await screen.findByRole("button", { name: /Save address/ });
    expect(anyOpen()).toBe(true);
    await idleUntilLocked();
    expect(anyOpen()).toBe(false);
    expect(screen.queryByRole("button", { name: /Save address/ })).toBeNull();
    expect(screen.getByRole("heading", { name: "Overview", level: 1 })).toBeTruthy();
    expect(screen.getByText(LOCKED_TOAST)).toBeTruthy();
    expect(savedIndices()).not.toContain(1);
  } finally { lockAll(); vi.useRealTimers(); }
});

test("a lock as the page goes away leaves the add flow nothing to save: its review asks for the phrase again", async () => {
  const phrase = Mnemonic.generate();
  loadPhraseProfile(phrase, 0);
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  await checkNextAddress(phrase);
  await screen.findByRole("button", { name: /Save address/ });
  window.dispatchEvent(new Event("pagehide"));
  expect(anyOpen()).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: /Save address/ }));
  expect(screen.queryByRole("button", { name: /Save address/ })).toBeNull();
  expect(screen.getByRole("button", { name: /Check the phrase/ })).toBeTruthy();
  expect(screen.queryByText(OPEN_NOTE)).toBeNull();
  expect(savedIndices()).not.toContain(1);
});

test("a node that comes back serving another chain releases the add flow's key, and its review gives way to the phrase", async () => {
  const { net: live, node } = await switchableNetwork();
  let report: ((event: WatchEvent) => void) | undefined;
  vi.spyOn(live, "watch").mockImplementation((_filter, handler) => { report = handler; return () => {}; });
  // The connect after the Retry opens a new connection to the pinned chain.
  const { net: pinned } = await recordedNetwork();
  const phrase = Mnemonic.generate();
  loadPhraseProfile(phrase, 0);
  mocks.open.mockResolvedValueOnce({ net: live, nethash: live.chain.nethash }).mockResolvedValue({ net: pinned, nethash: pinned.chain.nethash });
  await checkNextAddress(phrase);
  await screen.findByRole("button", { name: /Save address/ });
  await vi.waitFor(() => expect(report).toBeDefined());
  expect(anyOpen()).toBe(true);

  node.state = "down";
  const failure = await live.refresh().catch((error: unknown) => error);
  act(() => report!({ type: "error", error: failure }));
  node.state = "reset";
  act(() => report!(blockEvent()));
  const banner = (await screen.findByText("The devnet identity changed: the node now serves another chain.")).closest<HTMLElement>("[role=alert]")!;
  expect(anyOpen()).toBe(false);
  expect(screen.queryByRole("button", { name: /Save address/ })).toBeNull();
  expect(screen.getByRole("button", { name: /Check the phrase/ })).toBeTruthy();
  // Retry connects again. Once that connect is done, the flow is still open at its phrase, with
  // no key open and nothing saved.
  fireEvent.click(within(banner).getByRole("button", { name: "Retry" }));
  await screen.findByRole("button", { name: /^Connection status: ?Live$/ });
  expect(mocks.open).toHaveBeenCalledTimes(2);
  expect(screen.getByRole("heading", { name: "Add the next address", level: 1 })).toBeTruthy();
  expect(screen.getByRole("button", { name: /Check the phrase/ })).toBeTruthy();
  expect(screen.queryByRole("button", { name: /Save address/ })).toBeNull();
  expect(anyOpen()).toBe(false);
  expect(screen.queryByText(OPEN_NOTE)).toBeNull();
  expect(savedIndices()).not.toContain(1);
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

test("offline, Create wallet opens the chooser rather than a phrase that cannot be saved", async () => {
  mocks.open.mockRejectedValue(new NodeUnavailable("no relay answered"));
  render(<App />);
  fireEvent.click((await screen.findByText("Test profile")).closest("button")!);
  await screen.findByRole("button", { name: /^Connection status: ?Offline$/ });
  fireEvent.click(screen.getByRole("button", { name: "Create wallet" }));
  expect((await screen.findByText(/Connect to the network to add a wallet/)).closest("[role=status]")).toBeTruthy();
  expect(screen.queryByRole("list", { name: "Recovery phrase" })).toBeNull();
  expect(screen.queryByRole("button", { name: COVER })).toBeNull();
  expect(screen.getByRole<HTMLButtonElement>("button", { name: /^Create a wallet/ }).disabled).toBe(true);
});

test("a profile without a wallet opens in the wallet, not on its welcome step", async () => {
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  mocks.load.mockResolvedValue(emptyState());
  render(<App />);
  fireEvent.click((await screen.findByText("Empty profile")).closest("button")!);
  await screen.findByRole("region", { name: "You haven't added a wallet yet" });
  expect(screen.queryByRole("heading", { name: /Welcome to IceRoot/ })).toBeNull();
});

/** Creates a profile through onboarding, which ends on its welcome step. */
async function createProfile(name: string) {
  const live = (label: RegExp) => screen.getAllByRole("button", { name: label }).find(button => !button.closest("[inert]"))!;
  fireEvent.click(await screen.findByRole("button", { name: /Create profile/ }));
  fireEvent.change(await screen.findByLabelText(/^Profile name/), { target: { value: name } });
  for (const label of [/^Continue/, /^Continue/, /^Review/, /^Create profile/]) {
    // The network step: this build has classical signing on, so the picker offers the legacy devnet.
    if (label.source === "^Review") fireEvent.click(await screen.findByRole("radio", { name: /Legacy devnet/ }));
    const button = await vi.waitFor(() => { const found = live(label); expect(found).toBeTruthy(); return found; });
    fireEvent.click(button);
  }
}

test("a new profile opens its welcome step, whose import leads to the wallet import", async () => {
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  mocks.load.mockResolvedValue({ version: 2, theme: "dark", userProfiles: [] });
  render(<App />);
  await createProfile("New profile");
  await screen.findByRole("heading", { name: /Welcome to IceRoot, New profile/ });
  expect(screen.getByRole("button", { name: /Import an existing wallet/ })).toHaveProperty("disabled", false);

  fireEvent.click(screen.getByRole("button", { name: /Import an existing wallet/ }));
  await screen.findByLabelText(/^Recovery phrase/);
});

test("a profile without a wallet shows its overview behind an offer to add one", async () => {
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  mocks.load.mockResolvedValue(emptyState());
  render(<App />);
  fireEvent.click((await screen.findByText("Empty profile")).closest("button")!);
  const card = within(await screen.findByRole("region", { name: "You haven't added a wallet yet" }));
  expect(card.getByText("Hello, Empty profile.")).toBeTruthy();
  // The offer is made once: the shortcut rail drops its own Create and Import.
  expect(within(screen.getByRole("complementary", { name: "Wallet shortcuts" })).queryByRole("button", { name: "Create wallet" })).toBeNull();

  // Create opens the password-protected creation, and leaving it returns to the profile.
  fireEvent.click(card.getByRole("button", { name: "Create a wallet" }));
  await screen.findByRole("button", { name: COVER });
  fireEvent.click(screen.getAllByRole("button", { name: /^Back$/ }).find(button => !button.closest("[inert]"))!);
  await screen.findByRole("region", { name: "You haven't added a wallet yet" });
  expect(screen.queryByRole("heading", { name: /Welcome to IceRoot/ })).toBeNull();

  // Import opens the import step once the network is up.
  await screen.findByRole("button", { name: /^Connection status: ?Live$/ });
  fireEvent.click(within(screen.getByRole("region", { name: "You haven't added a wallet yet" })).getByRole("button", { name: "Import your wallet" }));
  await screen.findByLabelText(/^Recovery phrase/);
});

test("Assets without a wallet explains tracking, and a tracked address lifts the offer", async () => {
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  mocks.load.mockResolvedValue(emptyState());
  render(<App />);
  fireEvent.click((await screen.findByText("Empty profile")).closest("button")!);
  await screen.findByRole("button", { name: /^Connection status: ?Live$/ });
  fireEvent.click(within(screen.getByRole("navigation", { name: "Main navigation" })).getByRole("button", { name: "Assets" }));
  const offer = within(await screen.findByRole("region", { name: "Your assets will appear here" }));
  expect(offer.getByText("Hello, Empty profile.")).toBeTruthy();

  // Tracking is explained before any address is asked for, and Back returns to the offer.
  fireEvent.click(offer.getByRole("button", { name: /Track a wallet instead/ }));
  const explained = within(await screen.findByRole("region", { name: "Track a wallet's assets" }));
  expect(explained.getByText(/Only its recovery phrase can authorize its transactions./)).toBeTruthy();
  fireEvent.click(explained.getByRole("button", { name: "Back" }));
  fireEvent.click(within(await screen.findByRole("region", { name: "Your assets will appear here" })).getByRole("button", { name: /Track a wallet instead/ }));
  fireEvent.click(within(await screen.findByRole("region", { name: "Track a wallet's assets" })).getByRole("button", { name: /Continue/ }));

  const [address] = recordedAddresses();
  fireEvent.change(await screen.findByLabelText(/^Wallet name/), { target: { value: "Followed" } });
  fireEvent.change(screen.getByLabelText(/^Address(?! index)/), { target: { value: address } });
  fireEvent.click(screen.getByRole("button", { name: /Save address/ }));
  fireEvent.click(await screen.findByRole("button", { name: /Done/ }));
  await vi.waitFor(() => expect(screen.queryByRole("region", { name: "Your assets will appear here" })).toBeNull());
});

test("Activity without a wallet offers to add one or to track a wallet's transactions", async () => {
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  mocks.load.mockResolvedValue(emptyState());
  render(<App />);
  fireEvent.click((await screen.findByText("Empty profile")).closest("button")!);
  fireEvent.click(within(await screen.findByRole("navigation", { name: "Main navigation" })).getByRole("button", { name: "Activity" }));
  const offer = within(await screen.findByRole("region", { name: "Your activity will appear here" }));
  expect(offer.getByText("Hello, Empty profile.")).toBeTruthy();
  fireEvent.click(offer.getByRole("button", { name: /Track a wallet instead/ }));
  const explained = within(await screen.findByRole("region", { name: "Track a wallet's activity" }));
  expect(explained.getByText(/updated with each new block while IceRoot is connected./)).toBeTruthy();
  expect(explained.getByText(/You can't send, sign or vote from a tracked wallet./)).toBeTruthy();
});

/** Fake timers at a fixed midday, with the daily reminder not yet shown on that day. */
function reminderClock() {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(new Date(2026, 0, 15, 12, 0, 0));
  window.localStorage.clear();
}

test("a profile without a wallet is asked once a day whether to add one", async () => {
  reminderClock();
  try {
    mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
    mocks.load.mockResolvedValue(emptyState());
    render(<App />);
    fireEvent.click((await screen.findByText("Empty profile")).closest("button")!);
    await vi.advanceTimersByTimeAsync(3000);
    const dialog = within(await screen.findByRole("dialog", { name: "Ready to add your first wallet?" }));
    // The app behind the dialog takes no input.
    expect(document.querySelector(".app-main")?.hasAttribute("inert")).toBe(true);
    expect(dialog.getByText("Your profile is set up. Add a wallet when you're ready to send, receive and vote on the IceRoot network.")).toBeTruthy();
    fireEvent.click(dialog.getByRole("button", { name: "Not now" }));
    expect(screen.queryByRole("dialog")).toBeNull();

    // Shown today: opening the profile again does not ask again.
    fireEvent.click(screen.getByRole("button", { name: "Open profile and wallets" }));
    fireEvent.click(screen.getByRole("button", { name: /Switch profile/ }));
    fireEvent.click((await screen.findByText("Empty profile")).closest("button")!);
    await screen.findByRole("region", { name: "You haven't added a wallet yet" });
    await vi.advanceTimersByTimeAsync(3000);
    expect(screen.queryByRole("dialog")).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

test("Escape closes the reminder wherever focus is, and focus returns to the page", async () => {
  reminderClock();
  try {
    mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
    mocks.load.mockResolvedValue(emptyState());
    render(<App />);
    fireEvent.click((await screen.findByText("Empty profile")).closest("button")!);
    await vi.advanceTimersByTimeAsync(1600);
    await screen.findByRole("dialog", { name: "Ready to add your first wallet?" });
    await vi.waitFor(() => expect(document.activeElement?.textContent).toBe("Create a wallet"));
    // Focus left the dialog, as a click on its text does.
    (document.activeElement as HTMLElement).blur();
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement?.closest(".no-wallet-card")).toBeTruthy();
  } finally {
    vi.useRealTimers();
  }
});

test("the reminder waits 1.5 s, and an opened flow counts as an answer", async () => {
  reminderClock();
  try {
    mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
    mocks.load.mockResolvedValue(emptyState());
    render(<App />);
    fireEvent.click((await screen.findByText("Empty profile")).closest("button")!);
    await screen.findByRole("region", { name: "You haven't added a wallet yet" });
    await vi.advanceTimersByTimeAsync(1400);
    expect(screen.queryByRole("dialog")).toBeNull();
    // Opening the import before the reminder shows: no reminder now, nor after the flow closes.
    fireEvent.click(screen.getByRole("button", { name: "Import your wallet" }));
    await vi.advanceTimersByTimeAsync(3000);
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click((await screen.findAllByRole("button", { name: /^Cancel$/ }))[0]);
    await vi.advanceTimersByTimeAsync(3000);
    expect(screen.queryByRole("dialog")).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

test("removing a profile's last wallet does not bring the reminder", async () => {
  reminderClock();
  try {
    mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
    render(<App />);
    fireEvent.click((await screen.findByText("Test profile")).closest("button")!);
    fireEvent.click(within(await screen.findByRole("navigation", { name: "Main navigation" })).getByRole("button", { name: "Wallets" }));
    fireEvent.click((await screen.findByText("Watched", { selector: ".wallet-card strong" })).closest("button")!);
    await deleteFromPage();
    fireEvent.click(await screen.findByRole("button", { name: /Done/ }));
    await vi.advanceTimersByTimeAsync(3000);
    expect(screen.queryByRole("dialog")).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

test("skipping the welcome step counts as that day's reminder", async () => {
  reminderClock();
  try {
    mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
    mocks.load.mockResolvedValue({ version: 2, theme: "dark", userProfiles: [] });
    render(<App />);
    await createProfile("New profile");
    fireEvent.click(await screen.findByRole("button", { name: "Skip for now, I'll add a wallet later" }));
    await screen.findByRole("region", { name: "You haven't added a wallet yet" });
    await vi.advanceTimersByTimeAsync(3000);
    expect(screen.queryByRole("dialog")).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

test("the inactivity lock stops a creation opened from a profile's pages and returns there, saying so", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
    mocks.load.mockResolvedValue({ version: 2, theme: "dark", userProfiles: [{ id: "empty", name: "Empty profile", createdAt: "2026-01-01", network: defaultNetwork, currency: "USD", hideBalances: false, selectedWalletId: null, wallets: [], contacts: [] }] });
    render(<App />);
    fireEvent.click((await screen.findByText("Empty profile")).closest("button")!);
    fireEvent.click(await screen.findByRole("button", { name: "Create a wallet" }));
    await screen.findByRole("heading", { name: /Create a new wallet|Wallet|Save your recovery phrase/, level: 2 });
    expect(screen.queryByRole("heading", { name: /Welcome to IceRoot, Empty profile/ })).toBeNull();

    await vi.advanceTimersByTimeAsync(5 * 60 * 1000 + 1000);
    const offer = within(await screen.findByRole("region", { name: "You haven't added a wallet yet" }));
    expect(offer.getByText(/Wallet creation stopped after five minutes without input/)).toBeTruthy();
    expect(screen.queryByRole("heading", { name: /Welcome to IceRoot/ })).toBeNull();
    expect(mocks.save.mock.calls.some(([state]) => state.userProfiles.some((profile: { wallets: unknown[] }) => profile.wallets.length > 0))).toBe(false);
    expect(stores.save).not.toHaveBeenCalled();

    // Creating again starts over, and the notice goes.
    fireEvent.click(offer.getByRole("button", { name: "Create a wallet" }));
    await screen.findByRole("button", { name: COVER });
    fireEvent.click(screen.getAllByRole("button", { name: /^Back$/ }).find(button => !button.closest("[inert]"))!);
    await screen.findByRole("region", { name: "You haven't added a wallet yet" });
    expect(screen.queryByText(/Wallet creation stopped/)).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

test("the inactivity lock stops a new profile's first wallet creation on its welcome step", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
    mocks.load.mockResolvedValue({ version: 2, theme: "dark", userProfiles: [] });
    render(<App />);
    await createProfile("New profile");
    fireEvent.click(await screen.findByRole("button", { name: /Create a new wallet/ }));
    // The lock comes while the words are still covered.
    await screen.findByRole("button", { name: COVER });
    await vi.advanceTimersByTimeAsync(5 * 60 * 1000 + 1000);
    await screen.findByRole("heading", { name: /Welcome to IceRoot, New profile/ });
    expect(await screen.findByText(/Wallet creation stopped after five minutes without input/)).toBeTruthy();
    expect(stores.save).not.toHaveBeenCalled();

    // Creating again starts over, and the notice goes with the welcome step.
    fireEvent.click(screen.getByRole("button", { name: /Create a new wallet/ }));
    await vi.waitFor(() => expect(screen.queryByText(/Wallet creation stopped/)).toBeNull());
  } finally {
    vi.useRealTimers();
  }
});

/** The call order of the first save whose state satisfies `when`. */
function saveOrder(when: (state: { userProfiles: { id: string; wallets: { id: string }[] }[] }) => boolean): number {
  const index = mocks.save.mock.calls.findIndex(([state]) => when(state));
  expect(index).toBeGreaterThanOrEqual(0);
  return mocks.save.mock.invocationCallOrder[index];
}

test("removing a wallet removes its keystore before the metadata that names it", async () => {
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  render(<App />);
  fireEvent.click((await screen.findByText("Test profile")).closest("button")!);
  fireEvent.click(within(await screen.findByRole("navigation", { name: "Main navigation" })).getByRole("button", { name: "Wallets" }));
  fireEvent.click((await screen.findByText("Watched", { selector: ".wallet-card strong" })).closest("button")!);
  await deleteFromPage();
  await screen.findByText("Wallet deleted.");
  expect(stores.remove).toHaveBeenCalledWith("profile", "wallet");
  expect(stores.remove.mock.invocationCallOrder[0]).toBeLessThan(saveOrder(state => state.userProfiles[0].wallets.length === 0));
});

test("an identity pinned while another change is being saved is stored with that change, never over it", async () => {
  // The node answers only once the removal of a wallet is being saved, and that save waits.
  let answer!: () => void;
  mocks.open.mockReturnValue(new Promise(resolve => { answer = () => resolve({ net, nethash: net.chain.nethash }); }));
  let finishRemoval: (() => void) | undefined;
  mocks.save.mockImplementation(state => !finishRemoval && state.userProfiles[0].wallets.length === 0 ? new Promise<void>(resolve => { finishRemoval = resolve; }) : Promise.resolve());
  render(<App />);
  fireEvent.click((await screen.findByText("Test profile")).closest("button")!);
  fireEvent.click(within(await screen.findByRole("navigation", { name: "Main navigation" })).getByRole("button", { name: "Wallets" }));
  fireEvent.click((await screen.findByText("Watched", { selector: ".wallet-card strong" })).closest("button")!);
  await deleteFromPage();
  await vi.waitFor(() => expect(finishRemoval).toBeDefined());
  const removal = mocks.save.mock.calls.length - 1;

  // First contact: the node's identity is pinned while the removal is still being saved.
  answer();
  await new Promise(resolve => setTimeout(resolve, 0));
  finishRemoval!();
  await screen.findByRole("button", { name: /^Connection status: ?Live$/ });
  await screen.findByText("Wallet deleted.");
  const later = mocks.save.mock.calls.slice(removal + 1).map(([state]) => state.userProfiles[0]);
  expect(later).toContainEqual(expect.objectContaining({ network: { ...defaultNetwork, nethash: net.chain.nethash } }));
  // No save after the removal brings the removed wallet back.
  expect(later.filter(profile => profile.wallets.length > 0)).toEqual([]);
});

/** The profiles of every save from the first one that holds `nethash` on. */
function savesFromPin(nethash: string): { network: { nethash?: string }; wallets: { name: string }[] }[] {
  const pin = mocks.save.mock.calls.findIndex(([state]) => state.userProfiles[0].network.nethash === nethash);
  expect(pin).toBeGreaterThanOrEqual(0);
  return mocks.save.mock.calls.slice(pin).map(([state]) => state.userProfiles[0]);
}

test("a change saved while the identity pinned on first contact is still being saved keeps that identity", async () => {
  // The node answers once the rename is open, and the save of its identity waits.
  let answer!: () => void;
  mocks.open.mockReturnValue(new Promise(resolve => { answer = () => resolve({ net, nethash: net.chain.nethash }); }));
  let finishPin: (() => void) | undefined;
  mocks.save.mockImplementation(state => !finishPin && state.userProfiles[0].network.nethash ? new Promise<void>(resolve => { finishPin = resolve; }) : Promise.resolve());
  render(<App />);
  fireEvent.click((await screen.findByText("Test profile")).closest("button")!);
  fireEvent.click(within(await screen.findByRole("navigation", { name: "Main navigation" })).getByRole("button", { name: "Wallets" }));
  fireEvent.click((await screen.findByText("Watched", { selector: ".wallet-card strong" })).closest("button")!);
  fireEvent.click(await screen.findByRole("button", { name: "Rename wallet" }));
  fireEvent.change(await screen.findByLabelText(/^Wallet name/), { target: { value: "Renamed" } });

  // The rename is saved while the pin's save still runs.
  answer();
  await vi.waitFor(() => expect(finishPin).toBeDefined());
  fireEvent.click(screen.getByRole("button", { name: /Save name/ }));
  finishPin!();
  await screen.findByText("Wallet renamed.");
  await screen.findByRole("button", { name: /^Connection status: ?Live$/ });
  const later = savesFromPin(net.chain.nethash);
  expect(later).toContainEqual(expect.objectContaining({ wallets: [expect.objectContaining({ name: "Renamed" })] }));
  // No save after the pin drops the identity.
  expect(later.filter(profile => profile.network.nethash !== net.chain.nethash)).toEqual([]);
});

test("the auto-save queued behind a newer save writes the newest state, never the older one its render saw", async () => {
  mocks.open.mockReturnValue(new Promise(() => {}));
  render(<App />);
  fireEvent.click((await screen.findByText("Test profile")).closest("button")!);
  fireEvent.click(within(await screen.findByRole("navigation", { name: "Main navigation" })).getByRole("button", { name: "Wallets" }));
  fireEvent.click((await screen.findByText("Watched", { selector: ".wallet-card strong" })).closest("button")!);
  fireEvent.click(await screen.findByRole("button", { name: "Rename wallet" }));
  fireEvent.change(await screen.findByLabelText(/^Wallet name/), { target: { value: "Renamed" } });
  fireEvent.click(screen.getByRole("button", { name: "Open profile and wallets" }));
  const choose = within(document.querySelector<HTMLElement>(".wallet-popover")!).getByText("Watched").closest("button")!;
  const before = mocks.save.mock.calls.length;
  // In one act: the rename's save is queued at once (persistState), then the popover's choice changes
  // the state (updateState). The render that follows runs the auto-save, which is queued behind the
  // rename's save and must not write the state that render saw, which lacks the new name.
  act(() => {
    fireEvent.click(screen.getByRole("button", { name: /Save name/ }));
    fireEvent.click(choose);
  });
  await vi.waitFor(() => expect(mocks.save.mock.calls.length).toBeGreaterThanOrEqual(before + 2));
  await new Promise(resolve => setTimeout(resolve, 0));
  const names = mocks.save.mock.calls.slice(before).map(([state]) => state.userProfiles[0].wallets[0].name);
  const renamed = names.indexOf("Renamed");
  expect(renamed).toBeGreaterThanOrEqual(0);
  expect(names.slice(renamed)).toEqual(names.slice(renamed).map(() => "Renamed"));
});

test("a wallet removal whose keystore is removed while the identity is pinned keeps that identity", async () => {
  // The node answers while the wallet's keystore is being removed.
  let answer!: () => void;
  mocks.open.mockReturnValue(new Promise(resolve => { answer = () => resolve({ net, nethash: net.chain.nethash }); }));
  let finishKeystore: (() => void) | undefined;
  stores.remove.mockImplementation(() => new Promise<void>(resolve => { finishKeystore = resolve; }));
  render(<App />);
  fireEvent.click((await screen.findByText("Test profile")).closest("button")!);
  fireEvent.click(within(await screen.findByRole("navigation", { name: "Main navigation" })).getByRole("button", { name: "Wallets" }));
  fireEvent.click((await screen.findByText("Watched", { selector: ".wallet-card strong" })).closest("button")!);
  await deleteFromPage();
  await vi.waitFor(() => expect(finishKeystore).toBeDefined());

  // The identity is pinned and saved before the removal's own save.
  answer();
  await screen.findByRole("button", { name: /^Connection status: ?Live$/ });
  finishKeystore!();
  await screen.findByText("Wallet deleted.");
  const later = savesFromPin(net.chain.nethash);
  expect(later).toContainEqual(expect.objectContaining({ wallets: [] }));
  expect(later.filter(profile => profile.network.nethash !== net.chain.nethash)).toEqual([]);
});

test("clearing all data removes every keystore before the empty state is saved", async () => {
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  render(<App />);
  fireEvent.click((await screen.findByText("Test profile")).closest("button")!);
  fireEvent.click(await screen.findByRole("button", { name: "Settings" }));
  fireEvent.click(await screen.findByRole("button", { name: /Clear all data/ }));
  expect(await screen.findByText(/stored keystores/)).toBeTruthy();
  fireEvent.click(await screen.findByRole("button", { name: "Clear local data" }));
  await vi.waitFor(() => expect(mocks.save.mock.calls.some(([state]) => state.userProfiles.length === 0)).toBe(true));
  expect(stores.removeAll).toHaveBeenCalledTimes(1);
  expect(stores.removeAll.mock.invocationCallOrder[0]).toBeLessThan(saveOrder(state => state.userProfiles.length === 0));
});

test("removing a profile removes its keystores before the profile list is saved", async () => {
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: "Remove Test profile" }));
  fireEvent.click(await screen.findByRole("button", { name: "Remove profile" }));
  await vi.waitFor(() => expect(mocks.save.mock.calls.some(([state]) => state.userProfiles.length === 0)).toBe(true));
  expect(stores.removeProfile).toHaveBeenCalledWith("profile");
  expect(stores.removeProfile.mock.invocationCallOrder[0]).toBeLessThan(saveOrder(state => state.userProfiles.length === 0));
});

test("a profile whose keystores cannot be removed stays, and the reason is shown as written", async () => {
  stores.removeProfile.mockRejectedValue(new Error("Could not remove the keystore: The process cannot access the file because it is being used by another process. (os error 32)"));
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: "Remove Test profile" }));
  fireEvent.click(await screen.findByRole("button", { name: "Remove profile" }));
  await screen.findByText("Could not save the change: Could not remove the keystore: The process cannot access the file because it is being used by another process. (os error 32)");
  expect(mocks.save.mock.calls.some(([state]) => state.userProfiles.length === 0)).toBe(false);
  expect(screen.getByText("Test profile")).toBeTruthy();
});

test("a keystore that cannot be removed leaves the wallet and its metadata in place, and says why", async () => {
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  const [address] = recordedAddresses();
  // A wallet with a keystore: one created with a password.
  mocks.load.mockResolvedValue({ version: 2, theme: "dark", userProfiles: [{ id: "profile", name: "Test profile", createdAt: "2026-01-01", network: defaultNetwork, currency: "USD", hideBalances: false, selectedWalletId: "wallet", wallets: [{ id: "wallet", name: "Main wallet", kind: "phrase", address, publicKey: "02".padEnd(66, "0"), index: 0, createdAt: "2026-01-01" }], contacts: [] }] });
  stores.remove.mockRejectedValue(new Error("The keystore file is in use."));
  render(<App />);
  fireEvent.click((await screen.findByText("Test profile")).closest("button")!);
  fireEvent.click(within(await screen.findByRole("navigation", { name: "Main navigation" })).getByRole("button", { name: "Wallets" }));
  fireEvent.click((await screen.findByText("Main wallet", { selector: ".wallet-card strong" })).closest("button")!);
  await deleteFromPage();
  // The removal has run its course once its failure is shown; only then can no save have followed.
  await screen.findByText("The keystore file is in use.");
  expect(stores.remove).toHaveBeenCalledExactlyOnceWith("profile", "wallet");
  expect(mocks.save.mock.calls.some(([state]) => state.userProfiles[0].wallets.length === 0)).toBe(false);
  expect(screen.queryByText("Wallet deleted.")).toBeNull();
  fireEvent.click(screen.getAllByRole("button", { name: "Cancel" }).find(button => button.closest(".flow-actions"))!);
  expect(await screen.findByText("Main wallet", { selector: ".wallet-card strong" })).toBeTruthy();
});

test("a wallet whose keystore went but whose metadata could not be saved is said to open only with its phrase", async () => {
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  const [address] = recordedAddresses();
  mocks.load.mockResolvedValue({ version: 2, theme: "dark", userProfiles: [{ id: "profile", name: "Test profile", createdAt: "2026-01-01", network: defaultNetwork, currency: "USD", hideBalances: false, selectedWalletId: "wallet", wallets: [{ id: "wallet", name: "Main wallet", kind: "phrase", address, publicKey: "02".padEnd(66, "0"), index: 0, createdAt: "2026-01-01" }], contacts: [] }] });
  // The desktop's metadata command rejects with its error text as a plain string, as Tauri does.
  mocks.save.mockImplementation(async state => {
    if (state.userProfiles[0].wallets.length === 0) throw "Could not save wallet metadata: Access is denied. (os error 5)";
  });
  render(<App />);
  fireEvent.click((await screen.findByText("Test profile")).closest("button")!);
  fireEvent.click(within(await screen.findByRole("navigation", { name: "Main navigation" })).getByRole("button", { name: "Wallets" }));
  fireEvent.click((await screen.findByText("Main wallet", { selector: ".wallet-card strong" })).closest("button")!);
  await deleteFromPage();

  const alert = await screen.findByText(/could not be saved/);
  expect(stores.remove).toHaveBeenCalledExactlyOnceWith("profile", "wallet");
  // The wallet is still listed, but its password no longer opens it: the holder is told so.
  expect(alert.textContent).toMatch(/only its recovery phrase opens it/);
});

const PASSWORD = "correct horse battery";
const emptyState = () => ({ version: 2, theme: "dark", userProfiles: [{ id: "empty", name: "Empty profile", createdAt: "2026-01-01", network: defaultNetwork, currency: "USD", hideBalances: false, selectedWalletId: null, wallets: [], contacts: [] }] });
const savedWallets = () => mocks.save.mock.calls.flatMap(([state]) => state.userProfiles.flatMap((profile: { wallets: unknown[] }) => profile.wallets));

/**
 * Opens the empty profile's wallet creation from its overview, uses the covered card's button and
 * returns the words its backup step then shows.
 */
async function startCreate(): Promise<string[]> {
  fireEvent.click(await screen.findByRole("button", { name: "Create a wallet" }));
  const cover = await screen.findByRole("button", { name: COVER });
  expect(document.querySelectorAll(".phrase-word")).toHaveLength(0);
  fireEvent.click(cover);
  const grid = screen.getByRole("list", { name: "Recovery phrase" });
  return within(grid).getAllByRole("listitem").map(item => item.querySelector(".phrase-word")?.textContent ?? "");
}

/** Confirms the backup, checks the words and fills in the password step. */
async function reachPassword(words: string[]) {
  fireEvent.click(screen.getByRole("button", { name: /written it down/ }));
  const bank = await screen.findByRole("group", { name: "Word bank" });
  for (const slot of [...document.querySelectorAll(".verify-open .phrase-index")].map(item => Number(item.textContent))) fireEvent.click(within(bank).getByRole("button", { name: words[slot - 1] }));
  fireEvent.click(screen.getByRole("button", { name: /Verify phrase/ }));
  await screen.findByRole("heading", { name: "Set a password" });
  fireEvent.change(screen.getByLabelText(/^Password/, { selector: "input" }), { target: { value: PASSWORD } });
  fireEvent.change(screen.getByLabelText(/^Confirm password/), { target: { value: PASSWORD } });
  fireEvent.click(screen.getByLabelText(/If I forget this password/));
}

test("a new wallet's keystore is saved before the metadata that names it, and never inside it", async () => {
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  mocks.load.mockResolvedValue(emptyState());
  render(<App />);
  fireEvent.click((await screen.findByText("Empty profile")).closest("button")!);
  await reachPassword(await startCreate());
  expect(stores.save).not.toHaveBeenCalled();
  expect(savedWallets()).toEqual([]);

  fireEvent.click(screen.getByRole("button", { name: /Create wallet/ }));
  await screen.findByText("Wallet created", {}, { timeout: 10_000 });
  expect(stores.save).toHaveBeenCalledOnce();
  const [profileId, walletId, keystore] = stores.save.mock.calls[0];
  expect(profileId).toBe("empty");
  expect(keystore).toMatch(/^irks:/);
  expect(savedWallets()).toContainEqual(expect.objectContaining({ id: walletId, kind: "phrase", index: 0 }));
  expect(stores.save.mock.invocationCallOrder[0]).toBeLessThan(saveOrder(state => state.userProfiles[0].wallets.some(wallet => wallet.id === walletId)));
  expect(mocks.save.mock.calls.some(([state]) => JSON.stringify(state).includes("irks:"))).toBe(false);
});

test("a failed metadata save removes the new keystore, and saving again completes", async () => {
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  mocks.load.mockResolvedValue(emptyState());
  let refused = false;
  // The desktop's metadata command rejects with its error text as a plain string, as Tauri does.
  mocks.save.mockImplementation(async state => {
    if (!refused && state.userProfiles[0].wallets.length > 0) { refused = true; throw "Could not save wallet metadata: There is not enough space on the disk. (os error 112)"; }
  });
  render(<App />);
  fireEvent.click((await screen.findByText("Empty profile")).closest("button")!);
  await reachPassword(await startCreate());
  fireEvent.click(screen.getByRole("button", { name: /Create wallet/ }));

  await screen.findByText("Could not save the wallet.", {}, { timeout: 10_000 });
  const [, firstId] = stores.save.mock.calls[0];
  expect(stores.remove).toHaveBeenCalledExactlyOnceWith("empty", firstId);
  expect(stores.remove.mock.invocationCallOrder[0]).toBeGreaterThan(stores.save.mock.invocationCallOrder[0]);

  fireEvent.click(screen.getByRole("button", { name: /Save wallet/ }));
  await screen.findByText("Wallet created");
  expect(stores.save).toHaveBeenCalledTimes(2);
  const [, secondId, secondKeystore] = stores.save.mock.calls[1];
  expect(secondId).toBe(firstId);
  expect(secondKeystore).toBe(stores.save.mock.calls[0][2]);
  expect(stores.remove).toHaveBeenCalledOnce();
});

test("a keystore the rollback cannot remove is named in the error, and saving again reuses it under the same wallet", async () => {
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  mocks.load.mockResolvedValue(emptyState());
  let refused = false;
  mocks.save.mockImplementation(async state => {
    if (!refused && state.userProfiles[0].wallets.length > 0) { refused = true; throw "Could not save wallet metadata: There is not enough space on the disk. (os error 112)"; }
  });
  stores.remove.mockRejectedValueOnce(new Error("Could not remove the keystore: The process cannot access the file because it is being used by another process. (os error 32)"));
  render(<App />);
  fireEvent.click((await screen.findByText("Empty profile")).closest("button")!);
  await reachPassword(await startCreate());
  fireEvent.click(screen.getByRole("button", { name: /Create wallet/ }));

  // The holder is told that an encrypted copy of the phrase stays on this device.
  await screen.findByText(/Its keystore could not be removed/, {}, { timeout: 10_000 });
  const [, firstId, firstKeystore] = stores.save.mock.calls[0];
  expect(stores.remove).toHaveBeenCalledExactlyOnceWith("empty", firstId);

  fireEvent.click(screen.getByRole("button", { name: /Save wallet/ }));
  await screen.findByText("Wallet created");
  // The same keystore under the same id: the file the rollback left is the wallet's own.
  expect(stores.save.mock.calls).toEqual([["empty", firstId, firstKeystore], ["empty", firstId, firstKeystore]]);
  expect(new Set(savedWallets().map(wallet => (wallet as { id: string }).id))).toEqual(new Set([firstId]));
});

test("a keystore that cannot be saved leaves no wallet in the metadata, and saving again completes", async () => {
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  mocks.load.mockResolvedValue(emptyState());
  stores.save.mockRejectedValueOnce(new Error("Could not save the keystore: There is not enough space on the disk. (os error 112)"));
  render(<App />);
  fireEvent.click((await screen.findByText("Empty profile")).closest("button")!);
  await reachPassword(await startCreate());
  fireEvent.click(screen.getByRole("button", { name: /Create wallet/ }));

  await screen.findByText("Could not save the keystore: There is not enough space on the disk. (os error 112)", {}, { timeout: 10_000 });
  expect(savedWallets()).toEqual([]);
  // Nothing was written, so nothing is rolled back.
  expect(stores.remove).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: /Save wallet/ }));
  await screen.findByText("Wallet created");
  expect(stores.save).toHaveBeenCalledTimes(2);
  // Every later save names the one wallet whose keystore was saved.
  expect(new Set(savedWallets().map(wallet => (wallet as { id: string }).id))).toEqual(new Set([stores.save.mock.calls[1][1]]));
});

test("clearing all data stops with everything in place when the keystores cannot be removed", async () => {
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  stores.removeAll.mockRejectedValue(new Error("Could not remove the keystore: The process cannot access the file because it is being used by another process. (os error 32)"));
  render(<App />);
  fireEvent.click((await screen.findByText("Test profile")).closest("button")!);
  fireEvent.click(await screen.findByRole("button", { name: "Settings" }));
  fireEvent.click(await screen.findByRole("button", { name: /Clear all data/ }));
  fireEvent.click(await screen.findByRole("button", { name: "Clear local data" }));
  await screen.findByText("Could not remove the keystore: The process cannot access the file because it is being used by another process. (os error 32)");
  expect(mocks.save.mock.calls.some(([state]) => state.userProfiles.length === 0)).toBe(false);
});

test("cancelling on the password step returns to the profile with nothing written", async () => {
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  mocks.load.mockResolvedValue(emptyState());
  render(<App />);
  fireEvent.click((await screen.findByText("Empty profile")).closest("button")!);
  const words = await startCreate();
  await reachPassword(words);
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  await screen.findByRole("region", { name: "You haven't added a wallet yet" });

  expect(await startCreate()).not.toEqual(words);
  expect(stores.save).not.toHaveBeenCalled();
  expect(savedWallets()).toEqual([]);
});

test("a creation the inactivity lock stops names the period chosen on this device", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  window.localStorage.setItem(LOCK_KEY, "1");
  try {
    mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
    mocks.load.mockResolvedValue(emptyState());
    render(<App />);
    fireEvent.click((await screen.findByText("Empty profile")).closest("button")!);
    await startCreate();
    await vi.advanceTimersByTimeAsync(lockMs(1) + 1000);
    const offer = within(await screen.findByRole("region", { name: "You haven't added a wallet yet" }));
    expect(offer.getByText("Wallet creation stopped after one minute without input, and its recovery phrase was discarded. Create again for a new one.")).toBeTruthy();
    expect(stores.save).not.toHaveBeenCalled();
  } finally { window.localStorage.clear(); markReminded(); vi.useRealTimers(); }
});

const STOPPED_AFTER_ONE_MINUTE = "Wallet creation stopped after one minute without input, and its recovery phrase was discarded. Create again for a new one.";

/**
 * Opens the empty profile with no period stored, so the app starts on five minutes, and then
 * chooses one minute in Settings. A notice that names the period read when the app opened says five.
 */
async function chooseOneMinuteAfterOpening() {
  window.localStorage.removeItem(LOCK_KEY);
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  mocks.load.mockResolvedValue(emptyState());
  render(<App />);
  fireEvent.click((await screen.findByText("Empty profile")).closest("button")!);
  await screen.findByRole("region", { name: "You haven't added a wallet yet" });
  const choice = await lockChoice();
  expect(choice.value).toBe("5");
  fireEvent.change(choice, { target: { value: "1" } });
}

test("a creation from a profile's pages that the lock stops names the period chosen after the app opened", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    await chooseOneMinuteAfterOpening();
    fireEvent.click(within(screen.getByRole("navigation", { name: "Main navigation" })).getByRole("button", { name: "Overview" }));
    await startCreate();
    await vi.advanceTimersByTimeAsync(lockMs(1) + 1000);
    const offer = within(await screen.findByRole("region", { name: "You haven't added a wallet yet" }));
    expect(offer.getByText(STOPPED_AFTER_ONE_MINUTE)).toBeTruthy();
  } finally { window.localStorage.clear(); markReminded(); vi.useRealTimers(); }
});

test("a new profile's first wallet creation that the lock stops names the period chosen after the app opened", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    await chooseOneMinuteAfterOpening();
    fireEvent.click(screen.getByRole("button", { name: /Switch profile/ }));
    await createProfile("New profile");
    fireEvent.click(await screen.findByRole("button", { name: /Create a new wallet/ }));
    // The lock comes while the words show.
    fireEvent.click(await screen.findByRole("button", { name: COVER }));
    await screen.findByRole("list", { name: "Recovery phrase" });
    await vi.advanceTimersByTimeAsync(lockMs(1) + 1000);
    await screen.findByRole("heading", { name: /Welcome to IceRoot, New profile/ });
    expect(screen.getByText(STOPPED_AFTER_ONE_MINUTE)).toBeTruthy();
  } finally { window.localStorage.clear(); markReminded(); vi.useRealTimers(); }
});

const REVEAL = "Show recovery phrase";
const HIDDEN = "Hidden because this window lost focus or was hidden, printing started, or the wallets locked. Enter the password to show the words again.";

/** A phrase wallet's public fields and its keystore under PASSWORD, made once for the tests below. */
let kept: { phrase: string; address: string; publicKey: string; keystore: string } | undefined;
function keptWallet() {
  if (!kept) {
    const phrase = Mnemonic.generate();
    kept = { phrase, ...keyOf(phrase, 0), keystore: armor(encrypt(phrase, PASSWORD, "web")) };
  }
  return kept;
}

/**
 * Loads a profile holding Main, a phrase wallet whose keystore this device keeps (selected); Spare,
 * a phrase wallet without one; and Watched, a tracked address. In the desktop app unless `desktop`
 * is false.
 */
function loadKeystoreProfile(desktop = true) {
  const main = keptWallet();
  const [watched] = recordedAddresses();
  loadProfileWallets([
    { id: "main", name: "Main", kind: "phrase", address: main.address, publicKey: main.publicKey, index: 0, createdAt: "2026-01-01" },
    { id: "spare", name: "Spare", kind: "phrase", ...keyOf(Mnemonic.generate(), 0), index: 0, createdAt: "2026-01-01" },
    { id: "watched", name: "Watched", kind: "watch", address: watched, createdAt: "2026-01-01" },
  ]);
  stores.load.mockImplementation(async (_profile: string, walletId: string) => walletId === "main" ? main.keystore : null);
  persist.on = desktop;
}

/** Opens the profile and the page of its wallet `name` on Wallets. */
async function openWalletPage(name = "Main") {
  render(<App />);
  fireEvent.click((await screen.findByText("Test profile")).closest("button")!);
  fireEvent.click(within(await screen.findByRole("navigation", { name: "Main navigation" })).getByRole("button", { name: "Wallets" }));
  fireEvent.click((await screen.findByText(name, { selector: ".wallet-card strong" })).closest("button")!);
  await screen.findByRole("button", { name: "Delete this wallet" });
}

/** Every word of a recovery phrase on the page, in every pane, hidden ones included. */
const phraseWords = () => [...document.querySelectorAll(".phrase-word")].map(word => word.textContent ?? "");

/** The button of a covered phrase card, which puts the words on the page. */
const COVER = "Reveal recovery phrase";

/** On the reveal's password step: enters Main's password, uses the covered card's button and waits for its words. */
async function enterRevealPassword() {
  fireEvent.change(await screen.findByLabelText(/^Password of Main/), { target: { value: PASSWORD } });
  fireEvent.click(screen.getByRole("button", { name: REVEAL }));
  const cover = await screen.findByRole("button", { name: COVER }, { timeout: 10_000 });
  expect(phraseWords()).toEqual([]);
  fireEvent.click(cover);
  await vi.waitFor(() => expect(phraseWords()).toEqual(keptWallet().phrase.split(" ")), { timeout: 10_000 });
}

/** From Main's page: opens the reveal and shows the words. */
async function revealMain() {
  fireEvent.click(await screen.findByRole("button", { name: REVEAL }));
  await enterRevealPassword();
}

/** Runs `run` while the app window has focus, as jsdom does not report it. */
async function withFocus(run: () => Promise<void>) {
  const focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  try { await run(); } finally { focus.mockRestore(); lockAll(); }
}

test("only a phrase wallet whose keystore this device keeps offers its recovery phrase on its page", async () => {
  loadKeystoreProfile();
  mocks.open.mockReturnValue(new Promise(() => {}));
  await openWalletPage();
  const button = await screen.findByRole("button", { name: REVEAL });
  expect(button.getAttribute("title")).toBe(REVEAL);
  expect(button.closest(".wallet-band-actions")).not.toBeNull();
  expect(stores.load).toHaveBeenCalledWith("profile", "main");

  // A phrase wallet without a keystore: read, and nothing offered.
  const side = within(screen.getByRole("complementary", { name: "Your wallets" }));
  fireEvent.click(side.getByRole("button", { name: /Spare$/ }));
  await vi.waitFor(() => expect(stores.load).toHaveBeenCalledWith("profile", "spare"));
  await act(() => new Promise(resolve => setTimeout(resolve, 50)));
  expect(screen.queryByRole("button", { name: REVEAL })).toBeNull();
  // A tracked address: never read.
  fireEvent.click(side.getByRole("button", { name: /Watched$/ }));
  await act(() => new Promise(resolve => setTimeout(resolve, 50)));
  expect(screen.queryByRole("button", { name: REVEAL })).toBeNull();
  expect(stores.load.mock.calls.map(([, walletId]) => walletId)).not.toContain("watched");
});

test("the browser preview never offers the recovery phrase, even of a wallet with a keystore", async () => {
  loadKeystoreProfile(false);
  mocks.open.mockReturnValue(new Promise(() => {}));
  await openWalletPage();
  await act(() => new Promise(resolve => setTimeout(resolve, 50)));
  expect(screen.queryByRole("button", { name: REVEAL })).toBeNull();
  expect(stores.load).not.toHaveBeenCalled();
});

test("a keystore that cannot be read is still offered, and the reveal says why it shows nothing", async () => {
  loadKeystoreProfile();
  stores.load.mockRejectedValue(new Error("The stored keystore could not be read."));
  mocks.open.mockReturnValue(new Promise(() => {}));
  await openWalletPage();
  fireEvent.click(await screen.findByRole("button", { name: REVEAL }));
  expect((await screen.findByRole("alert")).textContent).toBe("The stored keystore could not be read. Its recovery phrase cannot be shown here. Use the words you wrote down.");
  expect(screen.queryByLabelText(/^Password of/)).toBeNull();
});

test("Lock wallets takes the words off the page before it returns, and goes to Overview", () => withFocus(async () => {
  loadKeystoreProfile();
  mocks.open.mockReturnValue(new Promise(() => {}));
  await openWalletPage();
  await revealMain();
  const seen: number[] = [];
  const stop = subscribeLocks(() => seen.push(phraseWords().length));
  try {
    fireEvent.click(screen.getByRole("button", { name: "Open profile and wallets" }));
    fireEvent.click(screen.getByRole("button", { name: "Lock wallets" }));
  } finally { stop(); }
  expect(seen).toEqual([0]);
  expect(phraseWords()).toEqual([]);
  expect(screen.getByRole("heading", { name: "Overview", level: 1 })).toBeTruthy();
  expect(screen.getByText("Wallet keys locked")).toBeTruthy();
}));

test("the inactivity lock closes the reveal and says so, with no key open", () => withFocus(async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    loadKeystoreProfile();
    mocks.open.mockReturnValue(new Promise(() => {}));
    await openWalletPage();
    await revealMain();
    expect(anyOpen()).toBe(false);
    await idleUntilLocked();
    expect(phraseWords()).toEqual([]);
    expect(screen.queryByRole("heading", { name: "Recovery phrase of Main", level: 1 })).toBeNull();
    expect(await screen.findByRole("heading", { name: "Overview", level: 1 })).toBeTruthy();
    expect(screen.getByText(LOCKED_TOAST)).toBeTruthy();
  } finally { vi.useRealTimers(); }
}));

test("switching profile while the words show leaves none on the page", () => withFocus(async () => {
  loadKeystoreProfile();
  mocks.open.mockReturnValue(new Promise(() => {}));
  await openWalletPage();
  await revealMain();
  fireEvent.click(screen.getByRole("button", { name: "Open profile and wallets" }));
  fireEvent.click(screen.getByRole("button", { name: /Switch profile/ }));
  expect(await screen.findByText("Test profile")).toBeTruthy();
  expect(phraseWords()).toEqual([]);
}));

test("leaving for another page closes the reveal, and opening it again asks for the password", () => withFocus(async () => {
  loadKeystoreProfile();
  mocks.open.mockReturnValue(new Promise(() => {}));
  await openWalletPage();
  await revealMain();
  fireEvent.click(screen.getByRole("button", { name: "Settings" }));
  await screen.findByRole("heading", { name: "Settings", level: 1 });
  expect(phraseWords()).toEqual([]);
  fireEvent.click(within(screen.getByRole("navigation", { name: "Main navigation" })).getByRole("button", { name: "Wallets" }));
  fireEvent.click((await screen.findByText("Main", { selector: ".wallet-card strong" })).closest("button")!);
  fireEvent.click(await screen.findByRole("button", { name: REVEAL }));
  expect(await screen.findByLabelText(/^Password of Main/)).toBeTruthy();
  expect(phraseWords()).toEqual([]);
}));

test("leaving for another page while the password waits for the paint opens no keystore", () => withFocus(async () => {
  loadKeystoreProfile();
  mocks.open.mockReturnValue(new Promise(() => {}));
  await openWalletPage();
  fireEvent.click(await screen.findByRole("button", { name: REVEAL }));
  fireEvent.change(await screen.findByLabelText(/^Password of Main/), { target: { value: PASSWORD } });
  const derive = vi.spyOn(Keys, "fromPhrase");
  // The paint waits on timers that only run when the test advances them.
  vi.useFakeTimers();
  try {
    fireEvent.click(screen.getByRole("button", { name: REVEAL }));
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    await vi.advanceTimersByTimeAsync(200);
  } finally { vi.useRealTimers(); }
  await act(() => new Promise(resolve => setTimeout(resolve, 50)));
  expect(derive).not.toHaveBeenCalled();
  derive.mockRestore();
}));

test("a read that finds another chain, and the banner's Retry, hide the words and leave the reveal open", () => withFocus(async () => {
  const { net: live, node } = await switchableNetwork();
  let report: ((event: WatchEvent) => void) | undefined;
  vi.spyOn(live, "watch").mockImplementation((_filter, handler) => { report = handler; return () => {}; });
  mocks.open.mockResolvedValue({ net: live, nethash: live.chain.nethash });
  loadKeystoreProfile();
  await openWalletPage();
  await screen.findByRole("button", { name: /^Connection status: ?Live$/ });
  await vi.waitFor(() => expect(report).toBeDefined());
  await revealMain();
  const seen: number[] = [];
  const stop = subscribeLocks(() => seen.push(phraseWords().length));
  try {
    node.state = "down";
    const failure = await live.refresh().catch((error: unknown) => error);
    act(() => report!({ type: "error", error: failure }));
    await screen.findByText(NOT_CONNECTED);
    // A failed read alone locks nothing.
    expect(phraseWords()).toHaveLength(24);
    node.state = "reset";
    act(() => report!(blockEvent()));
    const banner = (await screen.findByText("The devnet identity changed: the node now serves another chain.")).closest<HTMLElement>("[role=alert]")!;
    // The lock that dropped the connection took the words off the page before it returned.
    expect(seen).toEqual([0]);
    expect(screen.getByText(HIDDEN)).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Recovery phrase of Main", level: 1 })).toBeTruthy();

    // Shown again with no connection, then the banner's Retry.
    fireEvent.click(screen.getByRole("button", { name: "Enter the password again" }));
    await enterRevealPassword();
    fireEvent.click(within(banner).getByRole("button", { name: "Retry" }));
    expect(phraseWords()).toEqual([]);
    expect(screen.getByText(HIDDEN)).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Recovery phrase of Main", level: 1 })).toBeTruthy();
  } finally { stop(); }
}));

test("Done returns to the wallet list, and a rename afterwards saves no word of the phrase", () => withFocus(async () => {
  loadKeystoreProfile();
  mocks.open.mockReturnValue(new Promise(() => {}));
  await openWalletPage();
  await revealMain();
  fireEvent.click(screen.getByRole("button", { name: "Done" }));
  expect(phraseWords()).toEqual([]);
  expect(screen.getByRole("heading", { name: "Wallets", level: 1 })).toBeTruthy();
  expect(screen.getByRole("heading", { name: "My wallets", level: 2 })).toBeTruthy();

  const words = keptWallet().phrase.split(" ");
  const savedWords = () => mocks.save.mock.calls.some(([state]) => {
    const text = JSON.stringify(state);
    return words.slice(0, -1).some((word, at) => text.includes(`${word} ${words[at + 1]}`));
  });
  const rename = async (name: string) => {
    fireEvent.click((await screen.findByText(name === "Renamed" ? "Main" : "Renamed", { selector: ".wallet-card strong" })).closest("button")!);
    fireEvent.click(await screen.findByRole("button", { name: "Rename wallet" }));
    fireEvent.change(await screen.findByLabelText(/^Wallet name/), { target: { value: name } });
    fireEvent.click(screen.getByRole("button", { name: /Save name/ }));
    await screen.findByText("Wallet renamed.");
    fireEvent.click(screen.getByRole("button", { name: /Done/ }));
  };
  await rename("Renamed");
  expect(savedWords()).toBe(false);
  expect(stores.save).not.toHaveBeenCalled();
  // Control: a name made of two of the words is found by the same check.
  await rename(`${words[0]} ${words[1]}`);
  expect(savedWords()).toBe(true);
}));

/** The recovery phrase of Main in the Settings wallet list tests, and of its address at index 1. */
let settingsPhrase: string | undefined;
const mainPhrase = () => settingsPhrase ??= Mnemonic.generate();

/**
 * Loads a profile holding Main (selected) and Spare, recovery-phrase wallets at index 0 of two
 * phrases, and Watched, a tracked address, then `extra`. In privacy mode when `hideBalances` is true.
 * Returns the wallets.
 */
function loadSettingsProfile(extra: object[] = [], hideBalances = false): { id: string; name: string; address: string }[] {
  const [watched] = recordedAddresses();
  const wallets = [
    { id: "main", name: "Main", kind: "phrase", ...keyOf(mainPhrase(), 0), index: 0, createdAt: "2026-01-01" },
    { id: "spare", name: "Spare", kind: "phrase", ...keyOf(Mnemonic.generate(), 0), index: 0, createdAt: "2026-01-01" },
    { id: "watched", name: "Watched", kind: "watch", address: watched, createdAt: "2026-01-01" },
    ...extra,
  ] as { id: string; name: string; address: string }[];
  loadProfileWallets(wallets, hideBalances);
  return wallets;
}

/** Main's address at index 1, saved with Main's address as its first address. */
const mainNested = () => ({ id: "main-1", name: "Main 1", kind: "phrase", ...keyOf(mainPhrase(), 1), index: 1, firstAddress: keyOf(mainPhrase(), 0).address, createdAt: "2026-01-01" });

/** Opens the profile's Settings and returns its Wallets section. */
async function openSettings() {
  render(<App />);
  fireEvent.click((await screen.findByText("Test profile")).closest("button")!);
  fireEvent.click(await screen.findByRole("button", { name: "Settings" }));
  return within(await screen.findByRole("region", { name: "Wallets" }));
}

/** Whether a save has made `id` the profile's wallet in use. */
const savedSelection = (id: string) => mocks.save.mock.calls.some(([state]) => state.userProfiles[0].selectedWalletId === id);

/** The names of the account menu's wallets that carry its check mark. */
function checkedInMenu(): string[] {
  fireEvent.click(screen.getByRole("button", { name: "Open profile and wallets" }));
  const menu = document.querySelector(".wallet-popover")!;
  const checked = [...menu.querySelectorAll("button")].filter(button => button.querySelector("svg.lucide-check")).map(button => button.lastChild?.previousSibling?.textContent ?? "");
  fireEvent.click(screen.getByRole("button", { name: "Open profile and wallets" }));
  return checked;
}

test("Settings lists the profile's wallets, and its subtitle names wallets", async () => {
  loadSettingsProfile([mainNested()]);
  mocks.open.mockReturnValue(new Promise(() => {}));
  const wallets = await openSettings();
  expect(screen.getByText("Preferences, privacy, local data, and wallets.")).toBeTruthy();
  expect(wallets.getAllByRole("heading", { level: 3 }).map(heading => heading.firstChild?.textContent)).toEqual(["Main", "Spare", "Watched"]);
  expect(wallets.getAllByRole("heading", { level: 4 }).map(heading => heading.firstChild?.textContent)).toEqual(["Main 1"]);
  expect(wallets.getByRole("heading", { level: 3, name: "Main, In use" })).toBeTruthy();
});

test("Use on a wallet's line makes it the one in use, stays on Settings, and moves the menu's check mark and focus to its heading", async () => {
  loadSettingsProfile();
  mocks.open.mockReturnValue(new Promise(() => {}));
  const wallets = await openSettings();
  fireEvent.click(wallets.getByRole("button", { name: "Use, Spare" }));
  await vi.waitFor(() => expect(savedSelection("spare")).toBe(true));
  expect(screen.getByRole("heading", { name: "Settings", level: 1 })).toBeTruthy();
  const heading = wallets.getByRole("heading", { level: 3, name: "Spare, In use" });
  expect(document.activeElement).toBe(heading);
  expect(wallets.getByRole("button", { name: "Use, Main" })).toBeTruthy();
  expect(checkedInMenu()).toEqual(["Spare"]);
});

test("Track on a tracked address makes it the one shown, stays on Settings, says Tracking, and moves focus to its heading", async () => {
  loadSettingsProfile();
  mocks.open.mockReturnValue(new Promise(() => {}));
  const wallets = await openSettings();
  expect(wallets.queryByRole("button", { name: "Use, Watched" })).toBeNull();
  fireEvent.click(wallets.getByRole("button", { name: "Track, Watched" }));
  await vi.waitFor(() => expect(savedSelection("watched")).toBe(true));
  expect(screen.getByRole("heading", { name: "Settings", level: 1 })).toBeTruthy();
  const heading = wallets.getByRole("heading", { level: 3, name: "Watched, Tracking" });
  expect(document.activeElement).toBe(heading);
  expect(heading.closest(".settings-wallets-line")?.querySelector(".settings-wallets-status")?.textContent).toBe("Tracking");
  expect(wallets.queryByText("In use")).toBeNull();
  expect(checkedInMenu()).toEqual(["Watched"]);
});

test("Use on a nested address makes that address the one in use, not its phrase's index-0 wallet", async () => {
  loadSettingsProfile([mainNested()]);
  mocks.open.mockReturnValue(new Promise(() => {}));
  const wallets = await openSettings();
  fireEvent.click(wallets.getByRole("button", { name: "Use, Main 1" }));
  await vi.waitFor(() => expect(savedSelection("main-1")).toBe(true));
  expect(document.activeElement).toBe(wallets.getByRole("heading", { level: 4, name: "Main 1, In use" }));
  expect(wallets.getByRole("button", { name: "Use, Main" })).toBeTruthy();
});

test("a wallet added from the account menu while Settings is open comes back in use", async () => {
  loadSettingsProfile();
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  await openSettings();
  await screen.findByRole("button", { name: /^Connection status: ?Live$/ });
  fireEvent.click(screen.getByRole("button", { name: "Open profile and wallets" }));
  fireEvent.click(screen.getByRole("button", { name: /Add wallet/ }));
  fireEvent.click(await screen.findByRole("button", { name: /^Track an address/ }));
  fireEvent.change(await screen.findByLabelText(/^Wallet name/), { target: { value: "Followed" } });
  fireEvent.change(screen.getByLabelText(/^Address(?! index)/), { target: { value: recordedAddresses()[1] } });
  fireEvent.click(screen.getByRole("button", { name: /Save address/ }));
  fireEvent.click(await screen.findByRole("button", { name: /Done/ }));
  const wallets = within(await screen.findByRole("region", { name: "Wallets" }));
  expect(wallets.getByRole("heading", { level: 3, name: "Followed, Tracking" })).toBeTruthy();
  expect(wallets.getByRole("button", { name: "Use, Main" })).toBeTruthy();
});

test("a profile without a wallet shows no Wallets section in Settings, and one with a wallet does", async () => {
  mocks.load.mockResolvedValue(emptyState());
  mocks.open.mockReturnValue(new Promise(() => {}));
  render(<App />);
  fireEvent.click((await screen.findByText("Empty profile")).closest("button")!);
  fireEvent.click(await screen.findByRole("button", { name: "Settings" }));
  await screen.findByRole("region", { name: "Security" });
  expect(screen.queryByRole("region", { name: "Wallets" })).toBeNull();
  cleanup();
  // Control: the same steps find it once the profile holds a wallet.
  loadSettingsProfile();
  expect(await openSettings()).toBeTruthy();
});

test("the Wallets section shows no address or balance, in privacy mode or not", async () => {
  const [watched] = recordedAddresses();
  const balances = [formatAmount(net, 0n), formatAmount(net, (await net.accounts.get(watched)).balances[0]?.amount ?? 0n), "••••", "Balance unavailable"];
  for (const hideBalances of [false, true]) {
    const addresses = loadSettingsProfile([], hideBalances).map(wallet => wallet.address);
    mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
    const wallets = await openSettings();
    await screen.findByRole("button", { name: /^Connection status: ?Live$/ });
    const section = () => wallets.getByRole("heading", { level: 2, name: "Wallets" }).closest("section")!.textContent ?? "";
    await vi.waitFor(() => expect(section()).toContain("Main"));
    expect(addresses.filter(address => section().includes(address))).toEqual([]);
    expect(balances.filter(balance => section().includes(balance))).toEqual([]);
    // Control: the same checks find Main's address and balance, or their masks, on its page.
    fireEvent.click(within(screen.getByRole("navigation", { name: "Main navigation" })).getByRole("button", { name: "Wallets" }));
    fireEvent.click((await screen.findByText("Main", { selector: ".wallet-card strong" })).closest("button")!);
    const band = (await screen.findByRole("button", { name: "Delete this wallet" })).closest(".wallet-detail-band")!;
    await vi.waitFor(() => expect(band.textContent).toContain(hideBalances ? "••••" : formatAmount(net, 0n)));
    expect(band.textContent).toContain(hideBalances ? "••••••••••••" : addresses[0]);
    cleanup();
  }
});

/** Send's From line: the name of the wallet it sends from. */
const sendFromName = () => screen.getByText("From", { selector: ".field > span" }).nextElementSibling?.querySelector("strong")?.textContent;
/** The review's From line: the full address that signs. */
const reviewFrom = () => screen.getByText("From", { selector: "dt" }).nextElementSibling?.querySelector("code")?.textContent;

/** On Send's details: a transfer of 1 to a recorded address, then its review. */
async function reviewSettingsTransfer() {
  fireEvent.change(await screen.findByLabelText("Recipient address"), { target: { value: recordedAddresses()[0] } });
  fireEvent.change(screen.getByLabelText(/^Amount in /), { target: { value: "1" } });
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  await screen.findByText("From", { selector: "dt" });
}

/** Opens Settings again from the sidebar and returns its Wallets section. */
async function backToSettings() {
  fireEvent.click(screen.getByRole("button", { name: "Settings" }));
  return within(await screen.findByRole("region", { name: "Wallets" }));
}

test("Send on a line makes it the wallet in use and prepares the transfer from it, whose review signs from its full address", async () => {
  const wallets = loadSettingsProfile();
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  const list = await openSettings();
  fireEvent.click(await list.findByRole("button", { name: "Send, Spare" }));
  await screen.findByLabelText("Recipient address");
  expect(sendFromName()).toBe("Spare");
  await reviewSettingsTransfer();
  expect(reviewFrom()).toBe(wallets[1].address);
  await vi.waitFor(() => expect(savedSelection("spare")).toBe(true));
});

test("Send on a nested line prepares the transfer from that address, not from its phrase's index-0 wallet", async () => {
  loadSettingsProfile([mainNested()]);
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  const list = await openSettings();
  fireEvent.click(await list.findByRole("button", { name: "Send, Main 1" }));
  await screen.findByLabelText("Recipient address");
  expect(sendFromName()).toBe("Main 1");
  await reviewSettingsTransfer();
  expect(reviewFrom()).toBe(keyOf(mainPhrase(), 1).address);
  expect(reviewFrom()).not.toBe(keyOf(mainPhrase(), 0).address);
});

test("Receive on a line shows that wallet's name and full address, a nested one's own, and never on a tracked line", async () => {
  const wallets = loadSettingsProfile([mainNested()]);
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  let list = await openSettings();
  expect(list.getByRole("button", { name: "Receive, Main", description: "Opens Receive for this wallet." })).toBeTruthy();
  expect(await list.findByRole("button", { name: "Send, Main", description: "Prepares a transfer from this wallet. Nothing is sent before you confirm." })).toBeTruthy();
  fireEvent.click(await list.findByRole("button", { name: "Receive, Spare", description: "Makes it the wallet in use, then opens Receive for it." }));
  let card = (await screen.findByRole("button", { name: "Copy address" })).closest<HTMLElement>(".receive-card")!;
  expect(within(card).getByText("Spare", { selector: "strong" })).toBeTruthy();
  expect(card.querySelector("code")?.textContent).toBe(wallets[1].address);

  list = await backToSettings();
  expect(list.queryByRole("button", { name: /^(Receive|Send), Watched$/ })).toBeNull();
  fireEvent.click(await list.findByRole("button", { name: "Receive, Main 1" }));
  card = (await screen.findByRole("button", { name: "Copy address" })).closest<HTMLElement>(".receive-card")!;
  expect(within(card).getByText("Main 1", { selector: "strong" })).toBeTruthy();
  expect(card.querySelector("code")?.textContent).toBe(keyOf(mainPhrase(), 1).address);
});

test("while connected, a line whose address the network cannot read offers no Receive", async () => {
  const [recorded] = recordedAddresses();
  loadSettingsProfile([{ id: "odd", name: "Odd", kind: "phrase", address: recorded + recorded.slice(0, 12), index: 0, createdAt: "2026-01-01" }]);
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  const list = await openSettings();
  // Control: a line the read returned offers it.
  await list.findByRole("button", { name: "Receive, Spare" });
  expect(list.getByRole("heading", { level: 3, name: "Odd" })).toBeTruthy();
  expect(list.queryByRole("button", { name: "Receive, Odd" })).toBeNull();
});

test("while connected, a wallet the last read did not return offers Receive only once the next read answers", async () => {
  loadSettingsProfile();
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  let list = await openSettings();
  await list.findByRole("button", { name: "Receive, Spare" });
  const phrase = Mnemonic.generate();
  const added = keyOf(phrase, 0).address;
  // The read that follows the new wallet waits for its account.
  let answer: (() => void) | undefined;
  const get = net.accounts.get.bind(net.accounts);
  vi.spyOn(net.accounts, "get").mockImplementation(async (address, ...rest) => {
    if (address === added) await new Promise<void>(resolve => { answer = resolve; });
    return get(address, ...rest);
  });
  fireEvent.click(screen.getByRole("button", { name: "Open profile and wallets" }));
  fireEvent.click(screen.getByRole("button", { name: /Add wallet/ }));
  fireEvent.click(await screen.findByRole("button", { name: /^Import a wallet/ }));
  fireEvent.change(await screen.findByLabelText(/^Wallet name/), { target: { value: "Imported" } });
  fireEvent.change(screen.getByLabelText(/^Recovery phrase/, { selector: "textarea" }), { target: { value: phrase } });
  fireEvent.click(screen.getByRole("button", { name: /Save wallet/ }));
  fireEvent.click(await screen.findByRole("button", { name: /Done/ }));
  list = within(await screen.findByRole("region", { name: "Wallets" }));
  expect(list.getByRole("heading", { level: 3, name: "Imported, In use" })).toBeTruthy();
  await vi.waitFor(() => expect(answer).toBeDefined());
  expect(list.queryByRole("button", { name: "Receive, Imported" })).toBeNull();
  answer!();
  fireEvent.click(await list.findByRole("button", { name: "Receive, Imported" }));
  const card = (await screen.findByRole("button", { name: "Copy address" })).closest<HTMLElement>(".receive-card")!;
  expect(within(card).getByText("Imported", { selector: "strong" })).toBeTruthy();
  expect(card.querySelector("code")?.textContent).toBe(added);
  lockAll();
});

test("offline, no line offers Send, and Receive opens the page that shows no address", async () => {
  const wallets = loadSettingsProfile();
  mocks.open.mockRejectedValue(new NodeUnavailable("no relay answered"));
  const list = await openSettings();
  await screen.findByRole("button", { name: /^Connection status: ?Offline$/ });
  expect(list.queryAllByRole("button", { name: /^Send,/ })).toEqual([]);
  fireEvent.click(list.getByRole("button", { name: "Receive, Spare" }));
  await screen.findByText("Receive address unavailable");
  for (const wallet of wallets) expect(screen.queryByText(wallet.address)).toBeNull();
  cleanup();
  // Control: connected, the same lines offer Send.
  loadSettingsProfile();
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  const connected = await openSettings();
  expect(await connected.findByRole("button", { name: "Send, Spare" })).toBeTruthy();
  expect(connected.getByRole("button", { name: "Send, Main" })).toBeTruthy();
  expect(connected.queryByRole("button", { name: /^Send, Watched/ })).toBeNull();
});

test("while the identity pinned on first contact is being saved, Receive and Use on a line change nothing and open nothing", async () => {
  loadSettingsProfile();
  let answer!: () => void;
  mocks.open.mockReturnValue(new Promise(resolve => { answer = () => resolve({ net, nethash: net.chain.nethash }); }));
  let finishPin: (() => void) | undefined;
  mocks.save.mockImplementation(state => !finishPin && state.userProfiles[0].network.nethash ? new Promise<void>(resolve => { finishPin = resolve; }) : Promise.resolve());
  const list = await openSettings();
  answer();
  await vi.waitFor(() => expect(finishPin).toBeDefined());
  fireEvent.click(list.getByRole("button", { name: "Receive, Spare" }));
  fireEvent.click(list.getByRole("button", { name: "Use, Spare" }));
  expect(screen.getByRole("heading", { name: "Settings", level: 1 })).toBeTruthy();
  expect(screen.queryByText("Receive address unavailable")).toBeNull();
  finishPin!();
  await screen.findByRole("button", { name: /^Connection status: ?Live$/ });
  expect(screen.getByRole("heading", { name: "Settings", level: 1 })).toBeTruthy();
  expect(savedSelection("spare")).toBe(false);
  expect(list.getByRole("heading", { level: 3, name: "Main, In use" })).toBeTruthy();
});

/** The wallets of the last save, by id and name. */
const lastSavedWallets = () => (mocks.save.mock.calls.at(-1)?.[0].userProfiles[0].wallets ?? []).map((wallet: { id: string; name: string }) => [wallet.id, wallet.name]);

/** Renames from the open rename flow to `name`, and returns to Settings with Done. */
async function renameTo(name: string) {
  fireEvent.change(await screen.findByLabelText(/^Wallet name/), { target: { value: name } });
  fireEvent.click(screen.getByRole("button", { name: /Save name/ }));
  await screen.findByText("Wallet renamed.");
  fireEvent.click(screen.getByRole("button", { name: /Done/ }));
  return within(await screen.findByRole("region", { name: "Wallets" }));
}

/** On Delete this wallet's confirmation: confirms, and returns to Settings with Done. */
async function finishDeletion() {
  fireEvent.click(await deleteButton());
  await screen.findByText("Wallet deleted.");
  fireEvent.click(screen.getByRole("button", { name: /Done/ }));
  return within(await screen.findByRole("region", { name: "Wallets" }));
}

/** On the open Delete this wallet: Continue past its review, confirm, and return to Settings with Done. */
async function confirmDeletion() {
  fireEvent.click(await screen.findByRole("button", { name: /Continue/ }));
  return finishDeletion();
}

/** What a line's Delete wallet says it does, by the line's wallet. */
const DELETE_LINE = {
  phrase: "Shows what is deleted and asks to confirm, then deletes it from this profile and any copy of its recovery phrase kept on this device. Every open wallet key is locked. The funds stay on the network; only its recovery phrase opens it again.",
  address: "Shows what is deleted and asks to confirm, then deletes it from this profile. Every open wallet key is locked. The funds stay on the network; its recovery phrase opens it again.",
  watch: "Shows what is deleted and asks to confirm, then deletes this tracked wallet from this profile. Every open wallet key is locked.",
};

test("Rename on a line renames that wallet only, the one in use or not, nested ones included, and returns to Settings", async () => {
  loadSettingsProfile([mainNested()]);
  mocks.open.mockReturnValue(new Promise(() => {}));
  let list = await openSettings();
  fireEvent.click(list.getByRole("button", { name: "Rename, Spare", description: "Gives it another name in this profile. Nothing else changes." }));
  expect(await screen.findByRole("heading", { name: "Rename wallet", level: 1 })).toBeTruthy();
  expect((screen.getByLabelText(/^Wallet name/) as HTMLInputElement).value).toBe("Spare");
  list = await renameTo("Reserve");
  expect(lastSavedWallets()).toEqual([["main", "Main"], ["spare", "Reserve"], ["watched", "Watched"], ["main-1", "Main 1"]]);
  expect(list.getByRole("heading", { level: 3, name: "Main, In use" })).toBeTruthy();

  fireEvent.click(list.getByRole("button", { name: "Rename, Main 1" }));
  list = await renameTo("Second address");
  expect(lastSavedWallets()).toEqual([["main", "Main"], ["spare", "Reserve"], ["watched", "Watched"], ["main-1", "Second address"]]);
  expect(list.getByRole("heading", { level: 4, name: "Second address" })).toBeTruthy();
});

test("Delete wallet on a tracked line opens Delete this wallet, deletes that wallet and its keystore entry once confirmed, and returns to Settings", async () => {
  loadSettingsProfile();
  mocks.open.mockReturnValue(new Promise(() => {}));
  let list = await openSettings();
  const remove = list.getByRole("button", { name: "Delete wallet, Watched", description: DELETE_LINE.watch });
  expect(remove.querySelector("svg")?.classList.contains("lucide-trash-2")).toBe(true);
  fireEvent.click(remove);
  expect(await screen.findByRole("heading", { name: "Delete this wallet", level: 1 })).toBeTruthy();
  expect(screen.getByText("Watched", { selector: "dd strong" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: /Continue/ }));
  expect(await screen.findByText("Delete Watched now? This cannot be undone.")).toBeTruthy();
  expect(stores.remove).not.toHaveBeenCalled();
  list = await finishDeletion();
  expect(stores.remove.mock.calls).toEqual([["profile", "watched"]]);
  expect(list.queryByRole("heading", { name: /^Watched/ })).toBeNull();
  expect(lastSavedWallets()).toEqual([["main", "Main"], ["spare", "Spare"]]);
});

test("Delete wallet on a nested line deletes that address only, and deleting the line in use moves it to the first wallet left", async () => {
  loadSettingsProfile([mainNested()]);
  mocks.open.mockReturnValue(new Promise(() => {}));
  let list = await openSettings();
  expect(list.getByRole("button", { name: "Delete wallet, Main 1", description: DELETE_LINE.address })).toBeTruthy();
  expect(list.getByRole("button", { name: "Delete wallet, Main", description: DELETE_LINE.phrase })).toBeTruthy();
  fireEvent.click(list.getByRole("button", { name: "Delete wallet, Main 1" }));
  list = await confirmDeletion();
  expect(stores.remove.mock.calls).toEqual([["profile", "main-1"]]);
  expect(lastSavedWallets()).toEqual([["main", "Main"], ["spare", "Spare"], ["watched", "Watched"]]);

  // Spare in use, second of Main, Spare and Watched: its deletion moves the status to Main, not Watched.
  fireEvent.click(list.getByRole("button", { name: "Use, Spare" }));
  await vi.waitFor(() => expect(savedSelection("spare")).toBe(true));
  fireEvent.click(list.getByRole("button", { name: "Delete wallet, Spare" }));
  list = await confirmDeletion();
  expect(list.getByRole("heading", { level: 3, name: "Main, In use" })).toBeTruthy();
  expect(list.getByRole("button", { name: "Track, Watched" })).toBeTruthy();
});

test("Delete wallet on a line deletes that line's wallet when two wallets share its name", async () => {
  loadSettingsProfile([{ id: "twin", name: "Main", kind: "phrase", ...keyOf(Mnemonic.generate(), 0), index: 0, createdAt: "2026-01-01" }]);
  mocks.open.mockReturnValue(new Promise(() => {}));
  let list = await openSettings();
  const removes = list.getAllByRole("button", { name: "Delete wallet, Main" });
  expect(removes).toHaveLength(2);
  fireEvent.click(removes[1]);
  list = await confirmDeletion();
  expect(stores.remove.mock.calls).toEqual([["profile", "twin"]]);
  expect(lastSavedWallets()).toEqual([["main", "Main"], ["spare", "Spare"], ["watched", "Watched"]]);
});

test("deleting a phrase's index-0 wallet removes only its own keystore, and its other address then leads its own line", async () => {
  loadSettingsProfile([mainNested()]);
  mocks.open.mockReturnValue(new Promise(() => {}));
  let list = await openSettings();
  fireEvent.click(list.getByRole("button", { name: "Delete wallet, Main" }));
  list = await confirmDeletion();
  expect(stores.remove.mock.calls).toEqual([["profile", "main"]]);
  const line = list.getByRole("heading", { level: 3, name: /^Main 1/ }).closest<HTMLElement>(".settings-wallets-line")!;
  expect(within(line).getByText("Address index 1")).toBeTruthy();
  expect(within(line).queryByText("Wallet · address index 0")).toBeNull();
  expect(within(line).getByRole("button", { name: "Rename, Main 1" })).toBeTruthy();
  expect(list.queryAllByRole("heading", { level: 4 })).toEqual([]);
});

/** Leaves the open flow with its exit button. */
const exitFlow = () => fireEvent.click(document.querySelector<HTMLButtonElement>(".flow-exit")!);

test("after a line's rename, focus returns to that line's heading, a nested line's included", async () => {
  loadSettingsProfile([mainNested()]);
  mocks.open.mockReturnValue(new Promise(() => {}));
  let list = await openSettings();
  fireEvent.click(list.getByRole("button", { name: "Rename, Spare" }));
  list = await renameTo("Reserve");
  await vi.waitFor(() => expect(document.activeElement).toBe(list.getByRole("heading", { level: 3, name: "Reserve" })));
  fireEvent.click(list.getByRole("button", { name: "Rename, Main 1" }));
  list = await renameTo("Second address");
  await vi.waitFor(() => expect(document.activeElement).toBe(list.getByRole("heading", { level: 4, name: "Second address" })));
});

test("after a line's deletion, focus goes to the Wallets heading, and to the page heading once no wallet is left", async () => {
  mocks.load.mockResolvedValue({ version: 2, theme: "dark", userProfiles: [{ id: "profile", name: "Test profile", createdAt: "2026-01-01", network: defaultNetwork, currency: "USD", hideBalances: false, selectedWalletId: "main",
    wallets: [{ id: "main", name: "Main", kind: "phrase", ...keyOf(mainPhrase(), 0), index: 0, createdAt: "2026-01-01" }, mainNested()], contacts: [] }] });
  mocks.open.mockReturnValue(new Promise(() => {}));
  let list = await openSettings();
  // The phrase's index-0 wallet, with its other address left.
  fireEvent.click(list.getByRole("button", { name: "Delete wallet, Main" }));
  list = await confirmDeletion();
  await vi.waitFor(() => expect(document.activeElement).toBe(list.getByRole("heading", { level: 2, name: "Wallets" })));
  // The last wallet: no section is left, and the page heading takes focus, not the page itself.
  fireEvent.click(list.getByRole("button", { name: "Delete wallet, Main 1" }));
  fireEvent.click(await screen.findByRole("button", { name: /Continue/ }));
  fireEvent.click(await deleteButton());
  fireEvent.click(await screen.findByRole("button", { name: /Done/ }));
  const heading = await screen.findByRole("heading", { level: 1, name: "Settings" });
  expect(screen.queryByRole("region", { name: "Wallets" })).toBeNull();
  await vi.waitFor(() => expect(document.activeElement).toBe(heading));
});

test("focus does not return to a line after a flow that line did not open", async () => {
  loadSettingsProfile();
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  let list = await openSettings();
  await screen.findByRole("button", { name: /^Connection status: ?Live$/ });
  const spare = () => list.getByRole("heading", { level: 3, name: /^Spare/ });

  // After a line's flow and its return, Customize and its exit.
  fireEvent.click(list.getByRole("button", { name: "Rename, Spare" }));
  list = await renameTo("Spare");
  await vi.waitFor(() => expect(document.activeElement).toBe(spare()));
  fireEvent.click(screen.getByRole("button", { name: "Customize" }));
  await screen.findByRole("heading", { level: 1, name: "Profile appearance" });
  exitFlow();
  list = within(await screen.findByRole("region", { name: "Wallets" }));
  await act(() => new Promise(resolve => setTimeout(resolve, 50)));
  expect(document.activeElement).not.toBe(spare());

  // A line's flow replaced by Add wallet from the account menu, then that flow's exit.
  fireEvent.click(list.getByRole("button", { name: "Rename, Spare" }));
  await screen.findByLabelText(/^Wallet name/);
  fireEvent.click(screen.getByRole("button", { name: "Open profile and wallets" }));
  fireEvent.click(screen.getByRole("button", { name: /Add wallet/ }));
  await screen.findByRole("button", { name: /^Track an address/ });
  exitFlow();
  list = within(await screen.findByRole("region", { name: "Wallets" }));
  await act(() => new Promise(resolve => setTimeout(resolve, 50)));
  expect(document.activeElement).not.toBe(spare());
});

test("focus does not return to a line whose flow the inactivity lock closed, once Settings is opened again", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    loadSettingsProfile();
    mocks.open.mockReturnValue(new Promise(() => {}));
    let list = await openSettings();
    openNewWallet(net, "key", Mnemonic.generate(), { index: 0 });
    fireEvent.click(list.getByRole("button", { name: "Rename, Spare" }));
    await screen.findByLabelText(/^Wallet name/);
    await idleUntilLocked();
    expect(await screen.findByRole("heading", { name: "Overview", level: 1 })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    list = within(await screen.findByRole("region", { name: "Wallets" }));
    await act(() => vi.advanceTimersByTimeAsync(50));
    expect(document.activeElement).not.toBe(list.getByRole("heading", { level: 3, name: /^Spare/ }));
  } finally { lockAll(); vi.useRealTimers(); }
});

/** The description of Recovery phrase on a wallet's line. */
const ROW_REVEAL = "Asks for this wallet's password, then shows its words on this screen only. If this device cannot read its stored copy, it says so instead.";

/**
 * As `loadKeystoreProfile`, with Main 1, Main's address at index 1, after Watched: it keeps no
 * keystore of its own unless a test's reads say otherwise.
 */
function loadKeystoreSettings(desktop = true) {
  loadKeystoreProfile(desktop);
  const main = keptWallet();
  const [watched] = recordedAddresses();
  loadProfileWallets([
    { id: "main", name: "Main", kind: "phrase", address: main.address, publicKey: main.publicKey, index: 0, createdAt: "2026-01-01" },
    { id: "spare", name: "Spare", kind: "phrase", ...keyOf(Mnemonic.generate(), 0), index: 0, createdAt: "2026-01-01" },
    { id: "watched", name: "Watched", kind: "watch", address: watched, createdAt: "2026-01-01" },
    { id: "main-1", name: "Main 1", kind: "phrase", ...keyOf(main.phrase, 1), index: 1, firstAddress: main.address, createdAt: "2026-01-01" },
  ]);
}

/** Waits until every line's offer has settled: each phrase wallet's keystore read has answered. */
async function offersSettled() {
  await vi.waitFor(() => expect(stores.load).toHaveBeenCalledTimes(3));
  await act(() => new Promise(resolve => setTimeout(resolve, 50)));
}

test("Recovery phrase on a line opens the reveal of that line's wallet, not the one in use, and reads only its keystore", async () => {
  loadKeystoreSettings();
  mocks.open.mockReturnValue(new Promise(() => {}));
  const list = await openSettings();
  fireEvent.click(list.getByRole("button", { name: "Use, Spare" }));
  await vi.waitFor(() => expect(savedSelection("spare")).toBe(true));
  await offersSettled();
  const button = list.getByRole("button", { name: "Recovery phrase, Main", description: ROW_REVEAL });
  expect(button.querySelector("svg")?.classList.contains("lucide-file-key")).toBe(true);
  stores.load.mockClear();
  fireEvent.click(button);
  expect(await screen.findByRole("heading", { name: "Recovery phrase of Main", level: 1 })).toBeTruthy();
  expect(await screen.findByLabelText(/^Password of Main/)).toBeTruthy();
  expect(stores.load.mock.calls.length).toBeGreaterThan(0);
  expect(stores.load.mock.calls.every(([profile, walletId]) => profile === "profile" && walletId === "main")).toBe(true);
  // It opens on the password step, with no word on the page.
  expect(phraseWords()).toEqual([]);
});

test("each line's Recovery phrase follows its own wallet's keystore read: a nested address is read for itself and never offered through its phrase's index-0 wallet", async () => {
  loadKeystoreSettings();
  mocks.open.mockReturnValue(new Promise(() => {}));
  const list = await openSettings();
  await offersSettled();
  expect(list.getAllByRole("button", { name: /^Recovery phrase,/ }).map(button => button.getAttribute("aria-label"))).toEqual(["Recovery phrase, Main"]);
  expect(stores.load.mock.calls.map(([, walletId]) => walletId).sort()).toEqual(["main", "main-1", "spare"]);
  expect(stores.load.mock.calls.map(([, walletId]) => walletId)).not.toContain("watched");
  cleanup();

  // Control: a read of Main 1's own keystore that fails offers it on Main 1's line.
  stores.load.mockClear();
  loadKeystoreSettings();
  const main = keptWallet();
  stores.load.mockImplementation(async (_profile: string, walletId: string) => {
    if (walletId === "main-1") throw new Error("The stored keystore could not be read.");
    return walletId === "main" ? main.keystore : null;
  });
  const control = await openSettings();
  await offersSettled();
  expect(control.getAllByRole("button", { name: /^Recovery phrase,/ }).map(button => button.getAttribute("aria-label"))).toEqual(["Recovery phrase, Main", "Recovery phrase, Main 1"]);
  fireEvent.click(control.getByRole("button", { name: "Recovery phrase, Main 1" }));
  expect((await screen.findByRole("alert")).textContent).toBe("The stored keystore could not be read. Its recovery phrase cannot be shown here. Use the words you wrote down.");
  expect(screen.getByRole("heading", { name: "Recovery phrase of Main 1", level: 1 })).toBeTruthy();
  expect(screen.queryByLabelText(/^Password of/)).toBeNull();
});

test("the browser preview never offers Recovery phrase in Settings and reads no keystore", async () => {
  loadKeystoreSettings(false);
  mocks.open.mockReturnValue(new Promise(() => {}));
  const list = await openSettings();
  await act(() => new Promise(resolve => setTimeout(resolve, 50)));
  expect(list.queryAllByRole("button", { name: /^Recovery phrase/ })).toEqual([]);
  expect(stores.load).not.toHaveBeenCalled();
});

test("from Settings, Done takes the words off and returns focus to the line, and Lock wallets takes them off before it returns", () => withFocus(async () => {
  loadKeystoreSettings();
  mocks.open.mockReturnValue(new Promise(() => {}));
  let list = await openSettings();
  await offersSettled();
  fireEvent.click(list.getByRole("button", { name: "Recovery phrase, Main" }));
  await enterRevealPassword();
  fireEvent.click(screen.getByRole("button", { name: "Done" }));
  expect(phraseWords()).toEqual([]);
  list = within(await screen.findByRole("region", { name: "Wallets" }));
  await vi.waitFor(() => expect(document.activeElement).toBe(list.getByRole("heading", { level: 3, name: "Main, In use" })));

  fireEvent.click(list.getByRole("button", { name: "Recovery phrase, Main" }));
  await enterRevealPassword();
  const seen: number[] = [];
  const stop = subscribeLocks(() => seen.push(phraseWords().length));
  try {
    fireEvent.click(screen.getByRole("button", { name: "Open profile and wallets" }));
    fireEvent.click(screen.getByRole("button", { name: "Lock wallets" }));
  } finally { stop(); }
  expect(seen).toEqual([0]);
  expect(phraseWords()).toEqual([]);
  expect(screen.getByRole("heading", { name: "Overview", level: 1 })).toBeTruthy();
}));

test("from Settings, the inactivity lock closes the reveal, and switching profile leaves no word", () => withFocus(async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    loadKeystoreSettings();
    mocks.open.mockReturnValue(new Promise(() => {}));
    const list = await openSettings();
    await offersSettled();
    fireEvent.click(list.getByRole("button", { name: "Recovery phrase, Main" }));
    await enterRevealPassword();
    await idleUntilLocked();
    expect(phraseWords()).toEqual([]);
    expect(screen.queryByRole("heading", { name: "Recovery phrase of Main", level: 1 })).toBeNull();
    expect(await screen.findByRole("heading", { name: "Overview", level: 1 })).toBeTruthy();
  } finally { vi.useRealTimers(); }
  cleanup();

  stores.load.mockClear();
  loadKeystoreSettings();
  mocks.open.mockReturnValue(new Promise(() => {}));
  const again = await openSettings();
  await offersSettled();
  fireEvent.click(again.getByRole("button", { name: "Recovery phrase, Main" }));
  await enterRevealPassword();
  fireEvent.click(screen.getByRole("button", { name: "Open profile and wallets" }));
  fireEvent.click(screen.getByRole("button", { name: /Switch profile/ }));
  expect(await screen.findByText("Test profile")).toBeTruthy();
  expect(phraseWords()).toEqual([]);
}));

test("from Settings, a rename after the words showed saves no word of the phrase", () => withFocus(async () => {
  loadKeystoreSettings();
  mocks.open.mockReturnValue(new Promise(() => {}));
  let list = await openSettings();
  await offersSettled();
  fireEvent.click(list.getByRole("button", { name: "Recovery phrase, Main" }));
  await enterRevealPassword();
  fireEvent.click(screen.getByRole("button", { name: "Done" }));
  list = within(await screen.findByRole("region", { name: "Wallets" }));
  const words = keptWallet().phrase.split(" ");
  const savedWords = () => mocks.save.mock.calls.some(([state]) => {
    const text = JSON.stringify(state);
    return words.slice(0, -1).some((word, at) => text.includes(`${word} ${words[at + 1]}`));
  });
  fireEvent.click(list.getByRole("button", { name: "Rename, Main" }));
  list = await renameTo("Renamed");
  expect(savedWords()).toBe(false);
  expect(stores.save).not.toHaveBeenCalled();
  // Control: a name made of two of the words is found by the same check.
  fireEvent.click(list.getByRole("button", { name: "Rename, Renamed" }));
  await renameTo(`${words[0]} ${words[1]}`);
  expect(savedWords()).toBe(true);
}));

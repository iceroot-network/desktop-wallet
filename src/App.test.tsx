// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { StrictMode } from "react";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { Keys, Mnemonic, NetworkMismatch, NodeUnavailable, type Network, type VoteEntry, type WatchEvent } from "@iceroot-network/sdk";
import { armor, encrypt } from "@iceroot-network/sdk/keystore";
import { VoteSnapshot } from "@iceroot-network/sdk/vote";
import App, { DESCRIPTION_GAP_PX } from "./App";
import { LOCK_MINUTES, lockMs } from "./autoLock";
import { DESCRIPTION_DELAY_MS } from "./DescribedButton";
import { anyOpen, lockAll, openNewWallet, subscribeLocks } from "./keys";
import type { NetworkSetting } from "./network";
import { formatAmount, loadWalletData } from "./walletData";
import { markReminded } from "./NoWallet";
import { choose, keepSelection } from "./voteModes";
import { blockEvent, recordedAddresses, recordedNetwork, switchableNetwork } from "./test/replay";
import { loadSheet, reachable, reaches } from "./test/stylesheets";

// The profiles of these tests are saved on a network of the current API, where the wallet signs with post-quantum
// keys (VITE_PQ_SIGNING=1). The network the app reads is still the recorded devnet.
const PQ_NETWORK: NetworkSetting = { kind: "custom", relay: "http://127.0.0.1:27669/api" };

// The plugin's side of key making, as a recording fake: the screens of these tests ask it for phrases and seal
// by number. The real commands are tested natively and in the screens' own tests.
const native = vi.hoisted(() => ({ next: 1, held: new Map<number, string>(), sealed: [] as string[] }));
vi.mock("./pqKeys", async original => {
  const real = await original<typeof import("./pqKeys")>();
  const keys = await vi.importActual<typeof import("./keys")>("./keys");
  return {
    ...real,
    newPhrase: async () => { const words = keys.newPhrase(); const phrase = native.next++; native.held.set(phrase, words); return { phrase, words }; },
    discardPhrase: async (phrase: number) => { native.held.delete(phrase); },
    sealNew: async (_profile: string, phrase: number, _password: string) => {
      const words = native.held.get(phrase);
      if (words === undefined) throw new Error("the plugin holds no such phrase");
      native.held.delete(phrase);
      native.sealed.push(words);
      return { address: `tice1qnew${native.sealed.length}`, publicKey: "ab".repeat(8), keystore: `irks:new${native.sealed.length}` };
    },
    sealTyped: async (_profile: string, phrase: string, _password: string) => { native.sealed.push(phrase.trim()); return { address: `tice1qnew${native.sealed.length}`, publicKey: "ab".repeat(8), keystore: `irks:new${native.sealed.length}` }; },
    // The words of a saved wallet: read with the older keystore opener, which these tests use as the stand-in for the plugin's.
    showPhrase: async (_profile: string, keystore: string, password: string, place: { index: number; address: string }) => keys.keystorePhrase(await (await vi.importActual<typeof import("./network")>("./network")).offlineProfile(PQ_NETWORK), keystore, password, place),
    phraseProblem: async (text: string) => (text.trim().split(/\s+/).length === 24 ? null : "Use your 18, 21 or 24 word recovery phrase. Shorter phrases are not accepted.")
  };
});

// The network step of a new profile reads a node before it confirms; here it confirms the test network at once.
vi.mock("./NetworkPicker", async original => ({
  ...await original<typeof import("./NetworkPicker")>(),
  NetworkPicker: ({ confirmLabel, onConfirm }: { confirmLabel: string; onConfirm: (picked: { kind: "custom"; relay: string }, look: null) => void }) =>
    <button className="button button-primary" type="button" onClick={() => void onConfirm({ kind: "custom", relay: "http://127.0.0.1:27669/api" }, null)}>{confirmLabel}</button>
}));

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
  // Post-quantum signing is on, as in the build these tests describe.
  vi.stubEnv("VITE_PQ_SIGNING", "1");
  native.next = 1; native.held = new Map(); native.sealed = [];
  // The daily reminder to add a wallet counts as shown, so only its own test sees it.
  markReminded();
  ({ net } = await recordedNetwork());
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  const [address] = recordedAddresses();
  mocks.load.mockResolvedValue({ version: 2, theme: "dark", userProfiles: [{ id: "profile", name: "Test profile", createdAt: "2026-01-01", network: PQ_NETWORK, currency: "USD", hideBalances: false, selectedWalletId: "wallet", wallets: [{ id: "wallet", name: "Watched", kind: "watch", address, createdAt: "2026-01-01" }], contacts: [] }] });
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
  expect(mocks.save).toHaveBeenCalledWith(expect.objectContaining({ userProfiles: [expect.objectContaining({ network: { ...PQ_NETWORK, nethash: net.chain.nethash } })] }));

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
  mocks.load.mockResolvedValue({ version: 2, theme: "dark", userProfiles: [{ id: "profile", name: "Test profile", createdAt: "2026-01-01", network: { ...PQ_NETWORK, nethash }, currency: "USD", hideBalances: false, selectedWalletId: "wallet", wallets: [{ id: "wallet", name: "Watched", kind: "watch", address, createdAt: "2026-01-01" }], contacts: [] }] });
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
    const banner = (await screen.findByText("Could not connect to the network. The wallet keeps trying.")).closest<HTMLElement>("[role=alert]")!;
    expect(within(banner).queryByRole("button")).toBeNull();
    expect(screen.queryByText("Not connected")).toBeNull();
    await vi.advanceTimersByTimeAsync(2_500);
    await screen.findByRole("button", { name: /^Connection status: ?Live$/ });
    expect(mocks.open).toHaveBeenCalledTimes(2);
    expect(mocks.save).toHaveBeenCalledWith(expect.objectContaining({ userProfiles: [expect.objectContaining({ network: { ...PQ_NETWORK, nethash: net.chain.nethash } })] }));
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
  expect(fact("Relay")).toBe(PQ_NETWORK.relay);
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
  mocks.load.mockResolvedValue({ version: 2, theme: "dark", userProfiles: [{ id: "profile", name: "Test profile", createdAt: "2026-01-01", network: PQ_NETWORK, currency: "USD", hideBalances: false, selectedWalletId, wallets: [{ id: "held", name: "Main", kind: "phrase", address: held, index: 0, createdAt: "2026-01-01" }, { id: "tracked", name: "Tracked", kind: "watch", address: tracked, createdAt: "2026-01-01" }], contacts: [] }] });
}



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
  mocks.load.mockResolvedValue({ version: 2, theme: "dark", userProfiles: [{ id: "profile", name: "Test profile", createdAt: "2026-01-01", network: PQ_NETWORK, currency: "USD", hideBalances: false, selectedWalletId: "wallet", wallets: [{ id: "wallet", name: "Watched", kind: "watch", address, createdAt: "2026-01-01" }], contacts: [] }] });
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
  mocks.load.mockResolvedValue({ version: 2, theme: "dark", userProfiles: [{ id: "profile", name: "Test profile", createdAt: "2026-01-01", network: PQ_NETWORK, currency: "USD", hideBalances: false, selectedWalletId: null, wallets: [], contacts: [{ id: "contact", name: "Friend", address, note: "" }] }] });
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


/** The address and public key of `phrase` at `index`, at account 0. */
function keyOf(phrase: string, index: number): { address: string; publicKey: string } {
  const account = net.keys.fromPhrase(phrase, { account: 0, index });
  const { address, publicKey } = account;
  account.release();
  return { address, publicKey };
}

/** Loads one profile holding `wallets`, with Main selected, in privacy mode when `hideBalances` is true. */
function loadProfileWallets(wallets: object[], hideBalances = false) {
  mocks.load.mockResolvedValue({ version: 2, theme: "dark", userProfiles: [{ id: "profile", name: "Test profile", createdAt: "2026-01-01", network: PQ_NETWORK, currency: "USD", hideBalances, selectedWalletId: "main", wallets, contacts: [] }] });
}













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


test("the overview's Validators and your vote opens Validators", async () => {
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  render(<App />);
  fireEvent.click((await screen.findByText("Test profile")).closest("button")!);
  fireEvent.click(await screen.findByRole("button", { name: "Validators and your vote" }));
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
  mocks.load.mockResolvedValue({ version: 2, theme: "dark", userProfiles: [{ id: "profile", name: "Test profile", createdAt: "2026-01-01", network: PQ_NETWORK, currency: "USD", hideBalances: false, selectedWalletId,
    wallets: [{ id: "main", name: "Main", kind: "phrase", address: main, index: 0, createdAt: "2026-01-01", selection: keepSelection(mainKept) }, { id: "savings", name: "Savings", kind: "phrase", address: savings, index: 0, createdAt: "2026-01-01", selection: keepSelection(savingsKept) }], contacts: [] }] });
  return later;
}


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






test("a failed connection reads as offline, with its error on the connection page", async () => {
  mocks.open.mockRejectedValue(new NodeUnavailable("no relay answered"));
  render(<App />);
  fireEvent.click((await screen.findByText("Test profile")).closest("button")!);
  fireEvent.click(await screen.findByRole("button", { name: /^Connection status: ?Offline$/ }));

  await screen.findByRole("heading", { name: "Offline" });
  expect(fact("Relay")).toBe(PQ_NETWORK.relay);
  expect(fact("Chain identity")).toBe("Pinned on first connection");
  expect(fact("Block height")).toBe("Not read yet");
  expect(fact("Last error")).toContain("The network is unavailable. Try again in a moment.");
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
  await screen.findByLabelText(/^Recovery phrase/, { selector: "textarea" });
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
  await screen.findByLabelText(/^Recovery phrase/, { selector: "textarea" });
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
    mocks.load.mockResolvedValue({ version: 2, theme: "dark", userProfiles: [{ id: "empty", name: "Empty profile", createdAt: "2026-01-01", network: PQ_NETWORK, currency: "USD", hideBalances: false, selectedWalletId: null, wallets: [], contacts: [] }] });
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
  expect(later).toContainEqual(expect.objectContaining({ network: { ...PQ_NETWORK, nethash: net.chain.nethash } }));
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
  mocks.load.mockResolvedValue({ version: 2, theme: "dark", userProfiles: [{ id: "profile", name: "Test profile", createdAt: "2026-01-01", network: PQ_NETWORK, currency: "USD", hideBalances: false, selectedWalletId: "wallet", wallets: [{ id: "wallet", name: "Main wallet", kind: "phrase", address, publicKey: "02".padEnd(66, "0"), index: 0, createdAt: "2026-01-01" }], contacts: [] }] });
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
  mocks.load.mockResolvedValue({ version: 2, theme: "dark", userProfiles: [{ id: "profile", name: "Test profile", createdAt: "2026-01-01", network: PQ_NETWORK, currency: "USD", hideBalances: false, selectedWalletId: "wallet", wallets: [{ id: "wallet", name: "Main wallet", kind: "phrase", address, publicKey: "02".padEnd(66, "0"), index: 0, createdAt: "2026-01-01" }], contacts: [] }] });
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
const emptyState = () => ({ version: 2, theme: "dark", userProfiles: [{ id: "empty", name: "Empty profile", createdAt: "2026-01-01", network: PQ_NETWORK, currency: "USD", hideBalances: false, selectedWalletId: null, wallets: [], contacts: [] }] });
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
  mocks.load.mockResolvedValue({ version: 2, theme: "dark", userProfiles: [{ id: "profile", name: "Test profile", createdAt: "2026-01-01", network: PQ_NETWORK, currency: "USD", hideBalances: false, selectedWalletId: "main",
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

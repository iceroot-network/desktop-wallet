// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { forgetUnresolved, holdUnresolved, TransferSession, unresolvedSend } from "./shared/wallet-ops/transferSession";
import { StrictMode } from "react";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { Network, WatchEvent } from "./chainTypes";
import { NetworkMismatch } from "./iceRootErrors";
import { NodeUnavailable, WrongPasswordOrCorrupt } from "./test/chainErrors";
import { nextPhrase } from "./test/phrases";
import { addressFor, keyOf } from "./test/addresses";
import { KEYSTORE, KEYSTORE_PHRASE } from "./test/keystore";
import { pin, testOperationScreen, testReminders } from "./test/operationScreen";
import App, { DESCRIPTION_GAP_PX } from "./App";
import { DEVICE_SETTINGS } from "./deviceSettings";
import { WalletErrorBoundary } from "./WalletErrorBoundary";
import upgradeVault from "./test/fixtures/upgrade-0.1.10/vault-payload.json";
import { LOCK_MINUTES, lockMs } from "./autoLock";
import { DESCRIPTION_DELAY_MS } from "./DescribedButton";
import { identityChecked } from "./lifecycle";
import { anyOpen, lockAll, subscribeLocks } from "./keys";
import { useOnLock } from "./onLock";
import { holdKey, isHeld } from "./test/openKey";
import type { NetworkSetting } from "./network";
import { accountDetails } from "./heartwoodNetwork";
import { PqError, toPqError } from "./pqKeys";
import { parseUserProfile, type UserProfile, type WalletReference } from "./storage";
import { formatAmount, loadWalletData } from "./walletData";
import { blockEvent, recordedAddresses, recordedNetwork, switchableNetwork } from "./test/replay";
import { RECORDED } from "./test/heartwoodReplay";
import { loadSheet, reachable, reaches } from "./test/stylesheets";
import { TEST_PASSWORD, testVault, unlockFromChooser } from "./test/vaultHarness";
import { ValidatorSession } from "./validatorSession";
import { pin as validatorPin, validatorPlatform } from "./test/validatorPlatform";

// The profiles of these tests are saved on a network of the current API, where the wallet signs with post-quantum
// keys. The network the app reads is still the recorded devnet.
const PQ_NETWORK: NetworkSetting = { kind: "custom", relay: "http://127.0.0.1:27669/api" };

// The plugin's side of key making, as a recording fake: the screens of these tests ask it for phrases and seal
// by number under the unlocked profile vault. The real commands are tested natively and in the screens' own tests.
const updateWallet = vi.hoisted(() => vi.fn());

const native = vi.hoisted(() => ({ next: 1, held: new Map<number, string>(), sealed: [] as string[], lockFails: false, shows: 0 }));
vi.mock("./pqKeys", async original => {
  const real = await original<typeof import("./pqKeys")>();
  return {
    ...real,
    updateLocalWallet: updateWallet,
    // The plugin's lock: it confirms, unless a test makes it fail, as pqKeys.ts reports a lock it could not confirm.
    lockSettled: async () => { if (native.lockFails) throw new real.PqError("LockFailed", "The wallet could not confirm that its keys were wiped. Close and reopen the app before signing."); },
    newPhrase: async () => { const words = nextPhrase(); const phrase = native.next++; native.held.set(phrase, words); return { phrase, words }; },
    discardPhrase: async (phrase: number) => { native.held.delete(phrase); },
    phraseProblem: async (text: string) => (text.trim().split(/\s+/).length === 24 ? null : "Use your 18, 21 or 24 word recovery phrase. Shorter phrases are not accepted.")
  };
});

// The network step of a new profile reads a node before it confirms; here it confirms the test network at once.
vi.mock("./NetworkPicker", async original => ({
  ...await original<typeof import("./NetworkPicker")>(),
  NetworkPicker: ({ confirmLabel, onConfirm }: { confirmLabel: string; onConfirm: (picked: { kind: "custom"; relay: string }, look: null) => void }) =>
    <button className="button button-primary" type="button" onClick={() => void onConfirm({ kind: "custom", relay: "http://127.0.0.1:27669/api" }, null)}>{confirmLabel}</button>
}));

// The app opens its network with openNetwork and keeps its encrypted vaults in profileVault.ts; both are
// replaced here: the network by the recorded devnet, the vaults by the in-memory harness.
const system = vi.hoisted(() => ({ configure: vi.fn<(_enabled: boolean, _onLock: () => void) => Promise<void>>().mockResolvedValue(undefined) }));
vi.mock("./systemLock", () => ({ configureSystemLock: system.configure }));
const mocks = vi.hoisted(() => ({ open: vi.fn() }));
vi.mock("./network", async original => ({ ...await original<typeof import("./network")>(), openNetwork: mocks.open }));
vi.mock("./profileVault", async original => {
  const { testVault: harness } = await import("./test/vaultHarness");
  return harness.asModule(await original<typeof import("./profileVault")>());
});
// Keystore files are replaced too, so each test can see which were written or removed, and when.
const stores = vi.hoisted(() => ({ save: vi.fn(), load: vi.fn(), remove: vi.fn(), removeProfile: vi.fn(), removeAll: vi.fn() }));
// Whether keystores outlive the page, as in the desktop app (keystores.ts, `keystoresPersist`): off
// unless a test turns it on. Kept apart from `stores`, whose members all resolve to a promise.
const persist = vi.hoisted(() => ({ on: false }));
vi.mock("./keystores", async original => ({ ...await original<typeof import("./keystores")>(), saveKeystore: stores.save, loadKeystore: stores.load, removeKeystore: stores.remove, removeProfileKeystores: stores.removeProfile, removeAllKeystores: stores.removeAll, keystoresPersist: () => persist.on }));

// The wallet's operations (the plugin's side of signing) are the real ones, unless a test hands the app its own:
// the validator registration is driven through the app's real wiring over a recording plugin.
const operationsOf = vi.hoisted(() => ({ fake: null as null | ((late?: (detail: string) => void) => unknown) }));
vi.mock("./walletOperations", async original => {
  const real = await original<typeof import("./walletOperations")>();
  return { ...real, walletOperations: (...args: Parameters<typeof real.walletOperations>) => (operationsOf.fake ? operationsOf.fake(args[5]) : real.walletOperations(...args)) as ReturnType<typeof real.walletOperations> };
});

function wireNativeVaultHelpers() {
  testVault.mocks.sealNew.mockImplementation(async (_profile: string, _walletId: string, phrase: number) => {
    const words = native.held.get(phrase);
    if (words === undefined) throw new Error("the plugin holds no such phrase");
    native.held.delete(phrase);
    native.sealed.push(words);
    return { address: `tice1qnew${native.sealed.length}`, publicKey: "ab".repeat(8) };
  });
  testVault.mocks.sealTyped.mockImplementation(async (_profile: string, _walletId: string, phrase: string) => {
    native.sealed.push(phrase.trim());
    return { address: `tice1qnew${native.sealed.length}`, publicKey: "ab".repeat(8) };
  });
  testVault.mocks.revealPhrase.mockImplementation(async (_profile: string, walletId: string, password: string, place: { index: number; address: string }) => {
    native.shows += 1;
    if (password !== TEST_PASSWORD) throw new PqError("WrongPassword", "That password did not unlock this profile.");
    const stored = await stores.load(_profile, walletId);
    if (!stored) throw toPqError({ code: "KeystoreMissing" });
    if (stored !== KEYSTORE) throw new WrongPasswordOrCorrupt();
    if (keyOf(KEYSTORE_PHRASE, place.index).address !== place.address) throw new Error("This keystore belongs to another wallet.");
    return KEYSTORE_PHRASE.split(" ");
  });
}

let net: Network;
beforeEach(async () => {
  testVault.reset();
  wireNativeVaultHelpers();
  native.next = 1; native.held = new Map(); native.sealed = []; native.shows = 0;
  ({ net } = await recordedNetwork());
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  const [address] = recordedAddresses();
  testVault.seed({ theme: "dark", userProfiles: [{ id: "profile", name: "Test profile", createdAt: "2026-01-01", network: PQ_NETWORK, currency: "USD", hideBalances: false, selectedWalletId: "wallet", wallets: [{ id: "wallet", name: "Watched", kind: "watch", address, createdAt: "2026-01-01" }], contacts: [] }] });
  for (const store of Object.values(stores)) store.mockResolvedValue(undefined);
  stores.load.mockResolvedValue(null);
});
afterEach(() => { operationsOf.fake = null; cleanup(); forgetUnresolved(); testVault.reset(); vi.unstubAllEnvs(); vi.clearAllMocks(); vi.unstubAllGlobals(); persist.on = false; lockAll(); });

test("shows only the load error when the local wallet data is refused", async () => {
  testVault.mocks.loadIndex.mockRejectedValue(new Error("Invalid wallet reference. Existing data was not changed."));
  render(<App />);
  await screen.findByText("Wallet data could not be opened.");
  // The profile chooser, whose controls save and remove, stays closed.
  expect(screen.queryByRole("button", { name: /Create profile/ })).toBeNull();
  expect(screen.getByText(/Invalid wallet reference/)).toBeTruthy();
  expect(screen.getByText(/existing local file has been left untouched/)).toBeTruthy();
  expect(testVault.mocks.save).not.toHaveBeenCalled();
  expect(testVault.mocks.saveTheme).not.toHaveBeenCalled();
});

test("the connection status follows the top bar theme in both directions", async () => {
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  render(<App />);
  await unlockFromChooser("Test profile");
  const theme = async () => (await screen.findByRole("button", { name: /^Connection status: ?Live$/ }))
    .closest("[data-theme]")?.getAttribute("data-theme");
  expect(await theme()).toBe("dark");
  fireEvent.click(screen.getByRole("button", { name: "Use light theme" }));
  expect(await theme()).toBe("light");
  fireEvent.click(screen.getByRole("button", { name: "Use dark theme" }));
  expect(await theme()).toBe("dark");
});

test("a profile save with the same accounts keeps the paced wallet subscription", async () => {
  const watch = vi.spyOn(net, "watch").mockImplementation(() => () => {});
  const save = testVault.mocks.save.getMockImplementation()!;
  // The vault returns a fresh array even if only a contact changed.
  testVault.mocks.save.mockImplementation(profile => save(parseUserProfile(profile)));
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  render(<App />);
  await unlockFromChooser("Test profile");
  await vi.waitFor(() => expect(watch).toHaveBeenCalled());
  const starts = watch.mock.calls.length;
  const nav = within(await screen.findByRole("navigation", { name: "Main navigation" }));
  fireEvent.click(nav.getByRole("button", { name: "Contacts" }));
  fireEvent.click(await screen.findByRole("button", { name: "Add contact" }));
  fireEvent.change(await screen.findByLabelText("Name"), { target: { value: "Sample contact" } });
  fireEvent.change(screen.getByLabelText(/^Address/), { target: { value: recordedAddresses()[1] } });
  const button = screen.getByRole<HTMLButtonElement>("button", { name: "Save contact" });
  await vi.waitFor(() => expect(button.disabled).toBe(false));
  fireEvent.click(button);
  await screen.findByText("Contact saved.");
  expect(watch).toHaveBeenCalledTimes(starts);

  fireEvent.click(screen.getByRole("button", { name: "Settings" }));
  fireEvent.click(await screen.findByRole("button", { name: "Rename, Watched" }));
  await renameTo("Revised");
  await screen.findByRole("button", { name: "Rename, Revised" });
  expect(watch).toHaveBeenCalledTimes(starts);
});

test("opens a profile, pins the devnet identity and shows the balance the node reports", async () => {
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  render(<App />);
  await unlockFromChooser("Test profile");
  await screen.findByRole("button", { name: /^Connection status: ?Live$/ });

  const [address] = recordedAddresses();
  const balance = formatAmount(net, (await net.accounts.get(address)).balances[0]?.amount ?? 0n);
  expect((await screen.findAllByText(balance)).length).toBeGreaterThan(0);
  // First contact: the node's identity is kept with the profile.
  expect(testVault.mocks.save).toHaveBeenCalledWith(expect.objectContaining({ network: { ...PQ_NETWORK, nethash: net.chain.nethash } }));

  const main = within(screen.getByRole("navigation", { name: "Main navigation" }));
  for (const name of ["Send", "Receive", "Vote", "Start voting", "Change Vote", "Activity"]) expect(main.queryByRole("button", { name })).toBeNull();
  expect(main.getByRole("button", { name: "Wallets" })).toBeTruthy();
  expect(main.getByRole("button", { name: "Contacts" })).toBeTruthy();
});

/** The connection banner's text while the wallet waits for the node. */
const NOT_CONNECTED = "The wallet couldn't connect to the IceRoot network. Check that the IceRoot node is running and your network connection is active. The wallet reconnects automatically when it responds.";

/** Loads the test profile with `nethash` pinned, as after its first connection. */
function loadPinnedProfile(nethash: string) {
  const [address] = recordedAddresses();
  testVault.seed({ theme: "dark", userProfiles: [{ id: "profile", name: "Test profile", createdAt: "2026-01-01", network: { ...PQ_NETWORK, nethash }, currency: "USD", hideBalances: false, selectedWalletId: "wallet", wallets: [{ id: "wallet", name: "Watched", kind: "watch", address, createdAt: "2026-01-01" }], contacts: [] }] });
}

/** A node serving another chain than the pinned one, as `connect` refuses it. */
function anotherChain(pinned: string): NetworkMismatch {
  return new NetworkMismatch(`another network: network hash ${net.chain.nethash}, expected ${pinned}`, { reason: "nethash", expected: pinned, actual: net.chain.nethash });
}

/** The danger button of Delete this wallet's confirmation. */
const deleteButton = async () => (await screen.findAllByRole("button", { name: "Delete this wallet" })).find(button => button.classList.contains("button-danger"))!;

/** On a wallet's page: Delete this wallet, Continue past its review, enter password if required, then confirm. */
async function deleteFromPage() {
  fireEvent.click(await screen.findByRole("button", { name: "Delete this wallet" }));
  fireEvent.click(await screen.findByRole("button", { name: /Continue/ }));
  const passwordField = screen.queryByLabelText<HTMLInputElement>(/^Profile password/);
  if (passwordField) fireEvent.change(passwordField, { target: { value: TEST_PASSWORD } });
  fireEvent.click(await deleteButton());
}

test("a node that does not answer shows Not connected without a Retry, never a balance, and the wallet connects by itself once it answers", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    mocks.open.mockRejectedValueOnce(new NodeUnavailable("no relay answered")).mockResolvedValue({ net, nethash: net.chain.nethash });
    render(<App />);
    await unlockFromChooser("Test profile");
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
    await unlockFromChooser("Test profile");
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
    await unlockFromChooser("Test profile");
    fireEvent.click(await screen.findByRole("button", { name: "Review the new identity" }));
    await screen.findByRole("button", { name: "Pin the new identity" });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(mocks.open).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Pin the new identity" })).toBeTruthy();
    expect(screen.getByText(pinned)).toBeTruthy();
    expect(screen.getByText(net.chain.nethash)).toBeTruthy();
  } finally { vi.useRealTimers(); }
});

test("keeping the old pin in the app's own dialog leaves the banner up with a sentence, saves nothing, and a second Pin can succeed", async () => {
  const pinned = "00".repeat(32);
  loadPinnedProfile(pinned);
  mocks.open.mockRejectedValue(anotherChain(pinned));
  render(<App />);
  await unlockFromChooser("Test profile");
  fireEvent.click(await screen.findByRole("button", { name: "Review the new identity" }));
  testVault.mocks.save.mockClear();
  testVault.mocks.save.mockRejectedValueOnce(new PqError("PinNotChanged", "The pinned network was not changed."));
  fireEvent.click(await screen.findByRole("button", { name: "Pin the new identity" }));
  await screen.findByText("The new network identity was not pinned. This wallet stays on the old one.");
  // The banner stays with both buttons, nothing was marked as pinned, and no reconnect started.
  expect(screen.getByText(pinned)).toBeTruthy();
  expect((screen.getByRole("button", { name: "Pin the new identity" }) as HTMLButtonElement).disabled).toBe(false);
  expect(screen.getByRole("button", { name: "Keep the old one" })).toBeTruthy();
  expect(mocks.open).toHaveBeenCalledTimes(1);
  expect(testVault.mocks.save).toHaveBeenCalledTimes(1);
  expect(screen.queryByText(/Could not save local wallet data/)).toBeNull();
  // A second try, accepted this time, saves the new identity and reconnects.
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  fireEvent.click(screen.getByRole("button", { name: "Pin the new identity" }));
  await vi.waitFor(() => expect(mocks.open).toHaveBeenCalledTimes(2));
  expect(testVault.mocks.save).toHaveBeenLastCalledWith(expect.objectContaining({ network: { ...PQ_NETWORK, nethash: net.chain.nethash } }));
});

test("a node that comes back serving another chain asks the holder, and the wallet stops trying", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    const pinned = "00".repeat(32);
    loadPinnedProfile(pinned);
    mocks.open.mockRejectedValueOnce(new NodeUnavailable("no relay answered")).mockRejectedValue(anotherChain(pinned));
    render(<App />);
    await unlockFromChooser("Test profile");
    await screen.findByText(NOT_CONNECTED);
    await vi.advanceTimersByTimeAsync(2_500);
    const banner = (await screen.findByText("The network identity changed: the node now serves another chain.")).closest<HTMLElement>("[role=alert]")!;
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
    await unlockFromChooser("Test profile");
    await screen.findByText(NOT_CONNECTED);
    fireEvent.click(screen.getByRole("button", { name: "Open profile menu" }));
    fireEvent.click(within(document.querySelector(".wallet-popover") as HTMLElement).getByRole("button", { name: /Switch profile/ }));
    await screen.findByText("Test profile");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(mocks.open).toHaveBeenCalledTimes(1);

    await unlockFromChooser("Test profile");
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
    await unlockFromChooser("Test profile");
    const banner = (await screen.findByText(NOT_CONNECTED)).closest<HTMLElement>("[role=alert]")!;
    expect(within(banner).getByText("Not connected")).toBeTruthy();
    expect(within(banner).queryByRole("button")).toBeNull();
    await screen.findByRole("button", { name: /^Connection status: ?Reconnecting$/ });
    expect(mocks.open).toHaveBeenCalledTimes(1);
  } finally { refresh.mockRestore(); }
});

test("a read the only relay fails with a server error on a live connection shows Not connected without a Retry", async () => {
  // The node answers the watched wallet's account with its API's HTTP 500, which the wallet raises as
  // a refusal with that status.
  const [address] = recordedAddresses();
  const { net: failing } = await recordedNetwork({ serverError: address });
  mocks.open.mockResolvedValue({ net: failing, nethash: failing.chain.nethash });
  render(<App />);
  await unlockFromChooser("Test profile");
  const banner = (await screen.findByText(NOT_CONNECTED)).closest<HTMLElement>("[role=alert]")!;
  expect(within(banner).getByText("Not connected")).toBeTruthy();
  expect(within(banner).queryByRole("button")).toBeNull();
  expect(screen.queryByText(/HTTP 500/)).toBeNull();
  await screen.findByRole("button", { name: /^Connection status: ?Reconnecting$/ });
  expect(mocks.open).toHaveBeenCalledTimes(1);
});

test("a failed read on a live connection that is not the node's keeps its own sentence and says the wallet keeps trying, without a Retry", async () => {
  // The node refuses the watched wallet's account as its API refuses an address it cannot read.
  const [address] = recordedAddresses();
  const { net: refusing } = await recordedNetwork({ unprocessable: address });
  mocks.open.mockResolvedValue({ net: refusing, nethash: refusing.chain.nethash });
  render(<App />);
  await unlockFromChooser("Test profile");
  // The failure's sentence ends in a period already, so the banner adds none before its own.
  const banner = (await screen.findByText("Could not read the wallets: the node refused the request. The wallet keeps trying.")).closest<HTMLElement>("[role=alert]")!;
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
    testVault.mocks.save.mockRejectedValueOnce("Wallet metadata is too large.");
    render(<App />);
    await unlockFromChooser("Test profile");
    // The failure's sentence ends with a period already: none is added.
    const banner = (await screen.findByText("Could not connect to the network. The wallet keeps trying.")).closest<HTMLElement>("[role=alert]")!;
    expect(within(banner).queryByRole("button")).toBeNull();
    expect(screen.queryByText("Not connected")).toBeNull();
    await vi.advanceTimersByTimeAsync(2_500);
    await screen.findByRole("button", { name: /^Connection status: ?Live$/ });
    expect(mocks.open).toHaveBeenCalledTimes(2);
    expect(testVault.mocks.save).toHaveBeenCalledWith(expect.objectContaining({ network: { ...PQ_NETWORK, nethash: net.chain.nethash } }));
  } finally { vi.useRealTimers(); }
});

test.each(["Is the disk full?", "The disk is full!"])("a failure's sentence that ends with its own mark gets no period before the wallet keeps trying: %s", async sentence => {
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  // An Error's message is the failure's sentence as it is (network.ts, `errorText`).
  testVault.mocks.save.mockRejectedValueOnce(new Error(sentence));
  render(<App />);
  await unlockFromChooser("Test profile");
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
  await unlockFromChooser("Test profile");
  await screen.findByRole("button", { name: /^Connection status: ?Live$/ });
  await vi.waitFor(() => expect(report).toBeDefined());
  // A key held open, as a signing flow holds one.
  holdKey("held");

  node.state = "down";
  const failure = await live.refresh().catch((error: unknown) => error);
  act(() => report!({ type: "error", error: failure }));
  await screen.findByText(NOT_CONNECTED);
  expect(isHeld("held")).toBe(true);

  node.state = "reset";
  act(() => report!(blockEvent()));
  const banner = (await screen.findByText("The network identity changed: the node now serves another chain.")).closest<HTMLElement>("[role=alert]")!;
  expect(screen.getByRole("button", { name: /^Connection status: ?Untrusted RPC$/ })).toBeTruthy();
  expect(isHeld("held")).toBe(false);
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

test.each([
  [false, "Syncing", "The node is still catching up."],
  [null, "Sync status unavailable", "The node did not report its sync status."],
] as const)("sync feedback on the chip and the connection page follows a newer block (%s)", async (synced, label, meaning) => {
  const live = await net.refresh();
  const height = live.height + 12n;
  const refresh = vi.spyOn(net, "refresh").mockResolvedValue({ ...live, height, synced });
  let report!: (event: WatchEvent) => void;
  vi.spyOn(net, "watch").mockImplementation((_filter, handler) => { report = handler; return () => {}; });
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  render(<App />);
  await unlockFromChooser("Test profile");
  fireEvent.click(await screen.findByRole("button", { name: /^Connection status:/ }));
  await vi.waitFor(() => expect(fact("Block height")).toBe(Number(height).toLocaleString("en")));
  const summary = document.querySelector(".connection-summary")!;
  expect(screen.getByRole("button", { name: new RegExp("^Connection status: ?" + label + "$") })).toBeTruthy();
  expect(summary.querySelector("h2")?.textContent).toBe(label);
  expect(summary.querySelector(".connection-meaning")?.textContent).toBe(meaning);
  expect(summary.querySelector(".connection-action")?.textContent).toBe("Balances and activity may be out of date.");

  const count = refresh.mock.calls.length;
  act(() => report({ type: "sync", height, synced: true }));
  expect(screen.getByRole("button", { name: /^Connection status: ?Live$/ })).toBeTruthy();
  expect(summary.querySelector(".connection-action")?.textContent).toBe("Balances and activity are up to date.");
  expect(refresh).toHaveBeenCalledTimes(count);
});

test.each([true, false])("sync feedback keeps a newer report while accounts are loading (%s)", async initial => {
  let synced = initial;
  const { net: local } = await recordedNetwork({ overrides: {
    "/network/status": () => ({ ...RECORDED.status, sync_status: { synced } }),
  } });
  const [address] = recordedAddresses();
  const balance = formatAmount(local, (await local.accounts.get(address)).balances[0]?.amount ?? 0n);
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const get = local.accounts.get;
  const accounts = vi.spyOn(local.accounts, "get").mockImplementation(async id => { await held; return get(id); });
  let report!: (event: WatchEvent) => void;
  vi.spyOn(local, "watch").mockImplementation((_filter, handler) => { report = handler; return () => {}; });
  mocks.open.mockResolvedValue({ net: local, nethash: local.chain.nethash });
  render(<App />);
  const chip = () => screen.getByRole("button", { name: /^Connection status:/ }).textContent;
  try {
    await unlockFromChooser("Test profile");
    await vi.waitFor(() => expect(accounts).toHaveBeenCalled());
    expect(chip()).toContain(initial ? "Live" : "Syncing");
    synced = !initial;
    const fresh = await local.node.status();
    act(() => report({ type: "sync", height: fresh.height, synced: fresh.synced }));
    expect(chip()).toContain(synced ? "Live" : "Syncing");
    release();
    expect((await screen.findAllByText(balance)).length).toBeGreaterThan(0);
    expect(chip()).toContain(synced ? "Live" : "Syncing");
  } finally { release(); }
});

test("the connection chip opens the relay, the pinned identity, the height and the last error", async () => {
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  render(<App />);
  await unlockFromChooser("Test profile");
  fireEvent.click(await screen.findByRole("button", { name: /^Connection status: ?Live$/ }));

  await screen.findByRole("heading", { name: "Live" });
  expect(fact("Relay")).toBe(PQ_NETWORK.relay);
  expect(fact("Chain identity")).toBe(net.chain.nethash);
  // The height of the last read, which the app made through this same network.
  await vi.waitFor(() => expect(fact("Block height")).toBe(Number(net.height).toLocaleString("en")));
  expect(fact("Last error")).toBe("None");
});

/** Open the chosen wallet through the same entry point available in the main navigation. */
async function chooseFromWallets(name: string) {
  const nav = within(await screen.findByRole("navigation", { name: "Main navigation" }));
  fireEvent.click(nav.getByRole("button", { name: "Wallets" }));
  fireEvent.click((await screen.findByText(name, { selector: ".wallet-card strong" })).closest("button")!);
  const heading = await screen.findByRole("heading", { name, level: 2 });
  return within(heading.closest<HTMLElement>(".wallet-detail-shell")!);
}

test.each(["current", "legacy", "hidden", "missing", "stale", "closed", "wrong"] as const)(
  "wallet details update only a marked local wallet (%s)", async mode => {
    loadHeldProfile();
    if (mode === "hidden") testVault.seed({ userProfiles: [{ ...testVault.currentProfile("profile")!, hideBalances: true }] });
    const original = testVault.mocks.unlock.getMockImplementation()!;
    const save = testVault.mocks.save.getMockImplementation()!;
    const marked = mode === "current" ? [] : ["held", "tracked"];
    testVault.mocks.unlock.mockImplementationOnce(async (...args) => ({ ...await original(...args), legacyPasswordWalletIds: marked }));
    testVault.mocks.save.mockImplementation(async profile => ({ ...await save(profile), legacyPasswordWalletIds: marked }));
    let finish!: () => void;
    const wait = new Promise<void>(resolve => { finish = resolve; });
    updateWallet.mockReset().mockImplementation(async (_profile: string, _wallet: string, _place: unknown, _active: () => boolean, previous?: string) => {
      if (mode === "missing") throw toPqError({ code: "KeystoreMissing" });
      if (mode === "stale") return;
      if (previous === undefined) throw new PqError("LegacyWalletPasswordRequired", "Previous password required.");
      if (mode === "wrong") throw new PqError("WrongPassword", "That password did not open this wallet.");
      if (mode === "closed") await wait;
    });
    mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
    render(<App />);
    await unlockFromChooser();
    const detail = await chooseFromWallets("Main");
    const button = { name: "Update this wallet" };
    const success = "This wallet now uses your profile password.";
    try {
      expect(updateWallet).not.toHaveBeenCalled();
      if (mode === "current") {
        expect(detail.queryByRole("button", button)).toBeNull();
        return;
      }
      fireEvent.click(detail.getByRole("button", button));
      const field = /Previous password of Main/;
      if (mode === "stale" || mode === "missing") {
        await detail.findByText(mode === "stale" ? success : toPqError({ code: "KeystoreMissing" }).message);
        expect(detail.queryByLabelText(field)).toBeNull();
        expect(updateWallet).toHaveBeenCalledTimes(1);
        return;
      }
      const input = await detail.findByLabelText<HTMLInputElement>(field);
      expect(input.type).toBe("password");
      expect(input.autocomplete).toBe("off");
      const [address] = recordedAddresses();
      const prompt = detail.getByRole("form", button);
      if (mode === "hidden") {
        expect(prompt.outerHTML.includes(address)).toBe(false);
        expect(within(prompt).getByText("••••••••••••")).toBeTruthy();
      } else expect(within(prompt).getByText(address)).toBeTruthy();
      const [id, wallet, place] = updateWallet.mock.calls[0]!;
      expect([id, wallet]).toEqual(["profile", "held"]);
      expect(place).toMatchObject({ index: 0, address });
      fireEvent.change(input, { target: { value: TEST_PASSWORD } });
      fireEvent.click(detail.getByRole("button", button));
      expect(input.value).toBe("");
      expect(updateWallet).toHaveBeenCalledTimes(2);
      if (mode === "closed") {
        fireEvent.click(screen.getByRole("button", { name: "Open profile menu" }));
        fireEvent.click(screen.getByRole("button", { name: "Lock profile" }));
        await screen.findByRole("button", { name: "Unlock profile" });
        await act(async () => { finish(); await wait; });
        expect(screen.queryByText(success)).toBeNull();
        expect(screen.queryByLabelText(field)).toBeNull();
      } else if (mode === "wrong") {
        await detail.findByText("That password did not open this wallet.");
        expect(input.value).toBe("");
        fireEvent.click(detail.getByRole("button", { name: "Cancel" }));
        expect(detail.queryByLabelText(field)).toBeNull();
        expect(detail.queryByText(success)).toBeNull();
      } else {
        await detail.findByText(success);
        expect(detail.queryByLabelText(field)).toBeNull();
        expect(detail.queryByRole("button", button)).toBeNull();
        const tracked = await chooseFromWallets("Tracked");
        expect(tracked.queryByRole("button", button)).toBeNull();
      }
    } finally { finish(); }
  },
);

async function openWalletActions(name: string) {
  const detail = await chooseFromWallets(name);
  const more = detail.getByRole("button", { name: "More wallet actions" });
  fireEvent.click(more);
  expect(more.getAttribute("aria-expanded")).toBe("true");
  return detail;
}

test("an asset opened from activity does not reopen when returning to Assets", async () => {
  const pages = await import("./WalletPages");
  const assets = await import("./AssetPage");
  const activity = vi.spyOn(pages, "WalletActivity").mockImplementation(({ onManageAsset }) =>
    <button onClick={() => onManageAsset?.("a".repeat(64))}>Manage asset authority</button>);
  const listing = vi.spyOn(assets, "AssetPage").mockImplementation(({ initialAssetId }) =>
    <p>{initialAssetId ? "Displaying the linked asset" : "Displaying the asset list"}</p>);
  try {
    await heldProfileOnSwitchableNode();
    const detail = await chooseFromWallets("Main");
    fireEvent.click(await detail.findByRole("button", { name: "Manage asset authority" }));
    await screen.findByText("Displaying the linked asset");
    fireEvent.click(screen.getByRole("button", { name: "Back to wallet" }));
    const heading = await screen.findByRole("heading", { name: "Main", level: 2 });
    const wallet = within(heading.closest<HTMLElement>(".wallet-detail-shell")!);
    fireEvent.click(wallet.getByRole("button", { name: "More wallet actions" }));
    fireEvent.click(wallet.getByRole("button", { name: "Assets" }));
    await screen.findByText("Displaying the asset list");
    expect(screen.queryByText("Displaying the linked asset")).toBeNull();
  } finally {
    activity.mockRestore();
    listing.mockRestore();
  }
});

test("the main navigation stays limited to wallet entry points, contacts and the global directory before and after the network read", async () => {
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  render(<App />);
  await unlockFromChooser("Test profile");
  const nav = within(await screen.findByRole("navigation", { name: "Main navigation" }));
  const check = () => {
    expect(nav.getAllByRole("group").map(group => group.getAttribute("aria-label"))).toEqual(["Wallet", "Governance"]);
    expect(nav.getAllByRole("button").map(button => button.getAttribute("aria-label"))).toEqual(["Overview", "Wallets", "Contacts", "Validators"]);
    expect(groupItems("Governance")).toContain("Validators");
  };
  check();
  await screen.findByText(/^Read at block/, { selector: ".connection-note" });
  check();
});

test("the tracked wallet has a read-only validator profile and Back returns to that same wallet", async () => {
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  render(<App />);
  await unlockFromChooser("Test profile");
  await screen.findByText(/^Read at block/, { selector: ".connection-note" });
  const wallet = await openWalletActions("Watched");
  expect(wallet.queryByRole("button", { name: "Proposal" })).toBeNull();
  expect(wallet.queryByRole("button", { name: "Validator dashboard" })).toBeNull();
  fireEvent.click(wallet.getByRole("button", { name: "Validator profile" }));
  await screen.findByRole("heading", { name: "Validator profile", level: 1 });
  expect(screen.getByText("See where this wallet stands and what it takes to sign blocks.")).toBeTruthy();
  expect(screen.getByRole("heading", { name: "This wallet's validator", level: 2 })).toBeTruthy();
  expect(screen.getByText("Not registered")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Register as a validator" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Back to wallet" }));
  expect((await screen.findByRole("heading", { name: "Watched", level: 2 })).closest(".wallet-detail-shell")).toBeTruthy();
});

const PEERS_DESCRIPTION = "Peer management is not available yet.";
/** The engine's own `Element.prototype.matches`, which each Peers test starts from and leaves in place. */
const MATCHES = Element.prototype.matches;

/**
 * Opens the default profile and returns its Peers item, then runs the rest of the test on fake
 * timers, with `:focus-visible` matching as `focus` says: "keyboard" for keyboard focus, "mouse"
 * for the focus a click gives. `end` restores the engine's `matches` and real timers; every test
 * calls it in a `finally`, so no patched prototype outlives the test.
 */
async function peersItem(focus: "keyboard" | "mouse" = "keyboard") {
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  render(<App />);
  await unlockFromChooser("Test profile");
  await screen.findByText(/^Read at block/, { selector: ".connection-note" });
  fireEvent.click(screen.getByRole("switch", { name: "Dev mode" }));
  window.localStorage.removeItem("iceroot.wallet.preview.dev-mode");
  const item = within(screen.getByRole("group", { name: "Network" })).getByRole("button", { name: "Peers" });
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

test("the disabled Peers item is described in a box below it, 500 ms after a resting mouse pointer, without changing anything", async () => {
  const peers = await peersItem();
  try {
    const { item, advance, shown } = peers;
    // The description is the item's accessible description at all times, and hidden until it shows.
    const tooltip = document.getElementById(item.getAttribute("aria-describedby") ?? "");
    expect([tooltip?.getAttribute("role"), tooltip?.textContent, tooltip?.hidden]).toEqual(["tooltip", PEERS_DESCRIPTION, true]);
    expect(DESCRIPTION_DELAY_MS).toBe(500);

    // A mouse fires both kinds of events: the hint follows the mouse events, the description the pointer events.
    fireEvent.mouseEnter(item);
    fireEvent.pointerEnter(item, { pointerType: "mouse" });
    expect(document.querySelector(".nav-hint")?.textContent).toBe("Peers");
    advance(DESCRIPTION_DELAY_MS - 1);
    expect(shown()).toBeNull();
    advance(1);
    expect(shown()?.textContent).toBe(PEERS_DESCRIPTION);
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
    expect(described).toEqual(["Peers"]);
  } finally { peers.end(); }
});

test("keyboard focus on Peers shows its description after 500 ms, the focus of a click does not", async () => {
  const keyboard = await peersItem("keyboard");
  try {
    const { item, advance, shown } = keyboard;
    fireEvent.focus(item);
    advance(DESCRIPTION_DELAY_MS - 1);
    expect(shown()).toBeNull();
    advance(1);
    expect(shown()?.textContent).toBe(PEERS_DESCRIPTION);
    fireEvent.blur(item);
    expect(shown()).toBeNull();
  } finally { keyboard.end(); }
  cleanup();
  const mouse = await peersItem("mouse");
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

test("Peers’ description sits 8 px below the item, never shows once the pointer left early, stays on a blur while the pointer rests, and hides on a press outside", async () => {
  const peers = await peersItem("keyboard");
  const { item, advance, shown } = peers;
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
  } finally { placed.mockRestore(); peers.end(); }
});

test("Peers’ description follows the focused item as the nav scrolls, and hides once the item leaves the nav, when no focus holds it, or on a resize", async () => {
  const peers = await peersItem("keyboard");
  const { item, advance, shown } = peers;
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
  } finally { placed.mockRestore(); visible.mockRestore(); peers.end(); }
});

test("Peers’ description can be hovered: it stays while the pointer moves between the item and the box, and hides once the pointer has left both, or on Escape", async () => {
  const peers = await peersItem("keyboard");
  try {
    const { item, advance, shown } = peers;
    const box = document.getElementById(item.getAttribute("aria-describedby") ?? "")!;
    /** The pointer moves from `from` onto `to`. */
    const move = (from: Element, to: Element) => {
      fireEvent.pointerOut(from, { pointerType: "mouse", relatedTarget: to });
      fireEvent.pointerOver(to, { pointerType: "mouse", relatedTarget: from });
    };
    fireEvent.pointerEnter(item, { pointerType: "mouse" });
    advance(DESCRIPTION_DELAY_MS);
    move(item, box);
    expect(shown()?.textContent).toBe(PEERS_DESCRIPTION);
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
  } finally { peers.end(); }
});

test("a press inside Peers’ description keeps it shown, while a press elsewhere and Escape hide it", async () => {
  const peers = await peersItem("keyboard");
  try {
    const { item, advance, shown } = peers;
    const box = document.getElementById(item.getAttribute("aria-describedby") ?? "")!;
    fireEvent.pointerEnter(item, { pointerType: "mouse" });
    advance(DESCRIPTION_DELAY_MS);
    fireEvent.pointerOut(item, { pointerType: "mouse", relatedTarget: box });
    fireEvent.pointerOver(box, { pointerType: "mouse", relatedTarget: item });
    fireEvent.pointerDown(box);
    expect(shown()?.textContent).toBe(PEERS_DESCRIPTION);
    fireEvent.pointerDown(document.body);
    expect(shown()).toBeNull();

    // Shown again by keyboard focus: a press inside keeps it, Escape hides it.
    fireEvent.focus(item);
    advance(DESCRIPTION_DELAY_MS);
    fireEvent.pointerDown(box);
    expect(shown()).not.toBeNull();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(shown()).toBeNull();
  } finally { peers.end(); }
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

test("Peers’ description takes the pointer, and a strip above it covers the gap from the item", () => {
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

test("the dashboard section survives a disconnect only within the same visit", async () => {
  const { net: live, node, report, fail } = await heldProfileOnSwitchableNode();
  const [validator] = (await loadWalletData(live, [])).validators;
  heldIsValidator(live, validator.name);
  report(blockEvent());
  const enter = async () => {
    const detail = await openWalletActions("Main");
    fireEvent.click(await detail.findByRole("button", { name: "Validator dashboard" }));
  };
  const sections = () => screen.findByRole("navigation", { name: "Validator sections" });
  const selected = (el: HTMLElement) => el.querySelector('button[aria-pressed="true"]')?.textContent;
  await enter();
  const before = await sections();
  fireEvent.click(within(before).getByRole("button", { name: "Rewards" }));
  expect(selected(before)).toBe("Rewards");
  await fail();
  expect(before.isConnected).toBe(false);
  expect(screen.queryByRole("navigation", { name: "Validator sections" })).toBeNull();
  node.state = "up";
  report(blockEvent());
  expect(selected(await sections())).toBe("Rewards");
  await enter();
  expect(selected(await sections())).toBe("Overview");
});

test("Profile shows the selected wallet's validator, and nothing while a failed read waits for its check", async () => {
  const { net: live, node, report, fail } = await heldProfileOnSwitchableNode();
  const [validator] = (await loadWalletData(live, [])).validators;
  heldIsValidator(live, validator.name);
  report(blockEvent());
  const detail = await openWalletActions("Main");
  expect(await detail.findByText("Validators vote from a separate wallet.")).toBeTruthy();
  expect(detail.queryByRole("button", { name: "Start voting" })).toBeNull();
  expect(await detail.findByRole("button", { name: "Validator dashboard" })).toBeTruthy();
  fireEvent.click(detail.getByRole("button", { name: "Validator profile" }));
  await screen.findByRole("heading", { name: "Validator profile", level: 1 });
  const [held] = recordedAddresses();
  expect(await screen.findByText(held, { selector: "dl.flow-facts code" })).toBeTruthy();
  expect(screen.queryByRole("combobox", { name: "Wallet" })).toBeNull();

  await fail();
  expect(document.querySelector("dl.flow-facts")).toBeNull();
  expect(screen.queryByRole("combobox")).toBeNull();
  expect(screen.queryByText("Not registered")).toBeNull();
  expect(screen.queryByRole("heading", { name: "This wallet's validator", level: 2 })).toBeNull();
  node.state = "up";
  report(blockEvent());
  expect(await screen.findByText(held, { selector: "dl.flow-facts code" })).toBeTruthy();
});

/** Loads one profile holding a recovery-phrase wallet and a tracked address. */
function loadHeldProfile(selectedWalletId = "held") {
  const [held, tracked] = recordedAddresses();
  testVault.seed({ theme: "dark", userProfiles: [{ id: "profile", name: "Test profile", createdAt: "2026-01-01", network: PQ_NETWORK, currency: "USD", hideBalances: false, selectedWalletId, wallets: [{ id: "held", name: "Main", kind: "phrase", address: held, index: 0, createdAt: "2026-01-01" }, { id: "tracked", name: "Tracked", kind: "watch", address: tracked, createdAt: "2026-01-01" }], contacts: [] }] });
}

test("a late submission notice stays private in the session that opened the wallet", async () => {
  let notify: ((detail: string) => void) | undefined;
  const { props } = testOperationScreen({});
  operationsOf.fake = late => { notify = late; return props.operations; };
  await heldProfileOnSwitchableNode();
  await openWalletActions("Main");
  const publish = notify;
  expect(publish).toBeTypeOf("function");
  const heading = "The network rejected your transaction.";
  const detail = "This hash lock has expired, so it can no longer be claimed.";
  fireEvent.click(screen.getByRole("button", { name: "Wallets" }));
  act(() => publish!(detail));
  const alert = (await screen.findByText(heading)).closest('[role="alert"]')!;
  expect(alert.textContent).toContain(detail);
  fireEvent.click(screen.getByRole("button", { name: "Open profile menu" }));
  fireEvent.click(within(document.querySelector<HTMLElement>(".wallet-popover")!).getByRole("switch", { name: "Hide balances" }));
  expect(screen.getByText(heading)).toBeTruthy();
  expect(alert.textContent).not.toContain(detail);
  fireEvent.click(within(alert as HTMLElement).getByRole("button", { name: "Dismiss" }));
  expect(screen.queryByText(heading)).toBeNull();
  act(() => publish!(detail));
  expect(screen.getByText(heading)).toBeTruthy();
  expect(screen.queryByText(detail)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Lock now" }));
  await screen.findByRole("button", { name: "Unlock profile" });
  act(() => publish!(detail));
  expect(screen.queryByText(heading)).toBeNull();
});

test("a late submission notice cannot cross a network identity change", async () => {
  let notify: ((detail: string) => void) | undefined;
  const { props } = testOperationScreen({});
  operationsOf.fake = late => { notify = late; return props.operations; };
  const { fail, node, report } = await heldProfileOnSwitchableNode();
  const publish = notify!;
  const heading = "The network rejected your transaction.";
  act(() => publish(""));
  expect(screen.getByText(heading)).toBeTruthy();
  await fail();
  node.state = "reset";
  report(blockEvent());
  await screen.findByText("The network identity changed: the node now serves another chain.");
  act(() => publish(""));
  expect(screen.queryByText(heading)).toBeNull();
});

test.each(["receipt", "retry", "submitting", "unsigned", "another chain"] as const)(
  "an asset payment keeps only the submitted result through a failed read (%s)", async mode => {
    const [recipient] = recordedAddresses();
    const asset = { id: "a".repeat(64), symbol: "GOLD", decimals: 2, balance: 1205n };
    const { props, command } = testOperationScreen({
      kind: "transfer", operation: { asset: asset.id, outputs: [{ address: recipient, amount: "1205" }] },
    });
    props.operations.assetBalances.mockResolvedValue([asset]);
    const recorded = command.getMockImplementation()!;
    let release!: () => void;
    const wait = new Promise<void>(resolve => { release = resolve; });
    command.mockImplementation(async (name, args) => {
      if (name === "id_signed_submit") {
        if (mode === "retry") throw new PqError("Timeout", "No answer");
        if (mode === "submitting") await wait;
      }
      return recorded(name, args);
    });
    operationsOf.fake = () => props.operations;
    const { node, report, fail } = await heldProfileOnSwitchableNode();
    const detail = await openWalletActions("Main");
    fireEvent.click(detail.getByRole("button", { name: "Assets" }));
    fireEvent.click(await screen.findByRole("button", { name: "Send GOLD", description: asset.id }));
    fireEvent.change(screen.getByLabelText("Recipient address"), { target: { value: recipient } });
    fireEvent.change(screen.getByLabelText("Amount in GOLD"), { target: { value: "12.05" } });
    fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
    const confirm = await screen.findByRole("button", { name: "Sign and send" });
    const receipt = /If included, 12\.05 GOLD will be sent/;
    const retry = () => screen.queryByRole<HTMLButtonElement>("button", { name: "Send again" });
    try {
      if (mode !== "unsigned") {
        fireEvent.click(confirm);
        await vi.waitFor(() => expect(command.mock.calls.some(([name]) => name === "id_signed_submit")).toBe(true));
        if (mode === "retry") await screen.findByRole("button", { name: "Send again" });
        else if (mode !== "submitting") await screen.findByText(receipt);
      }
      await fail();
      if (mode === "submitting") await act(async () => { release(); await wait; });
      expect(screen.queryByRole("button", { name: "Sign and send" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Send GOLD" })).toBeNull();
      if (mode === "retry") expect(retry()?.disabled).toBe(true);
      else if (mode !== "unsigned") expect(await screen.findByText(receipt)).toBeTruthy();
      else expect(screen.queryByText(receipt)).toBeNull();

      node.state = mode === "another chain" ? "reset" : "up";
      report(blockEvent());
      if (mode === "another chain") {
        await screen.findByText("The network identity changed: the node now serves another chain.");
        expect(screen.queryByText(receipt)).toBeNull();
      } else {
        await screen.findByRole("button", { name: /^Connection status: ?Live$/ });
        if (mode === "retry") expect(retry()?.disabled).toBe(false);
        else if (mode !== "unsigned") expect(screen.getByText(receipt)).toBeTruthy();
        else expect(screen.queryByRole("button", { name: "Sign and send" })).toBeNull();
      }
      for (const action of ["id_draft_sign", "id_signed_submit"]) {
        expect(command.mock.calls.filter(([name]) => name === action)).toHaveLength(mode === "unsigned" ? 0 : 1);
      }
    } finally { release(); }
  },
);

test("a burn without an answer survives Send again while offline and is repeated after reconnecting", async () => {
  const [held] = recordedAddresses();
  const { props, command } = testOperationScreen({ kind: "burn", operation: { amount: "1000000000000000000" } });
  const recorded = command.getMockImplementation()!;
  let requests = 0;
  command.mockImplementation(async (name, args) => {
    if (name === "id_signed_submit" && ++requests === 1) throw new PqError("Timeout", "No answer");
    return recorded(name, args);
  });
  let live!: Network;
  const profile = testReminders([], held);
  Object.assign(profile.store, { open: () => true, current: () => identityChecked(live) });
  operationsOf.fake = () => ({
    ...props.operations,
    requireIdentity: () => { if (!identityChecked(live)) throw new Error("Confirm the network before using wallet operations."); },
    session: (onSent: () => void) => new TransferSession({
      platform: { command: async <T,>(name: string, args: Record<string, unknown>) => await command(name, args) as T, lockSettled: vi.fn() },
      reminders: profile.open(), pin, profileId: "profile", wallet: { address: held }, keyHandle: () => 2, addressCheck: () => null, reader: null, onSent,
    }),
  });
  const { net: opened, node, report, fail } = await heldProfileOnSwitchableNode();
  live = opened;
  const detail = await openWalletActions("Main");
  fireEvent.click(detail.getByRole("button", { name: "Burn" }));
  fireEvent.change(await screen.findByLabelText(/^Amount in/), { target: { value: "1" } });
  await vi.waitFor(() => expect(screen.getByRole<HTMLButtonElement>("button", { name: "Review transaction" }).disabled).toBe(false));
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  fireEvent.click(await screen.findByRole("button", { name: "Sign and send" }));
  await screen.findByRole("button", { name: "Send again" });

  await fail();
  fireEvent.click(screen.getByRole("button", { name: "Send again" }));
  await screen.findByText(/Confirm the network before using wallet operations/);
  expect(requests).toBe(1);

  node.state = "up";
  report(blockEvent());
  await screen.findByRole("button", { name: /^Connection status: ?Live$/ });
  fireEvent.click(screen.getByRole("button", { name: "Send again" }));
  await vi.waitFor(() => expect(requests).toBe(2));
  expect(command.mock.calls.filter(([name]) => name === "id_draft_sign")).toHaveLength(1);
});

test("registering a validator from the app shows the node's commands with the chain's lowercase network id, never the display label", async () => {
  const [held] = recordedAddresses();
  const platform = validatorPlatform({ network: "testnet" });
  const session = (onSent: () => void) => new ValidatorSession({
    platform: platform.platform, profileId: "profile", wallet: { address: held }, keyHandle: async () => 2, pin: validatorPin,
    balance: async () => 1_000n * 10n ** 18n, reader: null, onSent,
  });
  const operations = {
    ticker: "ROOT", isUnlocked: () => true, unlock: vi.fn(), requireIdentity: vi.fn(), burnMinimum: () => null, assetBalances: vi.fn(), votingOptions: vi.fn(), session: vi.fn(),
    identity: async () => ({ name: null, vote: [], validator: false, nonce: 0n }), balance: async () => 1_000n * 10n ** 18n, validatorSession: session, pin: () => validatorPin,
  };
  operationsOf.fake = () => operations;
  const { node, fail, report } = await heldProfileOnSwitchableNode();
  // The app's own label for this network is a capitalised display word: that is what used to reach the commands.
  expect(screen.getAllByRole("button", { name: /^(Devnet|Testnet|Custom network), choose network$/ }).length).toBeGreaterThan(0);
  const detail = await openWalletActions("Main");
  fireEvent.click(detail.getByRole("button", { name: "Validator profile" }));
  const register = await screen.findByRole<HTMLButtonElement>("button", { name: "Register as a validator" });
  expect(register.disabled).toBe(true);
  fireEvent.change(screen.getByRole("combobox", { name: /Which network/ }), { target: { value: "Devnet" } });
  fireEvent.click(screen.getByRole("checkbox", { name: /set up my relay/ }));
  fireEvent.click(register);
  fireEvent.change(screen.getByLabelText(/^Validator name/), { target: { value: "alder" } });
  fireEvent.change(screen.getByLabelText(/^Key file passphrase/), { target: { value: "correct horse battery" } });
  fireEvent.change(screen.getByLabelText(/^Repeat the passphrase/), { target: { value: "correct horse battery" } });
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  fireEvent.click(await screen.findByRole("button", { name: "Save the key files, sign and send" }));
  await screen.findByText("Your key files");
  const steps = document.querySelector(".validator-next-steps")?.textContent ?? "";
  expect(steps).toContain("heartwood config forger --network testnet --address");
  expect(steps).toContain("heartwood config node-key --network testnet --keystore alder-node.key");
  expect(steps).toContain("mkdir -p -m 700 ~/.config/heartwood/testnet");
  expect(steps).not.toContain("<network>");
  expect(steps).not.toMatch(/Testnet|Devnet|Custom/);

  await fail();
  expect(screen.getByText("Your key files")).toBeTruthy();
  expect(document.querySelector(".validator-profile-summary")).toBeNull();
  expect(document.querySelector(".validator-next-steps")?.textContent).toBe(steps);
  node.state = "up";
  report(blockEvent());
  await screen.findByRole("button", { name: /^Connection status: ?Live$/ });
  expect(document.querySelector(".validator-next-steps")?.textContent).toBe(steps);

  fireEvent.click(screen.getByRole("button", { name: "Open profile menu" }));
  fireEvent.click(screen.getByRole("button", { name: "Lock profile" }));
  await screen.findByRole("button", { name: "Unlock profile" });
  expect(screen.queryByText("Your key files")).toBeNull();
  expect(document.querySelector(".validator-next-steps")).toBeNull();
});

test("Receive shows a view-only note from a tracked wallet, which exposes no signing actions", async () => {
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  render(<App />);
  await unlockFromChooser("Test profile");
  await screen.findByText(/^Read at block/, { selector: ".connection-note" });

  const detail = await openWalletActions("Watched");
  for (const name of ["Send", "Burn", "Account keys", "Swap", "Vote", "Start voting", "Change Vote", "Locks"]) {
    expect(detail.queryByRole("button", { name })).toBeNull();
  }
  expect(detail.getByRole("button", { name: "Names" })).toBeTruthy();
  fireEvent.click(detail.getByRole("button", { name: "Receive" }));
  await screen.findByRole("img", { name: "QR code of the address of Watched" });
  expect(screen.getByRole("note").textContent).toMatch(/View-only tracked address/);
  expect(screen.queryByRole("button", { name: "Review transaction" })).toBeNull();
});

test("offline, Overview and Activity make no claim about the wallet's history", async () => {
  mocks.open.mockRejectedValue(new NodeUnavailable("no relay answered"));
  render(<App />);
  await unlockFromChooser("Test profile");
  await screen.findByRole("button", { name: /^Connection status: ?Offline$/ });
  await screen.findByText("TOTAL PORTFOLIO");
  // A section without data is not shown.
  expect(screen.queryByText("Recent activity")).toBeNull();
  expect(screen.queryByText("A fresh start")).toBeNull();
  const detail = await chooseFromWallets("Watched");
  expect(detail.getByRole("button", { name: "Activity" }).getAttribute("aria-pressed")).toBe("true");
  await detail.findByText("Connect to read history.");
  for (const claim of ["Your story starts here.", "No activity yet", "No transactions yet"]) expect(detail.queryByText(claim)).toBeNull();
  expect(detail.queryByRole("img", { name: "An empty transaction timeline" })).toBeNull();
  expect(detail.queryByRole("table")).toBeNull();
});

test("dev mode does not expose a signing action from the tracked wallet's validator tab", async () => {
  window.localStorage.setItem("iceroot.wallet.preview.dev-mode", "1");
  try {
    mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
    render(<App />);
    await unlockFromChooser("Test profile");
    await screen.findByText(/^Read at block/, { selector: ".connection-note" });
    const detail = await chooseFromWallets("Watched");
    fireEvent.click(detail.getByRole("button", { name: "Validators" }));
    expect(detail.getByRole("heading", { name: "This wallet's vote" })).toBeTruthy();
    expect(detail.getByText("A tracked wallet cannot vote.")).toBeTruthy();
    for (const name of ["Account keys", "Multisig", "Voting", "Vote", "Start voting", "Change Vote", "Register as a validator"]) {
      expect(detail.queryByRole("button", { name })).toBeNull();
    }
  } finally { window.localStorage.clear(); }
});

test.each([
  { label: "Start voting", voted: false },
  { label: "Change Vote", voted: true },
])("a signer sees $label according to the chosen wallet's vote and can open the voting screen", async ({ label, voted }) => {
  loadHeldProfile("tracked");
  const [held] = recordedAddresses();
  const entries = [{ validator: "alder", basisPoints: 5000 }, { validator: "balsam", basisPoints: 5000 }];
  const get = net.accounts.get.bind(net.accounts);
  // The initially selected tracked wallet has the opposite state.
  vi.spyOn(net.accounts, "get").mockImplementation(async address => {
    const info = await get(address);
    return { ...info, vote: (address === held) === voted ? entries : [], heartwood: { ...accountDetails(info), voteUnavailable: false } };
  });
  const { props, command } = testOperationScreen({});
  props.operations.votingOptions.mockResolvedValue({
    rules: { minEntries: 2, maxEntries: 3, maxBasisPointsPerValidator: 5000 },
    validators: entries.map(({ validator }) => ({ name: validator, address: `address of ${validator}` })),
    identity: { vote: voted ? entries : [], canVote: true },
  });
  operationsOf.fake = () => props.operations;
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  render(<App />);
  await unlockFromChooser("Test profile");
  await screen.findByText(/^Read at block/, { selector: ".connection-note" });
  const detail = await chooseFromWallets("Main");
  expect(detail.queryByRole("button", { name: voted ? "Start voting" : "Change Vote" })).toBeNull();
  fireEvent.click(detail.getByRole("button", { name: "Voting" }));
  if (voted) {
    const allocation = within(detail.getByRole("list", { name: "Vote allocation" }));
    for (const entry of entries) expect(allocation.getByText(entry.validator)).toBeTruthy();
  } else {
    expect(detail.getByText("This wallet does not vote.")).toBeTruthy();
  }
  fireEvent.click(detail.getByRole("button", { name: label }));
  await screen.findByRole("heading", { name: "Vote", level: 1 });
  expect(await screen.findByRole("checkbox", { name: /^alder/ })).toHaveProperty("checked", voted);
  expect(testVault.lastSavedProfile()?.selectedWalletId).toBe("held");
  expect(command.mock.calls.map(([name]) => name)).not.toContain("id_draft_sign");
});

/** Stay offline so only the holder's choices can write to the test vault. */
async function openIconProfile(appearance: Pick<UserProfile, "avatarId" | "badge"> = { avatarId: "avatar-03" }) {
  loadHeldProfile("tracked");
  const profile = { ...testVault.currentProfile("profile")!, ...appearance, backgroundId: "alpine" };
  testVault.seed({ userProfiles: [profile] });
  mocks.open.mockReturnValue(new Promise(() => {}));
  render(<App />);
  await unlockFromChooser("Test profile");
  fireEvent.click(await screen.findByRole("button", { name: "Wallets" }));
  return profile;
}

const walletGreeting = () => document.querySelector<HTMLElement>(".wallet-greeting")!;

function expectGreetingPortrait(name: string) {
  const greeting = within(walletGreeting());
  const menu = within(screen.getByRole("button", { name: "Open profile menu" }));
  const alt = `${name} profile avatar`;
  expect(greeting.getByAltText(alt).getAttribute("src")).toBe(menu.getByAltText(alt).getAttribute("src"));
  expect(greeting.queryByRole("button", { name: "Edit profile badge" })).toBeNull();
}

async function walletIconEditor(wallet: string) {
  fireEvent.click(await screen.findByRole("button", { name: `Edit wallet icon, ${wallet}` }));
  const editor = within(await screen.findByRole("dialog", { name: "Wallet icon" }));
  const button = (name: string) => editor.getByRole("button", { name });
  const label = editor.getByRole<HTMLInputElement>("textbox", { name: "Custom label" });
  async function finish(action: "Save" | "Cancel") {
    fireEvent.click(button(action));
    await vi.waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  }
  return { editor, button, label, finish };
}

test("the Wallets greeting uses the profile portrait even when an older badge was saved", async () => {
  const original = await openIconProfile({ avatarId: "avatar-03", badge: "A7" });
  expectGreetingPortrait("Flint");
  expect(walletGreeting().textContent).not.toContain("A7");

  // Edit a different wallet from the card without selecting it.
  const wallet = await walletIconEditor("Main");
  const initials = wallet.button("Use initials");
  const presets = wallet.editor.getAllByRole("button").filter(item => item.hasAttribute("aria-pressed") && item !== initials);
  expect(presets).toHaveLength(24);
  fireEvent.click(wallet.button("Gem"));
  expect(wallet.button("Gem").getAttribute("aria-pressed")).toBe("true");
  await wallet.finish("Save");
  expect(testVault.currentProfile("profile")).toEqual({
    ...original, wallets: [{ ...original.wallets[0], icon: "gem" }, original.wallets[1]],
  });

  // Remount and unlock so the view must read both independent choices back from storage.
  cleanup();
  render(<App />);
  await unlockFromChooser("Test profile");
  fireEvent.click(await screen.findByRole("button", { name: "Wallets" }));
  expectGreetingPortrait("Flint");
  expect(walletGreeting().textContent).not.toContain("A7");
  const restored = await walletIconEditor("Main");
  expect(restored.button("Gem").getAttribute("aria-pressed")).toBe("true");
  await restored.finish("Cancel");
});

test("the Wallets greeting falls back to initials only when the profile has no portrait and its name is visible", async () => {
  await openIconProfile({ avatarId: null, badge: "tree-pine" });
  expect(within(walletGreeting()).getByRole("img", { name: "Test profile initials" }).textContent).toBe("TP");
  fireEvent.click(screen.getByRole("button", { name: "Open profile menu" }));
  fireEvent.click(screen.getByRole("switch", { name: "Hide name" }));
  expect(walletGreeting().textContent).toContain("Welcome back");
  expect(walletGreeting().textContent).not.toContain("TP");
  expect(within(walletGreeting()).queryByRole("img", { name: /initials/ })).toBeNull();
  expect(walletGreeting().innerHTML).not.toContain("Test profile");
});

test("a wallet's detail editor saves its own label, cancels a preset and restores initials without changing the profile portrait", async () => {
  const original = await openIconProfile();
  fireEvent.click((await screen.findByText("Tracked", { selector: ".wallet-card strong" })).closest("button")!);
  await screen.findByRole("heading", { name: "Tracked", level: 2 });
  const wallet = await walletIconEditor("Tracked");
  fireEvent.change(wallet.label, { target: { value: "w" } });
  expect(wallet.button("Save")).toHaveProperty("disabled", true);
  fireEvent.change(wallet.label, { target: { value: "w2" } });
  expect(wallet.label.value).toBe("W2");
  await wallet.finish("Save");
  expect(testVault.currentProfile("profile")).toEqual({
    ...original, wallets: [original.wallets[0], { ...original.wallets[1], icon: "W2" }],
  });

  const saves = testVault.mocks.save.mock.calls.length;
  const draft = await walletIconEditor("Tracked");
  fireEvent.click(draft.button("Snowflake"));
  await draft.finish("Cancel");
  expect(testVault.mocks.save).toHaveBeenCalledTimes(saves);
  const reset = await walletIconEditor("Tracked");
  expect(reset.label.value).toBe("W2");
  fireEvent.click(reset.button("Use initials"));
  await reset.finish("Save");
  expect(testVault.currentProfile("profile")!.wallets[1]).not.toHaveProperty("icon");
  expect(testVault.currentProfile("profile")).toEqual(original);
  fireEvent.click(screen.getByRole("button", { name: "My wallets" }));
  expectGreetingPortrait("Flint");
});

test("the wallet band shows the full address, never a shortened one", async () => {
  // A saved reference may hold an address longer than this network's, kept from another network.
  const [recorded] = recordedAddresses();
  const address = recorded + recorded.slice(0, 12);
  testVault.seed({ theme: "dark", userProfiles: [{ id: "profile", name: "Test profile", createdAt: "2026-01-01", network: PQ_NETWORK, currency: "USD", hideBalances: false, selectedWalletId: "wallet", wallets: [{ id: "wallet", name: "Watched", kind: "watch", address, createdAt: "2026-01-01" }], contacts: [] }] });
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  render(<App />);
  await unlockFromChooser("Test profile");
  fireEvent.click(within(await screen.findByRole("navigation", { name: "Main navigation" })).getByRole("button", { name: "Wallets" }));
  fireEvent.click((await screen.findByText("Watched", { selector: ".wallet-card strong" })).closest("button")!);
  await screen.findByRole("button", { name: "Copy address reference" });
  expect(document.querySelector(".wallet-band-address code")?.textContent).toBe(address);
});

test.each([999, 1000])("the address book permits the last addition and existing edits at %i contacts", async count => {
  const contacts = Array.from({ length: count }, (_, index) => ({
    id: `entry${index}`, name: `Entry ${index}`, address: addressFor(`Contact ${index}`), note: "",
  }));
  testVault.seed({ userProfiles: [parseUserProfile({ ...testVault.currentProfile("profile")!, contacts })] });
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  render(<App />);
  await unlockFromChooser("Test profile");
  fireEvent.click(within(await screen.findByRole("navigation", { name: "Main navigation" })).getByRole("button", { name: "Contacts" }));
  const full = count === 1000;
  const heading = within(document.querySelector<HTMLElement>(".page-heading")!);
  const notice = "This profile already has 1,000 contacts. Remove a contact before adding another.";
  expect(document.body.textContent?.includes(notice)).toBe(full);
  if (full) {
    expect(heading.queryByRole("button", { name: "Add contact" })).toBeNull();
    fireEvent.click(document.querySelector('button[aria-label="Edit Entry 0"]')!);
  } else {
    fireEvent.click(heading.getByRole("button", { name: "Add contact" }));
  }
  fireEvent.change(await screen.findByLabelText("Name"), { target: { value: "Updated" } });
  const address = full ? contacts[0]!.address : recordedAddresses()[0];
  if (!full) fireEvent.change(screen.getByLabelText(/^Address/), { target: { value: address } });
  const save = screen.getByRole<HTMLButtonElement>("button", { name: "Save contact" });
  await vi.waitFor(() => expect(save.disabled).toBe(false));
  fireEvent.click(save);
  await screen.findByText("Contact saved.");
  const saved = parseUserProfile(testVault.currentProfile("profile")).contacts;
  expect(saved).toHaveLength(1000);
  expect(saved[full ? 0 : 999]).toMatchObject({ name: "Updated", address });
});

test.each(["add", "edit", "registered", "unique", "existing duplicate", "wallet also saved"] as const)(
  "a contact save checks the latest destinations in this profile (%s)", async mode => {
    const [first, second, third] = recordedAddresses();
    const existing = mode === "existing duplicate" ? first : second;
    const contacts = [{ id: "friend", name: "Friend", address: first, note: "" }, { id: "desk", name: "Desk", address: existing, note: "" }];
    const { net: local } = await recordedNetwork({ overrides: { "/name": { name: { name: "orchard", holder: first } } } });
    testVault.seed({ theme: "dark", userProfiles: [{
      id: "profile", name: "Test profile", createdAt: "2026-01-01", network: PQ_NETWORK, currency: "USD", hideBalances: false,
      selectedWalletId: "tracked", wallets: [{ id: "tracked", name: "Library", kind: "watch", address: third, createdAt: "2026-01-01" }],
      contacts: mode === "wallet also saved" ? [contacts[0]!] : contacts,
    }] });
    mocks.open.mockResolvedValue({ net: local, nethash: local.chain.nethash });
    render(<App />);
    await unlockFromChooser("Test profile");
    fireEvent.click(within(await screen.findByRole("navigation", { name: "Main navigation" })).getByRole("button", { name: "Contacts" }));
    const edit = mode === "edit" || mode === "existing duplicate" || mode === "unique";
    fireEvent.click(await screen.findByRole("button", { name: edit ? "Edit Desk" : "Add contact" }));
    const name = await screen.findByLabelText("Name");
    fireEvent.change(name, { target: { value: "Updated" } });
    const address = screen.getByLabelText(/^Address/);
    if (mode !== "existing duplicate") fireEvent.change(address, { target: {
      value: mode === "registered" ? "orchard" : mode === "unique" || mode === "wallet also saved" ? third : " " + first + " ",
    } });
    const save = screen.getByRole<HTMLButtonElement>("button", { name: "Save contact" });
    await vi.waitFor(() => expect(save.disabled).toBe(false));
    fireEvent.click(save);
    if (mode === "unique" || mode === "wallet also saved" || mode === "existing duplicate") {
      await screen.findByText("Contact saved.");
      expect(testVault.currentProfile("profile")?.contacts.map(row => row.address)).toEqual([first, mode === "existing duplicate" ? first : third]);
      expect(testVault.currentProfile("profile")?.contacts[1]?.name).toBe("Updated");
    } else {
      expect((await screen.findByRole("alert")).textContent).toContain("This address is already in Contacts.");
      expect(screen.getByDisplayValue("Updated")).toBeTruthy();
      expect(testVault.currentProfile("profile")?.contacts).toEqual(contacts);
      expect(save.disabled).toBe(false);
    }
  },
);

test("wallet side lists keep duplicate numbers outside the truncated name", async () => {
  const name = "W".repeat(78);
  const wallets = recordedAddresses().slice(0, 2).map((address, index) => ({
    id: index ? "other" : "main", name, address, kind: "watch" as const, createdAt: "2026-01-01",
  }));
  loadProfileWallets(wallets, true);
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  render(<App />);
  await unlockFromChooser("Test profile");
  const sheet = loadSheet("styles.css");
  const rule = (element: Element, property: string) => reachable([sheet], element, property, "screen");
  const checkLabels = (side: HTMLElement) => {
    for (const [index, wallet] of wallets.entries()) {
      const label = name + " · Wallet " + (index + 1);
      const button = within(side).getByRole("button", { name: new RegExp(label) });
      const strong = button.querySelector("strong")!;
      expect(strong.title).toBe(label);
      expect(strong.textContent).toBe(label);
      expect(rule(strong.firstElementChild!, "text-overflow")).toContain("ellipsis");
      expect(strong.lastElementChild?.textContent?.trim()).toBe("· Wallet " + (index + 1));
      expect(button.outerHTML).not.toContain(wallet.address);
    }
  };
  const rail = await screen.findByRole("complementary", { name: "Wallet shortcuts" });
  expect(rule(rail.querySelector(".rail-wallets")!, "grid-template-columns")).toContain("minmax(0, 1fr)");
  checkLabels(rail);
  await chooseFromWallets(name + " · Wallet 2");
  const side = screen.getByRole("complementary", { name: "Your wallets" });
  expect(rule(side, "min-width")).toContain("0px");
  checkLabels(side);
  const first = within(side).getByRole("button", { name: name + " · Wallet 1" });
  first.focus();
  expect(document.activeElement).toBe(first);
  fireEvent.click(first);
  await screen.findByRole("heading", { name: name + " · Wallet 1", level: 2 });
  expect(testVault.currentProfile("profile")?.wallets.map(item => item.name)).toEqual([name, name]);
});

test("repeated wallet labels identify the same card and detail without disclosing addresses", async () => {
  const wallets = recordedAddresses().slice(0, 2).map((address, index) => ({
    id: "example-" + index, name: "Studio", address, kind: "watch" as const, createdAt: "2026-01-01",
  }));
  testVault.seed({ theme: "dark", userProfiles: [{
    id: "profile", name: "Test profile", createdAt: "2026-01-01", network: PQ_NETWORK, currency: "USD", hideBalances: true,
    selectedWalletId: wallets[0]!.id, wallets, contacts: [],
  }] });
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  render(<App />);
  await unlockFromChooser("Test profile");
  fireEvent.click(within(await screen.findByRole("navigation", { name: "Main navigation" })).getByRole("button", { name: "Wallets" }));
  const card = await screen.findByText("Studio · Wallet 2", { selector: ".wallet-card strong" });
  expect(card.closest("button")?.outerHTML).not.toContain(wallets[1]!.address);
  fireEvent.click(card);
  await screen.findByRole("heading", { name: "Studio · Wallet 2", level: 2 });
  const other = within(screen.getByRole("complementary", { name: "Your wallets" }));
  expect(other.getByRole("button", { name: "Studio · Wallet 1" })).toBeTruthy();
  expect(testVault.currentProfile("profile")?.wallets.map(item => item.name)).toEqual(["Studio", "Studio"]);
});

test.each([false, true])("numbered contact removal follows the selected record through success (%s)", async hideBalances => {
  const [first, second] = recordedAddresses();
  const contacts = [
    { id: "first", name: "Studio", address: first, note: "First note" },
    { id: "second", name: "Studio", address: second, note: "Second note" },
  ];
  testVault.seed({ theme: "dark", userProfiles: [{
    id: "profile", name: "Test profile", createdAt: "2026-01-01", network: PQ_NETWORK, currency: "USD", hideBalances,
    selectedWalletId: null, wallets: [], contacts,
  }] });
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  render(<App />);
  await unlockFromChooser("Test profile");
  fireEvent.click(within(await screen.findByRole("navigation", { name: "Main navigation" })).getByRole("button", { name: "Contacts" }));
  fireEvent.click(await screen.findByRole("button", { name: "Remove Studio · Contact 2" }));
  expect(await screen.findByText("Remove Studio · Contact 2?")).toBeTruthy();
  if (hideBalances) {
    expect(document.body.innerHTML).not.toContain(second);
    expect(document.body.innerHTML).not.toContain("Second note");
  }
  fireEvent.click(screen.getByRole("button", { name: "Remove contact" }));
  expect(await screen.findByText("Studio · Contact 2 was removed from this profile.")).toBeTruthy();
  expect(testVault.currentProfile("profile")?.contacts).toEqual([contacts[0]]);
});

test("a contact card shows the contact's full address", async () => {
  const [address] = recordedAddresses();
  testVault.seed({ theme: "dark", userProfiles: [{ id: "profile", name: "Test profile", createdAt: "2026-01-01", network: PQ_NETWORK, currency: "USD", hideBalances: false, selectedWalletId: null, wallets: [], contacts: [{ id: "contact", name: "Friend", address, note: "" }] }] });
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  render(<App />);
  await unlockFromChooser("Test profile");
  fireEvent.click(within(await screen.findByRole("navigation", { name: "Main navigation" })).getByRole("button", { name: "Contacts" }));
  await screen.findByText("Friend");
  expect(document.querySelector(".contact-card-main code")?.textContent).toBe(address);
});

test("a signing wallet offers Account keys from its additional actions and returns to the same wallet", async () => {
  window.localStorage.setItem("iceroot.wallet.preview.dev-mode", "1");
  try {
    loadHeldProfile();
    mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
    render(<App />);
    await unlockFromChooser("Test profile");
    await screen.findByText(/^Read at block/, { selector: ".connection-note" });
    const wallet = await openWalletActions("Main");
    for (const name of ["Burn", "Swap", "Locks", "Names", "Account keys"]) expect(wallet.getByRole("button", { name })).toHaveProperty("disabled", false);
    const proposal = wallet.getByRole("button", { name: "Proposal" });
    expect(proposal.getAttribute("aria-disabled")).toBe("true");
    expect(proposal).toHaveProperty("disabled", false);
    expect(proposal.tabIndex).toBe(0);
    proposal.focus();
    expect(document.activeElement).toBe(proposal);
    const reason = wallet.getByText("Validator proposals are made in the validator portal.");
    expect(proposal.getAttribute("aria-describedby")).toBe(reason.id);
    fireEvent.click(proposal);
    expect(screen.getByRole("heading", { name: "Main", level: 2 })).toBeTruthy();
    expect(wallet.queryByRole("button", { name: "Multisig" })).toBeNull();
    fireEvent.click(wallet.getByRole("button", { name: "Account keys" }));
    await screen.findByRole("heading", { name: "Account keys", level: 1 });
    fireEvent.click(screen.getByRole("button", { name: "Back to wallet" }));
    expect((await screen.findByRole("heading", { name: "Main", level: 2 })).closest(".wallet-detail-shell")).toBeTruthy();
  } finally { window.localStorage.clear(); }
});


/** Loads one profile holding `wallets`, with Main selected, in privacy mode when `hideBalances` is true. */
function loadProfileWallets(wallets: WalletReference[], hideBalances = false) {
  testVault.seed({ theme: "dark", userProfiles: [{ id: "profile", name: "Test profile", createdAt: "2026-01-01", network: PQ_NETWORK, currency: "USD", hideBalances, selectedWalletId: "main", wallets, contacts: [] }] });
}

test("even in dev mode the sidebar has no Security section and no risk legend", async () => {
  window.localStorage.setItem("iceroot.wallet.preview.dev-mode", "1");
  try {
    loadHeldProfile();
    mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
    render(<App />);
    await unlockFromChooser("Test profile");
    const nav = await screen.findByRole("navigation", { name: "Main navigation" });
    await within(nav).findByRole("group", { name: "Network" });
    expect(within(nav).getAllByRole("group").map(group => group.getAttribute("aria-label"))).toEqual(["Wallet", "Governance", "Network"]);
    expect(groupItems("Network")).toEqual(["Peers"]);
    expect(within(nav).getByRole("button", { name: "Peers" }).getAttribute("aria-disabled")).toBe("true");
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
  vi.spyOn(on.accounts, "get").mockImplementation(async address => {
    const info = await get(address);
    if (address !== held) return info;
    const heartwood = { ...accountDetails(info), validatorName: name, everValidator: true, canVote: false };
    return { ...info, validatorName: name, heartwood };
  });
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
  await unlockFromChooser("Test profile");
  await screen.findByRole("button", { name: /^Connection status: ?Live$/ });
  await vi.waitFor(() => expect(handler).toBeDefined());
  const report = (event: WatchEvent) => act(() => handler!(event));
  /** A read fails as one through a node that does not answer. */
  const fail = async () => {
    switchable.node.state = "down";
    report({ type: "error", error: await live.refresh().catch((error: unknown) => error) });
    await screen.findByText(NOT_CONNECTED);
  };
  return { ...switchable, report, fail };
}














test("Validators lists the validators and offers no vote or validator action", async () => {
  loadHeldProfile();
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  render(<App />);
  await unlockFromChooser("Test profile");
  fireEvent.click(within(await screen.findByRole("group", { name: "Governance" })).getByRole("button", { name: "Validators" }));
  await screen.findByRole("heading", { name: "Validator directory", level: 2 });
  expect(screen.getByRole("heading", { name: "Validators", level: 1 })).toBeTruthy();
  expect(screen.getByText("Follow the validators on the network.")).toBeTruthy();
  expect(document.querySelector(".breadcrumb")?.lastElementChild?.textContent).toBe("Validators");
  // No button names the page Governance any more; only the sidebar group keeps that word.
  expect(screen.queryByRole("button", { name: "Governance" })).toBeNull();
  for (const name of [/^Vote$/, /^Start voting$/, /^Change Vote$/, /^Go to voting$/i, /^Choose a vote$/, /^Register as a validator$/, /^Resign for/, /^Revoke the resignation$/]) expect(screen.queryByRole("button", { name })).toBeNull();
});


test("the overview opens the read-only directory through Browse validators", async () => {
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  render(<App />);
  await unlockFromChooser("Test profile");
  const browse = await screen.findByRole("button", { name: "Browse validators" });
  for (const name of ["Send", "Receive", "Vote", "Start voting", "Change Vote", "View activity"]) expect(screen.queryByRole("button", { name })).toBeNull();
  fireEvent.click(browse);
  await screen.findByRole("heading", { name: "Validators", level: 1 });
});


test("Settings explains the connection states in its Network panel", async () => {
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  render(<App />);
  await unlockFromChooser("Test profile");
  fireEvent.click(await screen.findByRole("button", { name: "Settings" }));
  const network = within(await screen.findByRole("region", { name: "Network" }));
  const guide = network.getByText("Connection states").closest("details")!;
  expect(guide.open).toBe(false);
  fireEvent.click(guide.querySelector("summary")!);
  expect(guide.open).toBe(true);
  expect(network.getByText("What each connection status in the top bar means.")).toBeTruthy();
  for (const label of ["Live", "Offline"]) expect(network.getByText(label)).toBeTruthy();
});

const LOCK_KEY = "iceroot.wallet.preview.lock-minutes";
const LOCK_LABEL = "Lock profile after";
const LOCKED_NOTICE = "Profile locked after inactivity.";

/**
 * Opens the test profile while its connect never answers, so no network timer runs across long
 * fake waits, opens one key and starts the period with a press. A click in these tests dispatches
 * no pointerdown, so only this press starts it.
 */
async function idleWithOpenKey(strict = false) {
  mocks.open.mockReturnValue(new Promise(() => {}));
  render(strict ? <StrictMode><App /></StrictMode> : <App />);
  await unlockFromChooser("Test profile");
  await screen.findByRole("button", { name: "Settings" });
  holdKey("wallet");
  window.dispatchEvent(new Event("pointerdown"));
}

test.each(["setup", "upgrade"])("interrupted profile setup explains a system lock during %s", async mode => {
  const original = testVault.currentProfile("profile")!;
  testVault.seed({ userProfiles: [], legacyProfiles: mode === "upgrade" ? [{ ...original, id: "legacy", name: "Example" }] : [] });
  render(<App />);
  if (mode === "upgrade") {
    fireEvent.click((await screen.findByText("Example")).closest("button")!);
    await screen.findByRole("heading", { name: "Upgrade Example" });
  } else {
    fireEvent.click(await screen.findByRole("button", { name: /Create profile/ }));
    fireEvent.change(await screen.findByLabelText(/^Profile name/), { target: { value: "Sample entry" } });
  }
  const [enabled, lock] = system.configure.mock.calls.at(-1)!;
  expect(enabled).toBe(true);
  await act(async () => { lock(); });
  await screen.findByRole("heading", { name: /Welcome (back|to IceRoot)/ });
  expect(screen.queryByDisplayValue("Sample entry")).toBeNull();
  const message = mode === "upgrade"
    ? "Profile upgrade closed because the device went to sleep or the screen locked. Select the profile to continue."
    : "Profile setup closed because the device went to sleep or the screen locked. Please start again.";
  expect(screen.getByText(message).getAttribute("role")).toBe("status");
  expect(screen.queryByText(/without input/)).toBeNull();
  expect(testVault.isUnlocked()).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: /Create profile/ }));
  expect(screen.queryByText(message)).toBeNull();
});

test.each(["creation", "upgrade", "short", "active", "cancel", "pagehide"] as const)(
  "interrupted profile setup distinguishes idle closure from leaving (%s)", async mode => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const minutes = mode === "short" ? 1 : 5;
    localStorage.setItem(LOCK_KEY, String(minutes));
    try {
      const [address] = recordedAddresses();
      testVault.seed({ theme: "dark", userProfiles: [], legacyProfiles: mode === "upgrade" ? [{
        id: "sample", name: "Example", createdAt: "2026-01-01", network: PQ_NETWORK, currency: "USD", hideBalances: false,
        selectedWalletId: "w", wallets: [{ id: "w", name: "Watch", kind: "watch", address, createdAt: "2026-01-01" }], contacts: [],
      }] : [] });
      render(<App />);
      if (mode === "upgrade") {
        fireEvent.click((await screen.findByText("Example")).closest("button")!);
        await screen.findByRole("heading", { name: "Upgrade Example" });
      } else {
        fireEvent.click(await screen.findByRole("button", { name: /Create profile/ }));
        fireEvent.change(await screen.findByLabelText(/^Profile name/), { target: { value: "Demo input" } });
      }
      window.dispatchEvent(new Event("pointerdown"));
      if (mode === "cancel") fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      else if (mode === "pagehide") await act(async () => { window.dispatchEvent(new Event("pagehide")); });
      else {
        await act(async () => { await vi.advanceTimersByTimeAsync(lockMs(minutes) - 1000); });
        if (mode === "active") fireEvent.keyDown(window, { key: "Tab" });
        await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
      }
      if (mode === "active") {
        expect(screen.getByDisplayValue("Demo input")).toBeTruthy();
        expect(screen.queryByText(/without input/)).toBeNull();
        return;
      }
      await screen.findByRole("heading", { name: /Welcome (back|to IceRoot)/ });
      expect(screen.queryByDisplayValue("Demo input")).toBeNull();
      if (mode === "cancel" || mode === "pagehide") {
        expect(screen.queryByText(/without input|device went to sleep/)).toBeNull();
        return;
      }
      const message = mode === "upgrade" ? "Profile upgrade closed after five minutes without input. Select the profile to continue."
        : mode === "short" ? "Profile setup closed after one minute without input. Please start again."
          : "Profile setup closed after five minutes without input. Please start again.";
      expect(screen.getByText(message).getAttribute("role")).toBe("status");
      fireEvent.click(screen.getByRole("button", { name: /Create profile/ }));
      const field = await screen.findByLabelText<HTMLInputElement>(/^Profile name/);
      expect(field.value).not.toBe("Demo input");
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      expect(screen.queryByText(message)).toBeNull();
    } finally { localStorage.removeItem(LOCK_KEY); vi.useRealTimers(); }
  },
);

/** The auto-lock choice in Settings > Security. */
async function lockChoice(): Promise<HTMLSelectElement> {
  fireEvent.click(await screen.findByRole("button", { name: "Settings" }));
  return within(await screen.findByRole("region", { name: "Security" })).getByLabelText<HTMLSelectElement>(LOCK_LABEL);
}

test.each([...LOCK_MINUTES])("a stored %i-minute auto-lock locks the profile and keys then, and not before", async minutes => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  window.localStorage.setItem(LOCK_KEY, String(minutes));
  try {
    await idleWithOpenKey();
    await vi.advanceTimersByTimeAsync(lockMs(minutes) - 1000);
    expect(anyOpen()).toBe(true);
    expect(screen.queryByText(LOCKED_NOTICE)).toBeNull();
    await vi.advanceTimersByTimeAsync(2000);
    expect(anyOpen()).toBe(false);
    expect(await screen.findByText(LOCKED_NOTICE)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Unlock profile" })).toBeTruthy();
  } finally { lockAll(); window.localStorage.clear(); vi.useRealTimers(); }
});

test.each(["60", "240", "480", "session"])("extending the lock to %s requires confirmation once and only the preference survives restart", async value => {
  localStorage.clear();
  try {
    await idleWithOpenKey();
    const choice = await lockChoice();
    const security = within(screen.getByRole("region", { name: "Security" }));
    const change = () => fireEvent.change(choice, { target: { value } });
    change();
    expect(security.getByRole("alert").textContent).toContain("Anyone with access to this device can send funds while the wallet is unlocked.");
    expect(localStorage.getItem(LOCK_KEY)).toBeNull();
    fireEvent.click(security.getByRole("button", { name: "Cancel" }));
    expect(choice.value).toBe("5");
    expect(localStorage.getItem(LOCK_KEY)).toBeNull();
    change();
    fireEvent.click(security.getByRole("button", { name: "Confirm" }));
    expect(security.queryByRole("alert")).toBeNull();
    expect(choice.value).toBe(value);
    expect(testVault.isUnlocked()).toBe(true);
    expect(Object.entries(localStorage)).toEqual([[LOCK_KEY, value]]);
    expect(testVault.mocks.save).not.toHaveBeenCalled();
    window.dispatchEvent(new Event("pagehide"));
    await screen.findByRole("button", { name: "Unlock profile" });
    expect(testVault.isUnlocked()).toBe(false);
    expect(anyOpen()).toBe(false);
    cleanup();
    render(<App />);
    await unlockFromChooser("Test profile");
    expect((await lockChoice()).value).toBe(value);
    expect(screen.queryByText(/Anyone with access/)).toBeNull();
    expect(testVault.mocks.unlock).toHaveBeenCalledTimes(2);
  } finally { localStorage.clear(); }
});

test("a pending change keeps the current timer and cannot arm itself when it expires", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    await idleWithOpenKey();
    fireEvent.change(await lockChoice(), { target: { value: "session" } });
    await vi.advanceTimersByTimeAsync(lockMs(5) + 1000);
    expect(await screen.findByRole("button", { name: "Unlock profile" })).toBeTruthy();
    expect(testVault.isUnlocked()).toBe(false);
    expect(localStorage.getItem(LOCK_KEY)).toBeNull();
  } finally { vi.useRealTimers(); }
});

test("session mode survives inactivity and changing windows, until Lock now", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  localStorage.setItem(LOCK_KEY, "session");
  try {
    await idleWithOpenKey();
    window.dispatchEvent(new Event("blur"));
    await vi.advanceTimersByTimeAsync(24 * 3_600_000);
    expect(testVault.isUnlocked()).toBe(true);
    expect(isHeld("wallet")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Lock now" }));
    expect(await screen.findByRole("button", { name: "Unlock profile" })).toBeTruthy();
    expect(testVault.isUnlocked()).toBe(false);
    expect(anyOpen()).toBe(false);
  } finally { localStorage.clear(); vi.useRealTimers(); }
});

test("sleep and screen lock start enabled, respect the separate switch across restarts and end even an untimed session", async () => {
  localStorage.setItem(LOCK_KEY, "session");
  try {
    await idleWithOpenKey(true);
    await lockChoice();
    const toggle = () => screen.getByRole("switch", { name: "Lock on sleep or screen lock" });
    expect(toggle().getAttribute("aria-checked")).toBe("true");
    await act(async () => { fireEvent.click(toggle()); });
    expect(localStorage.getItem(DEVICE_SETTINGS.lockOnSleep)).toBe("0");
    expect(system.configure.mock.calls.at(-1)?.[0]).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Lock now" }));
    await screen.findByRole("button", { name: "Unlock profile" });
    cleanup();
    await idleWithOpenKey();
    await lockChoice();
    expect(toggle().getAttribute("aria-checked")).toBe("false");
    await act(async () => { fireEvent.click(toggle()); });
    const [enabled, reportLock] = system.configure.mock.calls.at(-1)!;
    expect(enabled).toBe(true);
    expect(localStorage.getItem(DEVICE_SETTINGS.lockOnSleep)).toBe("1");
    await act(async () => { reportLock(); });
    expect(screen.getByText("Profile locked because the device went to sleep or the screen locked.")).toBeTruthy();
    expect(testVault.isUnlocked()).toBe(false);
    expect(anyOpen()).toBe(false);
  } finally { localStorage.clear(); }
});

test("a rejected native request leaves the previous sleep setting in effect and shows a persistent warning", async () => {
  localStorage.setItem(DEVICE_SETTINGS.lockOnSleep, "0");
  try {
    await idleWithOpenKey();
    await lockChoice();
    const toggle = screen.getByRole("switch", { name: "Lock on sleep or screen lock" });
    system.configure.mockRejectedValueOnce(new Error("unavailable"));
    fireEvent.click(toggle);
    expect(await screen.findByText(/Sleep and screen lock could not be confirmed/)).toBeTruthy();
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(localStorage.getItem(DEVICE_SETTINGS.lockOnSleep)).toBe("0");
  } finally { localStorage.clear(); }
});

test("a late unlock cannot bring a profile back after the system locks", async () => {
  let resume!: () => void;
  const original = testVault.mocks.unlock.getMockImplementation()!;
  testVault.mocks.unlock.mockImplementationOnce(async (...args) => {
    await new Promise<void>(resolve => { resume = resolve; });
    return original(...args);
  });
  render(<App />);
  await unlockFromChooser("Test profile");
  await vi.waitFor(() => expect(resume).toBeDefined());
  await act(async () => { system.configure.mock.calls.at(-1)![1](); });
  await act(async () => { resume(); });
  expect(testVault.isUnlocked()).toBe(false);
  expect(screen.getByRole("button", { name: "Unlock profile" })).toBeTruthy();
});

test("an auto-lock period stored that is not offered gives five minutes, and Settings shows five", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  window.localStorage.setItem(LOCK_KEY, "61");
  try {
    await idleWithOpenKey();
    expect((await lockChoice()).value).toBe("5");
    window.dispatchEvent(new Event("pointerdown"));
    await vi.advanceTimersByTimeAsync(lockMs(5) - 1000);
    expect(anyOpen()).toBe(true);
    await vi.advanceTimersByTimeAsync(2000);
    expect(anyOpen()).toBe(false);
    expect(await screen.findByRole("button", { name: "Unlock profile" })).toBeTruthy();
  } finally { lockAll(); window.localStorage.clear(); vi.useRealTimers(); }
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
  } finally { blocked.mockRestore(); lockAll(); window.localStorage.clear(); vi.useRealTimers(); }
});

test("a period chosen in Settings counts from the choice, releases no key then, and is kept", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  window.localStorage.setItem(LOCK_KEY, "30");
  try {
    await idleWithOpenKey();
    const choice = await lockChoice();
    expect(choice.value).toBe("30");
    expect([...choice.options].map(option => option.text)).toEqual(["1 minute", "5 minutes", "15 minutes", "30 minutes", "1 hour", "4 hours", "8 hours", "Do not lock automatically"]);
    expect(document.getElementById(choice.getAttribute("aria-describedby")!)?.textContent).toBe("After this long without a click or key press, your profile and wallet keys lock. Wallet creation and recovery phrase screens close. This applies to every profile on this device.");
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    fireEvent.change(choice, { target: { value: "1" } });
    expect(anyOpen()).toBe(true);
    expect(screen.queryByRole("status")).toBeNull();
    expect(window.localStorage.getItem(LOCK_KEY)).toBe("1");
    await vi.advanceTimersByTimeAsync(lockMs(1) - 1000);
    expect(anyOpen()).toBe(true);
    await vi.advanceTimersByTimeAsync(2000);
    expect(anyOpen()).toBe(false);
    expect(await screen.findByText(LOCKED_NOTICE)).toBeTruthy();
  } finally { lockAll(); window.localStorage.clear(); vi.useRealTimers(); }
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
    expect(await screen.findByText(LOCKED_NOTICE)).toBeTruthy();
  } finally { lockAll(); window.localStorage.clear(); vi.useRealTimers(); }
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
  } finally { lockAll(); window.localStorage.clear(); vi.useRealTimers(); }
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
  } finally { refused.mockRestore(); lockAll(); window.localStorage.clear(); vi.useRealTimers(); }
});

/** Starts the five-minute period with a press and lets it run out. */
async function idleUntilLocked() {
  window.dispatchEvent(new Event("pointerdown"));
  await act(() => vi.advanceTimersByTimeAsync(lockMs(5) + 1000));
}

test("inactivity locks the entire unlocked profile from any page and returns to the unlock screen, resuming the page on unlock", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    mocks.open.mockReturnValue(new Promise(() => {}));
    render(<App />);
    await unlockFromChooser("Test profile");
    fireEvent.click(await screen.findByRole("button", { name: "Settings" }));
    await screen.findByRole("heading", { name: "Settings", level: 1 });
    await idleUntilLocked();
    expect(anyOpen()).toBe(false);
    expect(await screen.findByRole("button", { name: "Unlock profile" })).toBeTruthy();
    expect(screen.getByText(LOCKED_NOTICE)).toBeTruthy();
    // Unlocking again restores the page the holder was on.
    fireEvent.change(screen.getByLabelText(/^Profile password/), { target: { value: TEST_PASSWORD } });
    fireEvent.click(screen.getByRole("button", { name: "Unlock profile" }));
    expect(await screen.findByRole("heading", { name: "Settings", level: 1 })).toBeTruthy();
  } finally { lockAll(); vi.useRealTimers(); }
});

test("the Lock profile button drops every held key and locks to the unlock screen", async () => {
  mocks.open.mockReturnValue(new Promise(() => {}));
  render(<App />);
  await unlockFromChooser("Test profile");
  await screen.findByRole("button", { name: "Settings" });
  holdKey("held");
  fireEvent.click(screen.getByRole("button", { name: "Open profile menu" }));
  fireEvent.click(screen.getByRole("button", { name: "Lock profile" }));
  await vi.waitFor(() => expect(anyOpen()).toBe(false));
  expect(await screen.findByRole("button", { name: "Unlock profile" })).toBeTruthy();
  expect(screen.getByText("Profile locked.")).toBeTruthy();
});

test("a lock the plugin did not confirm is said on the unlock screen, not only refused later", async () => {
  native.lockFails = true;
  try {
    mocks.open.mockReturnValue(new Promise(() => {}));
    render(<App />);
    await unlockFromChooser("Test profile");
    await screen.findByRole("button", { name: "Settings" });
    fireEvent.click(screen.getByRole("button", { name: "Open profile menu" }));
    fireEvent.click(screen.getByRole("button", { name: "Lock profile" }));
    expect(await screen.findByText("The wallet could not confirm that its keys were wiped. Close and reopen the app before signing.")).toBeTruthy();
  } finally { native.lockFails = false; }
});

/** Opens the test profile, never connected, holds a key and runs `leave`, which locks the profile and keys on the way out. */
async function leaveWithHeldKey(leave: () => Promise<() => void>) {
  mocks.open.mockReturnValue(new Promise(() => {}));
  render(<App />);
  await unlockFromChooser("Test profile");
  await screen.findByRole("button", { name: "Settings" });
  const lock = await leave();
  holdKey("held");
  lock();
  await vi.waitFor(() => expect(anyOpen()).toBe(false));
}

/** Switch profile, from the profile's menu. */
async function switchProfileStep() {
  return () => {
    fireEvent.click(screen.getByRole("button", { name: "Open profile menu" }));
    fireEvent.click(within(document.querySelector(".wallet-popover") as HTMLElement).getByRole("button", { name: /Switch profile/ }));
  };
}

/** Clear all data, from Settings, confirmed with profile password. */
async function clearAllDataStep() {
  fireEvent.click(screen.getByRole("button", { name: "Settings" }));
  fireEvent.click(await screen.findByRole("button", { name: /Clear all data/ }));
  const password = await screen.findByLabelText<HTMLInputElement>(/^Profile password/);
  const confirm = screen.getByRole("button", { name: "Clear local data" });
  return () => {
    fireEvent.change(password, { target: { value: TEST_PASSWORD } });
    fireEvent.click(confirm);
  };
}

/**
 * From the profile chooser: Create profile (onboarding), back, then a new profile through to
 * un-blurred Overview and the creation of its first wallet.
 */
async function walkToFirstWallet() {
  fireEvent.click(await screen.findByRole("button", { name: /Create profile/ }));
  await screen.findByLabelText(/^Profile name/);
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  await createProfile("New profile");
  await screen.findByRole("region", { name: "You haven't added a wallet yet" });
  fireEvent.click(screen.getByRole("button", { name: "Create wallet" }));
  await screen.findByRole("button", { name: COVER });
}

test("Switch profile drops the held keys, and a new profile goes on to its first wallet", async () => {
  await leaveWithHeldKey(switchProfileStep);
  await screen.findByRole("heading", { name: "Welcome back" });
  await walkToFirstWallet();
});

test("Clear all data drops the held keys", async () => {
  await leaveWithHeldKey(clearAllDataStep);
  await screen.findByRole("heading", { name: "Welcome to IceRoot" });
});

test("a failed connection reads as offline, with its error on the connection page", async () => {
  mocks.open.mockRejectedValue(new NodeUnavailable("no relay answered"));
  render(<App />);
  await unlockFromChooser("Test profile");
  fireEvent.click(await screen.findByRole("button", { name: /^Connection status: ?Offline$/ }));

  await screen.findByRole("heading", { name: "Offline" });
  expect(fact("Relay")).toBe(PQ_NETWORK.relay);
  expect(fact("Chain identity")).toBe("Pinned on first connection");
  expect(fact("Block height")).toBe("Not read yet");
  expect(fact("Last error")).toContain("The network is unavailable. Try again in a moment.");
});


test.each(["Escape", "outside", "inside"] as const)("the sidebar network chooser handles %s", async mode => {
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  testVault.seed(emptyState());
  render(<App />);
  await unlockFromChooser("Empty profile");
  await screen.findByRole("region", { name: "You haven't added a wallet yet" });
  const toggle = document.querySelector<HTMLButtonElement>("button.network-select")!;
  fireEvent.click(toggle);
  const panel = screen.getByRole("group", { name: "Networks" });
  const active = within(panel).getByRole("button", { pressed: true });
  active.focus();
  const initial = toggle.getAttribute("aria-label");
  if (mode === "Escape") fireEvent.keyDown(active, { key: "Escape" });
  if (mode === "outside") fireEvent.pointerDown(document.body);
  if (mode === "inside") fireEvent.pointerDown(active);
  expect(toggle.getAttribute("aria-expanded")).toBe(String(mode === "inside"));
  expect(panel.isConnected).toBe(mode === "inside");
  expect(document.activeElement === toggle).toBe(mode === "Escape");
  expect(toggle.getAttribute("aria-label")).toBe(initial);
});

test.each([false, true])("empty Overview offers visible destinations and respects a hidden name (%s)", async hidden => {
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  const profile = emptyState();
  Object.assign(profile.userProfiles[0], { hideName: hidden });
  testVault.seed(profile);
  render(<App />);
  await unlockFromChooser("Empty profile");
  const card = await screen.findByRole("region", { name: "You haven't added a wallet yet" });
  expect(Boolean(within(card).queryByText(/^Hello,/))).toBe(!hidden);
  if (hidden) expect(card.textContent).not.toContain("Empty profile");
  expect(card.textContent).toContain("Explore Validators and Settings anytime");
  const nav = within(screen.getByRole("navigation", { name: "Main navigation" }));
  fireEvent.click(nav.getByRole("button", { name: "Validators" }));
  await screen.findByRole("heading", { name: "Validators", level: 1 });
  fireEvent.click(screen.getByRole("button", { name: "Settings" }));
  await screen.findByRole("heading", { name: "Settings", level: 1 });
});

test("a profile without a wallet opens directly on un-blurred Overview with an inline empty card", async () => {
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  testVault.seed(emptyState());
  render(<App />);
  await unlockFromChooser("Empty profile");
  await screen.findByRole("region", { name: "You haven't added a wallet yet" });
  expect(document.querySelector(".no-wallet-behind")).toBeNull();
  expect(screen.queryByRole("heading", { name: /Welcome to IceRoot/ })).toBeNull();
});

/** Creates a profile through onboarding (including its profile password), landing directly on Overview. */
async function createProfile(name: string, password = TEST_PASSWORD) {
  const live = (label: RegExp) => screen.getAllByRole("button", { name: label }).find(button => !button.closest("[inert]"))!;
  fireEvent.click(await screen.findByRole("button", { name: /Create profile/ }));
  fireEvent.change(await screen.findByLabelText(/^Profile name/), { target: { value: name } });
  for (const label of [/^Continue/, /^Continue/, /^Continue/]) {
    const button = await vi.waitFor(() => { const found = live(label); expect(found).toBeTruthy(); return found; });
    fireEvent.click(button);
  }
  await screen.findByRole("heading", { name: "Protect your profile." });
  fireEvent.change(screen.getByLabelText(/^Profile password/), { target: { value: password } });
  fireEvent.change(screen.getByLabelText(/^Confirm profile password/), { target: { value: password } });
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(live(/^Create profile/));
}

test("a new profile lands directly on un-blurred Overview whose Import button opens wallet import", async () => {
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  testVault.seed({ theme: "dark", userProfiles: [] });
  render(<App />);
  await createProfile("New profile");
  await screen.findByRole("region", { name: "You haven't added a wallet yet" });
  expect(screen.queryByRole("heading", { name: /Welcome to IceRoot, New profile/ })).toBeNull();
  expect(screen.getByRole("button", { name: "Import wallet" })).toHaveProperty("disabled", false);

  fireEvent.click(screen.getByRole("button", { name: "Import wallet" }));
  await screen.findByLabelText("Word 1 of 24");
});

test("a profile without a wallet shows an un-blurred empty card on Overview with Create, Import, and Track", async () => {
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  testVault.seed(emptyState());
  render(<App />);
  await unlockFromChooser("Empty profile");
  const card = within(await screen.findByRole("region", { name: "You haven't added a wallet yet" }));
  expect(card.getByText("Hello, Empty profile.")).toBeTruthy();
  expect(document.querySelector(".no-wallet-behind")).toBeNull();

  // Create opens the wallet creation flow, and leaving it returns to the profile without locking the vault.
  fireEvent.click(card.getByRole("button", { name: "Create wallet" }));
  await screen.findByRole("button", { name: COVER });
  fireEvent.click(screen.getAllByRole("button", { name: /^Back$/ }).find(button => !button.closest("[inert]"))!);
  await screen.findByRole("region", { name: "You haven't added a wallet yet" });
  expect(screen.queryByRole("heading", { name: /Welcome to IceRoot/ })).toBeNull();

  // Import opens the import step.
  await screen.findByRole("button", { name: /^Connection status: ?Live$/ });
  fireEvent.click(within(screen.getByRole("region", { name: "You haven't added a wallet yet" })).getByRole("button", { name: "Import wallet" }));
  await screen.findByLabelText("Word 1 of 24");
});

test("a profile without a wallet can track an address from Overview and open its assets", async () => {
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  testVault.seed(emptyState());
  render(<App />);
  await unlockFromChooser("Empty profile");
  await screen.findByRole("button", { name: /^Connection status: ?Live$/ });
  const offer = within(await screen.findByRole("region", { name: "You haven't added a wallet yet" }));
  expect(offer.getByText("Hello, Empty profile.")).toBeTruthy();
  expect(document.querySelector(".no-wallet-behind")).toBeNull();

  fireEvent.click(offer.getByRole("button", { name: "Track wallet" }));
  const [address] = recordedAddresses();
  fireEvent.change(await screen.findByLabelText(/^Wallet name/), { target: { value: "Followed" } });
  fireEvent.change(screen.getByLabelText(/^Address(?! index)/), { target: { value: address } });
  fireEvent.click(screen.getByRole("button", { name: /Save address/ }));
  fireEvent.click(await screen.findByRole("button", { name: /Done/ }));
  await vi.waitFor(() => expect(screen.queryByRole("region", { name: "You haven't added a wallet yet" })).toBeNull());
  const detail = await chooseFromWallets("Followed");
  fireEvent.click(detail.getByRole("button", { name: "Assets" }));
  await screen.findByRole("heading", { name: "Assets", level: 1 });
  expect(screen.queryByRole("button", { name: "Create asset" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Back to wallet" }));
  expect((await screen.findByRole("heading", { name: "Followed", level: 2 })).closest(".wallet-detail-shell")).toBeTruthy();
});

test("an empty profile offers wallet setup and has no transaction routes before a wallet is chosen", async () => {
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  testVault.seed(emptyState());
  render(<App />);
  await unlockFromChooser("Empty profile");
  const offer = within(await screen.findByRole("region", { name: "You haven't added a wallet yet" }));
  for (const name of ["Create wallet", "Import wallet", "Track wallet"]) expect(offer.getByRole("button", { name })).toBeTruthy();
  const nav = within(screen.getByRole("navigation", { name: "Main navigation" }));
  fireEvent.click(nav.getByRole("button", { name: "Wallets" }));
  await screen.findByRole("heading", { name: "Wallets", level: 1 });
  for (const name of ["Activity", "Assets", "Send", "Receive", "Vote", "Start voting", "Change Vote", "Burn", "Names", "More wallet actions"]) expect(screen.queryByRole("button", { name })).toBeNull();
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("the inactivity lock stops wallet creation, locks the profile, and shows the notice on the unlock screen", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
    testVault.seed(emptyState());
    render(<App />);
    await unlockFromChooser("Empty profile");
    fireEvent.click(await screen.findByRole("button", { name: "Create wallet" }));
    await screen.findByRole("heading", { name: /Create a new wallet|Wallet|Save your recovery phrase/, level: 2 });

    await vi.advanceTimersByTimeAsync(5 * 60 * 1000 + 1000);
    expect(await screen.findByRole("button", { name: "Unlock profile" })).toBeTruthy();
    expect(screen.getByText(/Profile locked after five minutes without input\. Wallet creation stopped/)).toBeTruthy();
    expect(testVault.mocks.save.mock.calls.some(([profile]) => profile.wallets.length > 0)).toBe(false);
    expect(testVault.mocks.sealNew).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

/** The call order of the first vault save whose profile satisfies `when`. */
function saveOrder(when: (profile: UserProfile) => boolean): number {
  const index = testVault.mocks.save.mock.calls.findIndex(([profile]) => when(profile));
  expect(index).toBeGreaterThanOrEqual(0);
  return testVault.mocks.save.mock.invocationCallOrder[index];
}

test("removing a wallet removes its keystore before the metadata that names it", async () => {
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  render(<App />);
  await unlockFromChooser("Test profile");
  fireEvent.click(within(await screen.findByRole("navigation", { name: "Main navigation" })).getByRole("button", { name: "Wallets" }));
  fireEvent.click((await screen.findByText("Watched", { selector: ".wallet-card strong" })).closest("button")!);
  await deleteFromPage();
  await screen.findByText("Wallet deleted.");
  expect(stores.remove).toHaveBeenCalledWith("profile", "wallet");
  expect(stores.remove.mock.invocationCallOrder[0]).toBeLessThan(saveOrder(profile => profile.wallets.length === 0));
});

test("an identity pinned while another change is being saved is stored with that change, never over it", async () => {
  // The node answers only once the removal of a wallet is being saved, and that save waits.
  let answer!: () => void;
  mocks.open.mockReturnValue(new Promise(resolve => { answer = () => resolve({ net, nethash: net.chain.nethash }); }));
  let finishRemoval: (() => void) | undefined;
  const defaultSave = testVault.mocks.save.getMockImplementation()!;
  testVault.mocks.save.mockImplementation(async (profile: UserProfile) => {
    if (!finishRemoval && profile.wallets.length === 0) {
      await new Promise<void>(resolve => { finishRemoval = resolve; });
    }
    return defaultSave(profile);
  });
  render(<App />);
  await unlockFromChooser("Test profile");
  fireEvent.click(within(await screen.findByRole("navigation", { name: "Main navigation" })).getByRole("button", { name: "Wallets" }));
  fireEvent.click((await screen.findByText("Watched", { selector: ".wallet-card strong" })).closest("button")!);
  await deleteFromPage();
  await vi.waitFor(() => expect(finishRemoval).toBeDefined());
  const removal = testVault.mocks.save.mock.calls.length - 1;

  // First contact: the node's identity is pinned while the removal is still being saved.
  answer();
  await new Promise(resolve => setTimeout(resolve, 0));
  finishRemoval!();
  await screen.findByRole("button", { name: /^Connection status: ?Live$/ });
  await screen.findByText("Wallet deleted.");
  const later = testVault.mocks.save.mock.calls.slice(removal + 1).map(([profile]) => profile);
  expect(later).toContainEqual(expect.objectContaining({ network: { ...PQ_NETWORK, nethash: net.chain.nethash } }));
  // No save after the removal brings the removed wallet back.
  expect(later.filter(profile => profile.wallets.length > 0)).toEqual([]);
});

/** The profiles of every save from the first one that holds `nethash` on. */
function savesFromPin(nethash: string): UserProfile[] {
  const pin = testVault.mocks.save.mock.calls.findIndex(([profile]) => profile.network.nethash === nethash);
  expect(pin).toBeGreaterThanOrEqual(0);
  return testVault.mocks.save.mock.calls.slice(pin).map(([profile]) => profile);
}

test("a change saved while the identity pinned on first contact is still being saved keeps that identity", async () => {
  // The node answers once the rename is open, and the save of its identity waits.
  let answer!: () => void;
  mocks.open.mockReturnValue(new Promise(resolve => { answer = () => resolve({ net, nethash: net.chain.nethash }); }));
  let finishPin: (() => void) | undefined;
  const defaultSave = testVault.mocks.save.getMockImplementation()!;
  testVault.mocks.save.mockImplementation(async (profile: UserProfile) => {
    if (!finishPin && profile.network.nethash) {
      await new Promise<void>(resolve => { finishPin = resolve; });
    }
    return defaultSave(profile);
  });
  render(<App />);
  await unlockFromChooser("Test profile");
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

test.each(["Test profile", "Other profile"])("a queued rename cannot follow a system lock into %s", async target => {
  loadSettingsProfile();
  const first = testVault.currentProfile("profile")!;
  testVault.seed({ userProfiles: [first, { ...first, id: "other", name: "Other profile" }] });
  mocks.open.mockReturnValue(new Promise(() => {}));
  const wallets = await openSettings();
  const save = testVault.mocks.save.getMockImplementation()!;
  let release!: () => void;
  const waiting = new Promise<void>(resolve => { release = resolve; });
  // The first save has committed, but its response keeps the rename in the queue.
  testVault.mocks.save.mockImplementationOnce(async profile => {
    const saved = await save(profile);
    await waiting;
    return saved;
  });
  fireEvent.click(wallets.getByRole("button", { name: "Use, Spare" }));
  await vi.waitFor(() => expect(testVault.currentProfile("profile")?.selectedWalletId).toBe("spare"));
  fireEvent.click(wallets.getByRole("button", { name: "Rename, Main" }));
  fireEvent.change(await screen.findByLabelText(/^Wallet name/), { target: { value: "Earlier edit" } });
  fireEvent.click(screen.getByRole("button", { name: "Save name" }));
  expect(await screen.findByRole("button", { name: "Saving…" })).toBeTruthy();
  await act(async () => { system.configure.mock.calls.at(-1)![1](); });
  fireEvent.click(await screen.findByRole("button", { name: "Switch profile" }));
  await unlockFromChooser(target);
  await screen.findByRole("navigation", { name: "Main navigation" });
  await act(async () => { release(); });

  expect(testVault.mocks.save).toHaveBeenCalledTimes(1);
  for (const id of ["profile", "other"]) {
    expect(testVault.currentProfile(id)?.wallets.find(wallet => wallet.id === "main")?.name).toBe("Main");
  }
  fireEvent.click(screen.getByRole("button", { name: "Settings" }));
  const current = within(await screen.findByRole("region", { name: "Wallets" }));
  fireEvent.click(current.getByRole("button", { name: "Rename, Main" }));
  await renameTo("Current edit");
  expect(testVault.lastSavedProfile()?.id).toBe(target === "Test profile" ? "profile" : "other");
});

test("a late auto-save error belongs only to the session that started it", async () => {
  loadSettingsProfile();
  mocks.open.mockReturnValue(new Promise(() => {}));
  const wallets = await openSettings();
  let release!: () => void;
  const waiting = new Promise<void>(resolve => { release = resolve; });
  testVault.mocks.save.mockImplementationOnce(async () => {
    await waiting;
    throw new Error("Previous session save failed");
  });
  fireEvent.click(wallets.getByRole("button", { name: "Use, Spare" }));
  await vi.waitFor(() => expect(savedSelection("spare")).toBe(true));
  fireEvent.click(wallets.getByRole("button", { name: "Track, Watched" }));
  await act(async () => { system.configure.mock.calls.at(-1)![1](); });
  fireEvent.change(await screen.findByLabelText(/^Profile password/), { target: { value: TEST_PASSWORD } });
  fireEvent.click(screen.getByRole("button", { name: "Unlock profile" }));
  await screen.findByRole("navigation", { name: "Main navigation" });
  await act(async () => { release(); });
  expect(screen.queryByText(/Previous session save failed/)).toBeNull();
  expect(testVault.mocks.save).toHaveBeenCalledTimes(1);
  expect(testVault.currentProfile("profile")?.selectedWalletId).toBe("main");
});

test("queued auto-saves write the most recent wallet selection when an earlier save is still pending", async () => {
  loadSettingsProfile();
  mocks.open.mockReturnValue(new Promise(() => {}));
  const wallets = await openSettings();
  let release!: () => void;
  const waiting = new Promise<void>(resolve => { release = resolve; });
  const save = testVault.mocks.save.getMockImplementation()!;
  testVault.mocks.save.mockImplementationOnce(async profile => { await waiting; return save(profile); });

  fireEvent.click(wallets.getByRole("button", { name: "Use, Spare" }));
  await vi.waitFor(() => expect(savedSelection("spare")).toBe(true));
  // Each choice renders and queues an auto-save while the first one waits.
  fireEvent.click(wallets.getByRole("button", { name: "Track, Watched" }));
  expect(wallets.getByRole("heading", { name: "Watched, Tracking" })).toBeTruthy();
  fireEvent.click(wallets.getByRole("button", { name: "Use, Main" }));
  expect(wallets.getByRole("heading", { name: "Main, In use" })).toBeTruthy();
  release();
  await vi.waitFor(() => expect(testVault.lastSavedProfile()?.selectedWalletId).toBe("main"));
  const saved = testVault.mocks.save.mock.calls.map(([profile]) => profile.selectedWalletId);
  expect(saved[0]).toBe("spare");
  expect(saved.length).toBeGreaterThan(1);
  expect(saved.slice(1).every(id => id === "main")).toBe(true);
});

test("a wallet removal whose keystore is removed while the identity is pinned keeps that identity", async () => {
  // The node answers while the wallet's keystore is being removed.
  let answer!: () => void;
  mocks.open.mockReturnValue(new Promise(resolve => { answer = () => resolve({ net, nethash: net.chain.nethash }); }));
  let finishKeystore: (() => void) | undefined;
  stores.remove.mockImplementation(() => new Promise<void>(resolve => { finishKeystore = resolve; }));
  render(<App />);
  await unlockFromChooser("Test profile");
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

const warningChain = { chainId: "1", genesisHash: "ab".repeat(32) };

test.each(["remove", "reset"])("a rejected %s password preserves the pending send warning", async action => {
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  const [address] = recordedAddresses();
  render(<App />);
  if (action === "reset") {
    await unlockFromChooser("Test profile");
    fireEvent.click(await screen.findByRole("button", { name: "Settings" }));
    fireEvent.click(await screen.findByRole("button", { name: /Clear all data/ }));
  } else {
    fireEvent.click(await screen.findByRole("button", { name: "Remove Test profile" }));
  }
  holdUnresolved(address, "pending", warningChain);
  fireEvent.change(await screen.findByLabelText(/^Profile password/), { target: { value: TEST_PASSWORD + "x" } });
  fireEvent.click(screen.getByRole("button", { name: action === "reset" ? "Clear local data" : "Remove profile" }));
  await screen.findByText(/That password did not unlock this profile/);
  expect(testVault.currentProfile("profile")).toBeTruthy();
  expect(unresolvedSend(address, warningChain)).toBe("pending");
});

test("removing one profile preserves a pending send at an address shared with another profile", async () => {
  const first = testVault.currentProfile("profile")!;
  testVault.seed({ theme: "dark", userProfiles: [first, { ...first, id: "other", name: "Other profile" }] });
  const [address] = recordedAddresses();
  holdUnresolved(address, "pending", warningChain);
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: "Remove Test profile" }));
  fireEvent.change(await screen.findByLabelText(/^Profile password/), { target: { value: TEST_PASSWORD } });
  fireEvent.click(screen.getByRole("button", { name: "Remove profile" }));
  await vi.waitFor(() => expect(testVault.currentProfile("profile")).toBeUndefined());
  expect(testVault.currentProfile("other")!.wallets[0].address).toBe(address);
  expect(unresolvedSend(address, warningChain)).toBe("pending");
});

test.each(["success", "cleanup", "cleanup on startup", "restore", "restore on startup", "rollback", "partial", "partial cleanup"] as const)(
  "device preferences follow a confirmed reset (%s)", async mode => {
    const cleanupPending = mode.includes("cleanup");
    const restore = mode.startsWith("restore");
    const committed = !restore && mode !== "rollback";
    const partial = mode.startsWith("partial");
    const startup = mode.endsWith("on startup");
    const settings = Object.values(DEVICE_SETTINGS);
    for (const key of settings) localStorage.setItem(key, "1");
    localStorage.setItem(DEVICE_SETTINGS.lockOnSleep, "0");
    localStorage.setItem(LOCK_KEY, "session");
    localStorage.setItem("fixture-only", "keep");
    const original = settings.map(key => localStorage.getItem(key));
    const removeItem = Storage.prototype.removeItem;
    let busy = partial;
    const remove = vi.spyOn(Storage.prototype, "removeItem").mockImplementation(function (this: Storage, key: string) {
      if (busy && key === DEVICE_SETTINGS.lockOnSleep) throw new Error("Unavailable");
      removeItem.call(this, key);
    });
    try {
      mocks.open.mockReturnValue(new Promise(() => {}));
      const issue = cleanupPending ? "ResetCleanupPending" : restore ? "ResetRestorePending" : mode === "rollback" ? "ResetFailed" : null;
      const error = issue ? toPqError({ code: issue }) : null;
      if (error && startup) testVault.mocks.loadIndex.mockRejectedValue(error);
      else if (error) testVault.mocks.resetAll.mockRejectedValueOnce(error);
      render(<App />);
      if (!startup) {
        await unlockFromChooser("Test profile");
        await screen.findByRole("button", { name: "Settings" });
        (await clearAllDataStep())();
      }
      if (error) await screen.findByText(error.message);
      else await screen.findByRole("heading", { name: "Welcome to IceRoot" });
      expect(system.configure.mock.calls.at(-1)?.[0]).toBe(committed);
      if (partial) {
        expect(localStorage.getItem(DEVICE_SETTINGS.lockOnSleep)).toBe("0");
        const message = "Wallet data was cleared, but some device settings could not be reset. Please try again.";
        expect(screen.getByText(message, { exact: false }).getAttribute("role")).toBe("alert");
        busy = false;
        remove.mockClear();
        fireEvent.click(screen.getByRole("button", { name: "Retry" }));
        expect(screen.queryByText(message, { exact: false })).toBeNull();
        expect(remove.mock.calls).toEqual([[DEVICE_SETTINGS.lockOnSleep]]);
        if (error) expect(screen.getByText(error.message)).toBeTruthy();
      }
      expect(testVault.mocks.resetAll).toHaveBeenCalledTimes(startup ? 0 : 1);
      expect(settings.map(key => localStorage.getItem(key))).toEqual(committed ? settings.map(() => null) : original);
      expect(localStorage.getItem("fixture-only")).toBe("keep");
    } finally { remove.mockRestore(); localStorage.clear(); }
  },
);

test("clearing all data requires the profile password and resets all vaults via profile_reset_all", async () => {
  const [address] = recordedAddresses();
  holdUnresolved(address, "pending", warningChain);
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  render(<App />);
  await unlockFromChooser("Test profile");
  fireEvent.click(await screen.findByRole("button", { name: "Settings" }));
  fireEvent.click(await screen.findByRole("button", { name: /Clear all data/ }));
  expect(await screen.findByText(/stored keystores/)).toBeTruthy();
  fireEvent.change(await screen.findByLabelText(/^Profile password/), { target: { value: TEST_PASSWORD } });
  fireEvent.click(screen.getByRole("button", { name: "Clear local data" }));
  await screen.findByRole("heading", { name: "Welcome to IceRoot" });
  expect(testVault.mocks.resetAll).toHaveBeenCalledWith({ profileId: "profile", password: TEST_PASSWORD, confirmReset: true });
  expect(unresolvedSend(address, warningChain)).toBeUndefined();
});

test("removing a locked profile requires its password and removes its vault via profile_remove", async () => {
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: "Remove Test profile" }));
  fireEvent.change(await screen.findByLabelText(/^Profile password/), { target: { value: TEST_PASSWORD } });
  fireEvent.click(screen.getByRole("button", { name: "Remove profile" }));
  await screen.findByRole("heading", { name: "Welcome to IceRoot" });
  expect(testVault.mocks.remove).toHaveBeenCalledWith("profile", { password: TEST_PASSWORD });
});

test("a profile removal that fails keeps the profile on the chooser and shows the error", async () => {
  testVault.mocks.remove.mockRejectedValue(new Error("Could not remove the keystore: file in use"));
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: "Remove Test profile" }));
  fireEvent.change(await screen.findByLabelText(/^Profile password/), { target: { value: TEST_PASSWORD } });
  fireEvent.click(screen.getByRole("button", { name: "Remove profile" }));
  expect((await screen.findByRole("alert")).textContent).toContain("Could not remove the keystore: file in use");
  expect(testVault.currentProfile("profile")).toBeTruthy();
});

test("a keystore that cannot be removed leaves the wallet and its metadata in place, and says why", async () => {
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  const [address] = recordedAddresses();
  testVault.seed({ theme: "dark", userProfiles: [{ id: "profile", name: "Test profile", createdAt: "2026-01-01", network: PQ_NETWORK, currency: "USD", hideBalances: false, selectedWalletId: "wallet", wallets: [{ id: "wallet", name: "Main wallet", kind: "phrase", address, publicKey: "02".padEnd(66, "0"), index: 0, createdAt: "2026-01-01" }], contacts: [] }] });
  stores.remove.mockRejectedValue(new Error("The keystore file is in use."));
  render(<App />);
  await unlockFromChooser("Test profile");
  fireEvent.click(within(await screen.findByRole("navigation", { name: "Main navigation" })).getByRole("button", { name: "Wallets" }));
  fireEvent.click((await screen.findByText("Main wallet", { selector: ".wallet-card strong" })).closest("button")!);
  await deleteFromPage();
  await screen.findByText("The keystore file is in use.");
  expect(stores.remove).toHaveBeenCalledExactlyOnceWith("profile", "wallet");
  expect(testVault.mocks.save.mock.calls.some(([profile]) => profile.wallets.length === 0)).toBe(false);
  expect(screen.queryByText("Wallet deleted.")).toBeNull();
  fireEvent.click(screen.getAllByRole("button", { name: "Cancel" }).find(button => button.closest(".flow-actions"))!);
  expect(await screen.findByRole("heading", { name: "Main wallet", level: 2 })).toBeTruthy();
  expect(document.querySelector(".wallet-band-address code")?.textContent).toBe(address);
});

test("a wallet whose keystore was removed must finish deletion before import", async () => {
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  const [address] = recordedAddresses();
  testVault.seed({ theme: "dark", userProfiles: [{ id: "profile", name: "Test profile", createdAt: "2026-01-01", network: PQ_NETWORK, currency: "USD", hideBalances: false, selectedWalletId: "wallet", wallets: [{ id: "wallet", name: "Main wallet", kind: "phrase", address, publicKey: "02".padEnd(66, "0"), index: 0, createdAt: "2026-01-01" }], contacts: [] }] });
  const defaultSave = testVault.mocks.save.getMockImplementation()!;
  testVault.mocks.save.mockImplementation(async (profile: UserProfile) => {
    if (profile.wallets.length === 0) throw "Could not save wallet metadata: Access is denied. (os error 5)";
    return defaultSave(profile);
  });
  render(<App />);
  await unlockFromChooser("Test profile");
  fireEvent.click(within(await screen.findByRole("navigation", { name: "Main navigation" })).getByRole("button", { name: "Wallets" }));
  fireEvent.click((await screen.findByText("Main wallet", { selector: ".wallet-card strong" })).closest("button")!);
  await deleteFromPage();

  const alert = await screen.findByText(/could not be saved/);
  expect(stores.remove).toHaveBeenCalledExactlyOnceWith("profile", "wallet");
  expect(alert.textContent).toContain("The keystore is gone, but the wallet is still listed. Finish deleting this wallet before importing its recovery phrase again.");
});

const emptyState = () => ({ theme: "dark" as const, userProfiles: [{ id: "empty", name: "Empty profile", createdAt: "2026-01-01", network: PQ_NETWORK, currency: "USD" as const, hideBalances: false, selectedWalletId: null, wallets: [], contacts: [] }] });
const savedWallets = () => testVault.mocks.save.mock.calls.flatMap(([profile]) => profile.wallets);

/**
 * Opens the empty profile's wallet creation from its overview, uses the covered card's button and
 * returns the words its backup step then shows.
 */
async function startCreate(): Promise<string[]> {
  fireEvent.click(await screen.findByRole("button", { name: "Create wallet" }));
  const cover = await screen.findByRole("button", { name: COVER });
  expect(document.querySelectorAll(".phrase-word")).toHaveLength(0);
  fireEvent.click(cover);
  const grid = screen.getByRole("list", { name: "Recovery phrase" });
  return within(grid).getAllByRole("listitem").map(item => item.querySelector(".phrase-word")?.textContent ?? "");
}

/** Confirms the backup, checks the words and reaches the Name & save step. */
async function reachNameAndSave(words: string[]) {
  fireEvent.click(screen.getByRole("button", { name: /written it down/ }));
  const bank = await screen.findByRole("group", { name: "Word bank" });
  for (const slot of [...document.querySelectorAll(".verify-open .phrase-index")].map(item => Number(item.textContent))) fireEvent.click(within(bank).getByRole("button", { name: words[slot - 1] }));
  fireEvent.click(screen.getByRole("button", { name: /Verify phrase/ }));
  await screen.findByRole("heading", { name: "Name and save" });
}

async function startSampleImport() {
  const [address] = recordedAddresses();
  persist.on = true;
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  testVault.mocks.sealTyped.mockResolvedValueOnce({ address, publicKey: "ab".repeat(8) });
  render(<App />);
  await unlockFromChooser("Test profile");
  fireEvent.click(await screen.findByRole("button", { name: "Wallets" }));
  fireEvent.click((await screen.findAllByRole("button", { name: "Import wallet" }))[0]);
  const first = await screen.findByLabelText("Word 1 of 24");
  fireEvent.paste(first, { clipboardData: { getData: () => Array(24).fill("test").join(" ") } });
  const next = screen.getByRole<HTMLButtonElement>("button", { name: "Continue" });
  await vi.waitFor(() => expect(next.disabled).toBe(false));
  fireEvent.click(next);
  fireEvent.change(await screen.findByLabelText("Wallet name"), { target: { value: "Sample" } });
  fireEvent.click(screen.getByRole("button", { name: "Import wallet" }));
}

test.each([false, true])("a duplicate signing wallet import distinguishes an interrupted removal from failed cleanup (%s)", async failed => {
  loadHeldProfile();
  if (failed) stores.remove.mockRejectedValueOnce(new Error("unavailable"));
  await startSampleImport();
  const message = "This address is already a wallet of this profile.";
  await screen.findByText(failed ? message + " The extra encrypted file could not be removed."
    : message + " If you started removing this wallet, finish removal before importing it again.");
  expect(screen.queryByText(/remove the tracked wallet/i)).toBeNull();
  expect(testVault.currentProfile("profile")?.wallets).toMatchObject([{ id: "held", kind: "phrase" }, { id: "tracked", kind: "watch" }]);
  expect(stores.remove).toHaveBeenCalledTimes(1);
  expect(stores.remove).not.toHaveBeenCalledWith("profile", "held");
  expect(stores.remove).not.toHaveBeenCalledWith("profile", "tracked");
});

test.each(["removed", "busy", "closed"] as const)("duplicate cleanup touches only the new file once (%s)", async mode => {
  let finish!: () => void;
  const retained = new Set(["wallet"]);
  stores.remove.mockImplementation(async (_profile: string, id: string) => {
    retained.add(id);
    if (mode === "closed") await new Promise<void>(resolve => { finish = resolve; });
    if (mode !== "removed") throw new Error("Private storage detail");
    retained.delete(id);
  });
  await startSampleImport();
  await vi.waitFor(() => expect(stores.remove).toHaveBeenCalledTimes(1));
  const fresh = testVault.mocks.sealTyped.mock.calls[0]![1];
  expect(fresh).not.toBe("wallet");
  expect(stores.remove).toHaveBeenCalledWith("profile", fresh);
  if (mode === "closed") {
    cleanup();
    await act(async () => { finish(); });
  } else {
    const duplicate = "This profile already tracks this address. To import it, remove the tracked wallet first, then import the recovery phrase again.";
    await screen.findByText(mode === "busy" ? duplicate + " The extra encrypted file could not be removed." : duplicate);
    expect(screen.queryByText(/Private storage detail/)).toBeNull();
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Continue" }).disabled).toBe(true);
    cleanup();
  }
  expect(stores.remove).toHaveBeenCalledTimes(1);
  expect(retained.has("wallet")).toBe(true);
  expect(retained.has(fresh)).toBe(mode !== "removed");
  expect(savedWallets().some(wallet => wallet.id === fresh)).toBe(false);
});

test("a duplicate import of a tracked address returns to empty inputs and requires a new entry", async () => {
  await startSampleImport();
  const advice = "This profile already tracks this address. To import it, remove the tracked wallet first, then import the recovery phrase again.";
  await screen.findByText(advice);
  expect(testVault.currentProfile("profile")?.wallets).toMatchObject([{ id: "wallet", kind: "watch", name: "Watched" }]);
  const first = screen.getByLabelText<HTMLInputElement>("Word 1 of 24");
  expect(screen.getAllByLabelText<HTMLInputElement>(/^Word \d+ of 24$/).every(field => !field.value)).toBe(true);
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Continue" }).disabled).toBe(true);
  expect(screen.queryByRole("button", { name: "Import wallet" })).toBeNull();
  fireEvent.change(first, { target: { value: "test" } });
  expect(screen.queryByText(advice)).toBeNull();
  expect(testVault.mocks.sealTyped).toHaveBeenCalledTimes(1);
});

test("a new wallet is sealed under the profile vault before the metadata that names it, and never inside metadata", async () => {
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  testVault.seed(emptyState());
  render(<App />);
  await unlockFromChooser("Empty profile");
  await reachNameAndSave(await startCreate());
  expect(testVault.mocks.sealNew).not.toHaveBeenCalled();
  expect(savedWallets()).toEqual([]);

  fireEvent.click(screen.getByRole("button", { name: /Create wallet/ }));
  await screen.findByText("Wallet created", {}, { timeout: 10_000 });
  expect(testVault.mocks.sealNew).toHaveBeenCalledOnce();
  const [profileId, walletId] = testVault.mocks.sealNew.mock.calls[0];
  expect(profileId).toBe("empty");
  expect(savedWallets()).toContainEqual(expect.objectContaining({ id: walletId, kind: "phrase", index: 0 }));
  expect(testVault.mocks.sealNew.mock.invocationCallOrder[0]).toBeLessThan(saveOrder(profile => profile.wallets.some(wallet => wallet.id === walletId)));
  expect(testVault.mocks.save.mock.calls.some(([profile]) => JSON.stringify(profile).includes("irks:"))).toBe(false);
});

test("a failed vault metadata save keeps the sealed keystore for Save wallet retry without re-sealing, and Cancel cleans it up", async () => {
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  testVault.seed(emptyState());
  let refused = false;
  const defaultSave = testVault.mocks.save.getMockImplementation()!;
  testVault.mocks.save.mockImplementation(async (profile: UserProfile) => {
    if (!refused && profile.wallets.length > 0) { refused = true; throw "Could not save wallet metadata: There is not enough space on the disk. (os error 112)"; }
    return defaultSave(profile);
  });
  render(<App />);
  await unlockFromChooser("Empty profile");
  await reachNameAndSave(await startCreate());
  fireEvent.click(screen.getByRole("button", { name: /Create wallet/ }));

  await screen.findByText("Could not save the wallet.", {}, { timeout: 10_000 });
  const [, firstId] = testVault.mocks.sealNew.mock.calls[0];
  // Keystore stays on disk so retrying Save wallet succeeds without re-sealing.
  expect(stores.remove).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole("button", { name: /Save wallet/ }));
  await screen.findByText("Wallet created");
  expect(testVault.mocks.sealNew).toHaveBeenCalledOnce();
  expect(savedWallets()).toContainEqual(expect.objectContaining({ id: firstId }));
  expect(stores.remove).not.toHaveBeenCalled();
});

test("a keystore that cannot be sealed leaves no wallet in metadata, and retrying Create wallet completes", async () => {
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  testVault.seed(emptyState());
  testVault.mocks.sealNew.mockRejectedValueOnce(new Error("Could not save the keystore: There is not enough space on the disk. (os error 112)"));
  render(<App />);
  await unlockFromChooser("Empty profile");
  await reachNameAndSave(await startCreate());
  fireEvent.click(screen.getByRole("button", { name: /Create wallet/ }));

  await screen.findByText("Could not save the keystore: There is not enough space on the disk. (os error 112)", {}, { timeout: 10_000 });
  expect(savedWallets()).toEqual([]);
  expect(stores.remove).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: /Create wallet/ }));
  await screen.findByText("Wallet created");
  expect(testVault.mocks.sealNew).toHaveBeenCalledTimes(2);
  expect(new Set(savedWallets().map(wallet => wallet.id))).toEqual(new Set([testVault.mocks.sealNew.mock.calls[1][1]]));
});

test("a reset rolled back before removal keeps the profile open for a password retry", async () => {
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  testVault.mocks.resetAll.mockRejectedValueOnce(toPqError({ code: "ResetFailed" }));
  render(<App />);
  await unlockFromChooser("Test profile");
  fireEvent.click(await screen.findByRole("button", { name: "Settings" }));
  fireEvent.click(await screen.findByRole("button", { name: /Clear all data/ }));
  const field = await screen.findByLabelText<HTMLInputElement>(/^Profile password/);
  fireEvent.change(field, { target: { value: TEST_PASSWORD } });
  fireEvent.click(screen.getByRole("button", { name: "Clear local data" }));
  await screen.findByText("Could not clear wallet data. Your files were kept. Please try again.");
  expect(field.value).toBe("");
  expect(testVault.currentProfile("profile")).toBeTruthy();
  fireEvent.change(field, { target: { value: TEST_PASSWORD } });
  fireEvent.click(screen.getByRole("button", { name: "Clear local data" }));
  await screen.findByRole("heading", { name: "Welcome to IceRoot" });
  expect(testVault.mocks.resetAll).toHaveBeenCalledTimes(2);
});

test.each(["confirm", "startup"])("unfinished reset cleanup blocks wallet use and Start over at %s", async phase => {
  const pending = toPqError({ code: "ResetCleanupPending" });
  if (phase === "startup") testVault.mocks.loadIndex.mockRejectedValue(pending);
  else {
    mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
    testVault.mocks.resetAll.mockRejectedValueOnce(pending);
  }
  render(<App />);
  if (phase === "confirm") {
    await unlockFromChooser("Test profile");
    fireEvent.click(await screen.findByRole("button", { name: "Settings" }));
    fireEvent.click(await screen.findByRole("button", { name: /Clear all data/ }));
    fireEvent.change(await screen.findByLabelText(/^Profile password/), { target: { value: TEST_PASSWORD } });
    fireEvent.click(screen.getByRole("button", { name: "Clear local data" }));
  }
  const warning = await screen.findByText("Some wallet files could not be removed. Close any app using them and reopen IceRoot Wallet to finish clearing data.");
  expect(warning.getAttribute("role")).toBe("alert");
  expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Start over" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Clear local data" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Settings" })).toBeNull();
  expect(screen.queryByRole("heading", { name: "Welcome to IceRoot" })).toBeNull();
});

test("clearing all data stops with everything in place when reset fails", async () => {
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  testVault.mocks.resetAll.mockRejectedValue(new Error("Could not remove the keystore: file in use"));
  render(<App />);
  await unlockFromChooser("Test profile");
  fireEvent.click(await screen.findByRole("button", { name: "Settings" }));
  fireEvent.click(await screen.findByRole("button", { name: /Clear all data/ }));
  fireEvent.change(await screen.findByLabelText(/^Profile password/), { target: { value: TEST_PASSWORD } });
  fireEvent.click(screen.getByRole("button", { name: "Clear local data" }));
  await screen.findByText("Could not remove the keystore: file in use");
  expect(testVault.currentProfile("profile")).toBeTruthy();
});

test("cancelling on the Name & save step returns to the profile with nothing written", async () => {
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  testVault.seed(emptyState());
  render(<App />);
  await unlockFromChooser("Empty profile");
  const words = await startCreate();
  await reachNameAndSave(words);
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  await screen.findByRole("region", { name: "You haven't added a wallet yet" });

  expect(await startCreate()).not.toEqual(words);
  expect(testVault.mocks.sealNew).not.toHaveBeenCalled();
  expect(savedWallets()).toEqual([]);
});

test("a creation the inactivity lock stops names the period chosen on this device", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  window.localStorage.setItem(LOCK_KEY, "1");
  try {
    mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
    testVault.seed(emptyState());
    render(<App />);
    await unlockFromChooser("Empty profile");
    await startCreate();
    await vi.advanceTimersByTimeAsync(lockMs(1) + 1000);
    expect(await screen.findByRole("button", { name: "Unlock profile" })).toBeTruthy();
    expect(screen.getByText(STOPPED_AFTER_ONE_MINUTE)).toBeTruthy();
    expect(testVault.mocks.sealNew).not.toHaveBeenCalled();
  } finally { window.localStorage.clear(); vi.useRealTimers(); }
});

const STOPPED_AFTER_ONE_MINUTE = "Profile locked after one minute without input. Wallet creation stopped and its recovery phrase was discarded.";

/**
 * Opens the empty profile with no period stored, so the app starts on five minutes, and then
 * chooses one minute in Settings. A notice that names the period read when the app opened says five.
 */
async function chooseOneMinuteAfterOpening() {
  window.localStorage.removeItem(LOCK_KEY);
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  testVault.seed(emptyState());
  render(<App />);
  await unlockFromChooser("Empty profile");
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
    expect(await screen.findByRole("button", { name: "Unlock profile" })).toBeTruthy();
    expect(screen.getByText(STOPPED_AFTER_ONE_MINUTE)).toBeTruthy();
  } finally { window.localStorage.clear(); vi.useRealTimers(); }
});

test("a new profile's first wallet creation that the lock stops names the period chosen after the app opened", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    await chooseOneMinuteAfterOpening();
    fireEvent.click(screen.getByRole("button", { name: "Open profile menu" }));
    fireEvent.click(within(document.querySelector(".wallet-popover") as HTMLElement).getByRole("button", { name: /Switch profile/ }));
    await createProfile("New profile");
    fireEvent.click(await screen.findByRole("button", { name: "Create wallet" }));
    // The lock comes while the words show.
    fireEvent.click(await screen.findByRole("button", { name: COVER }));
    await screen.findByRole("list", { name: "Recovery phrase" });
    await vi.advanceTimersByTimeAsync(lockMs(1) + 1000);
    expect(await screen.findByRole("button", { name: "Unlock profile" })).toBeTruthy();
    expect(screen.getByText(STOPPED_AFTER_ONE_MINUTE)).toBeTruthy();
  } finally { window.localStorage.clear(); vi.useRealTimers(); }
});

test("an auto-lock while the new wallet's save is still answering keeps its sealed file, and the late success does not open the profile again", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    await chooseOneMinuteAfterOpening();
    fireEvent.click(within(screen.getByRole("navigation", { name: "Main navigation" })).getByRole("button", { name: "Overview" }));
    await reachNameAndSave(await startCreate());
    // The save that names the wallet commits, and its answer is held.
    let answer!: () => void;
    const held = new Promise<void>(resolve => { answer = resolve; });
    const commit = testVault.mocks.save.getMockImplementation()!;
    testVault.mocks.save.mockImplementation(async (profile: UserProfile) => {
      const saved = await commit(profile);
      if (profile.wallets.length > 0) await held;
      return saved;
    });
    fireEvent.click(screen.getByRole("button", { name: /Create wallet/ }));
    await vi.waitFor(() => expect(savedWallets()).toHaveLength(1), { timeout: 10_000 });
    const walletId = savedWallets()[0].id;

    await vi.advanceTimersByTimeAsync(lockMs(1) + 1000);
    expect(await screen.findByRole("button", { name: "Unlock profile" })).toBeTruthy();
    answer();
    await vi.advanceTimersByTimeAsync(1000);

    // Still locked: the late answer brings back neither the profile nor its pages, and the sealed file stays.
    expect(screen.getByRole("button", { name: "Unlock profile" })).toBeTruthy();
    expect(screen.queryByText("Wallet created")).toBeNull();
    expect(screen.queryByRole("navigation", { name: "Main navigation" })).toBeNull();
    expect(stores.remove).not.toHaveBeenCalledWith("empty", walletId);
    expect(testVault.currentProfile("empty")?.wallets.map(wallet => wallet.id)).toEqual([walletId]);
  } finally { window.localStorage.clear(); vi.useRealTimers(); }
});

const REVEAL = "Show recovery phrase";
const HIDDEN = "Hidden because this window lost focus or was hidden, printing started, or the profile locked. Enter your profile password to show the words again.";

/** A phrase wallet's public fields and its keystore (the recorded keystore of test/keystore.ts), for the tests below. */
let kept: { phrase: string; address: string; publicKey: string; keystore: string } | undefined;
function keptWallet() {
  if (!kept) {
    kept = { phrase: KEYSTORE_PHRASE, ...keyOf(KEYSTORE_PHRASE, 0), keystore: KEYSTORE };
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
    { id: "spare", name: "Spare", kind: "phrase", ...keyOf(nextPhrase(), 0), index: 0, createdAt: "2026-01-01" },
    { id: "watched", name: "Watched", kind: "watch", address: watched, createdAt: "2026-01-01" },
  ]);
  stores.load.mockImplementation(async (_profile: string, walletId: string) => walletId === "main" ? main.keystore : null);
  persist.on = desktop;
}

/** Opens the profile and the page of its wallet `name` on Wallets. */
async function openWalletPage(name = "Main") {
  render(<App />);
  await unlockFromChooser("Test profile");
  const wallet = await chooseFromWallets(name);
  await wallet.findByRole("button", { name: "Delete this wallet" });
}

/** Every word of a recovery phrase on the page, in every pane, hidden ones included. */
const phraseWords = () => [...document.querySelectorAll(".phrase-word")].map(word => word.textContent ?? "");

/** The button of a covered phrase card, which puts the words on the page. */
const COVER = "Reveal recovery phrase";

/** On the reveal's password step: enters the profile password, uses the covered card's button and waits for its words. */
async function enterRevealPassword() {
  fireEvent.change(await screen.findByLabelText(/^Profile password/), { target: { value: TEST_PASSWORD } });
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

test("a keystore that cannot be read is still offered, and the reveal reports the failure on submit", async () => {
  loadKeystoreProfile();
  stores.load.mockRejectedValue(new Error("The stored keystore could not be read."));
  mocks.open.mockReturnValue(new Promise(() => {}));
  await openWalletPage();
  fireEvent.click(await screen.findByRole("button", { name: REVEAL }));
  fireEvent.change(await screen.findByLabelText(/^Profile password/), { target: { value: TEST_PASSWORD } });
  fireEvent.click(screen.getByRole("button", { name: REVEAL }));
  expect((await screen.findByRole("alert")).textContent).toBe("The stored keystore could not be read.");
  expect(phraseWords()).toEqual([]);
});

test("Lock profile takes the words off the page before it returns, and locks to the unlock screen", () => withFocus(async () => {
  loadKeystoreProfile();
  mocks.open.mockReturnValue(new Promise(() => {}));
  await openWalletPage();
  await revealMain();
  const seen: number[] = [];
  const stop = subscribeLocks(() => seen.push(phraseWords().length));
  try {
    fireEvent.click(screen.getByRole("button", { name: "Open profile menu" }));
    fireEvent.click(screen.getByRole("button", { name: "Lock profile" }));
    await vi.waitFor(() => expect(seen.length).toBeGreaterThan(0));
  } finally { stop(); }
  expect(seen[0]).toBe(0);
  expect(phraseWords()).toEqual([]);
  expect(await screen.findByRole("button", { name: "Unlock profile" })).toBeTruthy();
  expect(screen.getByText("Profile locked.")).toBeTruthy();
}));

test("the inactivity lock closes the reveal and locks to the unlock screen", () => withFocus(async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    loadKeystoreProfile();
    mocks.open.mockReturnValue(new Promise(() => {}));
    await openWalletPage();
    await revealMain();
    await idleUntilLocked();
    expect(phraseWords()).toEqual([]);
    expect(screen.queryByRole("heading", { name: "Recovery phrase of Main", level: 1 })).toBeNull();
    expect(await screen.findByRole("button", { name: "Unlock profile" })).toBeTruthy();
    expect(screen.getByText(LOCKED_NOTICE)).toBeTruthy();
  } finally { vi.useRealTimers(); }
}));

test("switching profile while the words show leaves none on the page", () => withFocus(async () => {
  loadKeystoreProfile();
  mocks.open.mockReturnValue(new Promise(() => {}));
  await openWalletPage();
  await revealMain();
  fireEvent.click(screen.getByRole("button", { name: "Open profile menu" }));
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
  expect(await screen.findByLabelText(/^Profile password/)).toBeTruthy();
  expect(phraseWords()).toEqual([]);
}));

test("leaving for another page while the password waits for the paint opens no keystore", () => withFocus(async () => {
  loadKeystoreProfile();
  mocks.open.mockReturnValue(new Promise(() => {}));
  await openWalletPage();
  fireEvent.click(await screen.findByRole("button", { name: REVEAL }));
  fireEvent.change(await screen.findByLabelText(/^Profile password/), { target: { value: TEST_PASSWORD } });
  // The paint waits on timers that only run when the test advances them.
  vi.useFakeTimers();
  try {
    fireEvent.click(screen.getByRole("button", { name: REVEAL }));
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    await vi.advanceTimersByTimeAsync(200);
  } finally { vi.useRealTimers(); }
  await act(() => new Promise(resolve => setTimeout(resolve, 50)));
  expect(native.shows).toBe(0);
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
    const banner = (await screen.findByText("The network identity changed: the node now serves another chain.")).closest<HTMLElement>("[role=alert]")!;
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

test("Done returns to the same wallet, and a rename afterwards saves no word of the phrase", () => withFocus(async () => {
  loadKeystoreProfile();
  mocks.open.mockReturnValue(new Promise(() => {}));
  await openWalletPage();
  await revealMain();
  fireEvent.click(screen.getByRole("button", { name: "Done" }));
  expect(phraseWords()).toEqual([]);
  expect(screen.getByRole("heading", { name: "Main", level: 2 })).toBeTruthy();
  expect(screen.getByRole("button", { name: "My wallets" })).toBeTruthy();

  const words = keptWallet().phrase.split(" ");
  const savedWords = () => testVault.mocks.save.mock.calls.some(([profile]) => {
    const text = JSON.stringify(profile);
    return words.slice(0, -1).some((word, at) => text.includes(`${word} ${words[at + 1]}`));
  });
  const rename = async (name: string) => {
    await screen.findByRole("heading", { name: name === "Renamed" ? "Main" : "Renamed", level: 2 });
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
const mainPhrase = () => settingsPhrase ??= nextPhrase();

/**
 * Loads a profile holding Main (selected) and Spare, recovery-phrase wallets at index 0 of two
 * phrases, and Watched, a tracked address, then `extra`. In privacy mode when `hideBalances` is true.
 * Returns the wallets.
 */
function loadSettingsProfile(extra: WalletReference[] = [], hideBalances = false): WalletReference[] {
  const [watched] = recordedAddresses();
  const wallets: WalletReference[] = [
    { id: "main", name: "Main", kind: "phrase", ...keyOf(mainPhrase(), 0), index: 0, createdAt: "2026-01-01" },
    { id: "spare", name: "Spare", kind: "phrase", ...keyOf(nextPhrase(), 0), index: 0, createdAt: "2026-01-01" },
    { id: "watched", name: "Watched", kind: "watch", address: watched, createdAt: "2026-01-01" },
    ...extra,
  ];
  loadProfileWallets(wallets, hideBalances);
  return wallets;
}

/** Main's address at index 1, saved with Main's address as its first address. */
const mainNested = (): WalletReference => ({ id: "main-1", name: "Main 1", kind: "phrase", ...keyOf(mainPhrase(), 1), index: 1, firstAddress: keyOf(mainPhrase(), 0).address, createdAt: "2026-01-01" });

/** Opens the profile's Settings and returns its Wallets section. */
async function openSettings() {
  render(<App />);
  await unlockFromChooser("Test profile");
  fireEvent.click(await screen.findByRole("button", { name: "Settings" }));
  return within(await screen.findByRole("region", { name: "Wallets" }));
}

/** Whether a save has made `id` the profile's wallet in use. */
const savedSelection = (id: string) => testVault.mocks.save.mock.calls.some(([profile]) => profile.selectedWalletId === id);

test("Profile keeps name and appearance controls separate from Settings and the top bar has no wallet actions", async () => {
  loadSettingsProfile();
  mocks.open.mockReturnValue(new Promise(() => {}));
  await openSettings();
  expect(screen.queryByRole("button", { name: "Customize" })).toBeNull();
  expect(screen.queryByRole("switch", { name: "Background motion" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Edit avatar and background" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Profile" }));
  await screen.findByRole("heading", { level: 1, name: "Profile" });
  expect(screen.queryByRole("region", { name: "Security" })).toBeNull();
  const input = screen.getByRole<HTMLInputElement>("textbox", { name: "Name" });
  expect(input.value).toBe("Test profile");
  expect(screen.getByRole("button", { name: "Customize" })).toBeTruthy();
  expect(screen.getByRole("switch", { name: "Background motion" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Switch profile" })).toBeTruthy();
  const save = screen.getByRole("button", { name: "Save" });
  expect(save).toHaveProperty("disabled", true);
  fireEvent.change(input, { target: { value: "Personal" } });
  fireEvent.click(save);
  await vi.waitFor(() => expect(testVault.lastSavedProfile()?.name).toBe("Personal"));

  fireEvent.click(screen.getByRole("button", { name: "Settings" }));
  fireEvent.click(screen.getByRole("button", { name: "Open profile menu" }));
  const menu = within(document.querySelector<HTMLElement>(".wallet-popover")!);
  for (const name of ["Main", "Spare", "Watched", "Add wallet"]) expect(menu.queryByText(name)).toBeNull();
  expect(menu.getByRole("button", { name: "Switch profile" })).toBeTruthy();
  expect(menu.getByRole("button", { name: "Lock profile" })).toBeTruthy();
  fireEvent.click(menu.getByRole("button", { name: "View profile" }));
  await screen.findByRole("heading", { level: 1, name: "Profile" });
  expect(screen.getByDisplayValue("Personal")).toBeTruthy();
});

test("Hide name and Hide balances are independent profile preferences shared by the menu and Settings", async () => {
  loadHeldProfile();
  const profile = { ...testVault.currentProfile("profile")!, avatarId: "avatar-01", backgroundId: "alpine" };
  testVault.seed({ userProfiles: [profile] });
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  const [address] = recordedAddresses();
  const amount = formatAmount(net, (await net.accounts.get(address)).balances[0]!.amount);
  render(<App />);
  await unlockFromChooser(profile.name);
  await screen.findByText(/^Read at block/, { selector: ".connection-note" });
  const wallets = () => fireEvent.click(screen.getByRole("button", { name: "Wallets" }));
  const menuSwitch = (name: string) => {
    const trigger = screen.getByRole("button", { name: "Open profile menu" });
    if (trigger.getAttribute("aria-expanded") !== "true") fireEvent.click(trigger);
    return within(document.querySelector<HTMLElement>(".wallet-popover")!).getByRole("switch", { name });
  };
  wallets();
  expect(walletGreeting().textContent).toContain(profile.name);
  expectGreetingPortrait("Frost");
  expect(walletGreeting().textContent).toContain(amount);
  expect(menuSwitch("Hide balances").getAttribute("aria-checked")).toBe("false");
  fireEvent.click(menuSwitch("Hide name"));
  await vi.waitFor(() => expect(testVault.currentProfile("profile")).toMatchObject({
    name: profile.name, avatarId: profile.avatarId, backgroundId: profile.backgroundId, hideName: true, hideBalances: false,
  }));
  expect(document.body.textContent).not.toContain(profile.name);
  expect(walletGreeting().textContent).not.toContain("TP");
  expect(walletGreeting().textContent).toContain(amount);
  expectGreetingPortrait("Frost");
  expect(screen.getByText("Main", { selector: ".wallet-card strong" })).toBeTruthy();
  expect(screen.getByText("Tracked", { selector: ".wallet-card strong" })).toBeTruthy();
  expect(document.querySelector(".wallet-backdrop-alpine")).toBeTruthy();

  fireEvent.click(menuSwitch("Hide balances"));
  await vi.waitFor(() => expect(testVault.currentProfile("profile")).toMatchObject({ hideName: true, hideBalances: true }));
  expect(walletGreeting().textContent).not.toContain(amount);
  expect(walletGreeting().textContent).toContain("••••");
  const cards = document.querySelectorAll(".wallet-card");
  expect(cards.length).toBeGreaterThan(0);
  for (const card of Array.from(cards)) {
    expect(card.querySelector("em")?.textContent).toBe("••••");
    expect(card.getAttribute("aria-label")).toContain("••••");
    expect(card.getAttribute("aria-label")).not.toContain(amount);
    expect(card.querySelector("em b")).toBeNull();
  }
  fireEvent.click(screen.getByRole("button", { name: "Settings" }));
  const settings = within(screen.getByRole("main"));
  const hideName = settings.getByRole("switch", { name: "Hide name" });
  expect(hideName.getAttribute("aria-checked")).toBe("true");
  expect(settings.getByRole("switch", { name: "Hide balances" }).getAttribute("aria-checked")).toBe("true");
  fireEvent.click(hideName);
  wallets();
  expect(walletGreeting().textContent).toContain(profile.name);
  expectGreetingPortrait("Frost");
  expect(walletGreeting().textContent).toContain("••••");
  expect(menuSwitch("Hide name").getAttribute("aria-checked")).toBe("false");
  expect(menuSwitch("Hide balances").getAttribute("aria-checked")).toBe("true");
});

test.each([99, 100])("profile capacity counts pending upgrades before setup (%i profiles)", async size => {
  const profile = (i: number): UserProfile => ({
    id: "p" + i, name: "Slot " + i, createdAt: "2026-01-01", network: PQ_NETWORK, currency: "USD",
    hideBalances: false, selectedWalletId: null, wallets: [], contacts: [],
  });
  testVault.seed({
    theme: "dark",
    userProfiles: Array.from({ length: size - 1 }, (_, i) => profile(i + 1)),
    legacyProfiles: [profile(0)],
  });
  render(<App />);
  const older = await screen.findByText("Slot 0");
  const create = screen.queryByText("Create profile", { selector: "button" });
  expect(Boolean(screen.queryByText("This device already has 100 profiles."))).toBe(size === 100);
  expect(Boolean(create)).toBe(size < 100);
  expect(screen.getByLabelText("Remove Slot 1")).toBeTruthy();
  if (size === 100) {
    fireEvent.click(older.closest("button")!);
    expect(await screen.findByRole("heading", { name: "Upgrade Slot 0" })).toBeTruthy();
  } else {
    fireEvent.click(create!);
    expect(await screen.findByLabelText(/^Profile name/)).toBeTruthy();
  }
  expect(testVault.mocks.create).not.toHaveBeenCalled();
});

test.each([99, 100])("wallet setup respects profile capacity before starting (%i wallets)", async size => {
  mocks.open.mockReturnValue(new Promise(() => {}));
  const [address] = recordedAddresses();
  const wallets = Array.from({ length: size }, (_, i) => ({
    id: i ? "watch" + i : "main", name: "Watch " + i, kind: "watch" as const, address, createdAt: "2026-01-01",
  }));
  loadProfileWallets(wallets);
  render(<App />);
  await unlockFromChooser("Test profile");
  const nav = within(await screen.findByRole("navigation", { name: "Main navigation" }));
  const room = size === 99;
  const notice = "This profile already has 100 wallets.";
  expect(Boolean(screen.queryByText(notice))).toBe(!room);
  const rail = within(screen.getByRole("complementary", { name: "Wallet shortcuts" }));
  expect(Boolean(rail.queryByText("Import wallet", { selector: "button" }))).toBe(room);
  fireEvent.click(nav.getByRole("button", { name: "Wallets" }));
  await screen.findByText("Watch 0", { selector: ".wallet-card strong" });
  expect(Boolean(screen.queryByText(notice))).toBe(!room);
  expect(Boolean(screen.queryByText("Add wallet", { selector: "button" }))).toBe(room);
  expect(screen.queryAllByText("Create wallet", { selector: "button" })).toHaveLength(room ? 2 : 0);
  expect(Boolean(screen.queryByText("Import wallet", { selector: "button" }))).toBe(room);
  fireEvent.click(screen.getByRole("button", { name: "Notifications" }));
  expect(Boolean(screen.queryByText("Track a wallet", { selector: "button" }))).toBe(room);
  expect(testVault.mocks.create).not.toHaveBeenCalled();
});

test("wallet cards preserve the full balance and emphasize only the whole units in both layouts", async () => {
  loadHeldProfile();
  const [held, tracked] = recordedAddresses();
  const amount = 725684301000000000001n;
  const { net: funded } = await recordedNetwork({ balances: { [held]: amount, [tracked]: 0n } });
  mocks.open.mockResolvedValue({ net: funded, nethash: funded.chain.nethash });
  try {
    render(<App />);
    await unlockFromChooser("Test profile");
    await screen.findByText(/^Read at block/, { selector: ".connection-note" });
    fireEvent.click(screen.getByRole("button", { name: "Wallets" }));
    for (const view of ["Grid view", "List view"]) {
      fireEvent.click(screen.getByRole("button", { name: view }));
      for (const [name, value] of [["Main", amount], ["Tracked", 0n]] as const) {
        const card = screen.getByText(name, { selector: ".wallet-card strong" }).closest("button")!;
        expect(card.querySelector("em")?.textContent).toBe(formatAmount(funded, value));
        expect(card.querySelector("em b")?.textContent).toBe(value === 0n ? "0" : "725");
        expect(card.getAttribute("aria-label")).toContain(formatAmount(funded, value));
      }
    }
  } finally {
    localStorage.removeItem(DEVICE_SETTINGS.walletLayout);
  }
});

test.each(["grid", "list"])("the final action in the %s layout opens the existing create flow", async layout => {
  loadHeldProfile();
  mocks.open.mockReturnValue(new Promise(() => {}));
  try {
    localStorage.setItem(DEVICE_SETTINGS.walletLayout, layout);
    render(<App />);
    await unlockFromChooser("Test profile");
    fireEvent.click(await screen.findByRole("button", { name: "Wallets" }));
    const index = document.querySelector<HTMLElement>(".wallet-card-" + layout)!;
    const create = within(index).getByRole("button", { name: "Create wallet" });
    expect(index.lastElementChild).toBe(create);
    expect(index.querySelectorAll(".wallet-card")).toHaveLength(2);
    expect(within(walletGreeting()).getByRole("button", { name: "Create wallet" })).toBeTruthy();
    fireEvent.click(create);
    expect(await screen.findByRole("heading", { name: "Save your recovery phrase" })).toBeTruthy();
  } finally {
    localStorage.removeItem(DEVICE_SETTINGS.walletLayout);
  }
});

test("the wallet index remembers its layout separately and opens the selected vote allocation", async () => {
  loadHeldProfile("tracked");
  const [held] = recordedAddresses();
  const split = Array.from({ length: 20 }, (_, i) => ({ validator: "maple" + String.fromCharCode(97 + i), basisPoints: 500 }));
  const get = net.accounts.get.bind(net.accounts);
  const reads = vi.spyOn(net.accounts, "get").mockImplementation(async address => {
    const info = await get(address);
    return { ...info, vote: address === held ? split : [], heartwood: { ...accountDetails(info), voteUnavailable: false } };
  });
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  try {
    localStorage.setItem(DEVICE_SETTINGS.contactLayout, "list");
    render(<App />);
    await unlockFromChooser("Test profile");
    await screen.findByText(/^Read at block/, { selector: ".connection-note" });
    fireEvent.click(screen.getByRole("button", { name: "Wallets" }));
    const count = reads.mock.calls.length;
    expect(screen.getByRole("button", { name: "Grid view" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByText("Not voting")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "List view" }));
    expect(document.querySelectorAll(".wallet-card-list .wallet-card")).toHaveLength(2);
    expect(localStorage.getItem(DEVICE_SETTINGS.walletLayout)).toBe("list");
    expect(reads).toHaveBeenCalledTimes(count);
    fireEvent.click(screen.getByRole("button", { name: /Voting for 20 validators/ }));
    const allocation = within(await screen.findByRole("list", { name: "Vote allocation" }));
    for (const entry of split) expect(allocation.getByText(entry.validator)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Voting" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "My wallets" }));
    expect(screen.getByRole("button", { name: "List view" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Grid view" }));
    expect(localStorage.getItem(DEVICE_SETTINGS.contactLayout)).toBe("list");
    expect(document.querySelectorAll(".wallet-card-grid .wallet-card")).toHaveLength(2);
  } finally {
    localStorage.removeItem(DEVICE_SETTINGS.walletLayout);
    localStorage.removeItem(DEVICE_SETTINGS.contactLayout);
  }
});

test("an omitted vote on a matching wallet shows the empty state and allows a first vote", async () => {
  loadHeldProfile();
  const { net } = await recordedNetwork();
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  render(<App />);
  await unlockFromChooser("Test profile");
  await screen.findByText(/^Read at block/, { selector: ".connection-note" });
  fireEvent.click(screen.getByRole("button", { name: "Wallets" }));
  expect(screen.getAllByText("Not voting")).toHaveLength(2);
  expect(screen.queryByText("Vote status unavailable")).toBeNull();
  fireEvent.click(screen.getByText("Main", { selector: ".wallet-card strong" }));
  expect(within(screen.getByRole("main")).getByRole("button", { name: "Start voting" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Voting" }));
  expect(screen.getByText("This wallet does not vote.")).toBeTruthy();
});

test("the wallet index never calls invalid vote data an empty vote", async () => {
  loadHeldProfile();
  const [held] = recordedAddresses();
  const { net: unknown } = await recordedNetwork({ overrides: { "/account/details": { address: held, ever_validator: false, vote: null } } });
  mocks.open.mockResolvedValue({ net: unknown, nethash: unknown.chain.nethash });
  render(<App />);
  await unlockFromChooser("Test profile");
  await screen.findByText(/^Read at block/, { selector: ".connection-note" });
  fireEvent.click(screen.getByRole("button", { name: "Wallets" }));
  expect(screen.getAllByText("Vote status unavailable")).toHaveLength(2);
  expect(screen.queryByText("Not voting")).toBeNull();
  fireEvent.click(screen.getByText("Main", { selector: ".wallet-card strong" }));
  const detail = within(screen.getByRole("main"));
  expect(detail.getByRole("button", { name: "Vote" })).toBeTruthy();
  expect(detail.queryByRole("button", { name: /^(Start voting|Change Vote)$/ })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Voting" }));
  expect(screen.getByText("Vote status unavailable")).toBeTruthy();
  expect(screen.queryByText("This wallet does not vote.")).toBeNull();
});

test("My wallets Total balance counts the recovery-phrase wallet only, not the tracked address, and says so", async () => {
  loadHeldProfile();
  const [held, tracked] = recordedAddresses();
  const trackedAmount = 5n * 10n ** 18n;
  const { net: funded } = await recordedNetwork({ balances: { [tracked]: trackedAmount } });
  mocks.open.mockResolvedValue({ net: funded, nethash: funded.chain.nethash });
  const heldAmount = (await funded.accounts.get(held)).balances[0]!.amount;
  render(<App />);
  await unlockFromChooser("Test profile");
  await screen.findByText(/^Read at block/, { selector: ".connection-note" });
  fireEvent.click(screen.getByRole("button", { name: "Wallets" }));
  const total = within(walletGreeting()).getByText("Total balance", { exact: false }).querySelector("strong")!;
  expect(total.textContent).toBe(formatAmount(funded, heldAmount));
  expect(total.textContent).not.toBe(formatAmount(funded, heldAmount + trackedAmount));
  expect(walletGreeting().textContent).toContain("Tracked addresses are not counted.");
  // The tracked wallet's own card still shows its own balance.
  expect(document.body.textContent).toContain(formatAmount(funded, trackedAmount));
});

test("Settings lists the profile's wallets, and its subtitle names wallets", async () => {
  loadSettingsProfile([mainNested()]);
  mocks.open.mockReturnValue(new Promise(() => {}));
  const wallets = await openSettings();
  expect(screen.getByText("Preferences, privacy, security, local data, and wallets.")).toBeTruthy();
  expect(wallets.getAllByRole("heading", { level: 3 }).map(heading => heading.firstChild?.textContent)).toEqual(["Main", "Spare", "Watched"]);
  expect(wallets.getAllByRole("heading", { level: 4 }).map(heading => heading.firstChild?.textContent)).toEqual(["Main 1"]);
  expect(wallets.getByRole("heading", { level: 3, name: "Main, In use" })).toBeTruthy();
});

test("Use on a wallet's line makes it the one in use, stays on Settings, and moves focus to its heading", async () => {
  loadSettingsProfile();
  mocks.open.mockReturnValue(new Promise(() => {}));
  const wallets = await openSettings();
  fireEvent.click(wallets.getByRole("button", { name: "Use, Spare" }));
  await vi.waitFor(() => expect(savedSelection("spare")).toBe(true));
  expect(screen.getByRole("heading", { name: "Settings", level: 1 })).toBeTruthy();
  const heading = wallets.getByRole("heading", { level: 3, name: "Spare, In use" });
  expect(document.activeElement).toBe(heading);
  expect(wallets.getByRole("button", { name: "Use, Main" })).toBeTruthy();
  expect(testVault.lastSavedProfile()?.selectedWalletId).toBe("spare");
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
  expect(testVault.lastSavedProfile()?.selectedWalletId).toBe("watched");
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

test("a wallet added from Wallets appears in Settings as the one in use", async () => {
  loadSettingsProfile();
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  await openSettings();
  await screen.findByRole("button", { name: /^Connection status: ?Live$/ });
  fireEvent.click(screen.getByRole("button", { name: "Wallets" }));
  fireEvent.click(screen.getByRole("button", { name: "Add wallet" }));
  fireEvent.click(await screen.findByRole("button", { name: /^Track an address/ }));
  fireEvent.change(await screen.findByLabelText(/^Wallet name/), { target: { value: "Followed" } });
  fireEvent.change(screen.getByLabelText(/^Address(?! index)/), { target: { value: recordedAddresses()[1] } });
  fireEvent.click(screen.getByRole("button", { name: /Save address/ }));
  fireEvent.click(await screen.findByRole("button", { name: /Done/ }));
  fireEvent.click(screen.getByRole("button", { name: "Settings" }));
  const wallets = within(await screen.findByRole("region", { name: "Wallets" }));
  expect(wallets.getByRole("heading", { level: 3, name: "Followed, Tracking" })).toBeTruthy();
  expect(wallets.getByRole("button", { name: "Use, Main" })).toBeTruthy();
});

test("a profile without a wallet shows no Wallets section in Settings, and one with a wallet does", async () => {
  testVault.seed(emptyState());
  mocks.open.mockReturnValue(new Promise(() => {}));
  render(<App />);
  await unlockFromChooser("Empty profile");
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

test("Open wallet in Settings leads to the requested address and does not offer Receive for an unreadable one", async () => {
  const [recorded] = recordedAddresses();
  loadSettingsProfile([{ id: "odd", name: "Odd", kind: "phrase", address: recorded + recorded.slice(0, 12), index: 0, createdAt: "2026-01-01" }]);
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  const list = await openSettings();
  await screen.findByRole("button", { name: /^Connection status: ?Live$/ });
  expect(list.queryByRole("button", { name: /^(Receive|Send), / })).toBeNull();
  expect(list.getByRole("button", { name: "Open wallet, Spare" })).toBeTruthy();
  fireEvent.click(list.getByRole("button", { name: "Open wallet, Odd" }));
  const detail = (await screen.findByRole("heading", { name: "Odd", level: 2 })).closest<HTMLElement>(".wallet-detail-shell")!;
  expect(detail.querySelector(".wallet-band-address code")?.textContent).toBe(recorded + recorded.slice(0, 12));
  expect(within(detail).getByText("Not an address of this network")).toBeTruthy();
  expect(within(detail).queryByRole("button", { name: "Receive" })).toBeNull();
  await vi.waitFor(() => expect(savedSelection("odd")).toBe(true));
});

test("while the identity pinned on first contact is being saved, Open wallet and Use on a line change nothing and open nothing", async () => {
  loadSettingsProfile();
  let answer!: () => void;
  mocks.open.mockReturnValue(new Promise(resolve => { answer = () => resolve({ net, nethash: net.chain.nethash }); }));
  let finishPin: (() => void) | undefined;
  const defaultSave = testVault.mocks.save.getMockImplementation()!;
  testVault.mocks.save.mockImplementation(async (profile: UserProfile) => {
    if (!finishPin && profile.network.nethash) {
      await new Promise<void>(resolve => { finishPin = resolve; });
    }
    return defaultSave(profile);
  });
  const list = await openSettings();
  answer();
  await vi.waitFor(() => expect(finishPin).toBeDefined());
  fireEvent.click(list.getByRole("button", { name: "Open wallet, Spare" }));
  fireEvent.click(list.getByRole("button", { name: "Use, Spare" }));
  expect(screen.getByRole("heading", { name: "Settings", level: 1 })).toBeTruthy();
  expect(document.querySelector(".wallet-detail-shell")).toBeNull();
  finishPin!();
  await screen.findByRole("button", { name: /^Connection status: ?Live$/ });
  expect(screen.getByRole("heading", { name: "Settings", level: 1 })).toBeTruthy();
  expect(savedSelection("spare")).toBe(false);
  expect(list.getByRole("heading", { level: 3, name: "Main, In use" })).toBeTruthy();
});

/** The wallets of the last save, by id and name. */
const lastSavedWallets = () => (testVault.lastSavedProfile()?.wallets ?? []).map(wallet => [wallet.id, wallet.name]);

/** Renames from the open rename flow to `name`, and returns to Settings with Done. */
async function renameTo(name: string) {
  fireEvent.change(await screen.findByLabelText(/^Wallet name/), { target: { value: name } });
  fireEvent.click(screen.getByRole("button", { name: /Save name/ }));
  await screen.findByText("Wallet renamed.");
  fireEvent.click(screen.getByRole("button", { name: /Done/ }));
  return within(await screen.findByRole("region", { name: "Wallets" }));
}

/** On Delete this wallet's confirmation: enters profile password if required, confirms, and returns to Settings with Done. */
async function finishDeletion() {
  const passwordField = screen.queryByLabelText<HTMLInputElement>(/^Profile password/);
  if (passwordField) fireEvent.change(passwordField, { target: { value: TEST_PASSWORD } });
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

test("deleting one wallet preserves pending send warnings for other wallets and networks", async () => {
  const [main, spare] = loadSettingsProfile();
  mocks.open.mockReturnValue(new Promise(() => {}));
  const list = await openSettings();
  const otherChain = { ...warningChain, genesisHash: "cd".repeat(32) };
  holdUnresolved(main.address, "pending", warningChain);
  holdUnresolved(spare.address, "other network", otherChain);
  fireEvent.click(list.getByRole("button", { name: "Delete wallet, Spare" }));
  await confirmDeletion();
  expect(lastSavedWallets()).toEqual([["main", "Main"], ["watched", "Watched"]]);
  expect(unresolvedSend(main.address, warningChain)).toBe("pending");
  expect(unresolvedSend(spare.address, otherChain)).toBe("other network");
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
  loadSettingsProfile([{ id: "twin", name: "Main", kind: "phrase", ...keyOf(nextPhrase(), 0), index: 0, createdAt: "2026-01-01" }]);
  mocks.open.mockReturnValue(new Promise(() => {}));
  let list = await openSettings();
  const removes = list.getAllByRole("button", { name: /^Delete wallet, Main · Wallet \d+$/ });
  expect(removes).toHaveLength(2);
  expect(list.getByRole("button", { name: "Delete wallet, Main · Wallet 1" })).toBeTruthy();
  fireEvent.click(list.getByRole("button", { name: "Delete wallet, Main · Wallet 4" }));
  list = await confirmDeletion();
  expect(list.getByRole("button", { name: "Delete wallet, Main" })).toBeTruthy();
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
  testVault.seed({ theme: "dark", userProfiles: [{ id: "profile", name: "Test profile", createdAt: "2026-01-01", network: PQ_NETWORK, currency: "USD", hideBalances: false, selectedWalletId: "main",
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
  fireEvent.change(screen.getByLabelText(/^Profile password/), { target: { value: TEST_PASSWORD } });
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
  fireEvent.click(screen.getByRole("button", { name: "Profile" }));
  fireEvent.click(screen.getByRole("button", { name: "Customize" }));
  await screen.findByRole("heading", { level: 1, name: "Profile appearance" });
  exitFlow();
  fireEvent.click(screen.getByRole("button", { name: "Settings" }));
  list = within(await screen.findByRole("region", { name: "Wallets" }));
  await act(() => new Promise(resolve => setTimeout(resolve, 50)));
  expect(document.activeElement).not.toBe(spare());

  // A line's flow replaced by Add wallet from Wallets, then that flow's exit.
  fireEvent.click(list.getByRole("button", { name: "Rename, Spare" }));
  await screen.findByLabelText(/^Wallet name/);
  fireEvent.click(screen.getByRole("button", { name: "Wallets" }));
  fireEvent.click(screen.getByRole("button", { name: "Add wallet" }));
  await screen.findByRole("button", { name: /^Track an address/ });
  exitFlow();
  fireEvent.click(screen.getByRole("button", { name: "Settings" }));
  list = within(await screen.findByRole("region", { name: "Wallets" }));
  await act(() => new Promise(resolve => setTimeout(resolve, 50)));
  expect(document.activeElement).not.toBe(spare());
});

test("focus does not return to a line whose flow the inactivity lock closed, once unlocked again", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    loadSettingsProfile();
    mocks.open.mockReturnValue(new Promise(() => {}));
    let list = await openSettings();
    holdKey("key");
    fireEvent.click(list.getByRole("button", { name: "Rename, Spare" }));
    await screen.findByLabelText(/^Wallet name/);
    await idleUntilLocked();
    expect(await screen.findByRole("button", { name: "Unlock profile" })).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/^Profile password/), { target: { value: TEST_PASSWORD } });
    fireEvent.click(screen.getByRole("button", { name: "Unlock profile" }));
    list = within(await screen.findByRole("region", { name: "Wallets" }));
    await act(() => vi.advanceTimersByTimeAsync(50));
    expect(document.activeElement).not.toBe(list.getByRole("heading", { level: 3, name: /^Spare/ }));
  } finally { lockAll(); vi.useRealTimers(); }
});

/** The description of Recovery phrase on a wallet's line. */
const ROW_REVEAL = "Asks for your profile password, then shows its words on this screen only. If this device cannot read its stored copy, it says so instead.";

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
    { id: "spare", name: "Spare", kind: "phrase", ...keyOf(nextPhrase(), 0), index: 0, createdAt: "2026-01-01" },
    { id: "watched", name: "Watched", kind: "watch", address: watched, createdAt: "2026-01-01" },
    { id: "main-1", name: "Main 1", kind: "phrase", ...keyOf(main.phrase, 1), index: 1, firstAddress: main.address, createdAt: "2026-01-01" },
  ]);
}

/** Waits until every line's offer has settled: each phrase wallet's keystore read has answered. */
async function offersSettled() {
  await vi.waitFor(() => expect(stores.load).toHaveBeenCalledTimes(3));
  await act(() => new Promise(resolve => setTimeout(resolve, 50)));
}

test("Recovery phrase on a line opens the reveal of that line's wallet, not the one in use", async () => {
  loadKeystoreSettings();
  mocks.open.mockReturnValue(new Promise(() => {}));
  const list = await openSettings();
  fireEvent.click(list.getByRole("button", { name: "Use, Spare" }));
  await vi.waitFor(() => expect(savedSelection("spare")).toBe(true));
  await offersSettled();
  const button = list.getByRole("button", { name: "Recovery phrase, Main", description: ROW_REVEAL });
  expect(button.querySelector("svg")?.classList.contains("lucide-file-key")).toBe(true);
  fireEvent.click(button);
  expect(await screen.findByRole("heading", { name: "Recovery phrase of Main", level: 1 })).toBeTruthy();
  expect(await screen.findByLabelText(/^Profile password/)).toBeTruthy();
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

  // Control: a read of Main 1's own keystore that fails offers it on Main 1's line, and submit surfaces the error.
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
  expect(screen.getByRole("heading", { name: "Recovery phrase of Main 1", level: 1 })).toBeTruthy();
  fireEvent.change(await screen.findByLabelText(/^Profile password/), { target: { value: TEST_PASSWORD } });
  fireEvent.click(screen.getByRole("button", { name: REVEAL }));
  expect((await screen.findByRole("alert")).textContent).toBe("The stored keystore could not be read.");
});

test("the browser preview never offers Recovery phrase in Settings and reads no keystore", async () => {
  loadKeystoreSettings(false);
  mocks.open.mockReturnValue(new Promise(() => {}));
  const list = await openSettings();
  await act(() => new Promise(resolve => setTimeout(resolve, 50)));
  expect(list.queryAllByRole("button", { name: /^Recovery phrase/ })).toEqual([]);
  expect(stores.load).not.toHaveBeenCalled();
});

test("from Settings, Done takes the words off and returns focus to the line, and Lock profile takes them off before it returns", () => withFocus(async () => {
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
    fireEvent.click(screen.getByRole("button", { name: "Open profile menu" }));
    fireEvent.click(screen.getByRole("button", { name: "Lock profile" }));
    await vi.waitFor(() => expect(seen.length).toBeGreaterThan(0));
  } finally { stop(); }
  expect(seen[0]).toBe(0);
  expect(phraseWords()).toEqual([]);
  expect(await screen.findByRole("button", { name: "Unlock profile" })).toBeTruthy();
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
    expect(await screen.findByRole("button", { name: "Unlock profile" })).toBeTruthy();
  } finally { vi.useRealTimers(); }
  cleanup();

  stores.load.mockClear();
  loadKeystoreSettings();
  mocks.open.mockReturnValue(new Promise(() => {}));
  const again = await openSettings();
  await offersSettled();
  fireEvent.click(again.getByRole("button", { name: "Recovery phrase, Main" }));
  await enterRevealPassword();
  fireEvent.click(screen.getByRole("button", { name: "Open profile menu" }));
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
  const savedWords = () => testVault.mocks.save.mock.calls.some(([profile]) => {
    const text = JSON.stringify(profile);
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

/** A flow beside the app that asks the inactivity lock to keep its screen (e.g. sent tx result). */
function Keeping() {
  useOnLock("keep");
  return null;
}

test("the inactivity lock closes the vault even on a transaction result and warns against repeating it", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    mocks.open.mockReturnValue(new Promise(() => {}));
    render(<><App /><Keeping /></>);
    await unlockFromChooser("Test profile");
    await screen.findByRole("button", { name: "Settings" });
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    await screen.findByRole("region", { name: "Security" });
    holdKey("wallet");
    window.dispatchEvent(new Event("pointerdown"));
    await vi.advanceTimersByTimeAsync(lockMs(5) + 1000);
    expect(isHeld("wallet")).toBe(false);
    expect(await screen.findByText(/Check Activity before repeating a transaction/)).toBeTruthy();
    expect(testVault.isUnlocked()).toBe(false);
  } finally { lockAll(); vi.useRealTimers(); }
});

test("creating a profile lands on un-blurred Overview and clicking Create wallet loads Backup with no lock error", async () => {
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  testVault.seed({ theme: "dark", userProfiles: [] });
  render(<App />);
  await createProfile("Skipper");
  const offer = within(await screen.findByRole("region", { name: "You haven't added a wallet yet" }));
  fireEvent.click(offer.getByRole("button", { name: "Create wallet" }));
  fireEvent.click(await screen.findByRole("button", { name: COVER }));
  const list = await screen.findByRole("list", { name: "Recovery phrase" });
  expect(list.querySelectorAll(".phrase-word")).toHaveLength(24);
  expect(screen.queryByRole("alert")).toBeNull();
});

test.each(["success", "refused", "locked", "unknown", "left", "new session"] as const)(
  "the password change result belongs to the original locked profile (%s)", async outcome => {
    mocks.open.mockReturnValue(new Promise(() => {}));
    let finish!: () => void;
    testVault.mocks.changePassword.mockImplementationOnce(async () => {
      await new Promise<void>(resolve => { finish = resolve; });
      if (outcome === "refused") throw new PqError("WrongPassword", "Declined");
      if (outcome === "locked") throw toPqError({ code: "VaultLocked" });
      if (outcome === "unknown") throw new Error("Unconfirmed result");
    });
    render(<App />);
    await unlockFromChooser("Test profile");
    fireEvent.click(await screen.findByRole("button", { name: "Settings" }));
    const security = within(await screen.findByRole("region", { name: "Security" }));
    fireEvent.click(security.getByRole("button", { name: "Change profile password" }));
    const next = TEST_PASSWORD + "a1";
    fireEvent.change(await screen.findByLabelText("Current password"), { target: { value: TEST_PASSWORD } });
    fireEvent.change(screen.getByLabelText(/^New password/), { target: { value: next } });
    fireEvent.change(screen.getByLabelText(/^Confirm new password/), { target: { value: next } });
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: "Change password" }));
    await vi.waitFor(() => expect(finish).toBeDefined());
    const systemLock = () => act(async () => { system.configure.mock.calls.at(-1)![1](); });
    await systemLock();
    await screen.findByRole("button", { name: "Unlock profile" });
    const stale = outcome === "left" || outcome === "new session";
    if (stale) {
      fireEvent.click(screen.getByRole("button", { name: "Switch profile" }));
      if (outcome === "new session") {
        await unlockFromChooser("Test profile");
        await systemLock();
      } else {
        fireEvent.click(await screen.findByText("Test profile"));
      }
      await screen.findByRole("button", { name: "Unlock profile" });
    }
    await act(async () => { finish(); });
    expect(testVault.isUnlocked()).toBe(false);
    expect(testVault.mocks.changePassword).toHaveBeenCalledTimes(1);
    expect(document.body.textContent).not.toContain(next);
    const message = outcome === "unknown" ? "The password change could not be confirmed."
      : outcome === "refused" || outcome === "locked" ? "Your profile password did not change." : "Your profile password changed. Use the new password.";
    if (stale) expect(document.body.textContent).not.toContain(message);
    else {
      const notice = screen.getByText(/Profile locked because the device/);
      expect(notice.textContent).toContain(message);
      expect(notice.textContent).not.toContain("Test profile");
    }
  },
);

test("Settings Security Change profile password rotates the vault password and requires the new password after locking", async () => {
  mocks.open.mockReturnValue(new Promise(() => {}));
  render(<App />);
  await unlockFromChooser("Test profile");
  fireEvent.click(await screen.findByRole("button", { name: "Settings" }));
  const security = within(await screen.findByRole("region", { name: "Security" }));
  fireEvent.click(security.getByRole("button", { name: "Change profile password" }));

  fireEvent.change(await screen.findByLabelText("Current password"), { target: { value: TEST_PASSWORD } });
  fireEvent.change(screen.getByLabelText(/^New password/), { target: { value: "rotated-profile-pass-1" } });
  fireEvent.change(screen.getByLabelText(/^Confirm new password/), { target: { value: "rotated-profile-pass-1" } });
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(screen.getByRole("button", { name: "Change password" }));

  await screen.findByRole("heading", { name: "Your profile password changed.", level: 3 });
  expect(testVault.mocks.changePassword).toHaveBeenCalledWith("profile", TEST_PASSWORD, "rotated-profile-pass-1");
  fireEvent.click(screen.getByRole("button", { name: "Done" }));

  const securityAgain = within(await screen.findByRole("region", { name: "Security" }));
  fireEvent.click(securityAgain.getByRole("button", { name: "Lock profile" }));

  const unlockInput = await screen.findByLabelText<HTMLInputElement>(/^Profile password/);
  fireEvent.change(unlockInput, { target: { value: TEST_PASSWORD } });
  fireEvent.click(screen.getByRole("button", { name: "Unlock profile" }));
  await vi.waitFor(() => expect(screen.getByRole("alert").textContent).toBe("That password did not unlock this profile."));

  fireEvent.change(unlockInput, { target: { value: "rotated-profile-pass-1" } });
  fireEvent.click(screen.getByRole("button", { name: "Unlock profile" }));
  await screen.findByRole("region", { name: "Security" });
});

test.each(["open", "leave", "switch", "reopen", "lock", "unmount"] as const)(
  "metadata confirmation belongs to the original screen and session (%s)", async mode => {
    mocks.open.mockReturnValue(new Promise(() => {}));
    let finish!: () => void;
    testVault.mocks.verify.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
    const create = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:sample");
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    const revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    try {
      const app = render(<App />);
      await unlockFromChooser("Test profile");
      fireEvent.click(await screen.findByRole("button", { name: "Settings" }));
      fireEvent.click(await screen.findByRole("button", { name: "Export metadata" }));
      const field = await screen.findByLabelText<HTMLInputElement>(/^Profile password/);
      fireEvent.change(field, { target: { value: TEST_PASSWORD } });
      fireEvent.click(screen.getByRole("button", { name: "Export metadata" }));
      await vi.waitFor(() => expect(finish).toBeDefined());

      if (mode === "leave") fireEvent.click(screen.getByRole("button", { name: "Wallets" }));
      if (mode === "switch" || mode === "reopen") {
        fireEvent.click(screen.getByRole("button", { name: "Open profile menu" }));
        const menu = within(document.querySelector(".wallet-popover") as HTMLElement);
        fireEvent.click(menu.getByRole("button", { name: /Switch profile/ }));
        await screen.findByText("Test profile");
        if (mode === "reopen") await unlockFromChooser("Test profile");
      }
      if (mode === "lock") {
        await act(async () => { system.configure.mock.calls.at(-1)![1](); });
        await screen.findByRole("button", { name: "Unlock profile" });
      }
      if (mode === "unmount") app.unmount();
      expect(field.isConnected).toBe(mode === "open");
      await act(async () => { finish(); });
      const expected = mode === "open" ? 1 : 0;
      expect(create).toHaveBeenCalledTimes(expected);
      expect(click).toHaveBeenCalledTimes(expected);
      if (!expected) expect(screen.queryByText(/Download requested/)).toBeNull();
    } finally {
      create.mockRestore();
      click.mockRestore();
      revoke.mockRestore();
    }
  },
);

test.each(["request", "object URL", "click"] as const)("metadata download initiation handles %s", async stage => {
  mocks.open.mockReturnValue(new Promise(() => {}));
  const create = vi.spyOn(URL, "createObjectURL").mockImplementation(() => {
    if (stage === "object URL") throw new Error("private detail");
    return "blob:sample";
  });
  const revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {
    if (stage === "click") throw new Error("private detail");
  });
  try {
    render(<App />);
    await unlockFromChooser("Test profile");
    fireEvent.click(await screen.findByRole("button", { name: "Settings" }));
    fireEvent.click(await screen.findByRole("button", { name: "Export metadata" }));
    const input = await screen.findByLabelText<HTMLInputElement>(/^Profile password/);
    fireEvent.change(input, { target: { value: TEST_PASSWORD } });
    fireEvent.click(screen.getByRole("button", { name: "Export metadata" }));
    const requested = "Download requested. Check your downloads for the metadata file.";
    if (stage === "request") {
      await screen.findByText(requested);
      expect(screen.queryByLabelText(/^Profile password/)).toBeNull();
      await vi.waitFor(() => expect(revoke).toHaveBeenCalledWith("blob:sample"), { timeout: 2500 });
    } else {
      await screen.findByText("Could not start the download. Please try again.");
      expect(input.value).toBe("");
      expect(input.disabled).toBe(false);
      expect(screen.queryByText(requested)).toBeNull();
      expect(document.body.textContent).not.toContain("private detail");
    }
    expect(create).toHaveBeenCalledTimes(1);
    expect(click).toHaveBeenCalledTimes(stage === "object URL" ? 0 : 1);
    expect(revoke).toHaveBeenCalledTimes(stage === "object URL" ? 0 : 1);
  } finally {
    create.mockRestore();
    revoke.mockRestore();
    click.mockRestore();
  }
});

test("Settings Local data Export metadata requires the profile password and exports only the active unlocked profile", async () => {
  mocks.open.mockReturnValue(new Promise(() => {}));
  const [address, second] = recordedAddresses();
  testVault.seed({
    theme: "dark",
    userProfiles: [
      { id: "profile", name: "Active profile", createdAt: "2026-01-01", network: PQ_NETWORK, currency: "USD", hideBalances: false, selectedWalletId: "w1", wallets: [{ id: "w1", name: "Watched", kind: "watch", address, createdAt: "2026-01-01" }], contacts: [] },
      { id: "sibling", name: "Secret sibling", createdAt: "2026-01-01", network: PQ_NETWORK, currency: "USD", hideBalances: false, selectedWalletId: "w2", wallets: [{ id: "w2", name: "Sibling wallet", kind: "watch", address: second, createdAt: "2026-01-01" }], contacts: [] },
    ],
  });

  const exportedBlobs: Blob[] = [];
  const createObjectURL = vi.spyOn(URL, "createObjectURL").mockImplementation((blob: Blob | MediaSource) => {
    exportedBlobs.push(blob as Blob);
    return "blob:export-test";
  });
  const revokeObjectURL = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  const anchorClick = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});

  try {
    render(<App />);
    await unlockFromChooser("Active profile");
    fireEvent.click(await screen.findByRole("button", { name: "Settings" }));
    fireEvent.click(await screen.findByRole("button", { name: "Export metadata" }));

    const field = await screen.findByLabelText<HTMLInputElement>(/^Profile password/);
    fireEvent.change(field, { target: { value: "wrong-export-password" } });
    fireEvent.click(screen.getByRole("button", { name: "Export metadata" }));
    await vi.waitFor(() => expect(screen.getByRole("alert").textContent).toBe("That password did not unlock this profile."));
    expect(exportedBlobs).toHaveLength(0);

    fireEvent.change(field, { target: { value: TEST_PASSWORD } });
    fireEvent.click(screen.getByRole("button", { name: "Export metadata" }));
    await vi.waitFor(() => expect(exportedBlobs).toHaveLength(1));

    const payload = JSON.parse(await exportedBlobs[0].text()) as { version: number; profile: UserProfile };
    expect(payload.version).toBe(3);
    expect(payload.profile.name).toBe("Active profile");
    expect(JSON.stringify(payload)).not.toContain("Secret sibling");
    expect(JSON.stringify(payload)).not.toContain(second);
  } finally {
    createObjectURL.mockRestore();
    revokeObjectURL.mockRestore();
    anchorClick.mockRestore();
  }
});

test("changing from a tracked wallet to a signing wallet exposes Send and Burn only for the chosen signer", async () => {
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  const [trackedAddress, signingAddress] = recordedAddresses();
  testVault.seed({
    theme: "dark",
    userProfiles: [{
      id: "profile",
      name: "Mixed profile",
      createdAt: "2026-01-01",
      network: { ...PQ_NETWORK, nethash: net.chain.nethash },
      currency: "USD",
      hideBalances: false,
      selectedWalletId: "watch-1",
      wallets: [
        { id: "watch-1", name: "Treasury Watch", kind: "watch", address: trackedAddress, createdAt: "2026-01-01" },
        { id: "sign-1", name: "Main Signer", kind: "phrase", address: signingAddress, publicKey: "ab".repeat(8), index: 0, createdAt: "2026-01-01" },
      ],
      contacts: [],
    }],
  });

  render(<App />);
  await unlockFromChooser("Mixed profile");
  await screen.findByRole("button", { name: /^Connection status: ?Live$/ });
  const tracked = await openWalletActions("Treasury Watch");
  for (const name of ["Send", "Burn", "Vote", "Start voting", "Change Vote", "Account keys", "Swap", "Locks"]) expect(tracked.queryByRole("button", { name })).toBeNull();
  expect(tracked.getByRole("button", { name: "Names" })).toBeTruthy();
  expect(tracked.getByRole("button", { name: "Receive" })).toBeTruthy();
  expect(screen.queryByLabelText("Recipient address")).toBeNull();
  fireEvent.click(tracked.getByRole("button", { name: "My wallets" }));
  fireEvent.click((await screen.findByText("Main Signer", { selector: ".wallet-card strong" })).closest("button")!);
  const signer = within((await screen.findByRole("heading", { name: "Main Signer", level: 2 })).closest<HTMLElement>(".wallet-detail-shell")!);
  expect(document.querySelector(".wallet-band-address code")?.textContent).toBe(signingAddress);
  await vi.waitFor(() => expect(savedSelection("sign-1")).toBe(true));
  fireEvent.click(signer.getByRole("button", { name: "More wallet actions" }));
  expect(signer.getByRole("button", { name: "Burn" })).toBeTruthy();
  fireEvent.click(signer.getByRole("button", { name: "Send" }));
  await screen.findByLabelText("Recipient address");
  expect(testVault.lastSavedProfile()?.selectedWalletId).toBe("sign-1");
  fireEvent.click(screen.getByRole("button", { name: "Back to wallet" }));
  expect(await screen.findByRole("heading", { name: "Main Signer", level: 2 })).toBeTruthy();
  expect(document.querySelector(".wallet-band-address code")?.textContent).toBe(signingAddress);
});

test("the tracked wallet can read Names but must explicitly choose a signing wallet before registering a name", async () => {
  loadHeldProfile("tracked");
  const { props } = testOperationScreen({});
  props.operations.identity.mockResolvedValue({ name: null, vote: [], validator: false, nonce: 0n });
  operationsOf.fake = () => props.operations;
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  render(<App />);
  await unlockFromChooser("Test profile");
  await screen.findByText(/^Read at block/, { selector: ".connection-note" });
  const detail = await chooseFromWallets("Tracked");
  fireEvent.click(detail.getByRole("button", { name: "Names" }));
  const prompt = within(await screen.findByRole("region", { name: "Signing wallet required to manage names" }));
  expect(prompt.getByText("Tracked is view-only")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Register a name" })).toBeNull();
  expect(savedSelection("held")).toBe(false);
  fireEvent.click(prompt.getByRole("button", { name: "Use Main" }));
  await screen.findByRole("heading", { name: "Main", level: 2 });
  await vi.waitFor(() => expect(savedSelection("held")).toBe(true));
  fireEvent.click(screen.getByRole("button", { name: "Names" }));
  await screen.findByRole("button", { name: "Register a name" });
  expect(screen.queryByRole("region", { name: "Signing wallet required to manage names" })).toBeNull();
});

test("a scoped overview opens the displayed wallet even when a different wallet was previously selected", async () => {
  loadHeldProfile();
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  render(<App />);
  await unlockFromChooser("Test profile");
  await screen.findByText(/^Read at block/, { selector: ".connection-note" });
  fireEvent.click(screen.getByRole("button", { name: "Showing All wallets, choose a wallet" }));
  const menu = within(await screen.findByRole("group", { name: "Wallets" }));
  fireEvent.click(menu.getByRole("button", { name: /^Tracked/ }));
  expect(screen.queryByRole("button", { name: "View wallets" })).toBeNull();
  expect(savedSelection("tracked")).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "Open wallet" }));
  const detail = (await screen.findByRole("heading", { name: "Tracked", level: 2 })).closest<HTMLElement>(".wallet-detail-shell")!;
  expect(detail.querySelector(".wallet-band-address code")?.textContent).toBe(recordedAddresses()[1]);
  expect(within(detail).queryByRole("button", { name: "Send" })).toBeNull();
  await vi.waitFor(() => expect(savedSelection("tracked")).toBe(true));
});

test.each([false, true])("a legacy v2 upgrade updates the chooser even if interrupted by a lock (%s)", async interrupted => {
  mocks.open.mockReturnValue(new Promise(() => {}));
  const [address] = recordedAddresses();
  testVault.seed({
    theme: "dark",
    userProfiles: [],
    legacyProfiles: [{
      id: "legacy-1",
      name: "Old Profile",
      createdAt: "2026-01-01",
      network: PQ_NETWORK,
      currency: "USD",
      hideBalances: false,
      selectedWalletId: "w1",
      wallets: [{ id: "w1", name: "Watched", kind: "watch", address, createdAt: "2026-01-01" }],
      contacts: [],
    }],
  });

  if (interrupted) {
    const migrate = testVault.mocks.migrateBegin.getMockImplementation()!;
    testVault.mocks.migrateBegin.mockImplementationOnce(async (...args) => ({
      ...await migrate(...args), remainingLegacyWalletIds: ["w1"],
    }));
  }
  render(<App />);
  expect(await screen.findByText("Upgrade needed")).toBeTruthy();
  fireEvent.click(screen.getByText("Old Profile").closest("button")!);

  await screen.findByRole("heading", { name: "Upgrade Old Profile", level: 1 });
  fireEvent.change(screen.getByLabelText(/^Profile password/), { target: { value: "upgraded-profile-pass-1" } });
  fireEvent.change(screen.getByLabelText(/^Confirm profile password/), { target: { value: "upgraded-profile-pass-1" } });
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(screen.getByRole("button", { name: "Set profile password" }));

  if (interrupted) {
    await screen.findByRole("button", { name: "Skip for now" });
    await act(async () => { system.configure.mock.calls.at(-1)![1](); });
    expect(testVault.isUnlocked()).toBe(false);
    expect(screen.queryByText("Upgrade needed")).toBeNull();
    fireEvent.click(screen.getByText("Old Profile").closest("button")!);
    await screen.findByRole("button", { name: "Unlock profile" });
    return;
  }
  await screen.findByRole("navigation", { name: "Main navigation" });
  expect(testVault.mocks.migrateBegin).toHaveBeenCalledWith("legacy-1", "upgraded-profile-pass-1");

  // Returning to chooser shows the profile upgraded with no Upgrade needed badge
  fireEvent.click(screen.getByRole("button", { name: "Open profile menu" }));
  fireEvent.click(within(document.querySelector(".wallet-popover") as HTMLElement).getByRole("button", { name: /Switch profile/ }));
  await screen.findByText("Old Profile");
  expect(screen.queryByText("Upgrade needed")).toBeNull();
});

test("an auto-save refused after a disk change explains how to reopen the profile and leaves the saved preference alone", async () => {
  mocks.open.mockReturnValue(new Promise(() => {}));
  render(<App />);
  await unlockFromChooser();
  fireEvent.click(await screen.findByRole("button", { name: "Settings" }));
  testVault.mocks.save.mockRejectedValueOnce(toPqError({ code: "VaultChanged" }));
  fireEvent.click(screen.getByRole("switch", { name: "Hide balances" }));
  await screen.findByText("Could not save local wallet data: The wallet data changed in another window. Lock and open this profile again.");
  const attempted = testVault.lastSavedProfile()!;
  expect(attempted.hideBalances).toBe(true);
  expect(testVault.currentProfile(attempted.id)?.hideBalances).toBe(false);
});

test("manual Lock profile flushes pending queued vault saves before locking", async () => {
  mocks.open.mockReturnValue(new Promise(() => {}));
  render(<App />);
  await unlockFromChooser("Test profile");
  fireEvent.click(await screen.findByRole("button", { name: "Settings" }));

  let resolveSave!: () => void;
  const order: string[] = [];
  const defaultSave = testVault.mocks.save.getMockImplementation()!;
  const defaultLock = testVault.mocks.lock.getMockImplementation()!;
  testVault.mocks.save.mockImplementationOnce(async profile => {
    order.push("save:start");
    await new Promise<void>(resolve => { resolveSave = resolve; });
    order.push("save:end");
    return defaultSave(profile);
  });
  testVault.mocks.lock.mockImplementationOnce(async () => {
    order.push("lock");
    await defaultLock();
  });

  // Trigger an auto-saved profile edit (Hide balances switch), then immediately click Lock profile
  fireEvent.click(screen.getByRole("switch", { name: "Hide balances" }));
  await vi.waitFor(() => expect(order).toEqual(["save:start"]));

  const security = within(screen.getByRole("region", { name: "Security" }));
  fireEvent.click(security.getByRole("button", { name: "Lock profile" }));
  expect(order).toEqual(["save:start"]);

  resolveSave();
  await screen.findByRole("button", { name: "Unlock profile" });
  expect(order).toEqual(["save:start", "save:end", "lock"]);
});

test.each([
  { sidebar: "1", dev: "1", lock: "15", calendar: "ifc", layout: null, expanded: true, showPeers: true, minutes: "15", selectedCalendar: "IFC" },
  { sidebar: "yes", dev: "true", lock: "9999", calendar: "x", layout: "{}", expanded: false, showPeers: false, minutes: "5", selectedCalendar: "ISO" },
])("0.1.10 device preferences load safely ($sidebar, $calendar)", async settings => {
  localStorage.clear();
  localStorage.setItem(DEVICE_SETTINGS.sidebarLabels, settings.sidebar);
  localStorage.setItem(DEVICE_SETTINGS.devMode, settings.dev);
  localStorage.setItem(DEVICE_SETTINGS.lockMinutes, settings.lock);
  localStorage.setItem(DEVICE_SETTINGS.calendar, settings.calendar);
  if (settings.layout) localStorage.setItem(DEVICE_SETTINGS.contactLayout, settings.layout);
  const orphan = "iceroot.wallet.preview.wallet-reminder";
  localStorage.setItem(orphan, "1");
  try {
    const profile = parseUserProfile(upgradeVault.profile);
    testVault.seed({ userProfiles: [profile] });
    mocks.open.mockReturnValue(new Promise(() => {}));
    const { container } = render(<App />);
    await unlockFromChooser(profile.name);
    fireEvent.click(await screen.findByRole("button", { name: "Contacts" }));
    expect(container.querySelector(".sidebar")?.classList.contains("is-expanded")).toBe(settings.expanded);
    expect(!!screen.queryByRole("button", { name: "Peers" })).toBe(settings.showPeers);
    expect(await screen.findByRole("button", { name: "Grid view", pressed: true })).toBeTruthy();
    expect(screen.getByText("Harbour Freight")).toBeTruthy();
    expect(localStorage.getItem(DEVICE_SETTINGS.contactLayout)).toBe(settings.layout);

    const choice = await lockChoice();
    expect(choice.value).toBe(settings.minutes);
    expect(screen.getByRole("button", { name: settings.selectedCalendar, pressed: true })).toBeTruthy();
    expect(localStorage.getItem(orphan)).toBe("1");
    expect(testVault.mocks.save).not.toHaveBeenCalled();
  } finally { localStorage.clear(); }
});

test("the Profile editor normalizes a pasted tab before saving the name and later preferences", async () => {
  mocks.open.mockReturnValue(new Promise(() => {}));
  const save = testVault.mocks.save.getMockImplementation()!;
  testVault.mocks.save.mockImplementation(profile => save(parseUserProfile(profile)));
  render(<App />);
  await unlockFromChooser("Test profile");
  fireEvent.click(await screen.findByRole("button", { name: "Profile" }));
  const name = screen.getByRole<HTMLInputElement>("textbox", { name: "Name" });
  fireEvent.change(name, { target: { value: "Rainy\tDay" } });
  expect(name.value).toBe("Rainy Day");
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await vi.waitFor(() => expect(testVault.currentProfile("profile")?.name).toBe("Rainy Day"));

  fireEvent.click(screen.getByRole("button", { name: "Settings" }));
  fireEvent.click(screen.getByRole("switch", { name: "Hide balances" }));
  await vi.waitFor(() => expect(testVault.currentProfile("profile")).toMatchObject({ name: "Rainy Day", hideBalances: true }));
});

test("saving a 0.1.10 profile name preserves its portrait, precise background, motion, wallets and contacts", async () => {
  const profile = parseUserProfile(upgradeVault.profile);
  testVault.seed({ userProfiles: [profile] });
  mocks.open.mockReturnValue(new Promise(() => {}));
  const { container } = render(<App />);
  await unlockFromChooser(profile.name);
  fireEvent.click(await screen.findByRole("button", { name: "Profile" }));
  expect(container.querySelector(".wallet-backdrop-fjord.has-background-motion")).toBeTruthy();
  fireEvent.change(screen.getByRole("textbox", { name: "Name" }), { target: { value: "Rainy Day Savings" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await vi.waitFor(() => expect(testVault.lastSavedProfile()).toStrictEqual({ ...profile, name: "Rainy Day Savings" }));

  testVault.mocks.save.mockClear();
  fireEvent.click(screen.getByRole("button", { name: "Customize" }));
  fireEvent.click(screen.getByRole("button", { name: "Choose background" }));
  expect(screen.getByRole("radio", { name: "Fjord" })).toHaveProperty("checked", true);
  fireEvent.click(screen.getByRole("button", { name: "Save appearance" }));
  await screen.findByText("Made yours.");
  expect(testVault.mocks.save).not.toHaveBeenCalled();
});

test("a corrupt encrypted vault shows its unlock error inline and stays locked", async () => {
  testVault.mocks.unlock.mockRejectedValueOnce(new PqError("VaultCorrupt", "The encrypted profile vault could not be read."));
  render(<WalletErrorBoundary><App /></WalletErrorBoundary>);
  await unlockFromChooser();
  expect((await screen.findByRole("alert")).textContent).toContain("The encrypted profile vault could not be read.");
  expect(screen.getByRole("button", { name: "Unlock profile" })).toBeTruthy();
  expect(screen.queryByText("The wallet screen could not be opened.")).toBeNull();
  expect(testVault.mocks.save).not.toHaveBeenCalled();
});

test("a fresh install starts onboarding with Alpine selected", async () => {
  testVault.seed({ userProfiles: [] });
  localStorage.clear();
  render(<App />);
  await screen.findByRole("heading", { name: "Welcome to IceRoot" });
  fireEvent.click(screen.getByRole("button", { name: "Create profile" }));
  fireEvent.change(screen.getByLabelText("Profile name"), { target: { value: "Home" } });
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  expect(await screen.findByRole("radio", { name: "Alpine" })).toHaveProperty("checked", true);
  expect(testVault.mocks.save).not.toHaveBeenCalled();
});

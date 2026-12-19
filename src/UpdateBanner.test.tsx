// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import App from "./App";
import { openHeartwood } from "./heartwoodNetwork";
import { INDEXER_BASE, RELAY_BASE, replay } from "./test/heartwoodReplay";
import { testVault, unlockFromChooser } from "./test/vaultHarness";
import type { VerifiedRelease } from "./updateCheck";

const VERIFIED_999: VerifiedRelease = {
  tag: "v9.9.9",
  version: "9.9.9",
  commit: "aa".repeat(20),
  platform: "linux",
  releaseUrl: "https://github.com/iceroot-network/desktop-wallet/releases/tag/v9.9.9",
  manifestSha256: "bb".repeat(32),
  signingIdentity: null,
  gpgFingerprint: "53D39696212AC109D478F9E1F97F54EADC7EA44B",
  installers: [
    {
      name: "IceRoot.Wallet_9.9.9_amd64.AppImage",
      url: "https://github.com/iceroot-network/desktop-wallet/releases/download/v9.9.9/IceRoot.Wallet_9.9.9_amd64.AppImage",
      bytes: 90_000_000,
      sha256: "11".repeat(32),
    },
    {
      name: "IceRoot.Wallet_9.9.9_amd64.deb",
      url: "https://github.com/iceroot-network/desktop-wallet/releases/download/v9.9.9/IceRoot.Wallet_9.9.9_amd64.deb",
      bytes: 15_000_000,
      sha256: "22".repeat(32),
    },
  ],
  manifest: {
    name: "release-manifest.json",
    url: "https://github.com/iceroot-network/desktop-wallet/releases/download/v9.9.9/release-manifest.json",
    bytes: 1870,
    sha256: "bb".repeat(32),
  },
  verification: [
    {
      name: "SHA256SUMS",
      url: "https://github.com/iceroot-network/desktop-wallet/releases/download/v9.9.9/SHA256SUMS",
      bytes: 602,
      sha256: "33".repeat(32),
    },
    {
      name: "SHA256SUMS.asc",
      url: "https://github.com/iceroot-network/desktop-wallet/releases/download/v9.9.9/SHA256SUMS.asc",
      bytes: 228,
      sha256: "44".repeat(32),
    },
    {
      name: "signing-key.asc",
      url: "https://github.com/iceroot-network/desktop-wallet/releases/download/v9.9.9/signing-key.asc",
      bytes: 421,
      sha256: "55".repeat(32),
    },
  ],
};

// By default the desktop app finds a newer verified release and cannot open the system browser.
const native = vi.hoisted(() => ({ open: vi.fn(), openAsset: vi.fn(), opened: false, reason: "", check: vi.fn() }));
vi.mock("./openPage", async original => ({
  ...await original<typeof import("./openPage")>(),
  canOpenPages: () => true,
  openPublicPage: async (page: string) => { native.open(page); return native.opened ? { opened: true } : { opened: false, reason: "No browser is set up." }; },
}));
vi.mock("./updateCheck", async original => ({
  ...await original<typeof import("./updateCheck")>(),
  checkForUpdate: native.check,
}));
vi.mock("@tauri-apps/api/core", async original => ({
  ...await original<typeof import("@tauri-apps/api/core")>(),
  isTauri: () => true,
  invoke: async (command: string, args: { name: string }) => {
    if (command !== "open_release_asset") return;
    native.openAsset(args.name);
    if (!native.opened) throw native.reason;
  },
}));
const mocks = vi.hoisted(() => ({ open: vi.fn() }));
vi.mock("./network", async original => ({ ...await original<typeof import("./network")>(), openNetwork: mocks.open }));
vi.mock("./profileVault", async original => {
  const { testVault: harness } = await import("./test/vaultHarness");
  return harness.asModule(await original<typeof import("./profileVault")>());
});
const stores = vi.hoisted(() => ({ save: vi.fn(), load: vi.fn(), remove: vi.fn(), removeProfile: vi.fn(), removeAll: vi.fn() }));
vi.mock("./keystores", async original => ({ ...await original<typeof import("./keystores")>(), saveKeystore: stores.save, loadKeystore: stores.load, removeKeystore: stores.remove, removeProfileKeystores: stores.removeProfile, removeAllKeystores: stores.removeAll, keystoresPersist: () => false, listOrphanKeystores: async () => [] }));

beforeEach(() => {
  testVault.reset();
  native.reason = "The release link could not be opened in your browser.";
  native.check.mockReset().mockResolvedValue({ state: "available", version: "9.9.9", verified: VERIFIED_999 });
  native.open.mockClear(); native.openAsset.mockClear(); native.opened = false;
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  for (const store of Object.values(stores)) store.mockResolvedValue(undefined);
  stores.load.mockResolvedValue(null);
});
afterEach(() => { cleanup(); testVault.reset(); vi.clearAllMocks(); vi.unstubAllGlobals(); });

async function openApp() {
  const { net } = await openHeartwood({ relay: RELAY_BASE, indexer: INDEXER_BASE }, replay().post);
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash, chainId: "27668" });
  testVault.seed({ theme: "dark", userProfiles: [{ id: "profile", name: "Test profile", createdAt: "2026-01-01", network: { kind: "custom", relay: RELAY_BASE, indexer: INDEXER_BASE }, currency: "USD", hideBalances: false, selectedWalletId: null, wallets: [], contacts: [] }] });
  render(<App />);
  await unlockFromChooser(/Test profile/);
  await screen.findByRole("heading", { name: "Overview" });
}

test("a fresh startup checks once before profile creation and stays quiet if the check fails", async () => {
  native.check.mockResolvedValueOnce({ state: "unavailable" });
  testVault.seed({ userProfiles: [] });
  render(<App />);
  await screen.findByRole("heading", { name: "Welcome to IceRoot" });
  expect(native.check).toHaveBeenCalledTimes(1);
  expect(native.check).toHaveBeenCalledWith();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.queryByText(/could not check for updates|download update/i)).toBeNull();
  expect(native.open).not.toHaveBeenCalled();
  expect(native.openAsset).not.toHaveBeenCalled();
});

test("the update banner opens the verified platform installer and exposes manifest and verification files from the same release", async () => {
  await openApp();
  const banner = await screen.findByText("IceRoot Wallet v9.9.9 is available.");
  expect(banner).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Download update ↗" }));
  const failure = await screen.findByText(
    "Your browser could not be opened. Download IceRoot.Wallet_9.9.9_amd64.AppImage at https://github.com/iceroot-network/desktop-wallet/releases/download/v9.9.9/IceRoot.Wallet_9.9.9_amd64.AppImage.",
  );
  expect(failure.getAttribute("role")).toBe("alert");
  expect(native.openAsset).toHaveBeenCalledWith("IceRoot.Wallet_9.9.9_amd64.AppImage");
  fireEvent.click(screen.getByRole("button", { name: "SHA256SUMS.asc ↗" }));
  expect(native.openAsset).toHaveBeenCalledWith("SHA256SUMS.asc");
  fireEvent.click(screen.getByRole("button", { name: "release-manifest.json ↗" }));
  expect(native.openAsset).toHaveBeenCalledWith("release-manifest.json");
});

test("a browser that opens leaves no failure on the banner", async () => {
  native.opened = true;
  await openApp();
  await screen.findByText("IceRoot Wallet v9.9.9 is available.");
  fireEvent.click(screen.getByRole("button", { name: "Download update ↗" }));
  await vi.waitFor(() => expect(native.openAsset).toHaveBeenCalledWith("IceRoot.Wallet_9.9.9_amd64.AppImage"));
  expect(screen.queryByText(/Your browser could not be opened/)).toBeNull();
});

test("a banner download after a failed recheck asks for another check", async () => {
  await openApp();
  native.reason = "Check for updates before opening a release download.";
  fireEvent.click(await screen.findByRole("button", { name: "Download update ↗" }));
  const asset = VERIFIED_999.installers[0]!;
  expect(await screen.findByText(`${native.reason} Download ${asset.name} at ${asset.url}.`)).toBeTruthy();
  expect(screen.queryByText(/Your browser could not be opened/)).toBeNull();
});

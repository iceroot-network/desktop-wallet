import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { checkForUpdate, isNewerVersion, openDownloadsPage, openReleaseAsset, openReleaseAssetReporting, parseVerifiedRelease, primaryInstaller, type VerifiedRelease } from "./updateCheck";

const native = vi.hoisted(() => ({ inApp: true, invoke: vi.fn(async (_command: string, _args?: unknown): Promise<unknown> => null) }));
vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => native.inApp, invoke: native.invoke }));

function makeRelease(version: string, platform: "linux" | "macos" | "windows" = "linux"): VerifiedRelease {
  const tag = `v${version}`;
  const base = `https://github.com/iceroot-network/desktop-wallet/releases/download/${tag}/`;
  const installers = platform === "linux"
    ? [
      { name: `IceRoot.Wallet_${version}_amd64.deb`, url: `${base}IceRoot.Wallet_${version}_amd64.deb`, bytes: 15_000_000, sha256: "11".repeat(32) },
      { name: `IceRoot.Wallet_${version}_amd64.AppImage`, url: `${base}IceRoot.Wallet_${version}_amd64.AppImage`, bytes: 90_000_000, sha256: "22".repeat(32) },
    ]
    : platform === "macos"
      ? [{ name: `IceRoot.Wallet_${version}_universal.dmg`, url: `${base}IceRoot.Wallet_${version}_universal.dmg`, bytes: 32_000_000, sha256: "33".repeat(32) }]
      : [{ name: `IceRoot.Wallet_${version}_x64-setup.exe`, url: `${base}IceRoot.Wallet_${version}_x64-setup.exe`, bytes: 12_000_000, sha256: "44".repeat(32) }];
  const manifestSha256 = "aa".repeat(32);
  return {
    tag,
    version,
    commit: "bb".repeat(20),
    platform,
    releaseUrl: `https://github.com/iceroot-network/desktop-wallet/releases/tag/${tag}`,
    manifestSha256,
    signingIdentity: platform === "linux" ? null : "Developer ID Application: Test",
    gpgFingerprint: platform === "linux" ? "53D39696212AC109D478F9E1F97F54EADC7EA44B" : null,
    installers,
    manifest: { name: "release-manifest.json", url: `${base}release-manifest.json`, bytes: 1870, sha256: manifestSha256 },
    verification: [
      { name: "SHA256SUMS", url: `${base}SHA256SUMS`, bytes: 602, sha256: "55".repeat(32) },
      { name: "SHA256SUMS.asc", url: `${base}SHA256SUMS.asc`, bytes: 228, sha256: "66".repeat(32) },
      { name: "signing-key.asc", url: `${base}signing-key.asc`, bytes: 421, sha256: "77".repeat(32) },
      { name: "SHA256SUMS.mldsa65.sig", url: `${base}SHA256SUMS.mldsa65.sig`, bytes: 3309, sha256: "88".repeat(32) },
      { name: "signing-key.mldsa65.pub", url: `${base}signing-key.mldsa65.pub`, bytes: 2726, sha256: "99".repeat(32) },
    ],
  };
}

beforeEach(() => {
  native.inApp = true;
  native.invoke.mockReset();
  native.invoke.mockResolvedValue(null);
});
afterEach(() => { vi.clearAllMocks(); });

test("isNewerVersion compares strict major.minor.patch versions and rejects prereleases or malformed strings", () => {
  expect(isNewerVersion("v0.1.2", "0.1.1")).toBe(true);
  expect(isNewerVersion("0.2.0", "0.1.9")).toBe(true);
  expect(isNewerVersion("1.0.0", "0.9.9")).toBe(true);
  expect(isNewerVersion("v0.1.1", "0.1.1")).toBe(false);
  expect(isNewerVersion("v0.1.0", "0.1.1")).toBe(false);
  expect(isNewerVersion("v0.2.0-rc.1", "0.1.1")).toBe(false);
  expect(isNewerVersion("0.1.2-beta", "0.1.1")).toBe(false);
  expect(isNewerVersion("latest", "0.1.1")).toBe(false);
  expect(isNewerVersion("0.1.2", "invalid")).toBe(false);
});

test("checkForUpdate is a no-op outside Tauri", async () => {
  native.inApp = false;
  expect(await checkForUpdate("0.1.1")).toEqual({ state: "unavailable" });
  expect(native.invoke).not.toHaveBeenCalled();
});

test("simulated 0.1.8 to 0.1.9 transition drives availability, platform installer, and verification links from one verified release", async () => {
  const r019 = makeRelease("0.1.9", "linux");
  native.invoke.mockResolvedValueOnce(r019);
  const available = await checkForUpdate("0.1.8");
  expect(available).toEqual({ state: "available", version: "0.1.9", verified: r019 });
  expect(primaryInstaller(r019).name).toBe("IceRoot.Wallet_0.1.9_amd64.AppImage");
  expect(native.invoke).toHaveBeenCalledWith("check_latest_release");

  // Stale or incomplete 0.1.9 payloads (mismatched tag/version, missing signature, off-host URL) fail closed to unavailable.
  native.invoke.mockResolvedValueOnce({ ...r019, version: "0.1.8" });
  expect(await checkForUpdate("0.1.8")).toEqual({ state: "unavailable" });

  native.invoke.mockResolvedValueOnce({ ...r019, verification: r019.verification.filter(entry => entry.name !== "SHA256SUMS.asc") });
  expect(await checkForUpdate("0.1.8")).toEqual({ state: "unavailable" });

  native.invoke.mockResolvedValueOnce({ ...r019, installers: [{ ...r019.installers[0]!, url: "https://example.org/evil.deb" }] });
  expect(await checkForUpdate("0.1.8")).toEqual({ state: "unavailable" });

  native.invoke.mockResolvedValueOnce(makeRelease("0.1.9", "linux"));
  expect(await checkForUpdate("0.1.9")).toEqual({ state: "current", verified: r019 });

  expect(parseVerifiedRelease("v0.1.9")).toBeNull();
  expect(parseVerifiedRelease(null)).toBeNull();
});

test("isNewerVersion orders two-digit and three-digit patch numbers by number, not by text", () => {
  expect(isNewerVersion("v0.1.10", "0.1.9")).toBe(true);
  expect(isNewerVersion("v0.1.11", "0.1.10")).toBe(true);
  expect(isNewerVersion("v0.2.0", "0.1.11")).toBe(true);
  expect(isNewerVersion("v0.1.9", "0.1.10")).toBe(false);
  expect(isNewerVersion("v0.1.10", "0.1.10")).toBe(false);
  expect(isNewerVersion("v0.1.100", "0.1.99")).toBe(true);
});

test("checkForUpdate offers 0.1.10 and 0.1.11 after 0.1.9", async () => {
  const r010 = makeRelease("0.1.10");
  const r011 = makeRelease("0.1.11");
  native.invoke.mockResolvedValueOnce(r010);
  expect(await checkForUpdate("0.1.9")).toEqual({ state: "available", version: "0.1.10", verified: r010 });
  native.invoke.mockResolvedValueOnce(r011);
  expect(await checkForUpdate("0.1.10")).toEqual({ state: "available", version: "0.1.11", verified: r011 });
  native.invoke.mockResolvedValueOnce(r011);
  expect(await checkForUpdate("0.1.11")).toEqual({ state: "current", verified: r011 });
});

test("a rejected check (rate limit, missing release, server error, oversize answer) is never current", async () => {
  for (const reason of ["Could not check for updates: status 403", "Could not check for updates: status 404", "Could not check for updates: status 503", "Could not read the release answer."]) {
    native.invoke.mockRejectedValueOnce(reason);
    const status = await checkForUpdate("0.1.9");
    expect(status).toEqual({ state: "unavailable" });
    expect(status.state).not.toBe("current");
  }
});

test("openReleaseAsset delegates to open_release_asset and openDownloadsPage delegates to open_public_page", async () => {
  native.invoke.mockResolvedValueOnce(undefined);
  expect(await openReleaseAsset("SHA256SUMS")).toEqual({ opened: true });
  expect(native.invoke).toHaveBeenCalledWith("open_release_asset", { name: "SHA256SUMS" });

  native.invoke.mockResolvedValueOnce(undefined);
  expect(await openDownloadsPage()).toEqual({ opened: true });
  expect(native.invoke).toHaveBeenCalledWith("open_public_page", { page: "downloads" });
});

test("a failed release recheck explains why a download needs a fresh check", async () => {
  const asset = makeRelease("9.9.9").manifest;
  const report = vi.fn();
  native.invoke.mockRejectedValueOnce("Check for updates before opening a release download.");
  await openReleaseAssetReporting(asset, report);
  expect(report).toHaveBeenCalledWith(`Check for updates before opening a release download. Download ${asset.name} at ${asset.url}.`);
});

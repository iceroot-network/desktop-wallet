import { invoke, isTauri } from "@tauri-apps/api/core";
import { APP_VERSION } from "./appVersion";
import { openPublicPage, type OpenResult } from "./openPage";

export type ReleaseAssetLink = {
  readonly name: string;
  readonly url: string;
  readonly bytes: number;
  readonly sha256?: string | null;
};

export type VerifiedRelease = {
  readonly tag: string;
  readonly version: string;
  readonly commit: string;
  readonly platform: "linux" | "macos" | "windows";
  readonly releaseUrl: string;
  readonly manifestSha256: string;
  readonly signingIdentity?: string | null;
  readonly gpgFingerprint?: string | null;
  readonly installers: readonly ReleaseAssetLink[];
  readonly manifest: ReleaseAssetLink;
  readonly verification: readonly ReleaseAssetLink[];
};

export type UpdateStatus =
  | { readonly state: "available"; readonly version: string; readonly verified: VerifiedRelease }
  | { readonly state: "current"; readonly verified?: VerifiedRelease }
  | { readonly state: "unavailable" };

const RELEASE_TAG_PREFIX = "https://github.com/iceroot-network/desktop-wallet/releases/tag/";
const RELEASE_DOWNLOAD_PREFIX = "https://github.com/iceroot-network/desktop-wallet/releases/download/";
const HEX_40 = /^[0-9a-f]{40}$/;
const HEX_64 = /^[0-9a-f]{64}$/;
const SAFE_ASSET = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const REQUIRED_VERIFICATION = ["SHA256SUMS", "SHA256SUMS.asc", "signing-key.asc"] as const;

function parseSemver(text: string): readonly [number, number, number] | null {
  const match = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(text.trim());
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function parseAssetLink(value: unknown, downloadPrefix: string, requireSha256: boolean): ReleaseAssetLink | null {
  if (!isRecord(value)) return null;
  const { name, url, bytes, sha256 } = value;
  if (typeof name !== "string" || !SAFE_ASSET.test(name) || name.includes("..")) return null;
  if (typeof url !== "string" || url !== `${downloadPrefix}${name}`) return null;
  if (typeof bytes !== "number" || !Number.isSafeInteger(bytes) || bytes <= 0) return null;
  if (requireSha256) {
    if (typeof sha256 !== "string" || !HEX_64.test(sha256)) return null;
  } else if (sha256 !== undefined && sha256 !== null && (typeof sha256 !== "string" || !HEX_64.test(sha256))) {
    return null;
  }
  return { name, url, bytes, sha256: typeof sha256 === "string" ? sha256 : null };
}

/** Validates a verified release payload returned by native `check_latest_release`. Fails closed on any mismatch. */
export function parseVerifiedRelease(raw: unknown): VerifiedRelease | null {
  if (!isRecord(raw)) return null;
  const { tag, version, commit, platform, releaseUrl, manifestSha256, signingIdentity, gpgFingerprint, installers, manifest, verification } = raw;
  if (typeof tag !== "string" || !/^v\d+\.\d+\.\d+$/.test(tag) || !parseSemver(tag)) return null;
  if (typeof version !== "string" || version !== tag.slice(1)) return null;
  if (typeof commit !== "string" || !HEX_40.test(commit)) return null;
  if (platform !== "linux" && platform !== "macos" && platform !== "windows") return null;
  if (typeof releaseUrl !== "string" || releaseUrl !== `${RELEASE_TAG_PREFIX}${tag}`) return null;
  if (typeof manifestSha256 !== "string" || !HEX_64.test(manifestSha256)) return null;
  const downloadPrefix = `${RELEASE_DOWNLOAD_PREFIX}${tag}/`;
  const parsedManifest = parseAssetLink(manifest, downloadPrefix, true);
  if (!parsedManifest || parsedManifest.name !== "release-manifest.json" || parsedManifest.sha256 !== manifestSha256) return null;
  if (!Array.isArray(installers) || installers.length === 0) return null;
  const parsedInstallers: ReleaseAssetLink[] = [];
  for (const item of installers) {
    const link = parseAssetLink(item, downloadPrefix, true);
    if (!link) return null;
    parsedInstallers.push(link);
  }
  if (!Array.isArray(verification)) return null;
  const parsedVerification: ReleaseAssetLink[] = [];
  for (const item of verification) {
    const link = parseAssetLink(item, downloadPrefix, false);
    if (!link) return null;
    parsedVerification.push(link);
  }
  const names = new Set(parsedVerification.map(entry => entry.name));
  for (const required of REQUIRED_VERIFICATION) {
    if (!names.has(required)) return null;
  }
  return {
    tag,
    version,
    commit,
    platform,
    releaseUrl,
    manifestSha256,
    signingIdentity: typeof signingIdentity === "string" ? signingIdentity : null,
    gpgFingerprint: typeof gpgFingerprint === "string" ? gpgFingerprint : null,
    installers: parsedInstallers,
    manifest: parsedManifest,
    verification: parsedVerification,
  };
}

/** Preferred default installer for the current platform from a verified release manifest. */
export function primaryInstaller(release: VerifiedRelease): ReleaseAssetLink {
  if (release.platform === "linux") {
    return release.installers.find(item => item.name.endsWith(".AppImage"))
      ?? release.installers.find(item => item.name.endsWith(".deb"))
      ?? release.installers[0]!;
  }
  if (release.platform === "windows") {
    return release.installers.find(item => item.name.endsWith("-setup.exe"))
      ?? release.installers[0]!;
  }
  return release.installers.find(item => item.name.endsWith(".dmg")) ?? release.installers[0]!;
}

/** True when both strings are strict major.minor.patch versions and `latest` is strictly newer than `current`. */
export function isNewerVersion(latest: string, current: string): boolean {
  const a = parseSemver(latest);
  const b = parseSemver(current);
  if (!a || !b) return false;
  if (a[0] !== b[0]) return a[0] > b[0];
  if (a[1] !== b[1]) return a[1] > b[1];
  return a[2] > b[2];
}

/** Read-only check for a newer stable desktop wallet release verified against `release-manifest.json`. No-op outside Tauri.
 * Only a complete, verified release that is not newer is "current"; a failed, stale, or incomplete check is "unavailable". */
export async function checkForUpdate(current: string = APP_VERSION): Promise<UpdateStatus> {
  if (!isTauri()) return { state: "unavailable" };
  try {
    const raw = await invoke<unknown>("check_latest_release");
    const release = parseVerifiedRelease(raw);
    if (!release) return { state: "unavailable" };
    if (isNewerVersion(release.version, current)) return { state: "available", version: release.version, verified: release };
    return { state: "current", verified: release };
  } catch {
    return { state: "unavailable" };
  }
}

/** Opens a single verified release asset or the release page by name through native `open_release_asset`. */
export async function openReleaseAsset(name: string): Promise<OpenResult> {
  if (!isTauri()) return { opened: false, reason: "Only the desktop app opens pages." };
  try {
    await invoke("open_release_asset", { name });
    return { opened: true };
  } catch (reason) {
    return { opened: false, reason: typeof reason === "string" && reason ? reason : "The release link could not be opened." };
  }
}

/** Show the reason a verified download could not open alongside its copyable URL. */
export async function openReleaseAssetReporting(
  asset: { readonly name: string; readonly url: string },
  report: (message: string) => void,
): Promise<void> {
  const result = await openReleaseAsset(asset.name);
  if (!result.opened) {
    const reason = result.reason === "The release link could not be opened in your browser."
      ? "Your browser could not be opened." : result.reason;
    report(`${reason} Download ${asset.name} at ${asset.url}.`);
  }
}

/** Opens the official IceRoot downloads page in the system browser. */
export function openDownloadsPage(): Promise<OpenResult> {
  return openPublicPage("downloads");
}

/** The official downloads address, shown when the system browser cannot be opened so it can be copied. */
export const DOWNLOADS_URL = "https://iceroot.com/downloads";
/** What the holder is told when the downloads page could not be opened. */
export const DOWNLOADS_NOT_OPENED = `Your browser could not be opened. Download the wallet at ${DOWNLOADS_URL}.`;

/** Opens the downloads page, and tells `report` (with the address to copy) when the system browser could not be opened. */
export async function openDownloadsReporting(report: (message: string) => void): Promise<void> {
  const result = await openDownloadsPage();
  if (!result.opened) report(DOWNLOADS_NOT_OPENED);
}

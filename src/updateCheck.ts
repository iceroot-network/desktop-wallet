import { invoke, isTauri } from "@tauri-apps/api/core";
import { APP_VERSION } from "./appVersion";
import { openPublicPage, type OpenResult } from "./openPage";

export type UpdateStatus =
  | { readonly state: "available"; readonly version: string }
  | { readonly state: "current" }
  | { readonly state: "unavailable" };

function parseSemver(text: string): readonly [number, number, number] | null {
  const match = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(text.trim());
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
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

/** Read-only check for a newer stable desktop wallet release. No-op outside Tauri. Only a valid release tag that is
 * not newer is "current"; a failed or unreadable check is "unavailable", never "current". */
export async function checkForUpdate(current: string = APP_VERSION): Promise<UpdateStatus> {
  if (!isTauri()) return { state: "unavailable" };
  try {
    const tag = await invoke<unknown>("check_latest_release");
    if (typeof tag !== "string" || !parseSemver(tag)) return { state: "unavailable" };
    if (isNewerVersion(tag, current)) return { state: "available", version: tag.trim().replace(/^v/, "") };
    return { state: "current" };
  } catch {
    return { state: "unavailable" };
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

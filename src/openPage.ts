// Opening a public IceRoot page in the system browser, desktop only. The page sends the NAME of a
// page to the native command `open_public_page` (src-tauri/src/lib.rs), never an address: the fixed HTTPS
// addresses are held there, and a name the command does not know is refused. No opener plugin is installed
// and the page has no permission to open an address of its own. Outside the app (the browser preview, tests)
// nothing opens, and the dialogs keep their Copy address button.
import { invoke, isTauri } from "@tauri-apps/api/core";

/** The pages the native command knows, by the names it takes (the kebab-case of `PublicPage`'s variants in lib.rs). */
export const PUBLIC_PAGE_NAMES = ["terms", "privacy", "test-root", "downloads", "validator-guide", "validator-setup", "validator-first-block"] as const;
export type PublicPageName = typeof PUBLIC_PAGE_NAMES[number];

/** Whether a page can be opened from here: only inside the desktop app. */
export function canOpenPages(): boolean {
  return isTauri();
}

/** What opening a page came to: it was handed to the system browser, or why it was not. */
export type OpenResult = { opened: true } | { opened: false; reason: string };

export async function openPublicPage(page: PublicPageName): Promise<OpenResult> {
  if (!isTauri()) return { opened: false, reason: "Only the desktop app opens pages." };
  try {
    await invoke("open_public_page", { page });
    return { opened: true };
  } catch (reason) {
    return { opened: false, reason: reason instanceof Error ? reason.message : String(reason) };
  }
}

import type { MouseEvent, ReactNode } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import "./website-link.css";

/**
 * The pages the consent line on profile creation links to. Each is the address the opener scope of
 * `src-tauri/capabilities/website.json` allows; `ProfileConsent.test.tsx` checks it.
 */
export const TERMS_OF_USE_URL = "https://iceroot.com/";
export const PRIVACY_NOTICE_URL = "https://iceroot.com/";

/**
 * A link to a page of the IceRoot website, opened outside the wallet window. In the desktop app the
 * click goes to the opener plugin, which hands the address to the default browser: followed by the
 * webview, the link would replace the wallet's own page, and the window sets no handler for a new
 * one. The link's context menu and dragging are off there too, since the webview's own menu or a
 * drop of the link inside the page could load it in the wallet window. In the browser preview the
 * link's own `target="_blank"` opens a tab. A hidden suffix tells screen readers where it opens.
 * `onOpen` runs as a click hands the address over, before its outcome is known, so an earlier
 * failure can be taken away; `onError` runs with the address when that open fails.
 */
export function WebsiteLink({ href, onOpen, onError, children }: { href: string; onOpen: () => void; onError: (url: string) => void; children: ReactNode }) {
  const desktop = isTauri();
  function open(event: MouseEvent<HTMLAnchorElement>) {
    if (!desktop) return;
    event.preventDefault();
    onOpen();
    openUrl(href).catch(() => onError(href));
  }
  return <a href={href} target="_blank" rel="noopener noreferrer" draggable={desktop ? false : undefined}
    onClick={open} onContextMenu={desktop ? event => event.preventDefault() : undefined}>
    {children}<span className="website-link-hint"> (opens in your browser)</span>
  </a>;
}

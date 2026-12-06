import { useRef, useState } from "react";
import { InfoDialog } from "./InfoDialog";
import { PUBLIC_PAGES } from "./publicPages";
import { canOpenPages, openPublicPage, type PublicPageName } from "./openPage";
import "./profile-flows.css";

/**
 * The summary each document's dialog shows: sentences of the published page, word for word where a
 * sentence is quoted (Terms of Use, sections 2, 3 and 4; Privacy Policy, sections 2 and 3, on
 * iceroot.com), then the address of the full text. Nothing here is a legal statement of its own: a
 * change to the published text is a change here.
 */
export const CONSENT_DOCUMENTS = {
  "Terms of Use": {
    page: PUBLIC_PAGES.terms,
    open: "terms" as PublicPageName,
    summary: [
      "IceRoot is experimental research and development software. It may have faults, produce incorrect results, change or stop operating.",
      "IceRoot wallets are non-custodial. You control your own keys. We never hold your keys or funds. We cannot recover a lost recovery phrase or password. We cannot reverse, cancel or refund a transaction.",
      "Devnet and testnet tokens have no value. Either test network may be reset at any time.",
      "You must be at least 18 to use IceRoot."
    ]
  },
  "Privacy Notice": {
    page: PUBLIC_PAGES.privacy,
    open: "privacy" as PublicPageName,
    summary: [
      "The wallet software has no telemetry, analytics or crash reporting.",
      "The wallet software never sends your private keys, recovery phrase or password off the device. Settings and wallet records are stored locally.",
      "To show balances and send transactions, the wallets connect to a network endpoint. Our endpoints receive your IP address, the wallet addresses and transaction IDs you look up, and any signed transactions you submit.",
      "In the wallet settings you can choose your own node instead. If you do, your requests go only to that node, not to us, and its operator handles them under its own policies.",
      "Anything sent to a public IceRoot blockchain, including addresses, transactions, names, votes and memos, is public and permanent."
    ]
  }
} as const;

export type ConsentDocumentName = keyof typeof CONSENT_DOCUMENTS;

/**
 * A document the consent line on profile creation names, as an inline button that opens it in a
 * dialog inside the wallet, on the recovery phrase dialog's layer (InfoDialog.tsx). Its name is the
 * button's only text and the dialog's title. The dialog shows a short summary, the address of the
 * full text with a Copy address button, and one I agree button that closes it; agreeing is still
 * Continue. The button is `type="button"`, since the consent line sits inside the step's form, and
 * the dialog renders outside that form, on the document body.
 */
export function ConsentDocumentButton({ name }: { name: ConsentDocumentName }) {
  const button = useRef<HTMLButtonElement>(null);
  // Set while the dialog is open: the theme of the page around the button, which the dialog takes,
  // since it renders outside that page.
  const [opened, setOpened] = useState<{ theme: string | undefined } | null>(null);
  return <>
    <button ref={button} type="button" className="profile-consent-link" aria-haspopup="dialog" onClick={() => setOpened({ theme: button.current?.closest("[data-theme]")?.getAttribute("data-theme") ?? undefined })}>{name}</button>
    {opened && <InfoDialog title={name} closeLabel="I agree" className="consent-document-dialog" theme={opened.theme} returnFocus={button} onClose={() => setOpened(null)}>
      <ConsentSummary name={name} />
    </InfoDialog>}
  </>;
}

function ConsentSummary({ name }: { name: ConsentDocumentName }) {
  const { page, open, summary } = CONSENT_DOCUMENTS[name];
  const [status, setStatus] = useState("");
  const inApp = canOpenPages();
  async function openInBrowser() {
    setStatus("Opening in your browser");
    const result = await openPublicPage(open);
    setStatus(result.opened ? "Opened in your browser" : "Your browser could not be opened. Copy the address instead.");
  }
  return <div className="consent-document-body">
    <ul>{summary.map(sentence => <li key={sentence}>{sentence}</li>)}</ul>
    <p className="consent-document-full">The full text is published at <code>{page}</code>. {inApp ? "Open it in your browser, or copy the address." : "This wallet opens no web page: copy the address into your browser to read it."}</p>
    <div className="consent-document-copy">
      {inApp && <button type="button" className="button button-secondary" onClick={() => { void openInBrowser(); }}>Open in browser</button>}
      <button type="button" className="button button-secondary" onClick={() => { void navigator.clipboard.writeText(page).then(() => setStatus("Address copied"), () => setStatus("Clipboard unavailable")); }}>Copy address</button>
      <span role="status">{status}</span>
    </div>
  </div>;
}

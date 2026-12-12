import { useRef, useState } from "react";
import type { RefObject } from "react";
import { InfoDialog } from "./InfoDialog";
import "./profile-flows.css";

/**
 * "keystore": the wallet keeps its phrase on this device, encrypted under a password.
 * "session": the wallet keeps neither the phrase nor a password; the phrase is entered to sign.
 */
export type RecoveryPhraseVariant = "keystore" | "session";

/** Keep the same backup instructions wherever the wallet can show the words. */
export function RecoveryPhraseGuidance({ className }: { className: string }) {
  return <div className={className}>
    This is your wallet's <RecoveryPhraseLink variant="keystore" />.{" "}
    <ul className="guidance-list" aria-label="How to protect your recovery phrase">
      <li><strong>Write it down</strong> in the correct order and keep it in a secure place.{" "}</li>
      <li><strong>Keep no digital copy:</strong> no screenshots, photos, files or copy and paste.{" "}</li>
      <li><strong>Anyone who has your recovery phrase</strong> can access your wallet. Never share it with anyone. IceRoot cannot recover it.</li>
    </ul>
  </div>;
}

/**
 * The words "recovery phrase" in a step's intro, as an inline button that opens a dialog on what a
 * recovery phrase is and what anyone who has one can do. A hidden suffix tells screen readers what
 * it opens; the words shown stay the intro's own. The dialog takes no phrase, so it can show none,
 * and it writes nothing to the clipboard; opening and closing it changes nothing in the flow.
 */
export function RecoveryPhraseLink({ variant }: { variant: RecoveryPhraseVariant }) {
  const link = useRef<HTMLButtonElement>(null);
  // Set while the dialog is open: the theme of the page around the link, which the dialog takes,
  // since it renders outside that page.
  const [opened, setOpened] = useState<{ theme: string | undefined } | null>(null);
  return <>
    <button ref={link} type="button" className="recovery-phrase-link" aria-haspopup="dialog" onClick={() => setOpened({ theme: link.current?.closest("[data-theme]")?.getAttribute("data-theme") ?? undefined })}>recovery phrase<span className="recovery-phrase-link-hint">, what is a recovery phrase?</span></button>
    {opened && <RecoveryPhraseDialog variant={variant} theme={opened.theme} returnFocus={link} onClose={() => setOpened(null)} />}
  </>;
}

/** The recovery phrase's text, on the shared dialog layer (InfoDialog.tsx); "Got it" closes it. */
function RecoveryPhraseDialog({ variant, theme, returnFocus, onClose }: { variant: RecoveryPhraseVariant; theme: string | undefined; returnFocus: RefObject<HTMLButtonElement | null>; onClose: () => void }) {
  return <InfoDialog title="What is a recovery phrase?" closeLabel="Got it" className="recovery-phrase-dialog" theme={theme} returnFocus={returnFocus} onClose={onClose}>
    {variant === "keystore" ? <>
      <p>Your recovery phrase, also called a seed phrase, is a list of 24 words, in a fixed order, that gives you access to and control of your IceRoot wallet. Your wallet's keys are created from it, so the words restore the wallet on another device, after it is removed from this device, or if you forget your password.</p>
      <p>The password you set in the Password step only unlocks the encrypted copy of your recovery phrase kept on this device. It does not replace the words.</p>
      <p>Anyone who has these words has full control of your wallet, on any device and without your password. For example, they can:</p>
    </> : <>
      <p>Your recovery phrase, also called a seed phrase, is a list of 24 words, in a fixed order, that gives you access to and control of your IceRoot wallet. Your wallet's keys are created from it. This wallet does not keep your recovery phrase, so you enter it each time you sign after this session, on this device or another.</p>
      <p>Anyone who has these words has full control of your wallet, on any device. For example, they can:</p>
    </>}
    <ul>
      <li>Send all your funds to any address</li>
      <li>Approve transactions in your name</li>
      <li>Open the other addresses created from this phrase</li>
      <li>Resign your validator for good, if your account is one</li>
    </ul>
    <p>Keep the words on paper, in order, and offline. Never share them, and never enter them on a website. IceRoot cannot recover them.</p>
  </InfoDialog>;
}

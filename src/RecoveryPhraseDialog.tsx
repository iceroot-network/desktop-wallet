import { useEffect, useId, useRef, useState } from "react";
import type { RefObject } from "react";
import { createPortal } from "react-dom";
import "./profile-flows.css";

/**
 * "keystore": the wallet keeps its phrase on this device, encrypted under a password.
 * "session": the wallet keeps neither the phrase nor a password; the phrase is entered to sign.
 */
export type RecoveryPhraseVariant = "keystore" | "session";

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

/**
 * A modal dialog in a layer of its own on the document body, so no transform or overflow of the
 * flow around its link confines it. While it is open every other element of the body is inert;
 * closing it, or its page going away, takes inert off only the elements it made inert, so what was
 * inert before it opened stays inert. Focus starts on its title and returns to the link. Escape,
 * like "Got it", closes it wherever focus is.
 */
function RecoveryPhraseDialog({ variant, theme, returnFocus, onClose }: { variant: RecoveryPhraseVariant; theme: string | undefined; returnFocus: RefObject<HTMLButtonElement | null>; onClose: () => void }) {
  const titleId = useId();
  const layer = useRef<HTMLDivElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    const behind = Array.from(document.body.children).filter(element => element !== layer.current && !element.hasAttribute("inert"));
    for (const element of behind) element.setAttribute("inert", "");
    title.current?.focus({ preventScroll: true });
    return () => {
      for (const element of behind) element.removeAttribute("inert");
      const link = returnFocus.current;
      if (link?.isConnected && !link.closest("[inert]")) link.focus();
    };
  }, [returnFocus]);
  useEffect(() => {
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    document.addEventListener("keydown", escape);
    return () => document.removeEventListener("keydown", escape);
  }, [onClose]);
  return createPortal(<div ref={layer} className="modal-backdrop" data-theme={theme}>
    <section className="modal recovery-phrase-dialog" role="dialog" aria-modal="true" aria-labelledby={titleId}>
      <div className="modal-body">
        <div className="modal-heading"><h2 id={titleId} ref={title} tabIndex={-1}>What is a recovery phrase?</h2></div>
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
        <div className="modal-actions"><button type="button" className="button button-primary" onClick={onClose}>Got it</button></div>
      </div>
    </section>
  </div>, document.body);
}

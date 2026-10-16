import { useEffect, useRef, useState } from "react";
import type { Account } from "@iceroot-network/sdk";
import { Flow } from "./Flow";
import { accountFor, lockCount, openKeystoreWallet, openWallet } from "./keys";
import { loadKeystore } from "./keystores";
import { afterPaint } from "./afterPaint";
import { errorText } from "./network";
import { useOnLock } from "./onLock";
import { checkLink, readMessageFile, recordFileName, signLink, signProblem, type LinkCheck, type SignedLink } from "./link";
import { WalletSelect, type WalletPageProps } from "./WalletPages";
import type { WalletReference } from "./storage";

/**
 * "Sign an account link": Message, Review and Record for a link or revocation message from the
 * portal's link wizard (link.ts).
 *
 * - Message: the holder pastes the message or opens the file the wizard saved. "Check the message"
 *   runs `checkLink` against the selected wallet's saved address and public key and the connected
 *   network; a refusal says why and nothing can be signed.
 * - Review: every line of the message, exactly as it will be signed, and its fields. The holder
 *   confirms that they read it; only then is "Sign" enabled. The key opens here as in a
 *   transaction's review (TransactionFlow.tsx): the wallet's password when it has a keystore, its
 *   recovery phrase otherwise, both checked against the saved address. The message is checked
 *   again at that moment, then signed with `signLink` (`Link.sign`).
 * - Record: the signed record's JSON, exactly the bytes the SDK wrote, to copy or save as a file
 *   and give to the link wizard. The inactivity lock leaves it on screen, and closes the flow at
 *   the steps before it (onLock.ts).
 *
 * Nothing here reaches a website: there is no request path, and the screen makes no network
 * request of its own.
 *
 * Porting: in the browser wallet the Message and Review steps are the identity page (paste or file,
 * `checkLink` with the selected identity), "Sign" is the sandbox's `signLink` with a key derived
 * for that call, and the Record step is the identity page again. The mobile wallet keeps the three
 * steps in one context, as here (see link.ts for the SDK entry it signs with).
 */
export function LinkFlow(props: WalletPageProps & { profileId: string; selected: WalletReference | null; onExit: () => void }) {
  const { net, selected: wallet } = props;
  const [message, setMessage] = useState("");
  const [check, setCheck] = useState<LinkCheck | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [signed, setSigned] = useState<SignedLink | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [phrase, setPhrase] = useState("");
  const [keystore, setKeystore] = useState<string | null | undefined>(undefined);
  const [keystoreError, setKeystoreError] = useState("");
  const [usePhrase, setUsePhrase] = useState(false);
  // The password is read once at "Sign" and cleared at once; React state never holds it.
  const passwordField = useRef<HTMLInputElement>(null);
  const working = useRef(false);
  // Until the link is signed the inactivity lock closes the flow, then leaves the record on screen
  // (onLock.ts).
  const askNow = useOnLock(signed ? "keep" : "close");
  const reviewing = check?.ok === true && !signed;
  const locked = wallet ? accountFor(wallet.id) === undefined : true;
  const askPassword = locked && typeof keystore === "string" && !usePhrase;

  useEffect(() => {
    if (!wallet || wallet.kind !== "phrase" || !reviewing || !locked || keystore !== undefined) return;
    let cancelled = false;
    loadKeystore(props.profileId, wallet.id).then(
      text => { if (!cancelled) setKeystore(text); },
      reason => { if (!cancelled) { setKeystore(null); setKeystoreError(errorText(reason, "The wallet's keystore could not be read")); } });
    return () => { cancelled = true; };
  }, [wallet, reviewing, locked, keystore, props.profileId]);

  function edit(text: string) {
    setMessage(text); setCheck(null); setConfirmed(false); setError("");
  }

  async function openFile(file: File | undefined) {
    if (!file) return;
    try { edit(await readMessageFile(file)); }
    catch (reason) { setError(errorText(reason, "The file could not be read")); }
  }

  function runCheck() {
    if (!wallet) return;
    // Each review is confirmed on its own: a confirmation never carries over to the next one.
    setError(""); setConfirmed(false);
    setCheck(checkLink(net, message, wallet));
  }

  async function sign() {
    if (!wallet || !confirmed || working.current) return;
    working.current = true; setBusy(true); setError(""); setNotice("");
    try {
      // The clock and the selection may have moved since the review: check again first.
      const again = checkLink(net, message, wallet);
      if (!again.ok) { setCheck(again); setConfirmed(false); return; }
      let account: Account;
      try {
        const place = { index: wallet.index ?? 0, address: wallet.address };
        const open = accountFor(wallet.id);
        if (open) account = open;
        else if (askPassword && keystore) {
          const password = passwordField.current?.value ?? "";
          if (passwordField.current) passwordField.current.value = "";
          setNotice("Opening the wallet…");
          const locksBefore = lockCount();
          await afterPaint();
          if (lockCount() !== locksBefore) throw new Error("The wallets locked before the key opened. Nothing was signed.");
          account = openKeystoreWallet(net, wallet.id, keystore, password, place);
        } else {
          account = openWallet(net, wallet.id, phrase, place);
          setPhrase("");
        }
      } catch (reason) {
        setError(errorText(reason, "The wallet could not be opened"));
        return;
      }
      try {
        const record = signLink(net, account, message, wallet);
        // Asked at once: a lock before the next render finds the record signed.
        askNow("keep");
        setSigned(record);
      } catch (reason) { setError(signProblem(net, reason, message)); }
    } finally {
      working.current = false; setBusy(false); setNotice("");
    }
  }

  function copy() {
    if (!signed) return;
    void navigator.clipboard.writeText(signed.json).then(() => setNotice("Record copied"), () => setNotice("Clipboard unavailable"));
  }

  function save() {
    if (!signed) return;
    // The exact bytes of the record, with no newline added.
    const url = URL.createObjectURL(new Blob([signed.json], { type: "application/json" }));
    const anchor = document.createElement("a");
    anchor.href = url; anchor.download = recordFileName(signed.fields); anchor.click();
    // Released a moment later, as the metadata export does: a webview may read the address after click returns.
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setNotice("Record saved");
  }

  const fields = check?.ok ? check.fields : null;
  const lines = check?.ok ? check.lines : [];
  const revocation = fields?.kind === "revocation";
  const noun = revocation ? "revocation" : "link";
  return <Flow title="Sign an account link" steps={[{ id: "message", title: "Message" }, { id: "review", title: "Review" }, { id: "record", title: "Record" }]}
    current={signed ? 2 : reviewing ? 1 : 0} onExit={busy ? undefined : props.onExit} exitLabel={signed ? "Close" : "Cancel"}>
    <fieldset disabled={busy} className="flow-form transaction-fields">
      <WalletSelect {...props} />
      {!wallet && <p className="flow-note">Add a wallet first.</p>}
      {wallet && !reviewing && !signed && <>
        <p className="flow-intro">Paste the link or revocation message from the validator portal's link wizard, or open the file it saved. The message is checked against {wallet.name} and this network before anything is signed.</p>
        <label className="field"><span>Link message</span><textarea rows={11} autoComplete="off" autoCapitalize="off" spellCheck={false} value={message} onChange={event => edit(event.target.value)} /></label>
        <label className="field"><span>Or open the message file</span><input type="file" accept=".txt,text/plain" onChange={event => { void openFile(event.target.files?.[0]); event.target.value = ""; }} /></label>
        {check && !check.ok && <p className="flow-error" role="alert">{check.text}</p>}
        <div className="flow-actions"><button className="button button-primary" disabled={!message} onClick={runCheck}>Check the message</button></div>
      </>}
      {wallet && reviewing && fields && <div className="transfer-review">
        <p className="flow-intro">This is exactly what you sign, line by line. It {revocation ? "ends the link between" : "links"} GitHub user {fields.githubId} and the account of {wallet.name}. It authorizes no transaction or transfer.</p>
        <ol className="signed-lines" aria-label="What you sign">{lines.map((line, index) => <li key={index}><code>{line}</code></li>)}</ol>
        <dl className="flow-facts">
          <div><dt>Kind</dt><dd>{revocation ? "Revocation of a link" : "Account link"}</dd></div>
          <div><dt>Network</dt><dd>{fields.network}</dd></div>
          <div><dt>GitHub user id</dt><dd>{fields.githubId}</dd></div>
          <div><dt>Account</dt><dd><code>{fields.account}</code></dd></div>
          <div><dt>Issued at</dt><dd>{fields.issuedAt}</dd></div>
          {fields.endsLinkIssuedAt && <div><dt>Ends the link issued at</dt><dd>{fields.endsLinkIssuedAt}</dd></div>}
        </dl>
        {locked && keystore === undefined && <p className="flow-note" role="status">Looking for the wallet’s keystore…</p>}
        {keystoreError && <p className="flow-note" role="alert">{keystoreError} Its recovery phrase still opens it.</p>}
        {askPassword && <label className="field"><span>Password of {wallet.name}</span><input ref={passwordField} type="password" autoComplete="off" /><small>Opens the wallet’s key to sign, and keeps it open for this session.</small></label>}
        {askPassword && <button type="button" className="text-link" onClick={() => setUsePhrase(true)}>Use the recovery phrase instead</button>}
        {locked && keystore !== undefined && !askPassword && <label className="field"><span>Recovery phrase of {wallet.name}</span><textarea autoComplete="off" autoCapitalize="off" spellCheck={false} value={phrase} onChange={event => setPhrase(event.target.value)} /><small>Opens the wallet's key to sign, and keeps it open for this session. Never saved.</small></label>}
        {locked && typeof keystore === "string" && usePhrase && <button type="button" className="text-link" onClick={() => { setUsePhrase(false); setPhrase(""); }}>Use the password instead</button>}
        <label className="field"><span><input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} /> I read every line, and I want to sign this {noun}.</span></label>
        <div className="flow-actions"><button className="button button-secondary" onClick={() => { setCheck(null); setConfirmed(false); }}>Back</button><button className="button button-primary" disabled={!confirmed || (locked && keystore === undefined)} onClick={() => void sign()}>Sign the {noun}</button></div>
      </div>}
      {signed && <div className="transfer-review">
        <p className="flow-intro">The signed {noun} record. Give it to the validator portal's link wizard exactly as it is: copy it, or save it as a file.</p>
        <pre className="signed-record" aria-label="Signed record" style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}><code>{signed.json}</code></pre>
        <div className="flow-actions"><button className="button button-secondary" onClick={copy}>Copy the record</button><button className="button button-secondary" onClick={save}>Save the record</button><button className="button button-primary" onClick={props.onExit}>Done</button></div>
      </div>}
      {notice && <p role="status">{notice}</p>}
      {error && <p className="flow-error" role="alert">{error}</p>}
    </fieldset>
  </Flow>;
}

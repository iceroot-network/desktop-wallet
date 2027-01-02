import { invoke } from "@tauri-apps/api/core";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Flow } from "./Flow";
import { subscribeLocks } from "./keys";
import { useOnLock } from "./onLock";
import { PqError, pqErrorText, pqKeyFor, walletUpdateHint, type PqKey } from "./pqKeys";
import type { AccountOperations } from "./walletOperations";

const ORIGIN = "https://validators.iceroot.com";
const TESTNET_GENESIS = "355df584875be7a1f2d5c581afc3e6cb161e70fc9ea114922336139c16a9f454";
const STEPS = [{ id: "message", title: "Sign-in message" }, { id: "review", title: "Review" }, { id: "signature", title: "Signature" }];
const EXPIRED = "This request expired. Get a new message in the original portal tab.";

type Review = { message: string; code: string; expiry: string; deadline: number };

// Reconstruct the one supported message before showing it. The native SDK independently
// checks the canonical text, identity, chain pin and time before and after its dialog.
export function portalReview(message: string, key: PqKey, now: number): Review | null {
  if (message.length > 8192) return null;
  const lines = message.split("\n");
  const nonce = lines[8]?.slice("Nonce: ".length);
  const issued = lines[9]?.slice("Issued at: ".length);
  const expiry = lines[10]?.slice("Expires at: ".length);
  const utc = (value: string) => /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(value) &&
    Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value.replace("Z", ".000Z");
  if (!nonce || !/^[a-f0-9]{64}$/.test(nonce) || !issued || !expiry || !utc(issued) || !utc(expiry)) return null;
  const deadline = Date.parse(expiry);
  const start = Date.parse(issued);
  if (deadline <= now || start > now + 30_000 || deadline <= start || deadline - start > 300_000) return null;
  const expected = [
    "IceRoot Validator Portal sign-in", "Version: 2", `Origin: ${ORIGIN}`, `URI: ${ORIGIN}/login`,
    "Network: testnet", "Algorithm: ml-dsa-65", `Public key: ${key.publicKey}`, `Address: ${key.address}`,
    `Nonce: ${nonce}`, `Issued at: ${issued}`, `Expires at: ${expiry}`,
    "Intent: Sign in to manage your validator proposal and contributions.",
    "No transaction or transfer is authorized.",
  ].join("\n");
  return message === expected ? { message, code: nonce.slice(0, 12), expiry, deadline } : null;
}

function heldKey(operations: AccountOperations) {
  operations.requireIdentity();
  const wallet = operations.wallet();
  const pin = operations.pin();
  const held = pqKeyFor(wallet.id);
  if (wallet.kind !== "phrase" || pin?.chainId !== "17668" || pin.genesisHash !== TESTNET_GENESIS ||
      operations.hrp() !== "tice" || !held || held.address !== wallet.address || !/^[a-f0-9]{3904}$/.test(held.publicKey)) {
    throw new Error("Select a Testnet signing wallet.");
  }
  return held;
}

function CopyValue({ name, value }: { name: string; value: string }) {
  const [status, setStatus] = useState("");
  async function copy() {
    try { await navigator.clipboard.writeText(value); setStatus("Copied."); }
    catch { setStatus("Select the text above and copy it manually."); }
  }
  return <div className="portal-copy">
    <label>{name}<textarea rows={2} readOnly spellCheck={false} value={value} onFocus={event => event.target.select()} /></label>
    <button type="button" className="button button-secondary" onClick={() => void copy()}>Copy {name.toLowerCase()}</button>
    <span role="status">{status}</span>
  </div>;
}

export function PortalSignIn({ operations, onExit }: { operations: AccountOperations; onExit: () => void }) {
  const [key, setKey] = useState<PqKey | null>(null);
  const [text, setText] = useState("");
  const [review, setReview] = useState<Review | null>(null);
  const [signature, setSignature] = useState("");
  const [matches, setMatches] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const active = useRef(false);
  const pending = useRef(false);
  const exit = useRef(onExit);
  exit.current = onExit;
  useOnLock("close");

  // ValidatorActions remounts the form on an account or network switch.
  useLayoutEffect(() => {
    active.current = true;
    const stop = subscribeLocks(() => { active.current = false; exit.current(); });
    return () => { active.current = false; stop(); };
  }, []);

  useEffect(() => {
    let open = true;
    async function start() {
      try {
        if (!operations.isUnlocked()) await operations.unlock(() => active.current && open);
        if (active.current && open) setKey(heldKey(operations));
      } catch (reason) {
        const fallback = "Unlock your signing wallet on IceRoot Testnet and try again.";
        if (active.current && open) setError(walletUpdateHint(reason) ?? (reason instanceof PqError ? pqErrorText(reason, fallback) : fallback));
      }
    }
    if (!key) void start();
    return () => { open = false; };
  }, [operations, key]);

  function reset(reason: string) {
    setReview(null); setMatches(false); setSignature(""); setError(reason);
  }

  useEffect(() => {
    if (!review) return;
    const timer = window.setTimeout(() => reset(EXPIRED), Math.max(0, review.deadline - Date.now()));
    return () => window.clearTimeout(timer);
  }, [review]);

  function read() {
    if (!key) return;
    const checked = portalReview(text, key, Date.now());
    setText("");
    if (!checked) return reset("Use a fresh, complete message for this account from validators.iceroot.com. Check the time on your computer.");
    setError(""); setReview(checked);
  }

  async function sign() {
    if (!review || !key || !matches || pending.current || signature) return;
    pending.current = true;
    setBusy(true);
    try {
      if (heldKey(operations).handle !== key.handle || !portalReview(review.message, key, Date.now())) return reset(EXPIRED);
      const result = await invoke<string>("sign_validator_portal", {
        profileId: operations.profileId, key: key.handle, message: review.message,
      });
      if (!active.current) return;
      if (Date.now() >= review.deadline) return reset(EXPIRED);
      if (heldKey(operations).handle !== key.handle || !/^[a-f0-9]{6618}$/.test(result)) throw new Error();
      setSignature(result);
    } catch (reason) {
      if (active.current) reset(reason === "Declined" ? "Sign-in cancelled." : "Could not sign. Check the selected account and get a new message.");
    } finally {
      pending.current = false;
      if (active.current) setBusy(false);
    }
  }

  return <Flow title="Portal sign-in" steps={STEPS} current={signature ? 2 : review ? 1 : 0}
    onExit={busy ? undefined : onExit} exitLabel={signature ? "Done" : "Cancel"}>
    <div className="portal-sign-in">
      {error && <p role="alert">{error}</p>}
      {!key && !error && <p role="status">Opening the selected wallet…</p>}
      {key && !review && <>
        <p>Open <strong>{ORIGIN}/login</strong> in your browser. Choose <strong>Sign in with Desktop Wallet</strong> and paste this public key. Never enter your recovery phrase on a website.</p>
        <code>{key.address}</code>
        <CopyValue name="Public key" value={key.publicKey} />
        <label>Sign-in message<textarea rows={4} value={text} spellCheck={false} autoComplete="off" autoCapitalize="none"
          placeholder="Paste the message from your portal tab" onChange={event => setText(event.target.value)} /></label>
        <div className="flow-actions"><button type="button" className="button button-primary" disabled={busy || !text} onClick={read}>Review message</button></div>
      </>}
      {key && review && !signature && <>
        <p>Sign in to <strong>{ORIGIN}</strong> to manage your validator proposal and contributions. No transaction or transfer is authorized.</p>
        <dl className="flow-facts">
          <div><dt>Testnet account</dt><dd><code>{key.address}</code></dd></div>
          <div><dt>Match code</dt><dd><strong>{review.code}</strong></dd></div>
          <div><dt>Expires at (UTC)</dt><dd>{review.expiry}</dd></div>
        </dl>
        <label>Exact sign-in message<textarea readOnly value={review.message} rows={6} spellCheck={false} /></label>
        <label className="validator-attestation"><input type="checkbox" checked={matches} disabled={busy} onChange={event => setMatches(event.target.checked)} />
          I started this request at validators.iceroot.com and the codes match.</label>
        <div className="flow-actions">
          <button type="button" className="button button-secondary" disabled={busy} onClick={() => reset("")}>Start over</button>
          <button type="button" className="button button-primary" disabled={busy || !matches} onClick={() => void sign()}>{busy ? "Confirm in the dialog…" : "Sign message"}</button>
        </div>
      </>}
      {review && signature && <>
        <p>Paste this signature only in the original <strong>{ORIGIN}</strong> tab with code <strong>{review.code}</strong>. Choose <strong>Verify and sign in</strong> before {review.expiry}. Never send it to another person.</p>
        <CopyValue name="Signature" value={signature} />
      </>}
    </div>
  </Flow>;
}

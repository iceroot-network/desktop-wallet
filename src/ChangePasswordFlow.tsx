import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { ArrowRight, Check } from "lucide-react";
import { Flow } from "./Flow";
import { afterPaint } from "./afterPaint";
import { MIN_PASSWORD_CHARS } from "./keys";
import { useOnLock } from "./onLock";
import { passwordProblem, pqErrorText } from "./pqKeys";
import "./wallet-flows.css";

/**
 * 2-step flow in Settings -> Security to change the active profile's password and re-encrypt its
 * vault and wallet keystores atomically. All three passwords live strictly in uncontrolled refs and
 * are cleared in `finally` on every attempt. Closes automatically on inactivity lock.
 */
export function ChangePasswordFlow({
  profileName,
  onChangePassword,
  onExit,
}: {
  profileName: string;
  onChangePassword: (oldPassword: string, newPassword: string) => Promise<void>;
  onExit: () => void;
}) {
  const [step, setStep] = useState(0);
  const [check, setCheck] = useState<{ hasCurrent: boolean; problem: string | null; matches: boolean; mismatch: boolean }>({
    hasCurrent: false,
    problem: null,
    matches: false,
    mismatch: false,
  });
  const [ack, setAck] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const currentField = useRef<HTMLInputElement>(null);
  const nextField = useRef<HTMLInputElement>(null);
  const confirmField = useRef<HTMLInputElement>(null);
  const mounted = useRef(true);

  useOnLock("close");

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  function checkFields() {
    const current = currentField.current?.value ?? "";
    const next = nextField.current?.value ?? "";
    const confirmation = confirmField.current?.value ?? "";
    setCheck({
      hasCurrent: current.length > 0,
      problem: next ? passwordProblem(next) : null,
      matches: next !== "" && next === confirmation,
      mismatch: confirmation !== "" && next !== confirmation,
    });
  }

  function clearFields() {
    for (const field of [currentField.current, nextField.current, confirmField.current]) {
      if (field) field.value = "";
    }
    setCheck({ hasCurrent: false, problem: null, matches: false, mismatch: false });
  }

  const ready = check.hasCurrent && check.problem === null && check.matches && ack;

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || !ready) return;
    const oldPassword = currentField.current?.value ?? "";
    const newPassword = nextField.current?.value ?? "";
    setBusy(true);
    setError("");
    try {
      await afterPaint();
      await onChangePassword(oldPassword, newPassword);
      if (mounted.current) setStep(1);
    } catch (reason) {
      if (mounted.current) setError(pqErrorText(reason, "Could not change the profile password."));
    } finally {
      clearFields();
      if (mounted.current) setBusy(false);
    }
  }

  return (
    <Flow
      title="Change profile password"
      steps={[{ id: "passwords", title: "Passwords" }, { id: "done", title: "Done" }]}
      current={step}
      onExit={busy ? undefined : onExit}
      exitLabel={step === 1 ? "Close" : "Cancel"}
      outcome={step === 1 ? "success" : undefined}
    >
      {step === 0 ? (
        <form className="flow-form" onSubmit={submit} aria-busy={busy}>
          <p className="flow-intro">
            Update the password for {profileName}. The change applies to this profile and its available wallet files on this device. Wallets that still use a separate password keep it.
          </p>
          <label className="field">
            <span>Current password</span>
            <input ref={currentField} type="password" autoComplete="current-password" disabled={busy} onChange={checkFields} />
          </label>
          <label className="field">
            <span>New password</span>
            <input ref={nextField} type="password" autoComplete="new-password" disabled={busy} onChange={checkFields} />
            <small>{check.problem ?? `At least ${MIN_PASSWORD_CHARS} characters.`}</small>
          </label>
          <label className="field">
            <span>Confirm new password</span>
            <input ref={confirmField} type="password" autoComplete="new-password" disabled={busy} onChange={checkFields} />
            {check.mismatch && <small>The passwords do not match.</small>}
          </label>
          <label className={`create-wallet-ack${ack ? " selected" : ""}`}>
            <input type="checkbox" checked={ack} disabled={busy} onChange={event => setAck(event.target.checked)} />
            <span>I understand my profile password cannot be reset. Without it, only my recovery phrases can recover my wallets.</span>
          </label>
          {busy && <p className="flow-note" role="status">Updating profile password…</p>}
          {error && <p className="flow-error" role="alert">{error}</p>}
          <div className="flow-actions">
            <button type="button" className="button button-ghost" disabled={busy} onClick={onExit}>Cancel</button>
            <button type="submit" className="button button-primary" disabled={busy || !ready}>
              {busy ? "Updating…" : "Change password"} {!busy && <Check size={16} />}
            </button>
          </div>
        </form>
      ) : (
        <div className="flow-result" role="status">
          <span className="flow-result-icon"><Check size={32} /></span>
          <h3>Your profile password changed.</h3>
          <p>Only wallet files on this device that used the previous profile password were updated.</p>
          <div className="flow-actions">
            <button type="button" className="button button-primary" onClick={onExit}>
              Done <ArrowRight size={16} />
            </button>
          </div>
        </div>
      )}
    </Flow>
  );
}

import { useEffect, useRef, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import { ArrowLeft, Lock, Unlock } from "lucide-react";
import { LockedProfileAvatar, OnboardingFrame } from "./ProfileScreens";
import { afterPaint } from "./afterPaint";
import { pqErrorText } from "./pqKeys";
import type { ProfileSummary } from "./storage";

/**
 * Full-screen unlock prompt for a locked v3 profile. Displays only public chooser metadata
 * (avatar, profile name, non-sensitive network label). The password stays strictly in an
 * uncontrolled `<input type="password">` ref and is cleared immediately on every submit.
 */
export function ProfileUnlockScreen({
  theme,
  banner,
  profile,
  notice,
  onUnlock,
  onSwitchProfile,
}: {
  theme: "light" | "dark";
  banner?: ReactNode;
  profile: ProfileSummary;
  notice?: string;
  onUnlock: (password: string) => Promise<void>;
  onSwitchProfile: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const heading = useRef<HTMLHeadingElement>(null);
  const passwordField = useRef<HTMLInputElement>(null);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    heading.current?.focus({ preventScroll: true });
    return () => { mounted.current = false; };
  }, [profile.id]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const password = passwordField.current?.value ?? "";
    if (!password) {
      setError("Enter your profile password.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      await afterPaint();
      await onUnlock(password);
    } catch (reason) {
      if (mounted.current) {
        setError(pqErrorText(reason, "Could not unlock this profile."));
      }
    } finally {
      if (passwordField.current) passwordField.current.value = "";
      if (mounted.current) setBusy(false);
    }
  }

  return (
    <OnboardingFrame theme={theme} banner={banner}>
      <section className="onboarding-card profile-unlock" aria-busy={busy}>
        <div className="profile-unlock-identity">
          <LockedProfileAvatar profile={profile} className="profile-selected-avatar" />
          <div>
            <h1 ref={heading} tabIndex={-1}>{profile.hideName ? "Hidden profile" : profile.name}</h1>
            <p className="profile-unlock-network"><Lock size={14} aria-hidden="true" /> {profile.networkLabel}</p>
          </div>
        </div>
        <p className="onboarding-lead">Enter your profile password to unlock this profile and its wallets.</p>
        {notice && <p className="onboarding-note" role="status">{notice}</p>}
        <form onSubmit={submit} className="profile-unlock-form">
          <label className="field">
            <span>Profile password</span>
            <input
              ref={passwordField}
              type="password"
              autoComplete="current-password"
              disabled={busy}
              placeholder="Enter your password"
            />
          </label>
          {busy && <p className="profile-flow-note" role="status">Unlocking profile…</p>}
          {error && <p className="onboarding-error" role="alert">{error}</p>}
          <div className="profile-flow-actions">
            <button type="button" className="button button-ghost" disabled={busy} onClick={onSwitchProfile}>
              <ArrowLeft size={16} /> Switch profile
            </button>
            <button type="submit" className="button button-primary" disabled={busy}>
              <Unlock size={16} /> {busy ? "Unlocking…" : "Unlock profile"}
            </button>
          </div>
        </form>
      </section>
    </OnboardingFrame>
  );
}

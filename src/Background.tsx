import { useEffect, useId, useState } from "react";
import { Check, ImageOff } from "lucide-react";
import { backgroundOptions, resolveBackground } from "./scenery";
import "./background.css";

export { backgroundOptions, type BackgroundId } from "./scenery";
export function backgroundName(value?: string | null) {
  return resolveBackground(value).label;
}

function reducedMotionQuery(): MediaQueryList | null {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return null;
  return window.matchMedia("(prefers-reduced-motion: reduce)");
}

function useReducedMotion() {
  const [reducedMotion, setReducedMotion] = useState(() => reducedMotionQuery()?.matches ?? false);
  useEffect(() => {
    const query = reducedMotionQuery();
    if (!query) return;
    const update = () => setReducedMotion(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  return reducedMotion;
}

/** Decorative edges of the app frame; always behind the readable surfaces. */
export function WalletBackdrop({ backgroundId: value, motion = false }: { backgroundId?: string | null; motion?: boolean }) {
  const kind = resolveBackground(value).id;
  const reducedMotion = useReducedMotion();
  const [visible, setVisible] = useState(() => typeof document === "undefined" || document.visibilityState !== "hidden");
  useEffect(() => {
    const update = () => setVisible(document.visibilityState !== "hidden");
    document.addEventListener("visibilitychange", update);
    return () => document.removeEventListener("visibilitychange", update);
  }, []);
  const animated = motion && !reducedMotion && kind !== "plain";
  return <div key={kind} className={`wallet-backdrop wallet-backdrop-${kind}${animated ? " has-background-motion" : ""}`} data-motion={animated && visible ? "true" : "false"} aria-hidden="true">{kind !== "plain" && <div className="scenic-panorama" />}</div>;
}

export function BackgroundPicker({ value, onChange }: { value?: string | null; onChange: (id: string) => void }) {
  const selected = resolveBackground(value).id;
  const name = useId();
  return <fieldset className="background-picker"><legend>Wallet background</legend><div className="background-picker-options">{backgroundOptions.map(option => <label key={option.id} className={`background-choice ${option.id === selected ? "selected" : ""}`}>
    <input type="radio" name={`background-${name}`} value={option.id} checked={option.id === selected} onChange={() => onChange(option.id)} />
    <span className={`background-choice-preview background-choice-preview-${option.id}`}>{option.id === "plain"
      ? <ImageOff aria-hidden="true" size={22} />
      : <span className="scenic-thumbnail" aria-hidden="true" />}{option.id === selected && <span className="background-choice-check"><Check size={12} strokeWidth={2.5} /></span>}</span>
    <span className="background-choice-label">{option.label}</span>
  </label>)}</div></fieldset>;
}

export function BackgroundMotionToggle({ value, onChange, disabled = false }: { value: boolean; onChange: (value: boolean) => void; disabled?: boolean }) {
  const reducedMotion = useReducedMotion();
  const id = useId();
  const showReducedHint = value && reducedMotion;
  return <div className="background-motion-control"><div><span id={`${id}-label`}>Background motion</span>{showReducedHint && <small id={`${id}-hint`}>Paused by your system’s reduced-motion setting.</small>}</div><button type="button" className={`toggle ${value ? "on" : ""}`} role="switch" aria-checked={value} aria-labelledby={`${id}-label`} aria-describedby={showReducedHint ? `${id}-hint` : undefined} disabled={disabled} onClick={() => onChange(!value)}><span /></button></div>;
}

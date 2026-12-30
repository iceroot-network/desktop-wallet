import { useId, useRef, useState, type FormEvent, type RefObject } from "react";
import {
  BriefcaseBusiness, Check, Coins, Crown, Flame, Gem, Heart, House, KeyRound, Landmark, LockKeyhole,
  Moon, Mountain, Orbit, Pencil, PiggyBank, Rocket, Shield, Snowflake, Star, Sun, TreePine, UserRound,
  Vault, Wallet, Waves, Zap, type LucideIcon,
} from "lucide-react";
import { avatarOptions } from "./Avatar";
import { InfoDialog } from "./InfoDialog";
import { preferenceSaveError } from "./profileVault";
import { initials, isWalletPreset, validWalletIcon, walletIconIds, type WalletIconId } from "./walletIcons";
import "./wallet-icon.css";

const artwork: Record<WalletIconId, [string, LucideIcon, string]> = {
  mountain: ["Mountain", Mountain, "ice"],
  snowflake: ["Snowflake", Snowflake, "blue"],
  "tree-pine": ["Pine tree", TreePine, "mint"],
  waves: ["Waves", Waves, "ice"],
  flame: ["Flame", Flame, "coral"],
  sun: ["Sun", Sun, "gold"],
  moon: ["Moon", Moon, "lilac"],
  star: ["Star", Star, "gold"],
  orbit: ["Orbit", Orbit, "blue"],
  rocket: ["Rocket", Rocket, "coral"],
  gem: ["Gem", Gem, "lilac"],
  crown: ["Crown", Crown, "gold"],
  shield: ["Shield", Shield, "mint"],
  key: ["Key", KeyRound, "gold"],
  lock: ["Lock", LockKeyhole, "ice"],
  vault: ["Vault", Vault, "blue"],
  wallet: ["Wallet", Wallet, "lilac"],
  coins: ["Coins", Coins, "gold"],
  "piggy-bank": ["Piggy bank", PiggyBank, "coral"],
  landmark: ["Bank", Landmark, "blue"],
  briefcase: ["Briefcase", BriefcaseBusiness, "mint"],
  house: ["House", House, "ice"],
  heart: ["Heart", Heart, "coral"],
  zap: ["Lightning", Zap, "lilac"],
};

const symbolOptions = walletIconIds.map(id => ({ id, name: artwork[id][0] }));

type IconProps = { name: string; value?: string };

export function WalletIcon({ name, value }: IconProps) {
  if (value && isWalletPreset(value)) {
    const [, Icon, tone] = artwork[value];
    return <Icon aria-hidden="true" className={`wallet-symbol symbol-${tone}`} size="1.4em" strokeWidth={1.8} />;
  }
  return <span aria-hidden="true">{value ?? initials(name)}</span>;
}

/** Contacts can also use a bundled portrait. Never treat user metadata as an image path. */
export function ContactIcon({ name, value }: IconProps) {
  const portrait = avatarOptions.find(option => option.id === value);
  if (portrait) return <img className="contact-portrait" src={portrait.src} alt="" draggable={false} />;
  if (!value && !name.trim()) return <UserRound aria-hidden="true" size={20} />;
  return <WalletIcon name={name} value={value} />;
}

export type SaveIcon = (id: string, value: string | undefined) => Promise<void>;

type EditableIconProps = IconProps & {
  contact?: boolean;
  draft?: boolean;
  disabled?: boolean;
  theme?: string;
  onSave: (choice: string | undefined) => Promise<void> | void;
};

export function EditableIcon(props: EditableIconProps) {
  const { name, value, contact, disabled } = props;
  const [editing, setEditing] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const label = contact ? (name ? `Edit contact icon, ${name}` : "Choose contact icon") : `Edit wallet icon, ${name}`;
  const Icon = contact ? ContactIcon : WalletIcon;
  return <>
    <button type="button" className={`edit-wallet-icon ${contact ? "contact-avatar" : "wallet-avatar large"}`}
      ref={trigger} disabled={disabled} aria-label={label} aria-haspopup="dialog"
      title={label} onClick={() => setEditing(true)}>
      <Icon name={name} value={value} />
      <span className="edit-icon-corner" aria-hidden="true"><Pencil size={10} strokeWidth={2.4} /></span>
    </button>
    {editing && <IconEditor {...props} trigger={trigger} onClose={() => setEditing(false)} />}
  </>;
}

function IconEditor({ contact, draft, name, value, theme, trigger, onSave, onClose }: EditableIconProps & {
  trigger: RefObject<HTMLButtonElement | null>; onClose: () => void;
}) {
  const formId = useId();
  const [choice, setChoice] = useState(value);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [portraits, setPortraits] = useState(Boolean(contact && !(value && isWalletPreset(value))));
  const portrait = contact && avatarOptions.some(option => option.id === choice);
  const custom = choice !== undefined && !portrait && !isWalletPreset(choice);
  const valid = choice === undefined || portrait || validWalletIcon(choice);
  const Preview = contact ? ContactIcon : WalletIcon;
  const changed = valid && choice !== value;
  async function submit(event: FormEvent) {
    event.preventDefault();
    // The dialog portal can be opened from inside a contact form. Apply only the artwork.
    event.stopPropagation();
    if (!changed || busy) return;
    setBusy(true);
    setError("");
    try {
      await onSave(choice);
      onClose();
    } catch (reason) {
      setBusy(false);
      setError(preferenceSaveError(reason, "Couldn’t save your choice. Please try again."));
    }
  }
  return <InfoDialog className="icon-editor" title={contact ? "Contact icon" : "Wallet icon"} theme={theme} returnFocus={trigger}
    closeLabel="Cancel" onClose={onClose} busy={busy} primaryAction={
      <button type="submit" form={formId} className="button button-primary" disabled={!changed || busy}>{busy ? "Saving…" : draft ? "Apply" : "Save"}</button>
    }>
    <form id={formId} onSubmit={submit}>
      <div className="icon-editor-preview">
        <span className="wallet-avatar large"><Preview name={name} value={choice || undefined} /></span>
        <strong>{name || "New contact"}</strong>
        <button type="button" disabled={busy} className="text-link" aria-pressed={choice === undefined}
          onClick={() => setChoice(undefined)}>{choice === undefined && <Check size={14} />} Use initials</button>
      </div>
      <label className="icon-editor-label">
        <span>Custom label<small id={formId + "-help"}>Two letters or digits, like A7 or 01.</small></span>
        <input type="text" aria-label="Custom label" aria-describedby={formId + "-help"}
          autoComplete="off" spellCheck={false} maxLength={2} placeholder="A7" disabled={busy}
          value={custom ? choice : ""} onChange={event => setChoice(event.target.value.replace(/[^a-zA-Z0-9]/g, "").slice(0, 2).toUpperCase())} />
      </label>
      {contact && <div className="segmented icon-collection" role="group" aria-label="Contact artwork">
        <button type="button" disabled={busy} aria-pressed={portraits} onClick={() => setPortraits(true)}>Avatars</button>
        <button type="button" disabled={busy} aria-pressed={!portraits} onClick={() => setPortraits(false)}>Icons</button>
      </div>}
      <fieldset className="icon-editor-grid" aria-label={portraits ? "Choose an avatar" : "Choose an icon"} disabled={busy}>
        {!contact && <legend>Choose an icon</legend>}
        {(portraits ? avatarOptions : symbolOptions).map(({ id, name: label }) => {
          return <button key={id} type="button" aria-pressed={choice === id} aria-label={label} title={label}
            onClick={() => setChoice(id)}>
            <Preview name={name} value={id} />
            {choice === id && <span className="edit-icon-corner" aria-hidden="true"><Check size={11} strokeWidth={3} /></span>}
          </button>;
        })}
      </fieldset>
      {error && <p role="alert">{error}</p>}
    </form>
  </InfoDialog>;
}

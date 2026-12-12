import { useId, useRef, useState, type FormEvent, type RefObject } from "react";
import {
  BriefcaseBusiness, Check, Coins, Crown, Flame, Gem, Heart, House, KeyRound, Landmark, LockKeyhole,
  Moon, Mountain, Orbit, Pencil, PiggyBank, Rocket, Shield, Snowflake, Star, Sun, TreePine, UserRound,
  Vault, Wallet, Waves, Zap, type LucideIcon,
} from "lucide-react";
import { InfoDialog } from "./InfoDialog";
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

type IconProps = { name: string; value?: string };

export function WalletIcon({ name, value }: IconProps) {
  if (value && isWalletPreset(value)) {
    const [, Icon, tone] = artwork[value];
    return <Icon aria-hidden="true" className={`wallet-symbol symbol-${tone}`} size="1.4em" strokeWidth={1.8} />;
  }
  return <span aria-hidden="true">{value ?? initials(name)}</span>;
}

export type SaveIcon = (walletId: string | null, value: string | undefined) => Promise<void>;

export function EditableIcon({ name, value, walletId, theme, masked, onSave }: IconProps & {
  walletId: string | null; theme: string; masked?: boolean; onSave: SaveIcon;
}) {
  const [editing, setEditing] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const profile = walletId === null;
  const label = profile ? "Edit profile badge" : `Edit wallet icon, ${name}`;
  return <>
    <button type="button" className={`edit-wallet-icon ${profile ? "profile-preview-avatar" : "wallet-avatar large"}`}
      ref={trigger} disabled={masked} aria-label={label} aria-haspopup="dialog"
      title={masked ? "Turn off Hide name to edit this badge" : label} onClick={() => setEditing(true)}>
      {masked ? <UserRound size={21} /> : <>
        <WalletIcon name={name} value={value} />
        <span className="edit-icon-corner" aria-hidden="true"><Pencil size={10} strokeWidth={2.4} /></span>
      </>}
    </button>
    {editing && !masked && <IconEditor name={name} value={value} theme={theme} trigger={trigger}
      title={profile ? "Profile badge" : "Wallet icon"} onClose={() => setEditing(false)}
      save={choice => onSave(walletId, choice)} />}
  </>;
}

function IconEditor({ title, name, value, theme, trigger, save, onClose }: IconProps & {
  title: string; theme: string; trigger: RefObject<HTMLButtonElement | null>;
  save: (choice: string | undefined) => Promise<void>; onClose: () => void;
}) {
  const formId = useId();
  const [choice, setChoice] = useState(value);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const custom = choice !== undefined && !isWalletPreset(choice);
  const valid = choice === undefined || validWalletIcon(choice);
  const changed = valid && choice !== value;
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!changed || busy) return;
    setBusy(true);
    setError(false);
    try {
      await save(choice);
      onClose();
    } catch {
      setBusy(false);
      setError(true);
    }
  }
  return <InfoDialog className="icon-editor" title={title} theme={theme} returnFocus={trigger}
    closeLabel="Cancel" onClose={onClose} busy={busy} primaryAction={
      <button type="submit" form={formId} className="button button-primary" disabled={!changed || busy}>{busy ? "Saving…" : "Save"}</button>
    }>
    <form id={formId} onSubmit={submit}>
      <div className="icon-editor-preview">
        <span className="wallet-avatar large"><WalletIcon name={name} value={choice || undefined} /></span>
        <strong>{name}</strong>
        <button type="button" disabled={busy} className="text-link" aria-pressed={choice === undefined}
          onClick={() => setChoice(undefined)}>{choice === undefined && <Check size={14} />} Use initials</button>
      </div>
      <label className="icon-editor-label">
        <span>Custom label<small id={formId + "-help"}>Two letters or digits, like A7 or 01.</small></span>
        <input type="text" aria-label="Custom label" aria-describedby={formId + "-help"}
          autoComplete="off" spellCheck={false} maxLength={2} placeholder="A7" disabled={busy}
          value={custom ? choice : ""} onChange={event => setChoice(event.target.value.replace(/[^a-zA-Z0-9]/g, "").slice(0, 2).toUpperCase())} />
      </label>
      <fieldset className="icon-editor-grid" disabled={busy}>
        <legend>Choose an icon</legend>
        {walletIconIds.map(id => {
          const [label] = artwork[id];
          return <button key={id} type="button" aria-pressed={choice === id} aria-label={label} title={label}
            onClick={() => setChoice(id)}>
            <WalletIcon value={id} name={name} />
            {choice === id && <span className="edit-icon-corner" aria-hidden="true"><Check size={11} strokeWidth={3} /></span>}
          </button>;
        })}
      </fieldset>
      {error && <p role="alert">Couldn’t save your choice. Please try again.</p>}
    </form>
  </InfoDialog>;
}

import { useId } from "react";
import { Check, UserRound } from "lucide-react";
import "./avatar.css";

const characterNames = [
  "Frost", "Aster", "Flint", "Kira", "Cedar", "Mira", "Vale", "Nova",
  "River", "Ash", "Orin", "Eira", "Sage", "Lumi", "Rook", "Alba",
  "Skye", "Kai", "Nia", "Arlo", "Wren", "Rowan", "Tala", "Fjord"
];

export const avatarOptions = characterNames.map((name, index) => ({
  id: `avatar-${String(index + 1).padStart(2, "0")}`,
  name,
  src: `/avatars/iceroot-avatar-${String(index + 1).padStart(2, "0")}.png`
}));

export function avatarName(avatarId?: string | null): string {
  return avatarOptions.find(avatar => avatar.id === avatarId)?.name ?? "Initials";
}

export function Avatar({ avatarId, name, hideName = false, className = "" }: { avatarId?: string | null; name: string; hideName?: boolean; className?: string }) {
  const avatar = avatarOptions.find(option => option.id === avatarId);
  if (!avatar && hideName) {
    return <span className={`profile-avatar ${className}`} aria-hidden="true"><UserRound size="50%" /></span>;
  }
  const initials = name.trim().split(/\s+/).slice(0, 2).map(part => part[0]?.toUpperCase() ?? "").join("") || "?";
  return <span className={`profile-avatar ${avatar ? "has-portrait" : "has-initials"} ${className}`}>
    {avatar ? <img src={avatar.src} alt={`${avatar.name} profile avatar`} draggable={false} />
      : <span role="img" aria-label={`${name || "Profile"} initials`}>{initials}</span>}
  </span>;
}

export function AvatarPicker({ value, onChange }: { value?: string | null; onChange: (avatarId: string) => void }) {
  const id = useId();
  return <fieldset className="avatar-picker">
    <legend>Choose an avatar</legend>
    <div className="avatar-picker-grid">
      {avatarOptions.map(avatar => <label className={`avatar-choice${value === avatar.id ? " is-selected" : ""}`} key={avatar.id}>
        <input type="radio" name={`${id}-avatar`} value={avatar.id} checked={value === avatar.id} onChange={() => onChange(avatar.id)} aria-label={avatar.name} />
        <span className="avatar-choice-art"><img src={avatar.src} alt="" draggable={false} />{value === avatar.id && <span className="avatar-choice-check" aria-hidden="true"><Check size={11} strokeWidth={3} /></span>}</span>
        <span className="avatar-choice-name">{avatar.name}</span>
      </label>)}
    </div>
  </fieldset>;
}

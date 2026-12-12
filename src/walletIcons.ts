/** Stable ids shared with the native wallet metadata validator. Never accept a path or markup. */
export const walletIconIds = [
  "mountain", "snowflake", "tree-pine", "waves", "flame", "sun",
  "moon", "star", "orbit", "rocket", "gem", "crown",
  "shield", "key", "lock", "vault", "wallet", "coins",
  "piggy-bank", "landmark", "briefcase", "house", "heart", "zap",
] as const;

export type WalletIconId = typeof walletIconIds[number];
const presets = new Set<string>(walletIconIds);
export function isWalletPreset(value: string): value is WalletIconId {
  return presets.has(value);
}

export function validWalletIcon(value: unknown): value is string {
  return typeof value === "string" && (/^[A-Z0-9]{2}$/.test(value) || isWalletPreset(value));
}

/** Up to two initials of `value`, from its first two words. */
export function initials(value: string): string {
  return value.trim().split(/\s+/).slice(0, 2).map(part => part[0]?.toUpperCase() ?? "").join("");
}

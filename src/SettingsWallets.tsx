import type { WalletReference } from "./storage";

/** How each kind of wallet reference is labelled. */
export const KIND_LABEL: Record<WalletReference["kind"], string> = { phrase: "Wallet", watch: "Tracked", workspace: "Preview entry, no key" };

/** Up to two initials of `value`, from its first two words. */
export function initials(value: string): string {
  return value.trim().split(/\s+/).slice(0, 2).map(part => part[0]?.toUpperCase() ?? "").join("");
}

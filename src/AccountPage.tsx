import { AccountKeysPage } from "./AccountKeysPage";
import { LocksPage } from "./LocksPage";
import type { DataProps } from "./requestKit";
import { SwapPage } from "./SwapPage";

/** The pages of the asset group's locks and swaps and of the account's keys: each is a page of the wallet's own flows. */
export function AccountPage({ page, ...props }: DataProps & { page: "locks" | "swap" | "keys" }) {
  if (page === "locks") return <LocksPage {...props} />;
  if (page === "swap") return <SwapPage {...props} />;
  return <AccountKeysPage {...props} />;
}

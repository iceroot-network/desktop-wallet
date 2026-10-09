import { useEffect, useState } from "react";
import { keystoresPersist, loadKeystore } from "./keystores";
import type { WalletReference } from "./storage";

const NONE: ReadonlySet<string> = new Set();

/**
 * The ids of the recovery-phrase wallets among `wallets` that this device offers to show the
 * recovery phrase of again (ShowPhraseFlow.tsx): those whose keystore it keeps, and those whose
 * keystore read fails, for which the flow says why it shows nothing. Only the desktop app offers it
 * (keystores.ts, `keystoresPersist`); the browser preview reads nothing.
 *
 * Each recovery-phrase wallet's own keystore is read for this check only, nested addresses
 * included, and each read answers for its own id; tracked addresses and preview entries are never
 * read. The text is not kept: only ids are. Nothing is offered until a read answers, and a change
 * of profile or of the wallets read drops every offer in the same render, before the new reads
 * answer; an answer that comes after such a change, or after unmount, is not applied. The reads
 * are keyed on the profile and the wallet ids joined with "|", which no id holds (storage.ts), so
 * two different lists never share a key.
 */
export function usePhraseOffer(profileId: string, wallets: readonly WalletReference[]): ReadonlySet<string> {
  const ids = wallets.filter(wallet => wallet.kind === "phrase").map(wallet => wallet.id);
  const key = [profileId, ...ids].join("|");
  const [offered, setOffered] = useState<{ key: string; ids: ReadonlySet<string> }>({ key: "", ids: NONE });
  useEffect(() => {
    setOffered({ key, ids: NONE });
    if (!keystoresPersist() || !ids.length) return;
    let cancelled = false;
    const offer = (id: string) => { if (!cancelled) setOffered(current => ({ key, ids: new Set(current.ids).add(id) })); };
    for (const id of ids) loadKeystore(profileId, id).then(text => { if (text !== null) offer(id); }, () => offer(id));
    return () => { cancelled = true; };
  }, [key]);
  return offered.key === key ? offered.ids : NONE;
}

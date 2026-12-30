import { invoke } from "@tauri-apps/api/core";
import { useState } from "react";
import { isKeyId, type SelectedKey } from "./assetOps";
import { pqKeyFor } from "./pqKeys";
import type { AccountOperations } from "./walletOperations";

/** Derive the expected ID locally from the public key, independently of the draft. */
export async function accountKeyId(publicKey: string): Promise<string | null> {
  const id = await invoke<unknown>("account_key_id", { publicKey }).catch(() => null);
  return isKeyId(id) ? id : null;
}

/** Only another unlocked wallet of this profile can supply a new key. */
export function useKeyChoice(operations: AccountOperations) {
  const [chosen, setChosen] = useState("");
  const self = operations.wallet().id;
  const open = operations.peers().filter(item => item.open && item.wallet.id !== self).map(item => item.wallet);
  const wallet = open.find(item => item.id === chosen);
  const key = wallet && pqKeyFor(wallet.id);
  // Older profiles may have saved only the address. Unlock checks that address before returning the key.
  const selection = wallet && { id: wallet.id, name: wallet.name, address: wallet.address, publicKey: wallet.publicKey ?? key?.publicKey };

  function requireKey(locked: string): SelectedKey {
    if (!selection || !key) throw new Error(locked);
    const { id, name, address, publicKey } = selection;
    if (!publicKey || address !== key.address || publicKey !== key.publicKey) throw new Error("This wallet’s key could not be checked.");
    return {
      name, address, handle: key.handle,
      readId: () => accountKeyId(publicKey),
      isCurrent: () => pqKeyFor(id) === key,
    };
  }
  return { open, chosen, setChosen, selection, requireKey };
}

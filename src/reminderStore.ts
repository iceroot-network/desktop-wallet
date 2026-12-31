import { invoke, isTauri } from "@tauri-apps/api/core";
import { currentVaultSession } from "./profileVault";
import type { TrustedChain } from "./shared/wallet-ops/pqSend";

export type ReminderScope = TrustedChain & { readonly sender: string; readonly walletId: string };
export type ReminderSnapshot = { readonly revision: string; readonly ids: readonly string[] };
export type ReminderStore = {
  readonly current: () => boolean;
  /** The vault session alone, for a store whose `current` also asks for a confirmed network. */
  readonly open?: () => boolean;
  readonly list: () => Promise<ReminderSnapshot>;
  readonly record: (before: ReminderSnapshot, id: string) => Promise<{ snapshot: ReminderSnapshot; existed: boolean }>;
  readonly resolve: (before: ReminderSnapshot, id: string) => Promise<ReminderSnapshot>;
};

const hash = (id: unknown): id is string => typeof id === "string" && /^[a-f0-9]{64}$/.test(id);
const version = (id: unknown): id is string => typeof id === "string" && /^(0|[1-9][0-9]{0,19})$/.test(id);
const fields = (value: unknown, count: number): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value) && Object.keys(value).length === count;

function unavailable(): never {
  throw new Error("Could not read the saved transaction status. Check again before continuing.");
}

function access(profileId: string) {
  const opened = currentVaultSession(profileId);
  const current = () => opened !== null && opened === currentVaultSession(profileId);
  async function call(request: Record<string, unknown>): Promise<unknown> {
    if (!current() || !opened?.generation) unavailable();
    const session = opened.generation;
    const reply = await invoke<unknown>("transaction_reminders", { profileId, session, request }).catch(unavailable);
    if (!current() || !fields(reply, 3) || reply.profileId !== profileId || reply.session !== session) unavailable();
    return reply.result;
  }
  return { current, call };
}

/** This local notice also works while disconnected. No IDs leave the vault. */
export async function affectsReminders(profileId: string, walletIds: readonly string[]): Promise<boolean> {
  if (!isTauri()) return false;
  const result = await access(profileId).call({ kind: "affected", walletIds: [...walletIds] });
  if (!fields(result, 2) || result.kind !== "affected" || typeof result.affected !== "boolean") unavailable();
  return result.affected;
}

/** Capture the session before any asynchronous work. A retry must still check the current vault. */
export function reminderStore(profileId: string, identity: ReminderScope): ReminderStore {
  const { current, call } = access(profileId);
  const { walletId, sender, chainId, genesisHash } = identity;
  const scope = Object.freeze({ walletId, sender, chainId, genesisHash });
  function matches(value: unknown) {
    return fields(value, 4) && value.walletId === walletId && value.sender === sender
      && value.chainId === chainId && value.genesisHash === genesisHash;
  }
  const snapshot = (revision: string, ids: string[]) => Object.freeze({ revision, ids: Object.freeze(ids) });

  async function update(kind: "record" | "resolve", before: ReminderSnapshot, id: string) {
    const existed = before.ids.includes(id);
    if (!version(before.revision) || !hash(id) || (kind === "resolve" && !existed)) unavailable();
    const result = await call({ kind, scope, transactionId: id, revision: before.revision });
    if (!fields(result, kind === "record" ? 5 : 4) || !matches(result.scope) || result.transactionId !== id
      || result.revision !== String(BigInt(before.revision) + 1n)
      || (kind === "record" ? result.kind !== "recorded" || result.existed !== existed : result.kind !== "resolved")) unavailable();
    const ids = kind === "resolve" ? before.ids.filter(item => item !== id) : existed ? [...before.ids] : [...before.ids, id];
    return { snapshot: snapshot(result.revision, ids), existed };
  }

  return {
    current,
    async list() {
      // The browser preview cannot sign. It has no persistent vault to read.
      if (!isTauri() && current()) return snapshot("0", []);
      const result = await call({ kind: "list", scope });
      if (!fields(result, 4) || result.kind !== "listed" || !matches(result.scope) || !version(result.revision)
        || !Array.isArray(result.ids) || !result.ids.every(hash) || new Set(result.ids).size !== result.ids.length) unavailable();
      return snapshot(result.revision, [...result.ids]);
    },
    record: (before, id) => update("record", before, id),
    resolve: async (before, id) => (await update("resolve", before, id)).snapshot,
  };
}

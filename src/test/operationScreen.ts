import { vi } from "vitest";
import { TransactionReminders } from "../transactionReminders";
import type { ReminderSnapshot } from "../reminderStore";
import type { EarlierStatus } from "../reminderHistory";
import { lockAll } from "../keys";
import type { WalletPlatform } from "../shared/wallet-ops/platform";
import { exactAmount } from "../shared/wallet-ops/pqOperations";
import { nativeTicker } from "../shared/wallet-ops/ticker";
import { TransferSession } from "../shared/wallet-ops/transferSession";
import { votePlatform, type VoteRefusal } from "../voteAttestation";
import type { VoteCandidate } from "../validatorReads";
import { FUNDED_ADDRESS } from "./heartwoodReplay";

export const transactionId = "1".repeat(64);
export const pin = { chainId: "27668", genesisHash: "2".repeat(64) };

/** Model a single selected wallet. Reopening a view preserves the synthetic vault. */
export function testReminders(initial: string[] = [], sender = FUNDED_ADDRESS, chain = pin) {
  let saved: ReminderSnapshot = { ids: [...initial], revision: "0" };
  const replace = (before: ReminderSnapshot, ids: string[]) => {
    if (before.revision !== saved.revision) throw new Error("Stale");
    return saved = { revision: String(Number(saved.revision) + 1), ids };
  };
  const store = {
    current: () => true,
    list: vi.fn(async () => saved),
    record: vi.fn(async (before: ReminderSnapshot, id: string) => ({
      existed: before.ids.includes(id), snapshot: replace(before, [...new Set([...before.ids, id])]),
    })),
    resolve: vi.fn(async (before: ReminderSnapshot, id: string) => replace(before, before.ids.filter(value => value !== id))),
  };
  const check = vi.fn(async (ids: readonly string[]): Promise<EarlierStatus[]> => ids.map(id => ({ id, kind: "missing" })));
  const open = () => new TransactionReminders({ profileId: "profile", sender, ...chain }, store, check);
  return { open, store, check, ids: () => saved.ids };
}

/** The chain a test screen is connected to: devnet (the default), the public testnet, or a mainnet. */
export const CHAINS = {
  devnet: { chainId: "27668", network: "devnet" },
  testnet: { chainId: "17668", network: "testnet" },
  mainnet: { chainId: "1", network: "mainnet" },
} as const;

/** What the network's configuration says by default: the testnet's fee schedule and smallest time lock. */
export const TEST_MILESTONE: Record<string, unknown> = {
  blockTime: 8, activeValidators: 53, "dynamicFees.minFee": "31250000000000", "dynamicFees.addonBytes": { nameRegister: 4_000_000, nameClaim: 4_000_000 }, "timeLocks.minEntryWholeUnits": 1,
};

/** A reader that answers only the network's configuration, with the given milestone. */
export function configurationReader(milestone: Record<string, unknown> = TEST_MILESTONE) {
  return {
    networkName: "devnet", target: { relay: "relay", indexer: "indexer" }, configuration: async () => undefined,
    post: async (_base: string, route: string) => {
      if (route === "/network/configuration") return { epoch_unix: 1_700_000_000, seedbed: { assets: true, time_locks: true, htlc: true, swaps: true }, milestone };
      throw new Error(route);
    },
  };
}

export function testOperationScreen(details: Record<string, unknown>, chain: keyof typeof CHAINS = "devnet", milestone: Record<string, unknown> = TEST_MILESTONE) {
  const pin = { chainId: CHAINS[chain].chainId, genesisHash: "2".repeat(64) };
  const network = { ...pin, network: CHAINS[chain].network };
  const command = vi.fn(async (name: string, args: Record<string, unknown>) => {
    switch (name) {
      case "id_link_open": return { ...network, link: 3, token: { symbol: "ROOT", decimals: 18 } };
      case "id_amount_parse": return { baseUnits: "1000000000000000000", display: "1" };
      case "id_amount_format": return exactAmount(BigInt(args["baseUnits"] as string), 18);
      case "id_draft_sign": return { signed: 9, id: transactionId, summary: "{}" };
      case "id_signed_submit": return { id: transactionId, broadcast: true };
      case "id_name_authorization_sign": return { authorization: JSON.stringify({ ...details, signature: "fixture" }) };
    }
    if (name.startsWith("id_draft_") && name !== "id_draft_release") {
      return { draft: 7, preview: JSON.stringify({
        ...network, sender: FUNDED_ADDRESS, nonce: "1", id: transactionId, fee: "1000", feeFloor: "1000", memo: "", ...details,
      }) };
    }
  });
  const platform: WalletPlatform = { command: async <T>(name: string, args: Record<string, unknown>) => await command(name, args) as T, lockSettled: vi.fn() };
  return {
    command, lockAll,
    props: {
      operations: {
        ticker: nativeTicker(pin), isUnlocked: () => true,
        read: async <T>(query: (reader: never) => Promise<T>) => query(configurationReader(milestone) as never),
        unlock: vi.fn(),
        requireIdentity: vi.fn(),
        burnMinimum: (): bigint | null => null,
        // Leave room for the sample one-coin burn and its fee.
        balance: vi.fn(async () => details.kind === "burn" ? 2n * 10n ** 18n : 10n ** 18n),
        assetBalances: vi.fn(),
        identity: vi.fn().mockResolvedValue({ name: null, nonce: 1n, validator: false, vote: [] }),
        accountNonces: vi.fn(async (claimant?: string) => claimant === undefined ? { nonce: 1n, mempoolNonce: 1n, height: 20 } : { nonce: 0n, mempoolNonce: 0n, height: 20 }),
        votingOptions: vi.fn(),
        votingValidators: vi.fn(async (): Promise<VoteCandidate[]> => []),
        session: (onSent: () => void, onVoteRefusal?: VoteRefusal) => new TransferSession({
          platform: onVoteRefusal ? votePlatform(platform, onVoteRefusal) : platform, pin, profileId: "profile", wallet: { address: FUNDED_ADDRESS },
          keyHandle: () => 2, addressCheck: () => null, reader: null, onSent,
        }),
      },
      walletName: "Devnet wallet",
      onExit: vi.fn(), onActivity: vi.fn(), onChanged: vi.fn(),
    },
  };
}

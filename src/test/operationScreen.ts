import { vi } from "vitest";
import { lockAll } from "../keys";
import type { WalletPlatform } from "../shared/wallet-ops/platform";
import { exactAmount } from "../shared/wallet-ops/pqOperations";
import { nativeTicker } from "../shared/wallet-ops/ticker";
import { TransferSession } from "../shared/wallet-ops/transferSession";
import { FUNDED_ADDRESS } from "./heartwoodReplay";

export const transactionId = "1".repeat(64);
export const pin = { chainId: "27668", genesisHash: "2".repeat(64) };

/** The chain a test screen is connected to: devnet (the default), the public testnet, or a mainnet. */
export const CHAINS = {
  devnet: { chainId: "27668", network: "devnet" },
  testnet: { chainId: "17668", network: "testnet" },
  mainnet: { chainId: "1", network: "mainnet" },
} as const;

export function testOperationScreen(details: Record<string, unknown>, chain: keyof typeof CHAINS = "devnet") {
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
        unlock: vi.fn(),
        requireIdentity: vi.fn(),
        burnMinimum: (): bigint | null => null,
        assetBalances: vi.fn(),
        identity: vi.fn(),
        votingOptions: vi.fn(),
        session: (onSent: () => void) => new TransferSession({
          platform, pin, profileId: "profile", wallet: { address: FUNDED_ADDRESS },
          keyHandle: () => 2, addressCheck: () => null, reader: null, onSent,
        }),
      },
      walletName: "Devnet wallet",
      onExit: vi.fn(), onActivity: vi.fn(), onChanged: vi.fn(),
    },
  };
}

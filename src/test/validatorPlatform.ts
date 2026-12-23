import { vi } from "vitest";
import type { WalletPlatform } from "../shared/wallet-ops/platform";
import { PqError } from "../shared/wallet-ops/errors";
import { exactAmount } from "../shared/wallet-ops/pqOperations";
import { FUNDED_ADDRESS } from "./heartwoodReplay";
import { pin, transactionId } from "./operationScreen";

export const CONSENSUS_ID = "a".repeat(64);
export const NODE_ID_KEY = "b".repeat(64);
export const NODE_ID = "c".repeat(64);
export const ROOT = 10n ** 18n;
/** A registration's fee as the node's floor states it: the 250 ROOT surcharge and a small size-based part. */
export const REGISTER_FEE = 250n * ROOT + 31_250_000_000_000n;
/** The files as the plugin names them on a Windows computer (the home folder is `%USERPROFILE%`). */
export const WINDOWS_FILES = { folder: "C:\\Users\\tymt\\iceroot-validator-keys", consensusFile: "C:\\Users\\tymt\\iceroot-validator-keys\\alder-consensus.key", nodeFile: "C:\\Users\\tymt\\iceroot-validator-keys\\alder-node.key" };
export const FILES = { folder: "/keys/iceroot-validator-keys", consensusFile: "/keys/iceroot-validator-keys/alder-consensus.key", nodeFile: "/keys/iceroot-validator-keys/alder-node.key" };

type Overrides = { readonly [command: string]: (args: Record<string, unknown>) => unknown };

/** A native plugin that answers the validator commands, with a log of the calls in order. `overrides` replace a command's answer. */
export function validatorPlatform(options: { readonly genesisHash?: string; readonly fee?: bigint; readonly operation?: Record<string, unknown>; readonly kind?: string; readonly network?: string; readonly overrides?: Overrides } = {}) {
  const network = { ...pin, genesisHash: options.genesisHash ?? pin.genesisHash, network: options.network ?? "devnet" };
  const log: string[] = [];
  const command = vi.fn(async (name: string, args: Record<string, unknown>) => {
    log.push(name);
    const override = options.overrides?.[name];
    if (override) return override(args);
    switch (name) {
      case "id_link_open": return { ...network, link: 3, token: { symbol: "ROOT", decimals: 18 } };
      case "id_amount_format": return exactAmount(BigInt(args["baseUnits"] as string), 18);
      case "id_validator_keys_new": return { keys: 5, consensusKeyId: CONSENSUS_ID, nodeKeyId: NODE_ID_KEY, nodeId: NODE_ID, ...FILES };
      case "id_validator_keys_save": return { ...FILES, consensusKeyId: CONSENSUS_ID, nodeKeyId: NODE_ID_KEY };
      case "id_draft_validator_register_files":
        return { draft: 7, preview: JSON.stringify({ ...network, sender: FUNDED_ADDRESS, nonce: "1", id: transactionId, fee: String(options.fee ?? REGISTER_FEE), feeFloor: String(options.fee ?? REGISTER_FEE), memo: "", kind: "validator-register", operation: options.operation ?? { name: "alder", consensusKeyId: CONSENSUS_ID, nodeKeyId: NODE_ID_KEY } }) };
      case "id_draft_validator_resign":
        return { draft: 8, preview: JSON.stringify({ ...network, sender: FUNDED_ADDRESS, nonce: "1", id: transactionId, fee: String(options.fee ?? 0n), feeFloor: String(options.fee ?? 0n), memo: "", kind: "validator-resign", operation: options.operation ?? { kind: args["kind"] } }) };
      case "id_draft_sign": return { signed: 9, id: transactionId, summary: "{}" };
      case "id_signed_submit": return { id: transactionId, broadcast: true };
    }
    return undefined;
  });
  const platform: WalletPlatform = { command: async <T>(name: string, args: Record<string, unknown>) => await command(name, args) as T, lockSettled: vi.fn(async () => {}) };
  return { platform, command, log };
}

/** The refusal of a node for a send, as the plugin words it. */
export const notSent = (refusal: string) => new PqError("NotSent", "refused", { refusal });
export { FUNDED_ADDRESS, pin, transactionId };

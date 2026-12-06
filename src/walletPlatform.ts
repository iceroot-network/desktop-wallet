import { lockSettled, pqCommand } from "./pqKeys";
import type { WalletPlatform } from "./shared/wallet-ops/platform";

export const walletPlatform: WalletPlatform = { command: pqCommand, lockSettled };

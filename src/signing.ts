// Which networks the wallet may sign for.
//
// Every account of the IceRoot network is post-quantum (ML-DSA-65), and no classical account or signature
// exists in this wallet. Signing is on for every network of the picker when the build sets
// `VITE_PQ_SIGNING=1`; a build without it reads networks and follows addresses and signs nothing. The
// older devnet of the previous route set has no post-quantum keys, so it never signs.

import type { NetworkSetting } from "./network";
import { isLegacyNetwork } from "./network";

/** The build flag of post-quantum keys and signing on the desktop (pqKeys.ts): off unless the build sets `VITE_PQ_SIGNING=1`. */
export const PQ_SIGNING_FLAG = "VITE_PQ_SIGNING";

/** Whether this build has post-quantum keys switched on. Read at call time, so tests can set it. */
export function pqSigningEnabled(): boolean {
  return import.meta.env[PQ_SIGNING_FLAG] === "1";
}

/** Whether the wallet signs with post-quantum keys on `setting`'s network: every network but the older devnet, with the flag. */
export function pqSigningAvailable(setting: NetworkSetting): boolean {
  return pqSigningEnabled() && !isLegacyNetwork(setting);
}

/** Whether the wallet may create keys, sign and send on `setting`'s network. */
export function signingAvailable(setting: NetworkSetting): boolean {
  return pqSigningAvailable(setting);
}

/** What the wallet says where signing is not offered. */
export const SIGNING_UNAVAILABLE_TEXT = "Sending, voting and creating keys on this network wait for the post-quantum signing library. You can follow addresses and read balances, history and blocks now.";

// Which networks the wallet may sign for.
//
// The wallet's signing is the classical signing of SDK 0.1.0, which only the legacy devnet
// understands. The networks of the picker (`networks.ts`) use post-quantum keys: the wallet reads
// them, and follows addresses on them, but builds and signs nothing until the post-quantum SDK
// replaces this signing. The classical signing stays behind one flag, `VITE_CLASSICAL_SIGNING=1` at
// build time, so a build without the flag cannot sign at all. No new crypto is added here.

import type { NetworkSetting } from "./network";
import { isLegacyNetwork } from "./network";

/** The build flag that keeps classical signing on, for the legacy devnet only. */
export const CLASSICAL_SIGNING_FLAG = "VITE_CLASSICAL_SIGNING";

/**
 * The build flag of post-quantum keys and signing on the desktop (pqKeys.ts): off unless the build sets
 * `VITE_PQ_SIGNING=1`, until the end-to-end run passes and the classical flag above is removed.
 */
export const PQ_SIGNING_FLAG = "VITE_PQ_SIGNING";

/** Whether this build has post-quantum keys switched on. Read at call time, so tests can set it. */
export function pqSigningEnabled(): boolean {
  return import.meta.env[PQ_SIGNING_FLAG] === "1";
}

/** Whether this build has classical signing switched on. Read at call time, so tests can set it. */
export function classicalSigningEnabled(): boolean {
  return import.meta.env[CLASSICAL_SIGNING_FLAG] === "1";
}

/** Whether the wallet may create keys, sign and send classically: the legacy devnet, with the older flag. */
export function classicalSigningAvailable(setting: NetworkSetting): boolean {
  return classicalSigningEnabled() && isLegacyNetwork(setting);
}

/** Whether the wallet signs with post-quantum keys on `setting`'s network: every network but the legacy devnet, with the PQ flag. */
export function pqSigningAvailable(setting: NetworkSetting): boolean {
  return pqSigningEnabled() && !isLegacyNetwork(setting);
}

/** Whether the wallet may create keys, sign and send on `setting`'s network. */
export function signingAvailable(setting: NetworkSetting): boolean {
  return classicalSigningAvailable(setting) || pqSigningAvailable(setting);
}

/** What the wallet says where signing is not offered. */
export const SIGNING_UNAVAILABLE_TEXT = "Sending, voting and creating keys on this network wait for the post-quantum signing library. You can follow addresses and read balances, history and blocks now.";

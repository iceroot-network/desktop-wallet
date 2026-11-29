// A transport for the current-API client that answers from `heartwood-answers.json`: answers a
// local devnet gave (public data only: addresses, hashes, heights, amounts), so the tests run the
// real readers against real shapes without a network.

import type { Post } from "../heartwood";
import answers from "./heartwood-answers.json";

export const RELAY_BASE = "http://127.0.0.11:27669/api";
export const INDEXER_BASE = "http://127.0.0.1:28670/api";
export const RECORDED = answers;
/** The funded devnet account the recording was made for. */
export const FUNDED_ADDRESS: string = answers.address;

export type Call = { base: string; route: string; body: Record<string, unknown> };
type Answer = unknown | ((call: Call) => unknown);

/**
 * A `Post` that answers each route from the recording. `overrides` replaces the answer of a route
 * (a value, or a function of the call); an answer that is an `Error` is thrown.
 */
export function replay(overrides: Readonly<Record<string, Answer>> = {}): { post: Post; calls: Call[] } {
  const calls: Call[] = [];
  const table: Record<string, unknown> = {
    "/network/list": answers.list,
    "/network/configuration": answers.configuration,
    "/network/status": answers.status,
    "/indexer/status": answers.indexerStatus,
    "/account/balance": answers.balance,
    "/account/details": answers.details,
    "/search/transactions": answers.history,
    "/search/blocks": answers.blocks,
    "/validator/list": answers.validators,
  };
  const post: Post = async (base, route, body) => {
    const call = { base, route, body: body as Record<string, unknown> };
    calls.push(call);
    const chosen = Object.hasOwn(overrides, route) ? overrides[route] : table[route];
    const value = typeof chosen === "function" ? (chosen as (call: Call) => unknown)(call) : chosen;
    if (value instanceof Error) throw value;
    if (value === undefined) throw new Error(`no recorded answer for ${route}`);
    return JSON.parse(JSON.stringify(value));
  };
  return { post, calls };
}

/** The recorded `/network/status` with `metadata.finalized_height` set, as a network with finality answers. */
export function withFinality(height: number): unknown {
  const status = JSON.parse(JSON.stringify(answers.status)) as { metadata: Record<string, unknown> };
  status.metadata["finalized_height"] = height;
  return status;
}

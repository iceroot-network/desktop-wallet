// A transport for the current-API client that answers from `heartwood-answers.json`: answers a
// local devnet gave (public data only: addresses, hashes, heights, amounts), so the tests run the
// real readers against real shapes without a network.

import { decodeNodeAnswer } from "../shared/wallet-ops/heartwood";
import type { Post } from "../heartwood";
import offBlock from "./fixtures/sealed-v1/unchanged-off/api-7?raw";
import offTransaction from "./fixtures/sealed-v1/unchanged-off/api-8?raw";
import block from "./fixtures/sealed-v1/block.sealed.json";
import transaction from "./fixtures/sealed-v1/block-transaction.sealed.json";
import mixed from "./fixtures/sealed-v1/search.mixed.json";
import sealed from "./fixtures/sealed-v1/search.sealed.json";
import required from "./fixtures/sealed-v1/error-history-version-required.json";
import unknown from "./fixtures/sealed-v1/error-unknown-field.json";
import relayOff from "./fixtures/sealed-v1/options.unconfigured.relay.json";
import relayOn from "./fixtures/sealed-v1/options.history.relay.json";
import indexerOff from "./fixtures/sealed-v1/options.unconfigured.indexer.json";
import indexerOn from "./fixtures/sealed-v1/options.history.indexer.json";
import answers from "./heartwood-answers.json";

export const RELAY_BASE = "http://127.0.0.1:27669/api";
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
    // The recording contains the first two rows of a longer list. A default replay serves
    // those rows as a complete directory. Paging tests supply their own responses.
    "/validator/list": { ...answers.validators, total_count: answers.validators.validators.length, next_offset: null },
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

/** Switch each server independently, including replacement by an older node at the same URL. */
export function historyReplay() {
  const configured = new Set<string>();
  const captured = (raw: string) => JSON.parse(raw.slice(raw.indexOf("\n") + 1));
  const history = (off: unknown, on: (call: Call) => unknown) => (call: Call) => {
    if (configured.has(call.base)) {
      if (call.body.history_version !== 1) return decodeNodeAnswer(400, JSON.stringify(required));
      return on(call);
    }
    if ("history_version" in call.body) return decodeNodeAnswer(400, JSON.stringify(unknown));
    return off;
  };
  const { post, calls } = replay({
    "/network/options": ({ base }: Call) => base === INDEXER_BASE
      ? configured.has(base) ? indexerOn : indexerOff
      : configured.has(base) ? relayOn : relayOff,
    "/block": history(captured(offBlock), () => block),
    "/block/transaction": history(captured(offTransaction), () => transaction),
    "/search/transactions": history(answers.history, ({ body }) => body.transaction_identifier ? sealed : mixed),
  });
  return { post, calls, configured };
}

import { afterEach, expect, test, vi } from "vitest";
import { defaultNetwork } from "./network";
import { PQ_SIGNING_FLAG, pqSigningAvailable, pqSigningEnabled, signingAvailable } from "./signing";
import * as signing from "./signing";

afterEach(() => { vi.unstubAllEnvs(); });

test("a build without the flag signs on no network", () => {
  vi.stubEnv(PQ_SIGNING_FLAG, "");
  expect(pqSigningEnabled()).toBe(false);
  expect(signingAvailable(defaultNetwork)).toBe(false);
  expect(signingAvailable({ kind: "custom", relay: "http://127.0.0.1:27669/api" })).toBe(false);
});

test("with the flag, post-quantum signing is offered on every network of the current API, never on the older devnet", () => {
  vi.stubEnv(PQ_SIGNING_FLAG, "1");
  expect(pqSigningEnabled()).toBe(true);
  expect(signingAvailable({ kind: "custom", relay: "http://127.0.0.1:27669/api" })).toBe(true);
  expect(pqSigningAvailable({ kind: "testnet", relay: "https://node.example.org:17669/api" })).toBe(true);
  expect(signingAvailable(defaultNetwork)).toBe(false);
  vi.stubEnv(PQ_SIGNING_FLAG, "true");
  expect(pqSigningEnabled()).toBe(false);
});

test("no classical signing flag or switch exists, so none can be set beside the post-quantum flag", () => {
  expect(Object.keys(signing).filter(name => /classical/i.test(name))).toEqual([]);
  // Whatever the environment says about the removed classical flag changes nothing.
  vi.stubEnv("VITE_CLASSICAL_SIGNING", "1");
  vi.stubEnv(PQ_SIGNING_FLAG, "");
  expect(signingAvailable(defaultNetwork)).toBe(false);
  expect(signingAvailable({ kind: "custom", relay: "http://127.0.0.1:27669/api" })).toBe(false);
});

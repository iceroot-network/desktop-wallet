import { afterEach, expect, test, vi } from "vitest";
import { defaultNetwork } from "./network";
import { CLASSICAL_SIGNING_FLAG, classicalSigningEnabled, signingAvailable } from "./signing";

afterEach(() => { vi.unstubAllEnvs(); });

test("a build without the flag signs on no network", () => {
  vi.stubEnv(CLASSICAL_SIGNING_FLAG, "");
  expect(classicalSigningEnabled()).toBe(false);
  expect(signingAvailable(defaultNetwork)).toBe(false);
  expect(signingAvailable({ kind: "custom", relay: "http://127.0.0.1:27669/api" })).toBe(false);
});

test("with the flag, classical signing is offered on the legacy devnet only, never on a network of the current API", () => {
  vi.stubEnv(CLASSICAL_SIGNING_FLAG, "1");
  expect(classicalSigningEnabled()).toBe(true);
  expect(signingAvailable(defaultNetwork)).toBe(true);
  expect(signingAvailable({ kind: "custom", relay: "http://127.0.0.1:27669/api" })).toBe(false);
  expect(signingAvailable({ kind: "testnet", relay: "https://node.example.org:17669/api" })).toBe(false);
  vi.stubEnv(CLASSICAL_SIGNING_FLAG, "true");
  expect(classicalSigningEnabled()).toBe(false);
});

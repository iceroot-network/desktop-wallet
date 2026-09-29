import { afterEach, beforeAll, expect, test, vi } from "vitest";
import { Mnemonic, type Network } from "@iceroot-network/sdk";
import { armor, encrypt } from "@iceroot-network/sdk/keystore";
import { deriveAccount, lockAll, openKeystoreWallet } from "./keys";
import { recordedNetwork } from "./test/replay";

// A later SDK whose web preset is stronger than 0.1.0's (64 MiB, 4 passes, 4 lanes). keys.ts reads
// the preset when it loads, so this file replaces it for every test here.
const RAISED = vi.hoisted(() => ({ memoryKib: 131072, iterations: 3, parallelism: 4 }));
vi.mock("@iceroot-network/sdk/keystore", async original => {
  const real = await original<typeof import("@iceroot-network/sdk/keystore")>();
  return { ...real, PRESETS: { ...real.PRESETS, web: RAISED } };
});

let net: Network;
beforeAll(async () => { ({ net } = await recordedNetwork()); });
afterEach(() => { lockAll(); });

const PASSWORD = "correct horse battery";

function wallet(): { phrase: string; address: string } {
  const phrase = Mnemonic.generate();
  const derived = deriveAccount(net, phrase, { index: 0 });
  const address = derived.address;
  derived.release();
  return { phrase, address };
}

test("a keystore written with an earlier preset still opens after the preset changes", () => {
  const { phrase, address } = wallet();
  const earlier = armor(encrypt(phrase, PASSWORD, { memoryKib: 65536, iterations: 4, parallelism: 4 }));
  expect(openKeystoreWallet(net, "wallet", earlier, PASSWORD, { index: 0, address }).address).toBe(address);
});

test("a keystore with the current preset opens, and parameters the wallet never wrote are still refused", () => {
  const { phrase, address } = wallet();
  const current = armor(encrypt(phrase, PASSWORD, RAISED));
  expect(openKeystoreWallet(net, "wallet", current, PASSWORD, { index: 0, address }).address).toBe(address);
  for (const params of [{ memoryKib: 65536, iterations: 5, parallelism: 4 }, { memoryKib: 131072, iterations: 4, parallelism: 4 }]) {
    const edited = armor(encrypt(phrase, PASSWORD, params));
    expect(() => openKeystoreWallet(net, "other", edited, PASSWORD, { index: 0, address })).toThrow("was not written with this wallet's settings");
  }
});

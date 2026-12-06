#!/usr/bin/env node
// Runs the live read check (src/heartwood.live.test.ts) against a network of the current API.
//
//   node scripts/heartwood-live.mjs
//
// The network comes from the environment:
//   ICEROOT_HEARTWOOD_RELAY      the node's relay API as host:port, for example 127.0.0.11:27669, or an https
//                                address, for example https://api-devnet.iceroot.com
//   ICEROOT_HEARTWOOD_INDEXER    the indexer, the same way (default: the relay's port plus one, or, for an https
//                                address without a port, https://HOST/indexer/api)
//   ICEROOT_HEARTWOOD_ADDRESS    a funded address to read (public; no key or seed is read or needed)
// ICEROOT_HEARTWOOD_WALLETS may name a devnet's genesis wallets file instead of the address: only the
// `address` of its first account is read from it.

import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";

let address = process.env.ICEROOT_HEARTWOOD_ADDRESS;
if (!address && process.env.ICEROOT_HEARTWOOD_WALLETS) {
  const wallets = JSON.parse(readFileSync(process.env.ICEROOT_HEARTWOOD_WALLETS, "utf8"));
  address = wallets.accounts?.[0]?.address;
}
if (!process.env.ICEROOT_HEARTWOOD_RELAY || !address) {
  console.error("heartwood-live: set ICEROOT_HEARTWOOD_RELAY and ICEROOT_HEARTWOOD_ADDRESS (or ICEROOT_HEARTWOOD_WALLETS)");
  process.exit(2);
}
const child = spawn("npx", ["vitest", "run", "src/heartwood.live.test.ts", "--reporter", "verbose"], {
  stdio: "inherit",
  env: { ...process.env, ICEROOT_HEARTWOOD_ADDRESS: address },
});
child.on("exit", (code) => process.exit(code ?? 1));

#!/usr/bin/env node
// Runs the end-to-end test (src/devnet.test.ts) against a devnet.
//
//   npm run test:devnet
//   npm run test:devnet -- --record src/test/devnet-answers.json
//
// The devnet comes from the environment, in either form:
//   ICEROOT_DEVNET_RELAY and ICEROOT_DEVNET_FUNDER   the relay URL (API base path included) and the
//                                                   passphrase of a funded devnet account
//   ICEROOT_E2E_RELAY and ICEROOT_E2E_WALLETS        as the SDK's devnet harness sets them: the relay
//                                                   and the devnet's generated wallets file, whose
//                                                   genesis wallet ICEROOT_E2E_FUNDER (default
//                                                   "genesis-1") funds the test
//
// With --record, the node's answers pass through a proxy on 127.0.0.1 and the ones the unit tests
// replay are written to the file: the answers of the last read of each path, and the node's answers
// to submissions. They hold public devnet data only: addresses, public keys, heights and amounts.

import { spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { parseArgs } from "node:util";

const { values } = parseArgs({ options: { record: { type: "string" } } });

function fail(message) {
  console.error(`devnet-test: ${message}`);
  process.exit(2);
}

let relay = process.env.ICEROOT_DEVNET_RELAY ?? process.env.ICEROOT_E2E_RELAY;
let funder = process.env.ICEROOT_DEVNET_FUNDER;
if (!funder && process.env.ICEROOT_E2E_WALLETS) {
  const label = process.env.ICEROOT_E2E_FUNDER || "genesis-1";
  const wallets = JSON.parse(readFileSync(process.env.ICEROOT_E2E_WALLETS, "utf8"));
  funder = wallets.genesis?.find((wallet) => wallet.label === label)?.passphrase;
  if (!funder) fail(`the devnet's wallets file has no genesis wallet ${label}`);
}
if (!relay || !funder) fail("set ICEROOT_DEVNET_RELAY and ICEROOT_DEVNET_FUNDER, or run inside the SDK's devnet harness");
const upstream = new URL(relay);

/** Paths the unit tests replay; everything else a run reads is left out of the recording. */
const REPLAYED = [/^\/node\/configuration(\/crypto)?$/, /^\/node\/status$/, /^\/wallets\/[^/?]+$/, /^\/wallets\/[^/?]+\/transactions\?/, /^\/delegates\?/, /^\/transactions$/, /^\/transactions\?/, /^\/blocks\/missed\?/];
const recorded = new Map();
const submissions = [];

function startProxy() {
  const server = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    const target = request.url.slice(upstream.pathname.length);
    try {
      const forwarded = Object.fromEntries(Object.entries(request.headers).filter(([name]) => !["host", "connection", "content-length"].includes(name)));
      const answer = await fetch(new URL(request.url, upstream.origin), { method: request.method, headers: forwarded, body: body.length ? body : undefined });
      const text = await answer.text();
      // The headers the SDK reads, and the type of the body.
      const headers = Object.fromEntries(["content-type", "retry-after", "x-block-height"].flatMap((name) => (answer.headers.get(name) === null ? [] : [[name, answer.headers.get(name)]])));
      if (REPLAYED.some((pattern) => pattern.test(target))) {
        const entry = { method: request.method, target, status: answer.status, headers, body: text };
        if (request.method === "POST") submissions.push({ ...entry, request: body.toString("utf8") });
        else recorded.set(`${request.method} ${target}`, entry);
      }
      response.writeHead(answer.status, headers).end(text);
    } catch (error) {
      response.writeHead(502).end(String(error));
    }
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}

let proxy;
if (values.record) {
  proxy = await startProxy();
  relay = `http://127.0.0.1:${proxy.address().port}${upstream.pathname}`;
}

const status = await new Promise((resolve) => {
  const child = spawn("npx", ["vitest", "run", "src/devnet.test.ts"], {
    stdio: "inherit",
    env: { ...process.env, ICEROOT_DEVNET_RELAY: relay, ICEROOT_DEVNET_FUNDER: funder },
  });
  child.on("close", (code, signal) => resolve(code ?? (signal ? 128 : 1)));
});

if (proxy) {
  proxy.close();
  if (status === 0) {
    const recording = { recordedAt: new Date().toISOString(), answers: [...recorded.values()], submissions };
    writeFileSync(values.record, `${JSON.stringify(recording, null, 2)}\n`);
    console.log(`devnet-test: recorded ${recording.answers.length} answers and ${submissions.length} submissions in ${values.record}`);
  }
}
process.exit(status);

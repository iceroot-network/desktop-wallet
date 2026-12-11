#!/usr/bin/env node
// Records the answers the Validator page reads from a devnet (public data only: addresses, hashes, heights, amounts) into
// src/test/validator-answers.json, as heartwood-live.mjs does for the first page. Usage:
//   node scripts/validator-live.mjs RELAY INDEXER SEATED_VALIDATOR STANDBY_VALIDATOR RESIGNED_VALIDATOR
// with RELAY and INDEXER as host:port. SEATED_VALIDATOR holds a seat and forged blocks; STANDBY_VALIDATOR holds none and
// declared sharing terms; RESIGNED_VALIDATOR resigned for now. Nothing here sends a transaction.
import { writeFileSync } from "node:fs";

const [relay, indexer, seated, standby, resigned] = process.argv.slice(2);
if (!relay || !indexer || !seated || !standby || !resigned) { console.error("usage: validator-live.mjs RELAY INDEXER SEATED STANDBY RESIGNED"); process.exit(2); }

async function post(base, route, body) {
  const reply = await fetch(`http://${base}/api${route}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ network_identifier: { blockchain: "iceroot", network: "devnet" }, ...body }) });
  if (reply.status !== 200) throw new Error(`${route} answered ${reply.status}`);
  return await reply.json();
}
const who = address => ({ validator_identifier: { address } });
const forValidator = async address => ({
  record: await post(relay, "/validator", who(address)),
  seat: await post(relay, "/finality/validator", who(address)),
  voters: await post(relay, "/validator/voters", { ...who(address), limit: 3 }),
  blocks: await post(indexer, "/search/blocks", { ...who(address), limit: 3 }),
  reliability: await post(indexer, "/validator/reliability", { ...who(address), windows: [30, 90, 365] }),
  missed: await post(indexer, "/search/missed-slots", { ...who(address), limit: 3 }),
  rounds: await post(indexer, "/validator/rounds", { ...who(address), limit: 3 }),
  terms: await post(indexer, "/validator/terms", { ...who(address), limit: 100 }),
  sharing: await post(indexer, "/validator/sharing", { ...who(address), window_days: 30, limit: 10 }),
});
const configuration = await post(relay, "/network/configuration", {});
const status = await post(relay, "/network/status", {});
const out = {
  note: "Recorded from a local devnet of heartwood-core v0.1.0-testnet.3 (public fixture accounts, worthless). Made by scripts/validator-live.mjs.",
  addresses: { seated, standby, resigned },
  configuration: { epoch_unix: configuration.epoch_unix, token: configuration.token, milestone: { "reward.tiers": configuration.milestone["reward.tiers"], blockTime: configuration.milestone.blockTime, activeValidators: configuration.milestone.activeValidators } },
  status,
  seated: await forValidator(seated),
  standby: await forValidator(standby),
  resigned: { record: await post(relay, "/validator", who(resigned)), seat: await post(relay, "/finality/validator", who(resigned)) },
};
writeFileSync(new URL("../src/test/validator-answers.json", import.meta.url), `${JSON.stringify(out, null, 1)}\n`);
console.log("recorded", Object.keys(out).join(", "));

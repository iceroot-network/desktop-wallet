// The map of sends that may have reached the node and are not settled (shared/wallet-ops/transferSession.ts),
// shared by the operation sessions and the desktop's own Send page: what keeps an entry, and what settles it.
import { beforeEach, expect, test, vi } from "vitest";
import type { WalletPlatform } from "./shared/wallet-ops/platform";
import { PqError } from "./shared/wallet-ops/errors";
import { exactAmount } from "./shared/wallet-ops/pqOperations";
import { forgetUnresolved, holdUnresolved, settleUnresolved, TransferSession, unresolvedSend } from "./shared/wallet-ops/transferSession";

const ADDRESS = "tice1t570a4fs7epum2rqszxp76xtpuza7s6xsv433rgyt787mg7qw5aspxxkr5";
const RECIPIENT = "tice1a6tx5cs3yja4fnf2tya27kkkrn65f0yy6a3gjq9rxve2y2uvyzzs4j38de";
const ID = "1".repeat(64);
const pin = { chainId: "27668", genesisHash: "2".repeat(64) };
const entries = [{ recipient: RECIPIENT, amount: "1" }];

let submits: (() => Promise<unknown>)[] = [];
function session(): TransferSession {
  const network = { ...pin, network: "devnet" };
  const command = vi.fn(async (name: string, args: Record<string, unknown>) => {
    switch (name) {
      case "id_link_open": return { ...network, link: 3, token: { symbol: "ROOT", decimals: 18 } };
      case "id_amount_parse": return { baseUnits: "1000000000000000000", display: "1" };
      case "id_amount_format": return exactAmount(BigInt(args["baseUnits"] as string), 18);
      case "id_draft_transfer": return { draft: 7, preview: JSON.stringify({
        ...network, id: ID, kind: "transfer", sender: ADDRESS, nonce: "1", fee: "1000", feeFloor: "1000", memo: "",
        operation: { outputs: [{ address: RECIPIENT, amount: "1000000000000000000" }] },
      }) };
      case "id_draft_sign": return { signed: 9, id: ID, summary: "{}" };
      case "id_signed_submit": { const next = submits.shift(); if (next) return next(); return { id: ID, broadcast: true }; }
      default: return null;
    }
  });
  const platform: WalletPlatform = { command: async <T>(name: string, args: Record<string, unknown>) => await command(name, args) as T, lockSettled: vi.fn(async () => {}) };
  return new TransferSession({ platform, pin, profileId: "profile", wallet: { address: ADDRESS }, keyHandle: () => 2, addressCheck: () => null, reader: null });
}
const timeout = () => Promise.reject(new PqError("Timeout", "no answer"));
async function sendWithNoAnswer(): Promise<TransferSession> {
  submits = [timeout];
  const one = session();
  await one.prepare(entries, "");
  await one.confirm(entries, "");
  expect(one.view.kept).toBe(true);
  expect(one.view.unknown).toBe(true);
  return one;
}

beforeEach(() => { forgetUnresolved(); submits = []; });

test("an entry kept by a host's own send screen makes a new session start unknown", () => {
  expect(session().view.unknown).toBe(false);
  holdUnresolved(ADDRESS, ID);
  expect(unresolvedSend(ADDRESS)).toBe(ID);
  expect(session().view.unknown).toBe(true);
});

test("a send with no answer stays unsettled after the session closes: the next session starts unknown", async () => {
  const one = await sendWithNoAnswer();
  await one.close();
  expect(unresolvedSend(ADDRESS)).toBe(ID);
  expect(session().view.unknown).toBe(true);
});

test("dropping the kept transaction settles nothing", async () => {
  const one = await sendWithNoAnswer();
  await one.cancelSend();
  expect(one.view.unknown).toBe(true);
  expect(unresolvedSend(ADDRESS)).toBe(ID);
});

test("an admitted send settles it", async () => {
  holdUnresolved(ADDRESS, "e".repeat(64));
  const one = session();
  await one.prepare(entries, "");
  await one.confirm(entries, "");
  expect(one.view.stage).toBe("sent");
  expect(unresolvedSend(ADDRESS)).toBeUndefined();
  await one.close();
});

test("settling with an id settles only that send, not a newer one", () => {
  holdUnresolved(ADDRESS, ID);
  settleUnresolved(ADDRESS, "e".repeat(64));
  expect(unresolvedSend(ADDRESS)).toBe(ID);
  settleUnresolved(ADDRESS, ID);
  expect(unresolvedSend(ADDRESS)).toBeUndefined();
  holdUnresolved(ADDRESS, ID);
  settleUnresolved(ADDRESS);
  expect(unresolvedSend(ADDRESS)).toBeUndefined();
});

test("the app's own reset forgets every entry", () => {
  holdUnresolved(ADDRESS, ID);
  holdUnresolved(RECIPIENT, "e".repeat(64));
  forgetUnresolved();
  expect(unresolvedSend(ADDRESS)).toBeUndefined();
  expect(unresolvedSend(RECIPIENT)).toBeUndefined();
});

// A live check of what the page refuses before signing, and of the history of the recipient of a lock, against the
// devnet that `src-tauri/tests/all_transaction_types_live.rs` leaves behind (it prints the addresses and the asset):
//
//   ICEROOT_HEARTWOOD_RELAY=127.28.161.11:27669 ICEROOT_HEARTWOOD_INDEXER=127.28.161.16:27670 \
//   ICEROOT_LIVE_POOR=<address of the account with 100 ROOT and 10 units> ICEROOT_LIVE_RECIPIENT=<address of Y> \
//   ICEROOT_LIVE_ASSET=<the asset id> npx vitest run src/requestGuards.live.test.ts
//
// Without them the test is skipped, so `npm test` never needs a network. It only reads: the plugin is a stand-in that
// answers a draft with the preview the form asks for, and no key is held or transaction sent.

import { describe, expect, test } from "vitest";
import { incomingLockRowsFrom } from "./activityRows";
import { burnAssetRequest, htlcClaimRequest, htlcLockRequest, soonestUnlock, timeLockTransferRequest } from "./assetOps";
import { readAssetInfo, readRelease, slotAt } from "./chainReads";
import { heartwoodOf, openHeartwood } from "./heartwoodNetwork";
import { checkEndpoint } from "./networks";
import { guarded, PreSignRefusal } from "./requestGuards";
import { HeartwoodReader } from "./shared/wallet-ops/heartwood";
import type { WalletPlatform } from "./shared/wallet-ops/platform";

const relayText: string | undefined = import.meta.env.ICEROOT_HEARTWOOD_RELAY;
const indexerText: string | undefined = import.meta.env.ICEROOT_HEARTWOOD_INDEXER;
const poor: string | undefined = import.meta.env.ICEROOT_LIVE_POOR;
const recipient: string | undefined = import.meta.env.ICEROOT_LIVE_RECIPIENT;
const assetId: string | undefined = import.meta.env.ICEROOT_LIVE_ASSET;

const okAddress = () => null;
const link = { link: 5 } as never;

describe.skipIf(!relayText || !indexerText || !poor || !recipient || !assetId)("the page's refusals before signing, on a live devnet", () => {
  async function connect() {
    const relay = checkEndpoint(relayText ?? "127.0.0.1:1");
    const indexer = checkEndpoint(indexerText ?? "127.0.0.1:1");
    if (!relay.ok || !indexer.ok || !indexer.base) throw new Error("the endpoints do not read");
    const { net } = await openHeartwood({ relay: relay.base, indexer: indexer.base });
    const connected = heartwoodOf(net)!;
    const reader = new HeartwoodReader(connected.reader.target, connected.reader.post);
    // The app's own reads (`operations.read`) check the chain first, which also tells the reader the network's name.
    await reader.configuration();
    return reader;
  }
  const refused = async (promise: Promise<unknown>) => {
    try { await promise; } catch (reason) { expect(reason).toBeInstanceOf(PreSignRefusal); return (reason as Error).message; }
    throw new Error("nothing was refused");
  };
  const asked: string[] = [];
  const platform: WalletPlatform = {
    lockSettled: async () => undefined,
    command: async (name: string): Promise<never> => { asked.push(name); throw new Error(`${name} must not be asked before the refusal`); },
  };

  test("the network states its round, and the soonest unlock follows from it", async () => {
    const reader = await connect();
    const release = await readRelease(reader);
    console.log(`round of ${release.roundSlots} slots, block time ${release.blockTime}s`);
    expect(release.roundSlots).toBeGreaterThan(0);
    const now = Date.now();
    const soonest = soonestUnlock(release, now)!;
    expect(soonest.slot).toBe(slotAt(now / 1000, release) + release.roundSlots! + 1);
    expect(() => timeLockTransferRequest(platform, { id: assetId!, symbol: "GLD", decimals: 2 }, [{ recipient: recipient!, amount: "1", unlockSlot: slotAt(now / 1000, release) + 8 }], "", release, okAddress, now)).toThrow(/too soon/);
  });

  test("an account that holds 100 ROOT and 10 units of an asset is refused for more, in the asset and in ROOT", async () => {
    const reader = await connect();
    const read = <T,>(query: (reader: HeartwoodReader) => Promise<T>) => query(reader);
    const gld = { id: assetId!, symbol: "GLD", decimals: 2 };
    const far = slotAt(Date.now() / 1000, await readRelease(reader)) + 100_000;
    const cases: [string, ReturnType<typeof burnAssetRequest>, RegExp][] = [
      ["a burn of 11 units", burnAssetRequest(platform, gld, "0.11", ""), /holds 0.1 GLD, which is less than the 0.11 GLD this needs/],
      ["a time lock of 11 units", timeLockTransferRequest(platform, gld, [{ recipient: recipient!, amount: "0.11", unlockSlot: far }], "", undefined, okAddress), /holds 0.1 GLD, which is less than the 0.11 GLD/],
      ["a hash lock of 11 units", htlcLockRequest(platform, gld, recipient!, "0.11", "bb".repeat(32), 99_999, "", okAddress), /holds 0.1 GLD, which is less than the 0.11 GLD/],
      ["a time lock of 200 ROOT", timeLockTransferRequest(platform, { id: "0".repeat(64), symbol: "ROOT", decimals: 18 }, [{ recipient: recipient!, amount: "200", unlockSlot: far }], "", undefined, okAddress), /holds 100 ROOT, which is less than the 200 ROOT this needs, before the network fee/],
    ];
    for (const [name, request, message] of cases) {
      const sentence = await refused(guarded(request, read, poor!).build(link, 9));
      console.log(`${name}: ${sentence}`);
      expect(sentence, name).toMatch(message);
    }
    expect(asked).toEqual([]);
  });

  test("a claim of a lock that does not exist, and an accept of a given-up authority, are refused by what the node says", async () => {
    const reader = await connect();
    const read = <T,>(query: (reader: HeartwoodReader) => Promise<T>) => query(reader);
    const gld = { id: assetId!, symbol: "GLD", decimals: 2 };
    const claim = htlcClaimRequest(platform, gld, "17".repeat(32), "a5".repeat(32), "");
    expect(await refused(guarded(claim, read, recipient!).build(link, 9))).toMatch(/not open any more/);
    const info = await readAssetInfo(reader, assetId!);
    console.log(`authority of the asset: ${info.authority.kind}`);
    expect(info.authority.kind).toBe("renounced");
  });

  test("the locks sent to the account show in its history as received, once each", async () => {
    const reader = await connect();
    const rows = await incomingLockRowsFrom(reader, recipient!);
    for (const row of rows) console.log(`${row.headline} | ${row.type} | block ${row.height} | ${row.lines.map(line => `${line.label}: ${line.value}`).join(" ; ")}`);
    expect(rows.map(row => row.type).sort()).toEqual(["HTLC_LOCK", "TIME_LOCK_TRANSFER"]);
    expect(rows.every(row => row.direction === "received")).toBe(true);
    expect(rows.map(row => row.headline).sort()).toEqual(["Hash lock received · 4 GLD", "Time lock received · 3 GLD"]);
  });
});

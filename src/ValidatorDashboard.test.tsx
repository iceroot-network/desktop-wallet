// @vitest-environment jsdom
import { createElement } from "react";
import { afterEach, beforeAll, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import axe from "axe-core";
import type { Network, ValidatorInfo } from "./chainTypes";
import { ValidatorDashboard } from "./ValidatorDashboard";
import { RewardsSection } from "./ValidatorRewards";
import { ChainError } from "./heartwood";
import type { HeartwoodReader } from "./shared/wallet-ops/heartwood";
import recorded from "./test/validator-answers.json";
import { addressFor } from "./test/addresses";
import { recordedAddresses, recordedNetwork } from "./test/replay";
import {
  ReadQueue, readFinalizedHeight, readMissedSlots, readReliability, readRewardTiers, readRounds, readSeat, readSharing, readTerms, readValidatorRecord, readVoters, validatorReads,
  type ValidatorReads,
} from "./validatorReads";
import { loadWalletData, type WalletData, type WalletView } from "./walletData";
import type { WalletReference } from "./storage";

let net: Network;
let ref: WalletReference;
let data: WalletData;
let first: ValidatorInfo;
beforeAll(async () => {
  ({ net } = await recordedNetwork());
  const [, address] = recordedAddresses();
  ref = { id: "wallet", name: "Main", kind: "watch", address, createdAt: "2026-01-01" };
  data = await loadWalletData(net, [ref]);
  [first] = data.validators;
});
afterEach(cleanup);

const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value));
type Json = Record<string, unknown>;
const TIP = Date.UTC(2026, 11, 11, 12);
const REGISTERED = Date.UTC(2026, 11, 10, 6);
let nextKey = 0;

/** The wallet's account as a validator named like the recorded one, under the wallet's own address. */
function asValidator(): WalletData {
  const withName: WalletData = { ...data, wallets: data.wallets.map((view): WalletView => ({ ...view, info: { ...view.info, validatorName: first.name } })) };
  return { ...withName, validators: data.validators.map(each => each.name === first.name ? { ...each, address: data.wallets[0]!.info.address } : each) };
}

/** Thirty blocks an indexer holds for the validator, newest first, a block every 424 seconds back from the tip. */
const BLOCKS = Array.from({ length: 30 }, (_, index) => ({ height: 600 - index * 7, timeMs: TIP - index * 424_000 }));

/** Reads that answer from the recordings, each replaceable. */
function reads(overrides: Partial<ValidatorReads> = {}): ValidatorReads {
  const stamp = { height: 600, timeMs: TIP };
  const base: ValidatorReads = {
    queue: new ReadQueue(async () => {}),
    record: async () => readValidatorRecord(clone(recorded.seated.record) as Json),
    seat: async () => readSeat(clone(recorded.seated.seat) as Json),
    rewardTiers: async () => readRewardTiers(clone(recorded.configuration) as Json),
    finalizedHeight: async () => readFinalizedHeight(clone(recorded.status) as Json),
    blockTime: async height => (height === 1 ? REGISTERED : TIP - 60_000),
    rewardBlocks: async (_address, query) => {
      const inside = BLOCKS.filter(block => block.timeMs >= (query.minTimeMs ?? 0) && block.timeMs <= (query.maxTimeMs ?? Infinity));
      return {
        blocks: inside.slice(query.offset, query.offset + query.limit).map(block => ({ height: block.height, timeMs: block.timeMs, round: 3, reward: 1_800_000_000_000_000_000n, fees: 5_000_000_000_000_000n, received: 1_625_000_000_000_000_000n })),
        nextOffset: query.offset + query.limit < inside.length ? query.offset + query.limit : null,
        total: inside.length, stamp,
      };
    },
    reliability: async () => readReliability(clone(recorded.seated.reliability) as Json),
    missedSlots: async () => readMissedSlots(clone(recorded.seated.missed) as Json),
    rounds: async () => readRounds(clone(recorded.seated.rounds) as Json),
    voters: async () => readVoters(clone(recorded.seated.voters) as Json),
    terms: async () => readTerms(clone(recorded.seated.terms) as Json),
    sharing: async () => readSharing(clone(recorded.seated.sharing) as Json),
  };
  return { ...base, ...overrides };
}

test("a refused directory does not mark an existing validator as unregistered", () => {
  show(null, { data: { ...asValidator(), validators: [], directoryUnavailable: true } });
  expect(screen.getByRole("alert").textContent).toContain("Could not load all validators.");
  expect(screen.queryByText(/account is not a validator/)).toBeNull();
});

function show(given: ValidatorReads | null, options: { data?: WalletData; hideBalances?: boolean; selected?: WalletReference | null; onProfile?: () => void } = {}) {
  const view = options.data ?? asValidator();
  const selected = options.selected === undefined ? ref : options.selected;
  return render(createElement(ValidatorDashboard, { net, data: view, selectedWalletId: selected?.id ?? "", onSelectWallet: () => {}, hideBalances: options.hideBalances === true, selected, reads: given, cacheKey: `test:${nextKey += 1}`, onProfile: options.onProfile ?? (() => {}) }));
}
const open = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const facts = () => Object.fromEntries([...document.querySelectorAll("dl.flow-facts > div")].map(row => [row.querySelector("dt")?.textContent, row.querySelector("dd")?.textContent]));

test("the page reads, then shows the validator's status, seat, rank, votes and the block it was read at", async () => {
  show(reads());
  expect(screen.getByRole("status").textContent).toBe("Reading the validator…");
  await screen.findByRole("heading", { name: "Overview" });
  await waitFor(() => expect(facts()["Seat"]).toBe("Holds a seat"));
  expect(facts()).toMatchObject({ Status: "registered", Rank: "1 among the seated validators", "Registered at height": "1", Software: "0.1.0" });
  expect(facts()["Name"]).toBe(recorded.seated.record.validator.name);
  expect(document.body.textContent).toMatch(/Read at block \d+ · 2026-12-11/);
  // The production rate is read only in its own section.
  expect(facts()["Production, last 30 days"]).toBe("Open Production to read it");
  expect(document.querySelector('nav[aria-label="Validator sections"] button[aria-pressed="true"]')?.textContent).toBe("Overview");
});

test.each([true, false])("round membership without finality does not imply eligibility (%s)", async seated => {
  show(reads({ seat: async () => ({
    seated, seatedRank: seated ? 2 : null, eligible: null, jailedUntilRound: null, withheldUntilRound: null, change: null,
  }) }));
  await waitFor(() => expect(facts()["Seat"]).toBe(seated ? "Holds a seat" : "Holds no seat"));
  expect(facts()["Rank"]).toBe(seated ? "2 among the seated validators" : "1 in the vote ranking");
});

test("the open overview catches up to the latest block after an older seat read finishes", async () => {
  const waiting = readSeat(recorded.standby.seat);
  const seated = readSeat(recorded.seated.seat);
  let finishOlder!: (value: typeof waiting) => void;
  let finishLatest!: (value: typeof seated) => void;
  const older = new Promise<typeof waiting>(resolve => { finishOlder = resolve; });
  const latest = new Promise<typeof seated>(resolve => { finishLatest = resolve; });
  const seat = vi.fn().mockReturnValueOnce(older).mockReturnValue(latest);
  const initial = asValidator();
  const given = reads({ seat });
  const view = (height: bigint) => <ValidatorDashboard net={net} data={{ ...initial, height }} selectedWalletId={ref.id}
    onSelectWallet={() => {}} selected={ref} reads={given} onProfile={() => {}} />;
  const dashboard = render(view(601n));
  dashboard.rerender(view(602n));
  dashboard.rerender(view(603n));
  expect(seat).toHaveBeenCalledTimes(1);

  await act(async () => finishOlder(waiting));
  expect(seat).toHaveBeenCalledTimes(2);
  expect(screen.getByText("Refreshing validator status…")).toBeTruthy();

  await act(async () => finishLatest(seated));
  expect(facts()["Seat"]).toBe("Holds a seat");
  expect(screen.queryByText("Refreshing validator status…")).toBeNull();
  dashboard.unmount();
  render(view(603n));
  await waitFor(() => expect(facts()["Seat"]).toBe("Holds a seat"));
});

test("a failed seat read leaves a top-ranked validator's seat unknown until Retry succeeds", async () => {
  const record = { ...recorded.seated.record, validator: { ...recorded.seated.record.validator, ranking: { ...recorded.seated.record.validator.ranking, rank: 44 } } };
  const seat = vi.fn()
    .mockRejectedValueOnce(new ChainError("unavailable", "The network is unavailable. Try again in a moment."))
    .mockImplementation(async () => readSeat(recorded.standby.seat));
  show(reads({ record: async () => readValidatorRecord(record), seat }));
  const alert = await screen.findByRole("alert");
  expect(facts()).toMatchObject({ Seat: "Seat status unavailable", Rank: "44 in the vote ranking" });
  expect(screen.getByText("The network’s round roster is unavailable.")).toBeTruthy();
  fireEvent.click(within(alert).getByRole("button", { name: "Retry" }));
  await waitFor(() => expect(facts()).toMatchObject({ Seat: "Waiting for a seat", Rank: "44 in the vote ranking" }));
  expect(screen.queryByRole("alert")).toBeNull();
});

test("a validator with no ranking and no seat answer is not ranked yet", async () => {
  const record = { ...recorded.standby.record, validator: { ...recorded.standby.record.validator, ranking: null } };
  show(reads({ record: async () => readValidatorRecord(record), seat: async () => null }));
  await waitFor(() => expect(facts()).toMatchObject({ Seat: "Not ranked yet", Rank: "No rank yet" }));
});

test("a seated validator outside the cutoff keeps its seat and seated rank", async () => {
  const record = { ...recorded.seated.record, validator: { ...recorded.seated.record.validator, ranking: { ...recorded.seated.record.validator.ranking, rank: 60, seated: false } } };
  show(reads({ record: async () => readValidatorRecord(record) }));
  await waitFor(() => expect(facts()).toMatchObject({ Status: "registered", Seat: "Holds a seat", Rank: "1 among the seated validators" }));
});

test("the dashboard refuses a different validator until Retry returns the selected account", async () => {
  const other = addressFor("other validator");
  let address = other;
  const reader = {
    networkName: "devnet", target: { relay: "relay" },
    post: async () => ({ ...recorded.seated.record, validator: { ...recorded.seated.record.validator, address } }),
  } as unknown as HeartwoodReader;
  const lookup = validatorReads(reader, new ReadQueue(async () => {}));
  show(reads({ record: lookup.record }));
  const alert = await screen.findByRole("alert");
  expect(screen.queryByRole("heading", { name: "Overview" })).toBeNull();
  expect(document.body.textContent).not.toContain(other);
  address = ref.address;
  fireEvent.click(within(alert).getByRole("button", { name: "Retry" }));
  await screen.findByRole("heading", { name: "Overview" });
  expect(screen.queryByRole("alert")).toBeNull();
});

const staleNotice = "Showing the last successful read. This information may be out of date.";

test.each([
  "outage", "busy", "first", "missing", "malformed", "unexpected body", "cancelled", "wrong chain", "different wallet", "different network",
  "limited", "server", "gateway", "overloaded", "timeout", "invalid gateway", "not supported", "denied",
])("dashboard refresh retains only a matching successful read (%s)", async mode => {
  const initial = asValidator();
  const record = vi.fn(reads().record);
  const transient = new ChainError("unavailable", "The network is unavailable. Try again in a moment.");
  const reason = mode === "busy" ? new ChainError("refused", "Busy", { status: 503 })
    : mode === "limited" ? new ChainError("rate-limited", "Limited", { status: 429 })
    : mode === "server" ? new ChainError("refused", "Temporary", { status: 500 })
    : mode === "gateway" ? new ChainError("unavailable", "Temporary", { status: 502 })
    : mode === "overloaded" ? new ChainError("unavailable", "Temporary", { status: 503 })
    : mode === "timeout" ? new ChainError("refused", "Temporary", { status: 504 })
    : mode === "invalid gateway" ? new ChainError("bad-answer", "Malformed", { status: 502 })
    : mode === "not supported" ? new ChainError("refused", "Unavailable", { status: 501 })
    : mode === "denied" ? new ChainError("refused", "Denied", { status: 403 })
    : mode === "missing" ? new ChainError("refused", "Missing", { status: 404, nodeCode: "validator_not_found" })
    : mode === "malformed" ? new ChainError("bad-answer", "Malformed", { what: "validator.address" })
    : mode === "unexpected body" ? new ChainError("unavailable", "Unavailable", { status: 200 })
    : mode === "cancelled" ? new ChainError("unavailable", "Cancelled", { cancelled: true })
    : mode === "wrong chain" ? new ChainError("wrong-chain", "Wrong network") : transient;
  if (mode === "first") record.mockRejectedValueOnce(reason);
  const given = reads({ record });
  const view = (height: bigint) => {
    const otherWallet = height > 601n && mode === "different wallet";
    const otherNetwork = height > 601n && mode === "different network";
    const selected = otherWallet ? { ...ref, id: "second" } : ref;
    const wallets = initial.wallets.map(w => ({ ...w, ref: selected }));
    return <ValidatorDashboard net={net} data={{ ...initial, wallets, height }} selectedWalletId={selected.id}
      cacheKey={otherNetwork ? "other" : "current"} onSelectWallet={() => {}} selected={selected} reads={given} onProfile={() => {}} />;
  };
  const dashboard = render(view(601n));
  if (mode !== "first") {
    await screen.findByRole("heading", { name: "Overview" });
    record.mockRejectedValueOnce(reason);
    dashboard.rerender(view(602n));
  }
  const notice = await screen.findByRole("alert");
  const keep = ["outage", "busy", "limited", "server", "gateway", "overloaded", "timeout"].includes(mode);
  expect(!!screen.queryByRole("heading", { name: "Overview" })).toBe(keep);
  expect(notice.textContent?.includes(staleNotice)).toBe(keep);
  if (!keep) return;
  expect(screen.getByText(/^Read at block /).textContent).toContain(String(readValidatorRecord(recorded.seated.record).stamp.height));
  fireEvent.click(within(notice).getByRole("button", { name: "Retry" }));
  expect(screen.getByRole("heading", { name: "Overview" })).toBeTruthy();
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  expect(record).toHaveBeenCalledTimes(3);
});

test("dashboard refresh preserves the open reward page through an outage and retry", async () => {
  const record = vi.fn(reads().record);
  const given = reads({ record });
  const view = (height: bigint) => <ValidatorDashboard net={net} data={{ ...asValidator(), height }} selectedWalletId={ref.id}
    onSelectWallet={() => {}} selected={ref} reads={given} onProfile={() => {}} />;
  const dashboard = render(view(601n));
  await screen.findByRole("heading", { name: "Overview" });
  open("Rewards");
  fireEvent.click(await screen.findByRole("button", { name: "Older" }));
  await screen.findByText("Page 2 of 2");
  record.mockRejectedValueOnce(new ChainError("unavailable", "Unavailable"));
  dashboard.rerender(view(602n));
  const notice = await screen.findByRole("alert");
  expect(screen.getByText("Page 2 of 2")).toBeTruthy();
  fireEvent.click(within(notice).getByRole("button", { name: "Retry" }));
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  expect(screen.getByText("Page 2 of 2")).toBeTruthy();
});

test("dashboard refresh marks separate record and seat failures and clears each after a fresh read", async () => {
  const initial = asValidator();
  const record = vi.fn(reads().record);
  const seat = vi.fn(reads().seat);
  const given = reads({ record, seat });
  const view = (height: bigint) => <ValidatorDashboard net={net} data={{ ...initial, height }} selectedWalletId={ref.id}
    onSelectWallet={() => {}} selected={ref} reads={given} onProfile={() => {}} />;
  const dashboard = render(view(601n));
  await waitFor(() => expect(facts()["Seat"]).toBe("Holds a seat"));
  record.mockRejectedValueOnce(new ChainError("unavailable", "Record unavailable"));
  seat.mockRejectedValueOnce(new ChainError("unavailable", "Seat unavailable"));
  dashboard.rerender(view(602n));
  await waitFor(() => expect(screen.getAllByRole("alert")).toHaveLength(2));
  for (const warning of screen.getAllByRole("alert")) expect(warning.textContent).toContain(staleNotice);
  expect(facts()["Seat"]).toBe("Holds a seat");
  dashboard.rerender(view(603n));
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
});

test("reward progress reflects the new run while the last complete total stays visible", async () => {
  const source = reads();
  let more = false;
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const rewardBlocks: ValidatorReads["rewardBlocks"] = async (address, query) => {
    if (more && query.minTimeMs !== undefined && query.minTimeMs <= TIP - 30 * 86_400_000) await gate;
    return source.rewardBlocks(address, query);
  };
  show(reads({ rewardBlocks, blockTime: async height => height === 1 ? TIP - 100 * 86_400_000 : TIP - 60_000 }));
  open("Rewards");
  await screen.findByText(/^Counted 30 UTC days/);
  const totals = () => document.querySelector(".validator-totals")?.textContent;
  const complete = totals();
  more = true;
  try {
    open("Count more");
    await screen.findByText("Counting rewards for 30 of 90 UTC days.");
    expect(screen.queryByText(/^Counted 30 UTC days/)).toBeNull();
    expect(totals()).toBe(complete);
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Count more" }).disabled).toBe(true);
  } finally { await act(async () => release()); }
  await screen.findByText(/^Counted 90 UTC days/);
  expect(screen.queryByText(/^Counting rewards for/)).toBeNull();
});

test.each(["outage", "malformed"])("dashboard refresh never reports a partial calculation as the previous total (%s)", async mode => {
  const source = reads();
  let fail = false;
  let visited = 0;
  const rewardBlocks: ValidatorReads["rewardBlocks"] = async (address, query) => {
    if (fail && query.minTimeMs !== undefined && ++visited === 2) {
      throw new ChainError(mode === "outage" ? "unavailable" : "bad-answer", "Count unavailable");
    }
    return source.rewardBlocks(address, query);
  };
  show(reads({ rewardBlocks, blockTime: async height => height === 1 ? TIP - 100 * 86_400_000 : TIP - 60_000 }));
  open("Rewards");
  await screen.findByText(/^Counted 30 UTC days/);
  const totals = () => document.querySelector(".validator-totals")?.textContent;
  const complete = totals();
  expect(complete).toContain("48.75 ROOT");
  fail = true;
  open("Count more");
  const notice = await screen.findByRole("alert");
  expect(notice.textContent?.includes(staleNotice)).toBe(mode === "outage");
  if (mode === "outage") expect(totals()).toBe(complete);
  else expect(totals()).not.toContain("ROOT");
  fail = false;
  fireEvent.click(within(notice).getByRole("button", { name: "Retry" }));
  if (mode === "outage") expect(totals()).toBe(complete);
  await screen.findByText(/^Counted 90 UTC days/);
  expect(screen.queryByRole("alert")).toBeNull();
});

test("a failed read says so with Retry, which reads again", async () => {
  const record = vi.fn()
    .mockRejectedValueOnce(new ChainError("unavailable", "The network is unavailable. Try again in a moment."))
    .mockImplementation(async () => readValidatorRecord(clone(recorded.seated.record) as Json));
  show(reads({ record }));
  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toContain("The network is unavailable");
  fireEvent.click(within(alert).getByRole("button", { name: "Retry" }));
  await screen.findByRole("heading", { name: "Overview" });
  expect(record).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole("alert")).toBeNull();
});

test("an indexer that has not seen the validator is told plainly, with no Retry", async () => {
  show(reads({ rewardBlocks: async () => { throw new ChainError("refused", "The node refused the request.", { status: 404, nodeCode: "validator_not_found" }); } }));
  await screen.findByRole("heading", { name: "Overview" });
  open("Rewards");
  const note = await screen.findAllByText("The indexer has not seen this validator yet.");
  expect(note.length).toBeGreaterThan(0);
  expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
});

test("a busy indexer is named as busy", async () => {
  const busy = new ChainError("refused", "The network is unavailable. Try again in a moment.", { status: 503, nodeCode: "unavailable" });
  show(reads({ reliability: async () => { throw busy; } }));
  await screen.findByRole("heading", { name: "Overview" });
  open("Production");
  const alert = await screen.findByText("The indexer is busy. Try again in a moment.");
  expect(alert.closest("[role=alert]")).not.toBeNull();
});

test("a wallet whose account is no validator is told so, with a way to the Profile", () => {
  const onProfile = vi.fn();
  show(reads(), { data, onProfile });
  expect(screen.getByText(/This wallet's account is not a validator\./)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Open validator profile" }));
  expect(onProfile).toHaveBeenCalledOnce();
  expect(screen.queryByRole("navigation", { name: "Validator sections" })).toBeNull();
});

test("no wallet, and a network that is no node's, are told", () => {
  show(reads(), { selected: null });
  expect(screen.getByText(/No wallet yet/)).toBeTruthy();
  cleanup();
  show(null);
  expect(screen.getByText("Connect to the confirmed network to read this validator.")).toBeTruthy();
});

test.each(["automatic", "missing height", "earlier height", "bad round", "before registration", "absent", "other reason", "active"] as const)(
  "the dashboard explains only verified network inactivity (%s)", async mode => {
    const record = clone(recorded.resigned.record) as Json;
    record["block_identifier"] = { index: 12020, hash: "b".repeat(64) };
    const validator = record["validator"] as Json;
    validator["address"] = data.wallets[0]!.info.address;
    validator["registration_height"] = 400;
    if (mode === "active") validator["status"] = "active";
    validator["resignation"] = mode === "absent" ? undefined : {
      reason: mode === "other reason" ? "other" : "inactivity",
      height: mode === "before registration" ? 399 : 12000,
      last_inactive_round: mode === "bad round" ? -5 : 1100,
      earliest_revoke_height: mode === "missing height" ? null : mode === "earlier height" ? 12000 : 12992,
    };
    show(reads({ record: async () => readValidatorRecord(record), seat: async () => readSeat(recorded.seated.seat) }));
    await screen.findByRole("heading", { name: "Overview" });
    const explained = mode === "automatic" || mode === "missing height" || mode === "earlier height";
    expect(!!screen.queryByText("The network temporarily resigned this validator for inactivity.")).toBe(explained);
    expect(!!screen.queryByText("Revocation still depends on the network’s other checks.")).toBe(explained);
    expect(facts()["Last inactive round"]).toBe(explained ? "1100" : undefined);
    expect(facts()["Earliest block to revoke"]).toBe(mode === "automatic" ? "12992" : undefined);
    if (explained) expect(screen.getByRole("note").textContent).not.toContain("keeps forging");
  },
);

test("a resigned validator keeps the page with a banner that a seat is kept until it is replaced", async () => {
  const resigned = clone(recorded.resigned.record) as Json;
  ((resigned["validator"] as Json)["address"]) = data.wallets[0]!.info.address;
  show(reads({ record: async () => readValidatorRecord(resigned), seat: async () => readSeat({ ...recorded.seated.seat, eligible: false }) }));
  const banner = await screen.findByRole("note");
  expect(banner.textContent).toContain("resigned for now");
  expect(banner.textContent).toContain("keeps forging until another validator replaces it");
  expect(banner.textContent).toContain("Revoke the resignation on the Validator profile page");
  await waitFor(() => expect(facts()).toMatchObject({ Status: "resigned for now", Seat: "Holds a seat", Rank: "1 among the seated validators" }));
  const permanent = clone(resigned) as Json;
  (permanent["validator"] as Json)["status"] = "resigned_permanent";
  cleanup();
  show(reads({ record: async () => readValidatorRecord(permanent), seat: async () => readSeat(recorded.resigned.seat) }));
  expect((await screen.findByRole("note")).textContent).toContain("resigned for good");
  await waitFor(() => expect(facts()).toMatchObject({ Status: "resigned for good", Seat: "Holds no seat", Rank: "No rank yet" }));
});

test("a jailed validator is worded as the seat answer states it", async () => {
  const jailed = { enforced: true, seated: false, seated_rank: null, eligible: false, jailed: { until_round: 40, withheld_until_round: 44, evidence_height: 9 }, pending_change: { election_height: 5, role: "leaving" } };
  show(reads({ seat: async () => readSeat(jailed) }));
  await waitFor(() => expect(facts()["Seat"]).toBe("Holds no seat. Jailed until round 40 (rewards withheld until round 44). Leaving the seat set"));
});

test("privacy mode hides every amount and the address and keeps heights, times and counts", async () => {
  show(reads(), { hideBalances: true });
  await waitFor(() => expect(facts()["Seat"]).toBe("Holds a seat"));
  expect(facts()["Address"]).toBe("••••••••••••");
  expect(facts()["Vote weight"]).toBe("••••");
  expect(facts()["Voters"]).toBe("••••");
  open("Rewards");
  const table = await screen.findByRole("table", { name: /Blocks forged/ });
  const row = within(table).getAllByRole("row")[1]!;
  expect(within(row).getAllByRole("cell").map(cell => cell.textContent).slice(1)).toEqual(["3", "••••", "••••", "••••"]);
  expect(within(row).getByRole("rowheader").textContent).toBe("600");
  await screen.findByText(/^Counted \d+ UTC days/);
  for (const total of document.querySelectorAll(".validator-totals dd")) expect(total.textContent).toBe("••••");
  expect(document.body.textContent).not.toMatch(/1\.62/);
});

test("rewards: each block with its reward, fees and what was received, and the sums of the days, exact", async () => {
  show(reads());
  open("Rewards");
  const table = await screen.findByRole("table", { name: /Blocks forged by this validator/ });
  const rows = within(table).getAllByRole("row");
  expect(rows).toHaveLength(26);
  expect(within(rows[1]!).getAllByRole("cell").map(cell => cell.textContent)).toEqual(["2026-12-11 12:00:00 UTC", "3", "1.8 ROOT", "0.005 ROOT", "1.625 ROOT"]);
  expect(screen.getAllByRole("columnheader").map(cell => cell.textContent)).toEqual(["Block", "Time", "Round", "Block reward", "Fees", "Received"]);
  // Thirty blocks of 1.625 ROOT: 48.75 ROOT, all in today's UTC day (12:00 back 3.5 hours).
  await screen.findByText(/^Counted 2 UTC days/);
  const totals = Object.fromEntries([...document.querySelectorAll(".validator-totals > div")].map(box => [box.querySelector("dt")?.textContent, box.querySelector("dd")?.textContent]));
  expect(totals).toEqual({ "Today (UTC)": "48.75 ROOT", "Last 7 days": "48.75 ROOT", "Last 30 days": "48.75 ROOT", "Since registration": "48.75 ROOT" });
  expect(document.body.textContent).toContain("Received is what reached this account after Development and Ecosystem Funding and the burned part of the fees. A jailed validator's block reward is withheld; only fees are paid.");
  expect(screen.getByText(/^Counted from 2026-12-10 to block 600\./)).toBeTruthy();
});

test("rewards: paging goes to the next 25 blocks and the focus returns to the heading", async () => {
  const rewardBlocks = vi.fn(reads().rewardBlocks);
  show(reads({ rewardBlocks }));
  open("Rewards");
  await screen.findByRole("table", { name: /Blocks forged/ });
  expect(screen.getByText("Page 1 of 2")).toBeTruthy();
  expect((screen.getByRole("button", { name: "Newer" }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Older" }));
  await screen.findByText("Page 2 of 2");
  await waitFor(() => expect(within(screen.getByRole("table", { name: /Blocks forged/ })).getAllByRole("row")).toHaveLength(6));
  expect(rewardBlocks).toHaveBeenCalledWith(expect.anything(), { offset: 25, limit: 25 });
  expect(document.activeElement?.textContent).toBe("Rewards");
  expect((screen.getByRole("button", { name: "Older" }) as HTMLButtonElement).disabled).toBe(true);
});

test("rewards: a network that pays no block reward yet says an empty list is normal", async () => {
  show(reads({ rewardTiers: async () => [0n, 0n], rewardBlocks: async () => ({ blocks: [], total: 0, nextOffset: null, stamp: { height: 600, timeMs: TIP } }) }));
  open("Rewards");
  expect((await screen.findByRole("note")).textContent).toContain("Block rewards are not active yet on this network");
  await screen.findByText("No blocks yet. A validator forges blocks once it holds a seat.");
  await waitFor(() => expect(document.querySelector(".validator-totals dd")?.textContent).toBe("0 ROOT"));
});

test("rewards: a failure while counting is shown with Retry, and the totals say so far while days are missing", async () => {
  let failures = 1;
  const rewardBlocks = vi.fn(async (...args: Parameters<ValidatorReads["rewardBlocks"]>) => {
    const [, query] = args;
    if (query.limit === 1 && failures > 0) { failures -= 1; throw new ChainError("unavailable", "The network is unavailable. Try again in a moment."); }
    return reads().rewardBlocks(...args);
  });
  show(reads({ rewardBlocks }));
  open("Rewards");
  const alert = await screen.findByText(/The totals could not be counted|The network is unavailable/);
  fireEvent.click(within(alert.closest("[role=alert]") as HTMLElement).getByRole("button", { name: "Retry" }));
  await screen.findByText(/^Counted 2 UTC days/);
});

test.each(["missing block", "repeated height", "wrong day"])("rewards: Retry corrects a day with a %s", async problem => {
  const base = reads();
  let incomplete = true;
  show(reads({ rewardBlocks: async (address, query) => {
    const page = await base.rewardBlocks(address, query);
    if (query.minTimeMs === undefined || !incomplete) return page;
    incomplete = false;
    if (problem === "missing block") return { ...page, blocks: page.blocks.slice(1) };
    const blocks = page.blocks.map((block, index) => {
      if (index !== 0) return block;
      return problem === "repeated height"
        ? { ...block, height: page.blocks[1]!.height }
        : { ...block, timeMs: query.minTimeMs! - 1 };
    });
    return { ...page, blocks };
  } }));
  open("Rewards");
  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toMatch(/The totals could not be counted/);
  expect(document.querySelector(".validator-totals")?.textContent).not.toContain("ROOT");
  fireEvent.click(within(alert).getByRole("button", { name: "Retry" }));
  await screen.findByText(/^Counted 2 UTC days/);
  expect(document.querySelector(".validator-totals")?.textContent).toContain("48.75 ROOT");
});

test("rewards: leaving while the head is loading does not start the next read", async () => {
  const base = reads();
  let release!: () => void;
  const waiting = new Promise<void>(resolve => { release = resolve; });
  const finalizedHeight = vi.fn(base.finalizedHeight);
  const rewardBlocks = vi.fn<ValidatorReads["rewardBlocks"]>(async (address, query) => {
    if (query.limit === 1) await waiting;
    return base.rewardBlocks(address, query);
  });
  const view = show(reads({ finalizedHeight, rewardBlocks }));
  open("Rewards");
  await waitFor(() => expect(rewardBlocks.mock.calls.some(([, query]) => query.limit === 1)).toBe(true));
  view.unmount();
  await act(async () => release());
  expect(finalizedHeight).not.toHaveBeenCalled();
});

test("rewards: since registration counts further back on request, 60 days at a time", async () => {
  const long = { ...reads(), blockTime: async (height: number) => (height === 1 ? TIP - 100 * 86_400_000 : TIP - 60_000) } as ValidatorReads;
  show(long);
  open("Rewards");
  await screen.findByText(/^Counted 30 UTC days/);
  const since = () => [...document.querySelectorAll(".validator-totals > div")].find(box => box.querySelector("dt")?.textContent === "Since registration")?.querySelector("dd")?.textContent;
  expect(since()).toBe("48.75 ROOT so far");
  fireEvent.click(screen.getByRole("button", { name: "Count more" }));
  await screen.findByText(/^Counted 90 UTC days/);
  expect(since()).toBe("48.75 ROOT so far");
  fireEvent.click(screen.getByRole("button", { name: "Count more" }));
  await screen.findByText(/^Counted 101 UTC days/);
  await waitFor(() => expect(since()).toBe("48.75 ROOT"));
  expect(screen.queryByRole("button", { name: "Count more" })).toBeNull();
});

test("production: forged and missed slots per window with the reason when there is no figure, and the missed slots", async () => {
  const missed = { block_identifier: { index: 600, hash: "b".repeat(64) }, timestamp: TIP, total_count: 1, missed_slots: [{ slot: 7, time_ms: TIP - 5000, time_seconds: 56, validator: { name: "x", address: "tice1x" }, next_block_identifier: { index: 599, hash: "c".repeat(64) } }] };
  const full = { block_identifier: { index: 600, hash: "b".repeat(64) }, timestamp: TIP, as_of_seconds: 5, windows: [
    { days: 30, produced: 6000, missed: 3, seated_seconds: 1_905_000, ppm: 999_500 }, { days: 90, produced: 6000, missed: 3, seated_seconds: 1_905_000, ppm: 999_500 }, { days: 365, produced: 10, missed: 0, seated_seconds: 100, reason: "insufficient_history" }] };
  show(reads({ reliability: async () => readReliability(full), missedSlots: async () => readMissedSlots(missed) }));
  open("Production");
  const table = await screen.findByRole("table", { name: "Blocks forged and slots missed" });
  const rows = within(table).getAllByRole("row").slice(1).map(row => [...row.querySelectorAll("th, td")].map(cell => cell.textContent));
  expect(rows[0]).toEqual(["30 days", "6000", "3", "22 days 1 hour", "99.95% of assigned slots forged"]);
  expect(rows[2]).toEqual(["365 days", "10", "0", "less than an hour", "Shown after 7 days on a seat."]);
  const slots = await screen.findByRole("table", { name: "Missed slots, newest first" });
  expect(within(slots).getAllByRole("row")[1]!.textContent).toContain("7");
  // The Overview now shows the 30-day figure.
  open("Overview");
  await waitFor(() => expect(facts()["Production, last 30 days"]).toBe("99.95% of assigned slots forged"));
});

test.each([
  ["1 day", TIP - 3_600_000, "Counting: 0 of 1 day", /^Counted 1 UTC day\. Days are UTC days/, "Counting rewards for 0 of 1 UTC day."],
  ["several days", TIP - 2 * 86_400_000, "Counting: 0 of 3 days", /^Counted 3 UTC days\. Days are UTC days/, "Counting rewards for 0 of 3 UTC days."],
])("rewards: the first count and a refresh say %s", async (_, registeredMs, counting, counted, refreshing) => {
  const source = reads();
  let gate = Promise.resolve();
  const hold = () => { let release!: () => void; gate = new Promise(resolve => { release = resolve; }); return () => act(async () => release()); };
  const given = reads({
    blockTime: async height => height === 1 ? registeredMs : TIP - 60_000,
    rewardBlocks: async (address, query) => { if (query.minTimeMs !== undefined) await gate; return source.rewardBlocks(address, query); },
  });
  const record = await given.record("");
  const view = (tick: number) => <RewardsSection net={net} reads={given} record={record} appHeight={600n} privacy={false} cacheKey={`count:${counting}`} tick={tick} />;
  let release = hold();
  const section = render(view(0));
  await screen.findByText(counting);
  await release();
  await screen.findByText(counted);
  release = hold();
  section.rerender(view(1));
  await screen.findByText(refreshing);
  await release();
  await screen.findByText(counted);
});

test("rank over the rounds: a single round is not called a range", async () => {
  const rounds = { block_identifier: { index: 600, hash: "b".repeat(64) }, timestamp: TIP, total_count: 1, rounds: [
    { round: 12, snapshot_time_ms: TIP, rank: 3, seated: true, vote_weight: "0", voters: 0 }] };
  show(reads({ rounds: async () => readRounds(rounds) }));
  open("Ranking history");
  await screen.findByRole("img", { name: "Rank 3 in round 12. The table below has every figure." });
});

test("production: no missed slot is said in words", async () => {
  show(reads());
  open("Production");
  await screen.findByText("No missed slots.");
});

test("rank over the rounds: a chart with a text alternative and a table with every round", async () => {
  const rounds = { block_identifier: { index: 600, hash: "b".repeat(64) }, timestamp: TIP, total_count: 3, rounds: [
    { round: 12, snapshot_time_ms: TIP, rank: 3, seated: true, vote_weight: "5000000000000000000", voters: 2 },
    { round: 11, snapshot_time_ms: TIP - 424_000, rank: 1, seated: true, vote_weight: "0", voters: 0 },
    { round: 10, snapshot_time_ms: TIP - 848_000, rank: 60, seated: false, vote_weight: "0", voters: 0 }] };
  show(reads({ rounds: async () => readRounds(rounds) }));
  open("Ranking history");
  const chart = await screen.findByRole("img", { name: /Rank over 3 rounds, round 10 to round 12: from rank 60 to rank 3\. Rank 1 is at the top\./ });
  expect(chart.querySelectorAll("circle")).toHaveLength(3);
  const table = screen.getByRole("table", { name: /Vote ranking by round/ });
  const rows = within(table).getAllByRole("row").slice(1).map(row => [...row.querySelectorAll("th, td")].map(cell => cell.textContent));
  expect(rows[0]).toEqual(["12", "2026-12-11 12:00:00 UTC", "3", "Yes", "5 ROOT", "2"]);
  expect(rows[2]![3]).toBe("No");
  expect(within(table).getByRole("columnheader", { name: "Within seat limit" })).toBeTruthy();
  // Filled dots mark rounds within the ranking cutoff.
  expect([...chart.querySelectorAll("circle")].map(circle => circle.getAttribute("fill"))).toEqual(["none", "currentColor", "currentColor"]);
});

test.each(["fixed", "moved", "longer head", "moved twice", "closed"])("earlier ranking pages follow their original boundary (%s)", async mode => {
  const page = (ids: number[], total: number) => readRounds({
    block_identifier: { index: 600, hash: "b".repeat(64) }, timestamp: TIP, total_count: total,
    rounds: ids.map(round => ({ round, snapshot_time_ms: TIP - round * 1000, rank: 1, seated: true, vote_weight: "0", voters: 0 })),
  });
  const initial = asValidator();
  let epoch = 0;
  let finish!: (result: ReturnType<typeof page>) => void;
  let finishSecond!: (result: ReturnType<typeof page>) => void;
  const earlier = new Promise<ReturnType<typeof page>>(resolve => { finish = resolve; });
  const delayed = new Promise<ReturnType<typeof page>>(resolve => { finishSecond = resolve; });
  const latest = () => epoch === 2 || mode === "longer head" ? [16, 15, 14] : [15, 14];
  const rounds = vi.fn(async (_address: string, offset: number) => {
    if (!offset) return epoch === 0 ? page([14, 13], 4) : page(latest(), latest().length + 3);
    if (!epoch) return earlier;
    if (mode === "moved twice") return delayed;
    const history = [...latest(), 13, 12, 11];
    return page(history.slice(offset), history.length);
  });
  const record = async () => {
    const current = readValidatorRecord(recorded.seated.record);
    return { ...current, ranking: { ...current.ranking!, round: 14 + epoch } };
  };
  const given = reads({ record, rounds });
  const view = () => <ValidatorDashboard net={net} data={{ ...initial, height: BigInt(601 + epoch) }} selectedWalletId={ref.id}
    onSelectWallet={() => {}} selected={ref} reads={given} onProfile={() => {}} />;
  const dashboard = render(view());
  await screen.findByRole("heading", { name: "Overview" });
  open("Ranking history");
  const ids = () => within(screen.getByRole("table", { name: /Vote ranking by round/ })).getAllByRole("rowheader").map(row => Number(row.textContent));
  await screen.findByRole("table", { name: /Vote ranking by round/ });
  open("Show earlier rounds");
  await waitFor(() => expect(rounds).toHaveBeenCalledTimes(2));
  async function advance() {
    epoch++;
    dashboard.rerender(view());
    await waitFor(() => expect(ids()[0]).toBe(latest()[0]));
  }
  if (mode !== "fixed") await advance();
  if (mode === "closed") open("Overview");
  await act(async () => finish(page([12, 11], 4)));
  if (mode === "closed") {
    expect(rounds).toHaveBeenCalledTimes(3);
    expect(screen.queryByRole("table")).toBeNull();
  } else if (mode === "moved twice") {
    await waitFor(() => expect(rounds).toHaveBeenCalledTimes(4));
    await advance();
    await act(async () => finishSecond(page([13, 12, 11], 5)));
    await screen.findByRole("alert");
    expect(ids()).toEqual(latest());
    expect(rounds).toHaveBeenCalledTimes(5);
    expect((screen.getByRole("button", { name: "Show earlier rounds" }) as HTMLButtonElement).disabled).toBe(false);
  } else {
    await waitFor(() => expect(ids()).toEqual(mode === "fixed" ? [14, 13, 12, 11] : [...latest(), 13, 12, 11]));
    expect(rounds).toHaveBeenLastCalledWith(expect.anything(), mode === "fixed" ? 2 : latest().length, 50);
    expect(rounds).toHaveBeenCalledTimes(mode === "fixed" ? 2 : 4);
  }
});

test.each([3, 5])("a changed round count refreshes the first page before using new offsets (%i)", async total => {
  const page = (ids: number[], count: number) => readRounds({
    block_identifier: { index: 600, hash: "b".repeat(64) }, timestamp: TIP, total_count: count,
    rounds: ids.map(round => ({ round, snapshot_time_ms: TIP, rank: 2, seated: true, vote_weight: "0", voters: 0 })),
  });
  const rounds = vi.fn().mockResolvedValueOnce(page([24, 23], 4))
    .mockResolvedValueOnce(page(total === 5 ? [23, 22] : [21], total))
    .mockResolvedValueOnce(page([25, 24], total))
    .mockResolvedValueOnce(page(total === 5 ? [23, 22, 21] : [21], total));
  show(reads({ rounds }));
  open("Ranking history");
  fireEvent.click(await screen.findByRole("button", { name: "Show earlier rounds" }));
  const warning = await screen.findByRole("alert");
  expect(warning.textContent).toContain("The round list changed. Refresh the list and try again.");
  const ids = () => screen.getAllByRole("rowheader").map(row => row.textContent);
  expect(ids()).toEqual(["24", "23"]);
  fireEvent.click(within(warning).getByRole("button", { name: "Retry" }));
  await waitFor(() => expect(ids()).toEqual(["25", "24"]));
  expect(rounds).toHaveBeenLastCalledWith(expect.anything(), 0, 50);
  expect(screen.queryByRole("alert")).toBeNull();
  open("Show earlier rounds");
  await waitFor(() => expect(ids()).toHaveLength(total));
  expect(new Set(ids()).size).toBe(total);
});

test.each(["overlap", "total", "empty", "order"])("earlier ranking pages refuse inconsistent replies and allow unranked gaps (%s)", async mode => {
  const page = (ids: number[], total = 4) => readRounds({
    block_identifier: { index: 600, hash: "b".repeat(64) }, timestamp: TIP, total_count: total,
    rounds: ids.map(round => ({ round, snapshot_time_ms: TIP, rank: 2, seated: true, vote_weight: "0", voters: 0 })),
  });
  const earlier = mode === "overlap" ? page([13, 12]) : mode === "total" ? page([10, 9], 5)
    : mode === "empty" ? page([]) : page([9, 10]);
  const rounds = vi.fn().mockResolvedValueOnce(page([14, 13])).mockResolvedValueOnce(earlier).mockResolvedValueOnce(page([10, 7]));
  show(reads({ rounds }));
  open("Ranking history");
  fireEvent.click(await screen.findByRole("button", { name: "Show earlier rounds" }));
  await screen.findByRole("alert");
  expect(screen.getAllByRole("rowheader").map(item => item.textContent)).toEqual(["14", "13"]);
  open("Show earlier rounds");
  await waitFor(() => expect(screen.getAllByRole("rowheader").map(item => item.textContent)).toEqual(["14", "13", "10", "7"]));
  expect(screen.queryByRole("alert")).toBeNull();
});

test("rank over the rounds: earlier rounds are read on request and added below", async () => {
  const page = (rounds: number[], total: number) => readRounds({ block_identifier: { index: 600, hash: "b".repeat(64) }, timestamp: TIP, total_count: total, rounds: rounds.map(round => ({ round, snapshot_time_ms: TIP - round * 1000, rank: 1, seated: true, vote_weight: "0", voters: 0 })) });
  const rounds = vi.fn(async (_address: string, offset: number) => offset === 0 ? page([60, 59], 4) : page([58, 57], 4));
  show(reads({ rounds }));
  open("Ranking history");
  await screen.findByRole("table", { name: /Vote ranking by round/ });
  fireEvent.click(screen.getByRole("button", { name: "Show earlier rounds" }));
  await waitFor(() => expect(within(screen.getByRole("table", { name: /Vote ranking by round/ })).getAllByRole("row")).toHaveLength(5));
  expect(rounds).toHaveBeenLastCalledWith(expect.anything(), 2, 50);
  expect(screen.queryByRole("button", { name: "Show earlier rounds" })).toBeNull();
});

test("voters: the count, the weights and a voter that does not count, in words", async () => {
  const voters = { block_identifier: { index: 600, hash: "b".repeat(64) }, timestamp: TIP, total_count: 2, voters: [
    { address: "tice1voterone0000000000000000000000000000000000000000000000000", balance: "1", basis_points: 235, weight: "47937182203125000000", counts: true },
    { address: "tice1votertwo0000000000000000000000000000000000000000000000000", balance: "9", basis_points: 500, weight: "0", counts: false }] };
  show(reads({ voters: async () => readVoters(voters) }));
  open("Voters");
  await screen.findByText("2 accounts vote for this validator.");
  const table = screen.getByRole("table", { name: "Voters, heaviest first" });
  const rows = within(table).getAllByRole("row").slice(1).map(row => [...row.querySelectorAll("th, td")].map(cell => cell.textContent));
  expect(rows[0]).toEqual(["tice1voterone0000000000000000000000000000000000000000000000000", "47.937182203125 ROOT", "2.35%", "Yes"]);
  expect(rows[1]![3]).toBe("No: this account's balance is above the weight limit");
  cleanup();
  show(reads({ voters: async () => readVoters(voters) }), { hideBalances: true });
  open("Voters");
  await screen.findByText("2 accounts vote for this validator.");
  expect(document.body.textContent).not.toContain("47.937");
  expect(document.body.textContent).not.toContain("2.35%");
});

test("voters: next and previous page through weights from heaviest to lightest", async () => {
  const voters = Array.from({ length: 31 }, (_, i) => ({
    address: addressFor("voter-" + i), balance: String(31 - i), weight: String(31 - i), basis_points: 10000, counts: true,
  }));
  const offsets: number[] = [];
  show(reads({ voters: async (_address, offset, limit) => {
    offsets.push(offset);
    return readVoters({ block_identifier: { index: 600, hash: "b".repeat(64) }, timestamp: TIP,
      total_count: voters.length, voters: voters.slice(offset, offset + limit) });
  } }));
  open("Voters");
  const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });
  await screen.findByText(voters[0].address);
  expect(button("Previous").disabled).toBe(true);
  fireEvent.click(button("Next"));
  await screen.findByText(voters[25].address);
  expect(screen.queryByText(voters[0].address)).toBeNull();
  expect(button("Next").disabled).toBe(true);
  fireEvent.click(button("Previous"));
  await screen.findByText(voters[0].address);
  expect(offsets).toEqual([0, 25, 0]);
});

test("voters: none yet is said in words", async () => {
  show(reads({ voters: async () => readVoters({ block_identifier: { index: 600, hash: "b".repeat(64) }, timestamp: TIP, total_count: 0, voters: [] }) }));
  open("Voters");
  await screen.findByText("No account votes for this validator yet.");
});

test("sharing: no terms declared points to the Profile, and says nothing is measured", async () => {
  const onProfile = vi.fn();
  show(reads(), { onProfile });
  open("Sharing");
  await screen.findByText(/No sharing terms declared\./);
  fireEvent.click(screen.getByRole("button", { name: "Open validator profile to declare the reward share" }));
  expect(onProfile).toHaveBeenCalledOnce();
  await screen.findByText("Nothing measured yet. An interval is measured once it has ended.");
});

test("sharing: a declared term that is not in force yet is listed as declared", async () => {
  show(reads({ terms: async () => readTerms(clone(recorded.standby.terms) as Json) }));
  open("Sharing");
  await screen.findByText("The declared terms are not in force yet.");
  const table = screen.getByRole("table", { name: "Declared terms, oldest first" });
  expect(within(table).getAllByRole("row")).toHaveLength(2);
  expect(screen.queryByText(/No sharing terms declared/)).toBeNull();
});

test("sharing: terms in force, intervals, and a shortfall in words with an icon, never by colour alone", async () => {
  const term = { block_identifier: { index: 12500, hash: "6".repeat(64) }, timestamp: 1, transaction_identifier: { hash: "7".repeat(64) }, share_basis_points: 2000, interval_days: 1, payout_address: "tice1yqsjygeyy5nzw2pf9g4jctfw9ucrzv3nxs6nvdec8yark0pa8clsftulu6", effective_from_ms: 1_767_484_800_000, effective_from_seconds: 259_200 };
  const sharing = { block_identifier: { index: 600, hash: "1".repeat(64) }, timestamp: TIP, total_count: 2, intervals: [
    { start_seconds: 1, end_seconds: 2, start_ms: Date.UTC(2026, 11, 9), end_ms: Date.UTC(2026, 11, 10), state: "closed", terms: { share_basis_points: 2000, interval_days: 1, payout_address: term.payout_address },
      pool: "5320000000000000000", owed: "1064000000000000000", expected: "1064000000000000000", credited: "339400000000000000", shortfall: "724600000000000000", paid_total: "0", ratio_ppm: 318_984, shows_shortfall: true, snapshots: 4 },
    { start_seconds: 1, end_seconds: 2, start_ms: Date.UTC(2026, 11, 10), end_ms: Date.UTC(2026, 11, 11), state: "settling", terms: { share_basis_points: 2000, interval_days: 1, payout_address: term.payout_address },
      pool: "100", owed: "20", expected: "20", credited: "0", shortfall: "20", paid_total: "0", ratio_ppm: 0, snapshots: 1 }],
    summary: { closed_intervals: 1, intervals_with_shortfall: 1, expected: "1064000000000000000", credited: "339400000000000000", shortfall: "724600000000000000", ratio_ppm: 318_984 } };
  show(reads({ terms: async () => readTerms({ block_identifier: { index: 600, hash: "1".repeat(64) }, timestamp: TIP, in_force: term, terms: [term], total_count: 1 }), sharing: async () => readSharing(sharing) }));
  open("Sharing");
  await screen.findByText("20% shared with voters");
  expect(facts()).toMatchObject({ "Payout interval": "Daily", "Declared at height": "12500" });
  await screen.findByText(/Measured payout ratio, last 30 days:/);
  expect(document.body.textContent).toContain("31.89%");
  expect(document.body.textContent).toContain("1 of 1 closed intervals show a shortfall.");
  const table = screen.getByRole("table", { name: "Sharing intervals, newest first" });
  const rows = within(table).getAllByRole("row").slice(1).map(row => [...row.querySelectorAll("th, td")].map(cell => cell.textContent));
  expect(rows[0]).toEqual(["2026-12-09 to 2026-12-09", "Closed", `20% · Daily ${term.payout_address}`, "5.32 ROOT", "1.064 ROOT", "1.064 ROOT", "0.3394 ROOT", "0.7246 ROOT", "31.89%"]);
  expect(rows[1]![1]).toBe("Settling");
  const flag = document.querySelector(".validator-flags li")!;
  expect(flag.textContent).toContain("Voters were paid 0.7246 ROOT less than the declared share");
  expect(flag.querySelector("svg")).not.toBeNull();
  expect(document.querySelectorAll(".validator-flags li")).toHaveLength(1);
  expect(document.body.textContent).toContain("does not rank or judge");
});

const P1 = "tice1yqsjygeyy5nzw2pf9g4jctfw9ucrzv3nxs6nvdec8yark0pa8clsftulu6";
const P2 = "tice1qqqsyqcyq5rqwzqfpg9scrgwpugpzysnzs23v9ccrydpk8qarc0sfws6vj";
const declaration = (height: number, bp: number, days: number, payout: string, effectiveFromMs: number) => ({ block_identifier: { index: height, hash: "6".repeat(64) }, timestamp: 1, transaction_identifier: { hash: "7".repeat(64) }, share_basis_points: bp, interval_days: days, payout_address: payout, effective_from_ms: effectiveFromMs, effective_from_seconds: 0 });
const termsAnswer = (inForce: ReturnType<typeof declaration>, timeline: ReturnType<typeof declaration>[]) => readTerms({ block_identifier: { index: 600, hash: "1".repeat(64) }, timestamp: TIP, in_force: inForce, terms: timeline, total_count: timeline.length });
const interval = (day: number, terms: { bp: number; days: number; payout: string }, state: "closed" | "settling" = "closed") => ({
  start_seconds: 1, end_seconds: 2, start_ms: Date.UTC(2026, 11, day), end_ms: Date.UTC(2026, 11, day + 1), state, terms: { share_basis_points: terms.bp, interval_days: terms.days, payout_address: terms.payout },
  pool: "100", owed: "20", expected: "20", credited: "20", shortfall: "0", paid_total: "0", ratio_ppm: 1_000_000, ...(state === "closed" ? { shows_shortfall: false } : {}), snapshots: 1,
});

test("sharing: a declaration that never takes force is marked, not shown with an 'in force from' date", async () => {
  const weekly = declaration(28_447, 9800, 7, P1, Date.UTC(2026, 11, 18, 18));
  const daily = declaration(33_850, 9500, 1, P1, Date.UTC(2026, 11, 16, 18));
  show(reads({ terms: async () => termsAnswer(daily, [weekly, daily]) }));
  open("Sharing");
  await screen.findByText("95% shared with voters");
  const table = screen.getByRole("table", { name: "Declared terms, oldest first" });
  const rows = within(table).getAllByRole("row").slice(1).map(row => [...row.querySelectorAll("th, td")].map(cell => cell.textContent));
  expect(rows[0]![0]).toBe("28447");
  expect(rows[0]![4]).toBe("Never in force: replaced by the declaration at height 33850");
  expect(rows[1]![4]).toBe("2026-12-16 18:00:00 UTC");
  expect(table.textContent).not.toContain("2026-12-18");
});

test("sharing: running interval retains the weekly payout after a daily declaration takes effect", async () => {
  const week = declaration(30, 2000, 7, "Weekly sample", Date.UTC(2026, 11, 4, 18));
  const daily = declaration(40, 1500, 1, "Daily sample", Date.UTC(2026, 11, 7, 18));
  show(reads({ terms: async () => termsAnswer(daily, [week, daily]) }));
  open("Sharing");
  const running = within(await screen.findByRole("region", { name: "Running interval" }));
  expect(running.getByText("Weekly sample")).toBeTruthy();
  expect(running.getByText("20%")).toBeTruthy();
  expect(running.getByText("Weekly")).toBeTruthy();
  expect(running.getByText(/2026-12-04 18:00:00 UTC/)).toBeTruthy();
  expect(running.getByText(/2026-12-11 18:00:00 UTC/)).toBeTruthy();
  const current = within(screen.getByRole("region", { name: "Current declaration" }));
  expect(current.getByText("Daily sample")).toBeTruthy();
  expect(current.getByText("15% shared with voters")).toBeTruthy();
  expect(current.getByText("Daily")).toBeTruthy();
  expect(await screen.findByText(/Nothing measured yet/)).toBeTruthy();
  expect(screen.queryByRole("table", { name: "Sharing intervals, newest first" })).toBeNull();
});

test("sharing: each interval shows its own share, length and payout address, and a settling one paid from another address says so", async () => {
  const weekly = { bp: 2000, days: 7, payout: P1 };
  const dailyTerms = { bp: 1500, days: 1, payout: P2 };
  const sharing = { block_identifier: { index: 600, hash: "1".repeat(64) }, timestamp: TIP, total_count: 2, intervals: [interval(11, dailyTerms, "settling"), interval(4, weekly, "settling")],
    summary: { closed_intervals: 0, intervals_with_shortfall: 0, expected: "0", credited: "0", shortfall: "0", ratio_ppm: 1_000_000 } };
  show(reads({ terms: async () => termsAnswer(declaration(40, 1500, 1, P2, Date.UTC(2026, 11, 7)), [declaration(30, 2000, 7, P1, Date.UTC(2026, 11, 4)), declaration(40, 1500, 1, P2, Date.UTC(2026, 11, 7))]), sharing: async () => readSharing(sharing) }));
  open("Sharing");
  const table = await screen.findByRole("table", { name: "Sharing intervals, newest first" });
  const rows = within(table).getAllByRole("row").slice(1).map(row => [...row.querySelectorAll("th, td")].map(cell => cell.textContent));
  expect(rows.map(row => row[2])).toEqual([`15% · Daily ${P2}`, `20% · Weekly ${P1}`]);
  expect(document.body.textContent).toContain("A settling period is paid from the address of its own terms");
});

test("sharing: every interval of the window can be reached, ten at a time, with a pager and a count", async () => {
  const terms = { bp: 2000, days: 1, payout: P1 };
  const answer = (offset: number, limit: number) => readSharing({
    block_identifier: { index: 600, hash: "1".repeat(64) }, timestamp: TIP, total_count: 30,
    intervals: Array.from({ length: Math.min(limit, 30 - offset) }, (_, at) => interval(30 - (offset + at), terms)),
    summary: { closed_intervals: 29, intervals_with_shortfall: 3, expected: "1", credited: "1", shortfall: "0", ratio_ppm: 900_000 },
  });
  const sharing = vi.fn(async (_address: string, offset: number, limit: number) => answer(offset, limit));
  show(reads({ sharing }));
  open("Sharing");
  await screen.findByText("Periods 1 to 10 of 30 in the last 30 days.");
  expect(sharing).toHaveBeenLastCalledWith(expect.any(String), 0, 10);
  expect(screen.getByText("Page 1 of 3")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Older" }));
  await screen.findByText("Periods 11 to 20 of 30 in the last 30 days.");
  expect(sharing).toHaveBeenLastCalledWith(expect.any(String), 10, 10);
  fireEvent.click(screen.getByRole("button", { name: "Older" }));
  await screen.findByText("Periods 21 to 30 of 30 in the last 30 days.");
  expect((screen.getByRole("button", { name: "Older" }) as HTMLButtonElement).disabled).toBe(true);
});

test("the section buttons are toggles and only the section shown reads", async () => {
  const reliability = vi.fn(reads().reliability);
  const sharing = vi.fn(reads().sharing);
  show(reads({ reliability, sharing }));
  await screen.findByRole("heading", { name: "Overview" });
  expect(reliability).not.toHaveBeenCalled();
  expect(sharing).not.toHaveBeenCalled();
  const buttons = within(screen.getByRole("navigation", { name: "Validator sections" })).getAllByRole("button");
  expect(buttons.map(button => button.textContent)).toEqual(["Overview", "Rewards", "Production", "Ranking history", "Voters", "Sharing"]);
  open("Sharing");
  await screen.findByRole("heading", { name: "Sharing" });
  expect(sharing).toHaveBeenCalledTimes(1);
  expect(reliability).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "Sharing" }).getAttribute("aria-pressed")).toBe("true");
  expect(screen.getByRole("button", { name: "Overview" }).getAttribute("aria-pressed")).toBe("false");
});

/** The accessibility violations axe finds on the page now (colour contrast is held by designContrast.test.ts; jsdom has no layout). */
async function violations(): Promise<string[]> {
  const result = await axe.run(document.body, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } });
  return result.violations.map(item => `${item.id} (${item.impact}): ${item.nodes.map(node => node.target.join(" ")).join("; ")}`);
}

test("every section has no accessibility violations, with data, empty, failed and in privacy mode", async () => {
  const sections: [string, RegExp][] = [["Rewards", /Blocks forged/], ["Production", /Blocks forged and slots missed/], ["Ranking history", /Vote ranking by round/], ["Voters", /Voters, heaviest first/], ["Sharing", /Declared terms|No sharing terms/]];
  for (const hide of [false, true]) {
    show(reads({ terms: async () => readTerms(clone(recorded.standby.terms) as Json) }), { hideBalances: hide });
    await screen.findByRole("heading", { name: "Overview" });
    await waitFor(() => expect(facts()["Seat"]).toBe("Holds a seat"));
    expect(await violations()).toEqual([]);
    for (const [name, wanted] of sections) {
      open(name);
      await screen.findByRole("heading", { name, level: 3 });
      await waitFor(() => expect(document.body.textContent).toMatch(wanted));
      await waitFor(() => expect(document.querySelector(".validator-body [role=status]")).toBeNull());
      expect(await violations(), name).toEqual([]);
    }
    cleanup();
  }
  show(reads({ record: async () => { throw new ChainError("unavailable", "The network is unavailable. Try again in a moment."); } }));
  await screen.findByRole("alert");
  expect(await violations()).toEqual([]);
});

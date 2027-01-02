import { beforeAll, expect, test, vi } from "vitest";
import type { Network, TxRecord } from "./chainTypes";
import { Amount } from "./amount";
import { NodeUnavailable } from "./test/chainErrors";
import { CATCH_UP_MS, MAX_PAGES, alertTargets, chainLabel, alertText, alertToast, boundText, createAlertReader, parseBound, readErrorText, ruleFrom, ruleSummary, savedName, shownAlert, transferAlert, type Alert, type AlertTarget, type HistoryPage, type IdentityGate, type ReadFailure } from "./alerts";
import type { AlertRule, Contact, WalletReference } from "./storage";
import { formatAmount, historyOf, loadWalletData, type WalletData } from "./walletData";
import { recordedAddresses, recordedHistories, recordedNetwork } from "./test/replay";

// MAIN is the funded account of the recording, the wallet whose history the recording holds. The two transfers the
// cases use are built on its recorded records (ids, blocks, fees) with amounts and memos of their own, in ROOT's
// 18 decimals: `sent` pays SECOND 1.5 and FUNDER 0.25 with the memo "desktop wallet check"; `funding` pays MAIN 100
// from FUNDER with the memo "funding". SECOND and FUNDER are addresses of the recorded network the chain has never
// seen. Each case that expects no alert also expects one on the same input, so a matcher that never alerts fails it.
let MAIN: string;
let SECOND: string;
let FUNDER: string;

/** `whole` ROOT and `hundredths` hundredths of one, in base units. */
const ROOT = (whole: bigint, hundredths = 0n): bigint => whole * 10n ** 18n + hundredths * 10n ** 16n;
const TO_SECOND = ROOT(1n, 50n);
const TO_FUNDER = ROOT(0n, 25n);
const TOTAL = TO_SECOND + TO_FUNDER;
const FUNDING = ROOT(100n);

let net: Network;
let sent: TxRecord;
let funding: TxRecord;
/** A wallet read of MAIN (w1) and FUNDER (w2) on the recorded devnet. */
let read: WalletData;
let wallets: WalletReference[];
let contacts: Contact[];
beforeAll(async () => {
  ({ net } = await recordedNetwork());
  [MAIN] = recordedHistories();
  [, FUNDER, SECOND] = recordedAddresses();
  const { records } = await historyOf(net, MAIN);
  expect(records.length, "two recorded transfers of MAIN to build on").toBeGreaterThanOrEqual(2);
  sent = { ...records[0], memo: "desktop wallet check", direction: "sent", sender: MAIN, details: { kind: "transfer", recipients: [{ address: SECOND, amount: TO_SECOND }, { address: FUNDER, amount: TO_FUNDER }] } };
  funding = { ...records[1], memo: "funding", direction: "received", sender: FUNDER, details: { kind: "transfer", recipients: [{ address: MAIN, amount: FUNDING }] } };
  read = await loadWalletData(net, [{ id: "w1", name: "Main", address: MAIN }, { id: "w2", name: "Funder", address: FUNDER }]);
  wallets = [{ id: "w1", name: "Main", kind: "watch", address: MAIN, createdAt: "2026-01-01" }];
  contacts = [{ id: "c1", name: "Funding", address: FUNDER, note: "" }];
});

const target = (address: string, rule: AlertRule, id = "w1"): AlertTarget => ({ id, address, rule });
const names = (address: string) => savedName(address, wallets, contacts);
const words = (alert: Alert, privacy = false, nameOf = names) => alertText(alert, { net, walletName: "Main", nameOf, privacy });

test("a wallet's transfers both ways alert at minimum 0, and each direction alone takes its own", () => {
  const both = target(MAIN, { direction: "both", minUnits: "0" });
  expect(transferAlert(sent, both)).toEqual({ key: `${sent.id}:w1`, walletId: "w1", direction: "outgoing", units: TOTAL, from: MAIN, to: [SECOND, FUNDER] });
  expect(transferAlert(funding, both)).toEqual({ key: `${funding.id}:w1`, walletId: "w1", direction: "incoming", units: FUNDING, from: FUNDER, to: [MAIN] });
  const incoming = target(MAIN, { direction: "incoming", minUnits: "0" });
  expect(transferAlert(sent, incoming)).toBeNull();
  expect(transferAlert(funding, incoming)?.direction).toBe("incoming");
  const outgoing = target(MAIN, { direction: "outgoing", minUnits: "0" });
  expect(transferAlert(sent, outgoing)?.direction).toBe("outgoing");
  expect(transferAlert(funding, outgoing)).toBeNull();
});

test("both bounds are inclusive, and a transfer outside them raises nothing", () => {
  expect(transferAlert(sent, target(SECOND, { direction: "both", minUnits: String(TO_SECOND), maxUnits: String(TO_SECOND) }))).toMatchObject({ direction: "incoming", units: TO_SECOND, from: MAIN, to: [SECOND] });
  expect(transferAlert(sent, target(SECOND, { direction: "both", minUnits: String(TO_SECOND + 1n) }))).toBeNull();
  expect(transferAlert(sent, target(SECOND, { direction: "both", maxUnits: String(TO_SECOND - 1n) }))).toBeNull();
});

test("an incoming alert counts what the wallet was paid, an outgoing one the transfer's total", () => {
  const rule: AlertRule = { direction: "both", minUnits: "0" };
  expect(transferAlert(sent, target(FUNDER, rule))).toMatchObject({ direction: "incoming", units: TO_FUNDER });
  expect(transferAlert(funding, target(FUNDER, rule))).toMatchObject({ direction: "outgoing", units: FUNDING, to: [MAIN] });
  // A wallet the transfer does not touch.
  expect(transferAlert(funding, target(SECOND, rule))).toBeNull();
});

test("a transfer a wallet sends to itself among others is outgoing, with the transfer's total", () => {
  if (sent.details.kind !== "transfer") throw new Error("the recorded transfer");
  // `sent`, paying MAIN itself 1 base unit before its two recipients.
  const self: TxRecord = { ...sent, details: { ...sent.details, recipients: [{ address: MAIN, amount: 1n }, ...sent.details.recipients] } };
  for (const direction of ["both", "outgoing"] as const) {
    expect(transferAlert(self, target(MAIN, { direction, minUnits: "0" }))).toEqual({ key: `${sent.id}:w1`, walletId: "w1", direction: "outgoing", units: TOTAL + 1n, from: MAIN, to: [MAIN, SECOND, FUNDER] });
  }
  expect(transferAlert(self, target(MAIN, { direction: "incoming", minUnits: "0" }))).toBeNull();
  // A wallet the same transfer pays, which did not send it, is told of what it was paid.
  expect(transferAlert(self, target(SECOND, { direction: "incoming", minUnits: "0" }))).toMatchObject({ direction: "incoming", units: TO_SECOND, to: [SECOND] });
});

test("only a confirmed transfer alerts", () => {
  const rule = target(MAIN, { direction: "both", minUnits: "0" });
  expect(transferAlert(sent, rule)).not.toBeNull();
  expect(transferAlert({ ...sent, details: { kind: "vote", entries: [] } }, rule)).toBeNull();
  expect(transferAlert({ ...sent, status: "pending", block: undefined }, rule)).toBeNull();
});

test("only the wallets with a rule are alert targets", () => {
  const rule: AlertRule = { direction: "incoming", maxUnits: "5" };
  expect(alertTargets([...wallets, { id: "w2", name: "Ruled", kind: "watch", address: FUNDER, createdAt: "2026-01-01", alerts: rule }])).toEqual([{ id: "w2", address: FUNDER, rule }]);
});

test("a saved name goes before an exact address only; a look-alike shows its address alone", () => {
  const alert = transferAlert(funding, target(MAIN, { direction: "both", minUnits: "0" }))!;
  expect(words(alert)).toEqual({ title: "Received", body: `100 ROOT from Funding ${FUNDER} to Main ${MAIN}` });
  // The same first and last four characters, another middle.
  const lookAlike = `${FUNDER.slice(0, 4)}${"Z".repeat(FUNDER.length - 8)}${FUNDER.slice(-4)}`;
  const nameOf = (address: string) => savedName(address, wallets, [{ id: "c2", name: "Funding", address: lookAlike, note: "" }]);
  expect(nameOf(lookAlike)).toBe("Funding");
  expect(words(alert, false, nameOf)).toEqual({ title: "Received", body: `100 ROOT from ${FUNDER} to Main ${MAIN}` });
  // A wallet's name comes first, then a contact's.
  expect(savedName(MAIN, wallets, [{ id: "c3", name: "Contact", address: MAIN, note: "" }])).toBe("Main");
});

test("an outgoing alert lists every recipient in full", () => {
  const alert = transferAlert(sent, target(MAIN, { direction: "both", minUnits: "0" }))!;
  expect(words(alert)).toEqual({ title: "Sent", body: `1.75 ROOT from Main ${MAIN} to ${SECOND}, Funding ${FUNDER}` });
});

test("in privacy mode an alert holds no amount and no address, and never the memo", () => {
  const rule = target(MAIN, { direction: "both", minUnits: "0" });
  const cases = [
    [sent, "Sent", TOTAL, `1.75 ROOT from Main ${MAIN} to ${SECOND}, Funding ${FUNDER}`],
    [funding, "Received", FUNDING, `100 ROOT from Funding ${FUNDER} to Main ${MAIN}`],
  ] as const;
  for (const [record, title, amount, body] of cases) {
    const alert = transferAlert(record, rule)!;
    const plain = words(alert);
    expect(plain).toEqual({ title, body });
    expect(plain.body).toContain(formatAmount(net, amount));
    for (const address of [alert.from, ...alert.to]) expect(plain.body).toContain(address);
    const hidden = words(alert, true);
    expect(hidden).toEqual({ title, body: "Main. Open IceRoot for the details." });
    expect(hidden.body).not.toMatch(/[0-9]/);
    for (const address of [alert.from, ...alert.to]) expect(hidden.body).not.toContain(address);
    for (const memo of ["desktop wallet check", "funding"]) {
      expect(plain.body).not.toContain(memo);
      expect(hidden.body).not.toContain(memo);
    }
  }
});

test("a shown alert keeps both texts, and the toast says one or counts several", () => {
  const rule = target(MAIN, { direction: "both", minUnits: "0" });
  const one = shownAlert(transferAlert(sent, rule)!, { net, walletName: "Main", nameOf: names });
  expect(one).toEqual({ key: `${sent.id}:w1`, walletId: "w1", text: { title: "Sent", body: `1.75 ROOT from Main ${MAIN} to ${SECOND}, Funding ${FUNDER}` }, hidden: { title: "Sent", body: "Main. Open IceRoot for the details." }, network: chainLabel(net), nethash: net.chain.nethash });
  expect(chainLabel(net)).toMatch(/\S/);
  expect(alertToast([one], false)).toBe(`Sent: 1.75 ROOT from Main ${MAIN} to ${SECOND}, Funding ${FUNDER}`);
  expect(alertToast([one], true)).toBe("Sent: Main. Open IceRoot for the details.");
  const two = shownAlert(transferAlert(funding, rule)!, { net, walletName: "Main", nameOf: names });
  expect(alertToast([one, two], false)).toBe("2 new alerts. See Notifications.");
});

test("alerts of two chains that share the ticker carry their own chain's label", () => {
  const rule = target(MAIN, { direction: "both", minUnits: "0" });
  const other = { ...net, chain: { ...net.chain, name: "Other sandbox", nethash: "ee".repeat(32) } } as Network;
  const here = shownAlert(transferAlert(funding, rule)!, { net: { ...net, chain: { ...net.chain, name: "Devnet" } } as Network, walletName: "Main", nameOf: names });
  const there = shownAlert(transferAlert(funding, rule)!, { net: other, walletName: "Main", nameOf: names });
  expect([here.network, there.network]).toEqual(["Devnet", "Other sandbox"]);
  expect(chainLabel({ ...net, chain: { nethash: "ee".repeat(32) } } as Network)).toBe(`chain ${"ee".repeat(5)}`);
});

test("a rule in one line, with its amounts hidden in privacy mode and only its direction offline", () => {
  const range: AlertRule = { direction: "incoming", minUnits: String(ROOT(1n)), maxUnits: String(ROOT(500n)) };
  const atLeast: AlertRule = { direction: "both", minUnits: String(ROOT(1n)) };
  const upTo: AlertRule = { direction: "outgoing", maxUnits: String(ROOT(500n)) };
  expect(ruleSummary(net, range, false)).toBe("Incoming · 1 to 500 ROOT");
  expect(ruleSummary(net, atLeast, false)).toBe("Both · at least 1 ROOT");
  expect(ruleSummary(net, upTo, false)).toBe("Outgoing · up to 500 ROOT");
  expect(ruleSummary(net, undefined, false)).toBe("No alerts");
  expect(ruleSummary(net, range, true)).toBe("Incoming · •••• to •••• ROOT");
  expect(ruleSummary(net, atLeast, true)).toBe("Both · at least •••• ROOT");
  expect(ruleSummary(net, upTo, true)).toBe("Outgoing · up to •••• ROOT");
  for (const rule of [range, atLeast, upTo]) expect(ruleSummary(net, rule, true)).not.toMatch(/[0-9]/);
  expect(ruleSummary(net, undefined, true)).toBe("No alerts");
  // Without a connection the token's decimals and symbol are unknown.
  expect([range, atLeast, upTo, undefined].map(rule => ruleSummary(null, rule, false))).toEqual(["Incoming", "Both", "Outgoing", "No alerts"]);
});

test("the settings read bounds in the network's token and refuse what no rule can hold", () => {
  expect(ruleFrom(net, "both", " 1.5 ", "")).toEqual({ direction: "both", minUnits: String(TO_SECOND) });
  expect(ruleFrom(net, "incoming", "1", "500")).toEqual({ direction: "incoming", minUnits: String(ROOT(1n)), maxUnits: String(ROOT(500n)) });
  expect(ruleFrom(net, "outgoing", "", "0")).toEqual({ direction: "outgoing", maxUnits: "0" });
  expect(() => ruleFrom(net, "both", "", " ")).toThrow("Enter a minimum, a maximum, or both.");
  expect(() => ruleFrom(net, "both", "2", "1")).toThrow("The minimum is larger than the maximum.");
  expect(ruleFrom(net, "both", "1", "1")).toEqual({ direction: "both", minUnits: String(ROOT(1n)), maxUnits: String(ROOT(1n)) });
  const largest = Amount.format(net.rules.maxAmount, net.token.decimals);
  expect(parseBound(net, largest)).toBe(net.rules.maxAmount);
  // One base unit more than the largest amount: the same text with its last digit raised.
  expect(() => parseBound(net, `${largest.slice(0, -1)}${Number(largest.slice(-1)) + 1}`)).toThrow("Enter a smaller amount.");
  expect(parseBound(net, "")).toBeUndefined();
  expect(boundText(net, String(TO_SECOND))).toBe("1.5");
  expect(boundText(net, undefined)).toBe("");
  expect(ruleFrom(net, "both", boundText(net, String(TO_SECOND)), "")).toEqual({ direction: "both", minUnits: String(TO_SECOND) });
});

// The reader across wallet reads. `read` is the wallet read the lifecycle delivers; `moved` changes
// every wallet's balance, as a transfer does. The history read and the identity gate are fakes.

/** `read` with every wallet's balance moved by `step` base units. */
const moved = (step: bigint): WalletData => ({ ...read, wallets: read.wallets.map(wallet => ({ ...wallet, balance: wallet.balance + step })) });
const flush = () => new Promise(resolve => setTimeout(resolve, 0));

/** A history read that counts its calls, answers from `pages` or fails with `failing`'s error, and waits while `held`. */
function fakeHistory() {
  const pages = new Map<string, readonly TxRecord[]>([[MAIN, []], [FUNDER, []]]);
  const failing = new Map<string, unknown>();
  const calls: string[] = [];
  const waiting: (() => void)[] = [];
  const state = { held: false, pageSize: 10_000 };
  const read = async (address: string, page = 1): Promise<HistoryPage> => {
    calls.push(address);
    if (state.held) await new Promise<void>(resolve => waiting.push(resolve));
    if (failing.has(address)) throw failing.get(address);
    const all = pages.get(address) ?? [];
    const from = (page - 1) * state.pageSize;
    const to = Math.min(all.length, from + state.pageSize);
    return { records: all.slice(from, to), hasNext: to < all.length };
  };
  return { read, pages, failing, state, count: (address: string) => calls.filter(called => called === address).length, release: () => { state.held = false; for (const resume of waiting.splice(0)) resume(); } };
}

/** An identity gate: checked or not, and settled, pending or refused. */
function fakeGate() {
  const state = { checked: true, settled: "yes" as "yes" | "pending" | "refused" };
  const waits: { pass: () => void; refuse: (error: unknown) => void }[] = [];
  const gate: IdentityGate = {
    checked: () => state.checked,
    settled: () => state.settled === "yes" ? Promise.resolve() : state.settled === "refused" ? Promise.reject(new Error("another chain"))
      : new Promise((pass, refuse) => { waits.push({ pass, refuse }); }),
  };
  return { gate, state, pass: () => { state.settled = "yes"; for (const wait of waits.splice(0)) wait.pass(); }, refuse: () => { state.settled = "refused"; for (const wait of waits.splice(0)) wait.refuse(new Error("another chain")); } };
}

function reader(history = fakeHistory(), identity = fakeGate()) {
  const alerts: (readonly Alert[])[] = [];
  const errors: (ReadFailure | null)[] = [];
  const created = createAlertReader(history.read, identity.gate, { onAlerts: fresh => alerts.push(fresh), onError: failure => errors.push(failure) });
  return { reader: created, history, identity, alerts, errors };
}

const both = (address: string, id: string): AlertTarget => target(address, { direction: "both", minUnits: "0" }, id);
const MAIN_TARGET = () => both(MAIN, "w1");
const FUNDER_TARGET = () => both(FUNDER, "w2");
/** A confirmed transfer to MAIN that the recorded history does not hold. */
const arrived = () => ({ ...funding, id: "ab".repeat(32) });

test.each(["late", "failed", "lagging", "removed"] as const)("startup alerts retain the start block for a %s first history", async mode => {
  const { reader: alerting, history, alerts } = reader();
  const targets = [MAIN_TARGET(), FUNDER_TARGET()];
  const older = { ...funding, block: { ...funding.block!, height: read.height } };
  const later = { ...arrived(), block: { ...funding.block!, height: read.height + 1n } };
  const other = { ...later, id: "bc".repeat(32), block: { ...later.block, height: read.height + 2n } };
  const next = { ...moved(1n), height: read.height + 2n };
  history.state.pageSize = 1;
  history.pages.set(FUNDER, [older]);
  history.pages.set(MAIN, [older]);
  if (mode === "late") history.state.held = true;
  else history.failing.set(MAIN, new Error("offline"));
  try {
    alerting.update(read, targets);
    await flush();
    expect(alerts).toEqual([]);
    history.failing.clear();
    if (mode === "removed") alerting.update(next, [FUNDER_TARGET()]);
    if (mode === "lagging") {
      alerting.update(next, targets);
      await flush();
      expect(alerts).toEqual([]);
    }
    history.pages.set(MAIN, [other, later, older]);
    if (mode === "late") history.release();
    else alerting.update(next, targets);
    await flush();
    const expected = mode === "removed" ? [] : [`${later.id}:w1`, `${other.id}:w1`];
    expect(alerts.flat().map(item => item.key)).toEqual(expected);
    alerting.update({ ...moved(2n), height: next.height + 1n }, targets);
    await flush();
    expect(alerts.flat().map(item => item.key)).toEqual(expected);
  } finally { alerting.stop(); }
});

test("a payment refresh does not advance alert checks on other accounts", async () => {
  const { reader: alerting, history } = reader();
  const targets = [MAIN_TARGET(), FUNDER_TARGET()];
  const partial = { ...read, wallets: read.wallets.map(w => w.ref.address === MAIN ? w : { ...w, awaitingRefresh: true as const }) };
  try {
    alerting.update(partial, targets);
    await flush();
    expect(history.count(MAIN)).toBe(1);
    expect(history.count(FUNDER)).toBe(0);
    alerting.update(read, targets);
    await flush();
    expect(history.count(FUNDER)).toBe(1);
  } finally { alerting.stop(); }
});

test("startup alerts use the same starting height for wallets whose account reads finish in different blocks", async () => {
  const { reader: alerting, history, alerts } = reader();
  const { height } = read;
  const payment = { ...arrived(), block: { ...funding.block!, height: height + 1n } };
  const old = { ...funding, block: { ...funding.block!, height } };
  const targets = [MAIN_TARGET(), FUNDER_TARGET()];
  for (const target of targets) history.pages.set(target.address, [payment, old]);
  const wallets = read.wallets.map((wallet, index) => ({
    ...wallet, info: { ...wallet.info, heartwood: { height: Number(height) + index } },
  }));
  try {
    alerting.update({ ...read, wallets }, targets);
    await flush();
    expect(alerts.flat().map(item => item.key).sort()).toEqual([`${payment.id}:w1`, `${payment.id}:w2`]);
    alerting.update({ ...read, wallets }, targets);
    await flush();
    expect(alerts.flat()).toHaveLength(2);
  } finally { alerting.stop(); }
});

test("startup alerts after an empty delayed response ignore earlier payments and duplicates", async () => {
  const { reader: alerting, history, alerts } = reader();
  const target = MAIN_TARGET();
  const first = { ...funding, block: { ...funding.block!, height: read.height } };
  const next = { ...moved(1n), height: read.height + 1n };
  const payment = { ...arrived(), block: { ...funding.block!, height: next.height } };
  try {
    history.failing.set(MAIN, new Error("offline"));
    alerting.update(read, [target]);
    await flush();
    history.failing.clear();
    alerting.update(next, [target]);
    await flush();
    history.pages.set(MAIN, [payment, payment, first]);
    alerting.update(next, [target]);
    await flush();
    expect(alerts.flat().map(item => item.key)).toEqual([`${payment.id}:w1`]);
  } finally { alerting.stop(); }
});

test("startup alerts respect the history limit and wait for a verified identity", async () => {
  const { reader: alerting, history, identity, alerts } = reader();
  const recent = Array.from({ length: MAX_PAGES + 2 }, (_, index) => ({
    ...arrived(), id: index.toString(16).padStart(64, "0"),
    block: { ...funding.block!, height: read.height + BigInt(MAX_PAGES + 2 - index) },
  }));
  history.state.pageSize = 1;
  history.pages.set(MAIN, recent);
  identity.state.settled = "pending";
  try {
    alerting.update(read, [MAIN_TARGET()]);
    await flush();
    expect(history.count(MAIN)).toBe(MAX_PAGES);
    expect(alerts).toHaveLength(0);
    identity.pass();
    await flush();
    expect(alerts.flat().map(item => item.key)).toEqual(recent.slice(0, MAX_PAGES).reverse().map(item => `${item.id}:w1`));
  } finally { alerting.stop(); }
});

test("startup alerts do not inherit an older rule when a different wallet tracks the same address", async () => {
  const { reader: alerting, history, alerts } = reader();
  const old = { ...arrived(), block: { ...funding.block!, height: read.height + 1n } };
  const target = both(MAIN, "replacement");
  const replacement = (step: bigint) => ({
    ...read, height: read.height + step,
    wallets: moved(step).wallets.map(row => ({ ...row, ref: { ...row.ref, id: row.ref.address === MAIN ? target.id : row.ref.id } })),
  });
  try {
    history.state.held = true;
    alerting.update(read, [MAIN_TARGET()]);
    await flush();
    history.pages.set(MAIN, [old]);
    alerting.update(replacement(1n), [target]);
    history.release();
    await flush();
    expect(alerts).toEqual([]);
    const next = { ...old, id: "ba".repeat(32), block: { ...old.block, height: read.height + 2n } };
    history.pages.set(MAIN, [next, old]);
    alerting.update(replacement(2n), [target]);
    await flush();
    expect(alerts.flat().map(item => item.key)).toEqual([`${next.id}:replacement`]);
  } finally { alerting.stop(); }
});

test("a wallet's first read only records its history, an unchanged wallet is not read again, and a new transfer alerts once", async () => {
  const { reader: alerting, history, alerts } = reader();
  history.pages.set(MAIN, [sent, funding]);
  alerting.update(read, [MAIN_TARGET()]);
  await flush();
  expect(history.count(MAIN)).toBe(1);
  alerting.update(read, [MAIN_TARGET()]);
  await flush();
  expect(history.count(MAIN)).toBe(1);
  expect(alerts).toEqual([]);
  history.pages.set(MAIN, [arrived(), sent, funding]);
  alerting.update(moved(1n), [MAIN_TARGET()]);
  await flush();
  expect(history.count(MAIN)).toBe(2);
  expect(alerts).toEqual([[expect.objectContaining({ key: `${"ab".repeat(32)}:w1`, direction: "incoming", units: FUNDING })]]);
  alerting.update(moved(1n), [MAIN_TARGET()]);
  await flush();
  expect(history.count(MAIN)).toBe(2);
  expect(alerts).toHaveLength(1);
});

test("a moved wallet whose history shows nothing new is read once more at the next wallet read, then kept", async () => {
  const { reader: alerting, history, alerts } = reader();
  history.pages.set(MAIN, [sent, funding]);
  alerting.update(read, [MAIN_TARGET()]);
  await flush();
  const counts: number[] = [];
  for (let at = 0; at < 3; at += 1) { alerting.update(moved(1n), [MAIN_TARGET()]); await flush(); counts.push(history.count(MAIN) - 1); }
  expect(counts).toEqual([1, 2, 2]);
  expect(alerts).toEqual([]);
  // The history lags by a block: the read made once more finds the transfer, which alerts once.
  alerting.update(moved(2n), [MAIN_TARGET()]);
  await flush();
  history.pages.set(MAIN, [arrived(), sent, funding]);
  alerting.update(moved(2n), [MAIN_TARGET()]);
  await flush();
  alerting.update(moved(2n), [MAIN_TARGET()]);
  await flush();
  expect(history.count(MAIN)).toBe(5);
  expect(alerts).toHaveLength(1);
  expect(alerts[0].map(alert => alert.key)).toEqual([`${"ab".repeat(32)}:w1`]);
});

test("a history read under way for the state is not restarted by each later wallet read, so its answer still alerts", async () => {
  const { reader: alerting, history, alerts } = reader();
  history.pages.set(MAIN, [sent, funding]);
  alerting.update(read, [MAIN_TARGET()]);
  await flush();
  expect(history.count(MAIN)).toBe(1);
  history.pages.set(MAIN, [arrived(), sent, funding]);
  history.state.held = true;
  for (let block = 0; block < 5; block += 1) { alerting.update(moved(1n), [MAIN_TARGET()]); await flush(); }
  expect(history.count(MAIN)).toBe(2);
  expect(alerts).toEqual([]);
  history.release();
  await flush();
  expect(alerts).toHaveLength(1);
  expect(alerts[0].map(alert => alert.key)).toEqual([`${"ab".repeat(32)}:w1`]);
  // A state that moves again while a read is under way is read afresh.
  history.state.held = true;
  alerting.update(moved(2n), [MAIN_TARGET()]);
  await flush();
  alerting.update(moved(3n), [MAIN_TARGET()]);
  await flush();
  expect(history.count(MAIN)).toBe(4);
});

test("a first history read under way is not restarted by each wallet read, and a failed read is tried again at the next one", async () => {
  const { reader: alerting, history } = reader();
  history.pages.set(MAIN, [sent, funding]);
  history.state.held = true;
  for (let block = 0; block < 4; block += 1) { alerting.update(read, [MAIN_TARGET()]); await flush(); }
  expect(history.count(MAIN)).toBe(1);
  history.failing.set(MAIN, new Error("slow link"));
  history.release();
  await flush();
  history.failing.delete(MAIN);
  history.state.held = false;
  alerting.update(read, [MAIN_TARGET()]);
  await flush();
  expect(history.count(MAIN)).toBe(2);
});

test.each(["empty", "pending", "limit"] as const)("a filtered first history page cannot cause old alerts (%s)", async mode => {
  const history = fakeHistory();
  let initial = true;
  const old = { ...funding, block: { ...funding.block!, height: read.height } };
  const fresh = { ...arrived(), block: { ...funding.block!, height: read.height + 1n } };
  const pages: number[] = [];
  history.read = async (_address, page = 1) => {
    pages.push(page);
    if (!initial) return { records: [fresh, old, sent], hasNext: false };
    if (mode === "limit" || page === 1) {
      return { records: mode === "pending" ? [{ ...sent, status: "pending", block: undefined }] : [], hasNext: true };
    }
    return { records: [old], hasNext: false };
  };
  const { reader: alerting, alerts } = reader(history);
  try {
    alerting.update(read, [MAIN_TARGET()]);
    await flush();
    expect(alerts).toEqual([]);
    expect(pages).toHaveLength(mode === "limit" ? MAX_PAGES : 2);
    initial = false;
    alerting.update({ ...moved(1n), height: read.height + 1n }, [MAIN_TARGET()]);
    await flush();
    expect(alerts.map(batch => batch.map(item => item.key))).toEqual([[`${fresh.id}:w1`]]);
  } finally { alerting.stop(); }
});

test("an alert scan stops at the first known record and ignores overlapping pages", async () => {
  const history = fakeHistory();
  let initial = true;
  const newest = arrived();
  history.read = async (_address, page = 1) => {
    if (initial) return { records: [sent], hasNext: true };
    return page === 1 ? { records: [newest], hasNext: true } : { records: [newest, sent, funding], hasNext: false };
  };
  const { reader: alerting, alerts } = reader(history);
  try {
    alerting.update(read, [MAIN_TARGET()]);
    await flush();
    initial = false;
    alerting.update(moved(1n), [MAIN_TARGET()]);
    await flush();
    expect(alerts.map(batch => batch.map(item => item.key))).toEqual([[`${newest.id}:w1`]]);
  } finally { alerting.stop(); }
});

test("more transfers than one page holds between two reads all alert, each once, and the pages stop at the newest one seen", async () => {
  const { reader: alerting, history, alerts } = reader();
  history.state.pageSize = 25;
  history.pages.set(MAIN, [sent, funding]);
  alerting.update(read, [MAIN_TARGET()]);
  await flush();
  expect(history.count(MAIN)).toBe(1);
  // 30 incoming transfers arrive, newest first, ahead of the two already seen.
  const burst = Array.from({ length: 30 }, (_, index): TxRecord => ({ ...funding, id: index.toString(16).padStart(2, "0").repeat(32) }));
  history.pages.set(MAIN, [...burst, sent, funding]);
  alerting.update(moved(1n), [MAIN_TARGET()]);
  await flush();
  // Page 1 holds 25 new records, page 2 the last five and the two seen: no page 3.
  expect(history.count(MAIN) - 1).toBe(2);
  expect(alerts).toHaveLength(1);
  expect(alerts[0]).toHaveLength(30);
  expect(new Set(alerts[0].map(alert => alert.key)).size).toBe(30);
  alerting.update(moved(1n), [MAIN_TARGET()]);
  await flush();
  expect(alerts).toHaveLength(1);
});

test("an indexer that lags by several reads still alerts, whatever the balance and nonce do meanwhile", async () => {
  vi.useFakeTimers();
  try {
    const { reader: alerting, history, alerts } = reader();
    history.pages.set(MAIN, [sent, funding]);
    alerting.update(read, [MAIN_TARGET()]);
    await vi.advanceTimersByTimeAsync(0);
    // The balance moved; the history shows nothing new at the read and at the one made once more.
    alerting.update(moved(1n), [MAIN_TARGET()]);
    await vi.advanceTimersByTimeAsync(0);
    alerting.update(moved(1n), [MAIN_TARGET()]);
    await vi.advanceTimersByTimeAsync(0);
    expect(alerts).toEqual([]);
    const reads = history.count(MAIN);
    // No further wallet read comes (the balance and nonce are settled), and the history catches up later.
    history.pages.set(MAIN, [arrived(), sent, funding]);
    await vi.advanceTimersByTimeAsync(CATCH_UP_MS[0] + 1);
    expect(history.count(MAIN)).toBe(reads + 1);
    expect(alerts).toHaveLength(1);
    expect(alerts[0].map(alert => alert.key)).toEqual([`${"ab".repeat(32)}:w1`]);
    // Found: the waits end, and the same transfer never alerts twice.
    await vi.advanceTimersByTimeAsync(CATCH_UP_MS[1] + CATCH_UP_MS[2]);
    expect(history.count(MAIN)).toBe(reads + 1);
    expect(alerts).toHaveLength(1);
    alerting.stop();
  } finally { vi.useRealTimers(); }
});

async function waitingForHistory() {
  const result = reader();
  const { reader: alerting, history } = result;
  history.pages.set(MAIN, [sent, funding]);
  for (const data of [read, moved(1n), moved(1n)]) {
    alerting.update(data, [MAIN_TARGET()]);
    await vi.advanceTimersByTimeAsync(0);
  }
  expect(history.count(MAIN)).toBe(3);
  return result;
}

test.each(CATCH_UP_MS.map((_, index) => index))("a failed delayed read at wait %i can recover on the next wallet update", async index => {
  vi.useFakeTimers();
  try {
    const { reader: alerting, history, alerts, errors } = await waitingForHistory();
    for (const wait of CATCH_UP_MS.slice(0, index)) await vi.advanceTimersByTimeAsync(wait);
    history.failing.set(MAIN, new NodeUnavailable("temporary"));
    await vi.advanceTimersByTimeAsync(CATCH_UP_MS[index]);
    expect(errors.at(-1)?.walletId).toBe("w1");
    history.failing.clear();
    history.pages.set(MAIN, [arrived(), sent, funding]);
    alerting.update(moved(1n), [MAIN_TARGET()]);
    await vi.advanceTimersByTimeAsync(0);
    expect(alerts.flat().map(alert => alert.key)).toEqual([`${arrived().id}:w1`]);
    expect(errors.at(-1)).toBeNull();
    await vi.runAllTimersAsync();
    expect(history.count(MAIN)).toBe(5 + index);
    alerting.stop();
  } finally { vi.useRealTimers(); }
});

test("a failed delayed read uses only the remaining waits without a wallet update", async () => {
  vi.useFakeTimers();
  try {
    const { reader: alerting, history, alerts, errors } = await waitingForHistory();
    history.failing.set(MAIN, new NodeUnavailable("temporary"));
    await vi.advanceTimersByTimeAsync(CATCH_UP_MS[0]);
    expect(errors.at(-1)?.walletId).toBe("w1");
    history.failing.clear();
    await vi.advanceTimersByTimeAsync(CATCH_UP_MS[1] - 1);
    expect(history.count(MAIN)).toBe(4);
    await vi.advanceTimersByTimeAsync(1);
    expect(errors.at(-1)).toBeNull();
    history.pages.set(MAIN, [arrived(), sent, funding]);
    await vi.advanceTimersByTimeAsync(CATCH_UP_MS[2]);
    expect(alerts.flat().map(alert => alert.key)).toEqual([`${arrived().id}:w1`]);
    expect(history.count(MAIN)).toBe(6);
    expect(vi.getTimerCount()).toBe(0);
    alerting.stop();
  } finally { vi.useRealTimers(); }
});

test("a failed delayed read waits for a checked wallet before trying an unchecked connection", async () => {
  vi.useFakeTimers();
  try {
    const { reader: alerting, history, alerts, errors, identity } = await waitingForHistory();
    history.failing.set(MAIN, new NodeUnavailable("temporary"));
    await vi.advanceTimersByTimeAsync(CATCH_UP_MS[0]);
    identity.state.checked = false;
    history.failing.clear();
    history.pages.set(MAIN, [arrived(), sent, funding]);
    await vi.advanceTimersByTimeAsync(CATCH_UP_MS[1]);
    alerting.update(moved(1n), [MAIN_TARGET()]);
    await vi.advanceTimersByTimeAsync(0);
    expect(history.count(MAIN)).toBe(4);
    expect(errors.at(-1)?.walletId).toBe("w1");
    identity.state.checked = true;
    alerting.update(moved(1n), [MAIN_TARGET()]);
    await vi.advanceTimersByTimeAsync(0);
    expect(alerts.flat()).toHaveLength(1);
    expect(errors.at(-1)).toBeNull();
    alerting.stop();
  } finally { vi.useRealTimers(); }
});

function changedAt(height: number) {
  const view = moved(1n);
  return { ...view, height: BigInt(height + 10), wallets: view.wallets.map(wallet => ({
    ...wallet, info: { ...wallet.info, heartwood: { height } },
  })) };
}

test.each(["transfer", "asset", "later page"] as const)("a history stamp behind the account keeps looking after an earlier %s", async kind => {
  const earlier = { ...funding, id: "cd".repeat(32), ...(kind === "asset" ? { asset: { id: "a".repeat(64), decimals: 2, symbol: "GOLD" } } : {}) };
  const history = fakeHistory();
  let step = 0;
  let calls = 0;
  history.read = async (_address, page = 1) => {
    calls += 1;
    if (step === 0) return { records: [sent], indexedHeight: 100n, hasNext: false };
    if (step === 2) return { records: [arrived(), earlier, sent], indexedHeight: 102n, hasNext: false };
    if (page === 2) return { records: [sent], indexedHeight: 102n, hasNext: false };
    const split = kind === "later page";
    return { records: split ? [earlier] : [earlier, sent], indexedHeight: 101n, hasNext: split };
  };
  const { reader: alerting, alerts } = reader(history);
  try {
    alerting.update(read, [MAIN_TARGET()]);
    await flush();
    step = 1;
    alerting.update(changedAt(102), [MAIN_TARGET()]);
    await flush();
    const first = kind === "asset" ? [] : [`${earlier.id}:w1`];
    expect(alerts.flat().map(row => row.key)).toEqual(first);
    step = 2;
    alerting.update(changedAt(104), [MAIN_TARGET()]);
    await flush();
    expect(alerts.flat().map(row => row.key)).toEqual([...first, `${arrived().id}:w1`]);
    const count = calls;
    alerting.update(changedAt(105), [MAIN_TARGET()]);
    await flush();
    expect(calls).toBe(count);
  } finally { alerting.stop(); }
});

test("a history stamp behind the account stays on the original wait budget", async () => {
  vi.useFakeTimers();
  try {
    const history = fakeHistory();
    let calls = 0;
    history.read = async () => {
      calls += 1;
      const rows = calls === 1 ? [] : [{ ...sent, id: (calls + 10).toString(16).padStart(64, "0") }];
      return { records: rows, indexedHeight: 99n, hasNext: false };
    };
    const { reader: alerting } = reader(history);
    for (const value of [read, changedAt(100), changedAt(101)]) {
      alerting.update(value, [MAIN_TARGET()]);
      await vi.advanceTimersByTimeAsync(0);
    }
    await vi.runAllTimersAsync();
    expect(calls).toBe(3 + CATCH_UP_MS.length);
    alerting.update(changedAt(102), [MAIN_TARGET()]);
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toBe(3 + CATCH_UP_MS.length);
    alerting.stop();
  } finally { vi.useRealTimers(); }
});

test("a history stamp at the account height needs no extra read for an older transfer", async () => {
  const history = fakeHistory();
  let calls = 0;
  history.read = async () => ({ records: ++calls === 1 ? [sent] : [arrived(), sent], indexedHeight: 100n, hasNext: false });
  const { reader: alerting, alerts } = reader(history);
  try {
    for (const data of [read, changedAt(100), changedAt(101)]) {
      alerting.update(data, [MAIN_TARGET()]);
      await flush();
    }
    expect(calls).toBe(2);
    expect(alerts.flat()).toHaveLength(1);
  } finally { alerting.stop(); }
});

test("a wallet whose rule is removed is no longer read, and a read under way is dropped", async () => {
  const { reader: alerting, history, alerts } = reader();
  alerting.update(read, [MAIN_TARGET()]);
  await flush();
  history.pages.set(MAIN, [arrived()]);
  history.state.held = true;
  alerting.update(moved(1n), [MAIN_TARGET()]);
  await flush();
  expect(history.count(MAIN)).toBe(2);
  alerting.update(moved(1n), []);
  history.release();
  await flush();
  alerting.update(moved(2n), []);
  await flush();
  expect(history.count(MAIN)).toBe(2);
  expect(alerts).toEqual([]);
});

test("a failed read shows the newest failure until each failing wallet reads again, and a removed rule no longer counts", async () => {
  const { reader: alerting, history, errors } = reader();
  const unavailable = { message: "The network is unavailable. Try again in a moment.", walletId: "w1" };
  alerting.update(read, [MAIN_TARGET(), FUNDER_TARGET()]);
  await flush();
  expect(errors).toEqual([]);
  history.failing.set(MAIN, new NodeUnavailable("no relay answered"));
  alerting.update(moved(1n), [MAIN_TARGET(), FUNDER_TARGET()]);
  await flush();
  expect(errors.at(-1)).toEqual(unavailable);
  history.failing.set(FUNDER, "refused");
  alerting.update(moved(1n), [MAIN_TARGET(), FUNDER_TARGET()]);
  await flush();
  expect(history.count(MAIN)).toBe(3);
  expect(errors.at(-1)).toEqual({ message: "The history could not be read.", walletId: "w2" });
  // One of the two reads again: the other's failure stays.
  history.failing.delete(FUNDER);
  alerting.update(moved(2n), [MAIN_TARGET(), FUNDER_TARGET()]);
  await flush();
  expect(errors.at(-1)).toEqual(unavailable);
  history.failing.delete(MAIN);
  alerting.update(moved(2n), [MAIN_TARGET(), FUNDER_TARGET()]);
  await flush();
  expect(errors.at(-1)).toBeNull();
  history.failing.set(MAIN, new NodeUnavailable("no relay answered"));
  alerting.update(moved(3n), [MAIN_TARGET(), FUNDER_TARGET()]);
  await flush();
  expect(errors.at(-1)).toEqual(unavailable);
  alerting.update(moved(3n), [FUNDER_TARGET()]);
  expect(errors.at(-1)).toBeNull();
  expect(readErrorText(unavailable, "Main")).toBe("The network is unavailable. Try again in a moment. (Main)");
});

test("nothing is read while the identity is unchecked, and an answer waits for the check", async () => {
  const { reader: alerting, history, identity, alerts } = reader();
  identity.state.checked = false;
  alerting.update(read, [MAIN_TARGET()]);
  await flush();
  expect(history.count(MAIN)).toBe(0);
  identity.state.checked = true;
  alerting.update(read, [MAIN_TARGET()]);
  await flush();
  expect(history.count(MAIN)).toBe(1);
  history.pages.set(MAIN, [arrived()]);
  identity.state.settled = "pending";
  alerting.update(moved(1n), [MAIN_TARGET()]);
  await flush();
  expect(history.count(MAIN)).toBe(2);
  expect(alerts).toEqual([]);
  identity.pass();
  await flush();
  expect(alerts.map(fresh => fresh.map(alert => alert.key))).toEqual([[`${"ab".repeat(32)}:w1`]]);
});

test("an answer read before a refused check is dropped, and nothing more is read", async () => {
  const { reader: alerting, history, identity, alerts, errors } = reader();
  alerting.update(read, [MAIN_TARGET()]);
  await flush();
  history.pages.set(MAIN, [arrived()]);
  identity.state.settled = "pending";
  alerting.update(moved(1n), [MAIN_TARGET()]);
  await flush();
  identity.refuse();
  await flush();
  identity.state.settled = "yes";
  alerting.update(moved(2n), [MAIN_TARGET()]);
  await flush();
  expect(history.count(MAIN)).toBe(2);
  expect(alerts).toEqual([]);
  expect(errors).toEqual([]);
});

test("a failed read waits for the identity check as an answer does, and is dropped on a refusal", async () => {
  const passing = reader();
  passing.reader.update(read, [MAIN_TARGET()]);
  await flush();
  passing.history.failing.set(MAIN, new NodeUnavailable("no relay answered"));
  passing.identity.state.settled = "pending";
  passing.reader.update(moved(1n), [MAIN_TARGET()]);
  await flush();
  expect(passing.errors).toEqual([]);
  passing.identity.pass();
  await flush();
  expect(passing.errors).toEqual([{ message: "The network is unavailable. Try again in a moment.", walletId: "w1" }]);

  const refused = reader();
  refused.reader.update(read, [MAIN_TARGET()]);
  await flush();
  refused.history.failing.set(MAIN, new NodeUnavailable("no relay answered"));
  refused.identity.state.settled = "pending";
  refused.reader.update(moved(1n), [MAIN_TARGET()]);
  await flush();
  refused.identity.refuse();
  await flush();
  refused.identity.state.settled = "yes";
  refused.reader.update(moved(2n), [MAIN_TARGET()]);
  await flush();
  expect(refused.history.count(MAIN)).toBe(2);
  expect(refused.errors).toEqual([]);
});

test("transferAlert ignores custom native asset transfers for ROOT-denominated alert rules", () => {
  const customRecord = { ...arrived(), asset: { id: "a".repeat(64), symbol: "GOLD", decimals: 2 } };
  expect(transferAlert(customRecord, MAIN_TARGET())).toBeNull();
});

// The first answer of the indexer is behind the starting block, and the balance does not move while it catches up.
test.each(["empty", "one page behind"] as const)("an old transfer the indexer adds late is not a new alert (first answer: %s)", async mode => {
  const history = fakeHistory();
  let indexed = read.height - (mode === "empty" ? 6n : 3n);
  const lagging = { ...history, read: async (address: string, page = 1) => ({ ...await history.read(address, page), indexedHeight: indexed }) };
  const { reader: alerting, alerts } = reader(lagging);
  const oldest = { ...sent, block: { ...sent.block!, height: read.height - 5n } };
  const old = { ...arrived(), block: { ...funding.block!, height: read.height - 1n } };
  history.pages.set(MAIN, mode === "empty" ? [] : [oldest]);
  try {
    alerting.update(read, [MAIN_TARGET()]);
    await flush();
    expect(alerts).toEqual([]);
    // The indexer has caught up. Then a new payment arrives.
    indexed = read.height + 3n;
    const payment = { ...arrived(), id: "cd".repeat(32), block: { ...funding.block!, height: read.height + 3n } };
    history.pages.set(MAIN, [payment, old, oldest]);
    alerting.update({ ...moved(1n), height: read.height + 3n }, [MAIN_TARGET()]);
    await flush();
    expect(alerts.flat().map(item => item.key)).toEqual([`${payment.id}:w1`]);
  } finally { alerting.stop(); }
});

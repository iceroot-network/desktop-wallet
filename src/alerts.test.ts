import { beforeAll, expect, test } from "vitest";
import { Amount, type Network, type TxRecord } from "@iceroot-network/sdk";
import { alertTargets, alertText, alertToast, boundText, parseBound, ruleFrom, ruleSummary, savedName, shownAlert, transferAlert, type Alert, type AlertTarget } from "./alerts";
import type { AlertRule, Contact, WalletReference } from "./storage";
import { formatAmount, historyOf } from "./walletData";
import { recordedNetwork } from "./test/replay";

// The recorded devnet history of MAIN: `sent` (block 4) pays SECOND 150000000 and FUNDER 25000000
// with the memo "desktop wallet check"; `funding` (block 3) pays MAIN 10000000000 from FUNDER with
// the memo "funding". Each case that expects no alert also expects one on the same input, so a
// matcher that never alerts fails it.
const MAIN = "dYjwUwXfF71ueVynCw9wBeYDvhm9mYZFXW";
const SECOND = "dGWDnYDeB2udNKEgUp6mvhYAUaa1Dx99rK";
const FUNDER = "dZ1W1GsDCSyhR148oMhuHy3PkhnnSGCqVn";

let net: Network;
let sent: TxRecord;
let funding: TxRecord;
beforeAll(async () => {
  ({ net } = await recordedNetwork());
  const { records } = await historyOf(net, MAIN);
  sent = records.find(record => record.id.startsWith("2348763a"))!;
  funding = records.find(record => record.id.startsWith("06fe3db3"))!;
});

const target = (address: string, rule: AlertRule, id = "w1"): AlertTarget => ({ id, address, rule });
const wallets: WalletReference[] = [{ id: "w1", name: "Main", kind: "watch", address: MAIN, createdAt: "2026-01-01" }];
const contacts: Contact[] = [{ id: "c1", name: "Funding", address: FUNDER, note: "" }];
const names = (address: string) => savedName(address, wallets, contacts);
const words = (alert: Alert, privacy = false, nameOf = names) => alertText(alert, { net, walletName: "Main", nameOf, privacy });

test("a wallet's transfers both ways alert at minimum 0, and each direction alone takes its own", () => {
  const both = target(MAIN, { direction: "both", minUnits: "0" });
  expect(transferAlert(sent, both)).toEqual({ key: `${sent.id}:w1`, walletId: "w1", direction: "outgoing", units: 175000000n, from: MAIN, to: [SECOND, FUNDER] });
  expect(transferAlert(funding, both)).toEqual({ key: `${funding.id}:w1`, walletId: "w1", direction: "incoming", units: 10000000000n, from: FUNDER, to: [MAIN] });
  const incoming = target(MAIN, { direction: "incoming", minUnits: "0" });
  expect(transferAlert(sent, incoming)).toBeNull();
  expect(transferAlert(funding, incoming)?.direction).toBe("incoming");
  const outgoing = target(MAIN, { direction: "outgoing", minUnits: "0" });
  expect(transferAlert(sent, outgoing)?.direction).toBe("outgoing");
  expect(transferAlert(funding, outgoing)).toBeNull();
});

test("both bounds are inclusive, and a transfer outside them raises nothing", () => {
  expect(transferAlert(sent, target(SECOND, { direction: "both", minUnits: "150000000", maxUnits: "150000000" }))).toMatchObject({ direction: "incoming", units: 150000000n, from: MAIN, to: [SECOND] });
  expect(transferAlert(sent, target(SECOND, { direction: "both", minUnits: "150000001" }))).toBeNull();
  expect(transferAlert(sent, target(SECOND, { direction: "both", maxUnits: "149999999" }))).toBeNull();
});

test("an incoming alert counts what the wallet was paid, an outgoing one the transfer's total", () => {
  const rule: AlertRule = { direction: "both", minUnits: "0" };
  expect(transferAlert(sent, target(FUNDER, rule))).toMatchObject({ direction: "incoming", units: 25000000n });
  expect(transferAlert(funding, target(FUNDER, rule))).toMatchObject({ direction: "outgoing", units: 10000000000n, to: [MAIN] });
  // A wallet the transfer does not touch.
  expect(transferAlert(funding, target(SECOND, rule))).toBeNull();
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
  expect(words(alert)).toEqual({ title: "Received", body: `100 dRT from Funding ${FUNDER} to Main ${MAIN}` });
  // The same first and last four characters, another middle.
  const lookAlike = `${FUNDER.slice(0, 4)}${"Z".repeat(FUNDER.length - 8)}${FUNDER.slice(-4)}`;
  const nameOf = (address: string) => savedName(address, wallets, [{ id: "c2", name: "Funding", address: lookAlike, note: "" }]);
  expect(nameOf(lookAlike)).toBe("Funding");
  expect(words(alert, false, nameOf)).toEqual({ title: "Received", body: `100 dRT from ${FUNDER} to Main ${MAIN}` });
  // A wallet's name comes first, then a contact's.
  expect(savedName(MAIN, wallets, [{ id: "c3", name: "Contact", address: MAIN, note: "" }])).toBe("Main");
});

test("an outgoing alert lists every recipient in full", () => {
  const alert = transferAlert(sent, target(MAIN, { direction: "both", minUnits: "0" }))!;
  expect(words(alert)).toEqual({ title: "Sent", body: `1.75 dRT from Main ${MAIN} to ${SECOND}, Funding ${FUNDER}` });
});

test("in privacy mode an alert holds no amount and no address, and never the memo", () => {
  const rule = target(MAIN, { direction: "both", minUnits: "0" });
  const cases = [
    [sent, "Sent", 175000000n, `1.75 dRT from Main ${MAIN} to ${SECOND}, Funding ${FUNDER}`],
    [funding, "Received", 10000000000n, `100 dRT from Funding ${FUNDER} to Main ${MAIN}`],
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
  expect(one).toEqual({ key: `${sent.id}:w1`, walletId: "w1", text: { title: "Sent", body: `1.75 dRT from Main ${MAIN} to ${SECOND}, Funding ${FUNDER}` }, hidden: { title: "Sent", body: "Main. Open IceRoot for the details." } });
  expect(alertToast([one], false)).toBe(`Sent: 1.75 dRT from Main ${MAIN} to ${SECOND}, Funding ${FUNDER}`);
  expect(alertToast([one], true)).toBe("Sent: Main. Open IceRoot for the details.");
  const two = shownAlert(transferAlert(funding, rule)!, { net, walletName: "Main", nameOf: names });
  expect(alertToast([one, two], false)).toBe("2 new alerts. See Notifications.");
});

test("a rule in one line, with its amounts hidden in privacy mode and only its direction offline", () => {
  const range: AlertRule = { direction: "incoming", minUnits: "100000000", maxUnits: "50000000000" };
  const atLeast: AlertRule = { direction: "both", minUnits: "100000000" };
  const upTo: AlertRule = { direction: "outgoing", maxUnits: "50000000000" };
  expect(ruleSummary(net, range, false)).toBe("Incoming · 1 to 500 dRT");
  expect(ruleSummary(net, atLeast, false)).toBe("Both · at least 1 dRT");
  expect(ruleSummary(net, upTo, false)).toBe("Outgoing · up to 500 dRT");
  expect(ruleSummary(net, undefined, false)).toBe("No alerts");
  expect(ruleSummary(net, range, true)).toBe("Incoming · •••• to •••• dRT");
  expect(ruleSummary(net, atLeast, true)).toBe("Both · at least •••• dRT");
  expect(ruleSummary(net, upTo, true)).toBe("Outgoing · up to •••• dRT");
  for (const rule of [range, atLeast, upTo]) expect(ruleSummary(net, rule, true)).not.toMatch(/[0-9]/);
  expect(ruleSummary(net, undefined, true)).toBe("No alerts");
  // Without a connection the token's decimals and symbol are unknown.
  expect([range, atLeast, upTo, undefined].map(rule => ruleSummary(null, rule, false))).toEqual(["Incoming", "Both", "Outgoing", "No alerts"]);
});

test("the settings read bounds in the network's token and refuse what no rule can hold", () => {
  expect(ruleFrom(net, "both", " 1.5 ", "")).toEqual({ direction: "both", minUnits: "150000000" });
  expect(ruleFrom(net, "incoming", "1", "500")).toEqual({ direction: "incoming", minUnits: "100000000", maxUnits: "50000000000" });
  expect(ruleFrom(net, "outgoing", "", "0")).toEqual({ direction: "outgoing", maxUnits: "0" });
  expect(() => ruleFrom(net, "both", "", " ")).toThrow("Enter a minimum, a maximum, or both.");
  expect(() => ruleFrom(net, "both", "2", "1")).toThrow("The minimum is larger than the maximum.");
  expect(ruleFrom(net, "both", "1", "1")).toEqual({ direction: "both", minUnits: "100000000", maxUnits: "100000000" });
  const largest = Amount.format(net.rules.maxAmount, net.token.decimals);
  expect(parseBound(net, largest)).toBe(net.rules.maxAmount);
  expect(() => parseBound(net, Amount.format(net.rules.maxAmount + 1n, net.token.decimals))).toThrow("Enter a smaller amount.");
  expect(parseBound(net, "")).toBeUndefined();
  expect(boundText(net, "150000000")).toBe("1.5");
  expect(boundText(net, undefined)).toBe("");
  expect(ruleFrom(net, "both", boundText(net, "150000000"), "")).toEqual({ direction: "both", minUnits: "150000000" });
});

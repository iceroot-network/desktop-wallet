// @vitest-environment jsdom
import { afterEach, beforeAll, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { Network } from "./chainTypes";
import { NotificationsPage } from "./NotificationsPage";
import type { ShownAlert } from "./alerts";
import type { AlertRule, WalletReference } from "./storage";
import { recordedNetwork } from "./test/replay";
import { declared, loadSheet } from "./test/stylesheets";

const MAIN = "dYjwUwXfF71ueVynCw9wBeYDvhm9mYZFXW";
const TRACKED = "dZ1W1GsDCSyhR148oMhuHy3PkhnnSGCqVn";
const RULE: AlertRule = { direction: "incoming", minUnits: "1000000000000000000", maxUnits: "500000000000000000000" };

let net: Network;
beforeAll(async () => { ({ net } = await recordedNetwork()); });
afterEach(() => { cleanup(); });

const main = (alerts?: AlertRule): WalletReference => ({ id: "w1", name: "Main", kind: "phrase", address: MAIN, createdAt: "2026-01-01", index: 0, ...(alerts ? { alerts } : {}) });
const tracked = (): WalletReference => ({ id: "w2", name: "Tracked", kind: "watch", address: TRACKED, createdAt: "2026-01-01" });
const kindLabel = (wallet: WalletReference) => wallet.kind === "phrase" ? "Wallet" : "Tracked";

const onTrack = vi.fn();
function page(props: Partial<Parameters<typeof NotificationsPage>[0]> = {}) {
  const onSave = vi.fn(async (_id: string, _alerts: AlertRule | null) => {});
  onTrack.mockClear();
  render(<NotificationsPage net={net} wallets={[main(RULE), tracked()]} alerts={[]} error="" privacy={false} kindLabel={kindLabel} onTrack={onTrack} onSave={onSave} {...props} />);
  return onSave;
}
const row = (name: string) => screen.getByText(name, { selector: ".notification-wallet strong" }).closest("li")!;

test("a profile without rules sees the empty state, word for word, and no alert list", () => {
  page({ wallets: [tracked()] });
  expect(screen.getByRole("heading", { name: "Get alerts for wallet activity" })).toBeTruthy();
  expect(screen.getByText("Set alerts for your own wallets, or track any other wallet, then choose which transfers should alert you. Alerts appear in IceRoot while this profile is open and connected.")).toBeTruthy();
  expect(screen.queryByRole("heading", { name: "Alerts while this profile is open" })).toBeNull();
  cleanup();
  page();
  expect(screen.queryByRole("heading", { name: "Get alerts for wallet activity" })).toBeNull();
  expect(screen.getByRole("heading", { name: "Alerts while this profile is open" })).toBeTruthy();
  expect(screen.getByText("New alerts for this network appear here.")).toBeTruthy();
});

test("the empty state offers to track a wallet, and waits for a connection to do so", () => {
  page({ wallets: [tracked()] });
  fireEvent.click(screen.getByRole("button", { name: "Track a wallet" }));
  expect(onTrack).toHaveBeenCalledTimes(1);
  expect(screen.queryByText("Connect to the network first.")).toBeNull();
  cleanup();
  page({ wallets: [tracked()], net: null });
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Track a wallet" }).disabled).toBe(true);
  expect(screen.getByText("Connect to the network first.")).toBeTruthy();
});

test("long wallet names can wrap beside the alert toggle", () => {
  const name = "W".repeat(78);
  page({ wallets: [{ ...main(), name }], privacy: true });
  const title = screen.getByText(name, { selector: ".notification-wallet strong" });
  expect(declared(loadSheet("notifications.css"), title, "overflow-wrap")).toContain("anywhere");
  const toggle = screen.getByRole("button", { name: "Set alerts, " + name });
  expect(toggle.textContent).toBe("Set alerts");
  expect(row(name).textContent).not.toContain(MAIN);
});

test("each row shows the wallet's name, kind, full address and rule", () => {
  page();
  expect(screen.getByRole("heading", { name: "Your wallets and tracked wallets" })).toBeTruthy();
  const ruled = within(row("Main"));
  expect(ruled.getByText("Wallet")).toBeTruthy();
  expect(row("Main").querySelector("code")?.textContent).toBe(MAIN);
  expect(ruled.getByText("Incoming · 1 to 500 ROOT")).toBeTruthy();
  expect(ruled.getByRole("button", { name: "Edit alerts, Main" })).toBeTruthy();
  const plain = within(row("Tracked"));
  expect(plain.getByText("Tracked", { selector: "small" })).toBeTruthy();
  expect(row("Tracked").querySelector("code")?.textContent).toBe(TRACKED);
  expect(plain.getByText("No alerts")).toBeTruthy();
  expect(plain.getByRole("button", { name: "Set alerts, Tracked" })).toBeTruthy();
});

test("a row's button is named by its label and its wallet's name, and shows the label alone", () => {
  page();
  const edit = within(row("Main")).getByRole("button", { name: "Edit alerts, Main" });
  const set = within(row("Tracked")).getByRole("button", { name: "Set alerts, Tracked" });
  expect([edit.textContent, set.textContent]).toEqual(["Edit alerts", "Set alerts"]);
  cleanup();
  // Two rows with the same label: each button names its own wallet.
  page({ wallets: [main(), tracked()] });
  const first = within(row("Main")).getByRole("button", { name: "Set alerts, Main" });
  const second = within(row("Tracked")).getByRole("button", { name: "Set alerts, Tracked" });
  expect([first.textContent, second.textContent]).toEqual(["Set alerts", "Set alerts"]);
});

test("privacy mode hides each address and the rule's amounts, while the open settings keep their values", () => {
  page({ privacy: true });
  expect(row("Main").querySelector("code")?.textContent).toBe("••••••••••••");
  expect(row("Tracked").querySelector("code")?.textContent).toBe("••••••••••••");
  expect(screen.queryByText(MAIN)).toBeNull();
  expect(within(row("Main")).getByText("Incoming · •••• to •••• ROOT")).toBeTruthy();
  for (const text of Array.from(document.querySelectorAll(".notification-wallet span"), span => span.textContent)) expect(text).not.toMatch(/[0-9]/);
  fireEvent.click(within(row("Main")).getByRole("button", { name: "Edit alerts, Main" }));
  expect(screen.getByLabelText<HTMLInputElement>("Minimum").value).toBe("1");
  expect(screen.getByLabelText<HTMLInputElement>("Maximum").value).toBe("500");
});

test("offline a row gives its rule's direction only, and its settings stay closed", () => {
  page({ net: null });
  expect(within(row("Main")).getByText("Incoming")).toBeTruthy();
  expect(within(row("Tracked")).getByText("No alerts")).toBeTruthy();
  expect(within(row("Main")).getByRole<HTMLButtonElement>("button", { name: "Edit alerts, Main" }).disabled).toBe(true);
  expect(within(row("Tracked")).getByRole<HTMLButtonElement>("button", { name: "Set alerts, Tracked" }).disabled).toBe(true);
});

test("the settings refuse a rule without a bound or with the minimum above the maximum, and save a valid one once", async () => {
  const onSave = page();
  fireEvent.click(within(row("Tracked")).getByRole("button", { name: "Set alerts, Tracked" }));
  const settings = within(screen.getByRole("form", { name: "Notification settings" }));
  // On the page the settings carry their own heading, which names them.
  expect(settings.getByRole("heading", { name: "Notification settings", level: 3 })).toBeTruthy();
  expect(settings.getByText("Amount in ROOT")).toBeTruthy();
  expect(settings.getByText("You're notified when a transfer to or from this wallet falls within this range. It's checked with each new block while IceRoot is open and connected. Transfers made while it's closed aren't reported.")).toBeTruthy();
  expect(settings.getByRole("group", { name: "Direction" }).textContent).toBe("IncomingOutgoingBoth");
  fireEvent.click(settings.getByRole("button", { name: "Save settings" }));
  expect((await settings.findByRole("alert")).textContent).toBe("Enter a minimum, a maximum, or both.");
  fireEvent.change(settings.getByLabelText("Minimum"), { target: { value: "2" } });
  fireEvent.change(settings.getByLabelText("Maximum"), { target: { value: "1" } });
  fireEvent.click(settings.getByRole("button", { name: "Save settings" }));
  expect((await settings.findByRole("alert")).textContent).toBe("The minimum is larger than the maximum.");
  fireEvent.change(settings.getByLabelText("Maximum"), { target: { value: "abc" } });
  fireEvent.click(settings.getByRole("button", { name: "Save settings" }));
  expect((await settings.findByRole("alert")).textContent).toMatch(/^Enter an amount in ROOT/);
  expect(onSave).not.toHaveBeenCalled();
  fireEvent.change(settings.getByLabelText("Maximum"), { target: { value: "" } });
  fireEvent.click(settings.getByRole("button", { name: "Outgoing" }));
  fireEvent.click(settings.getByRole("button", { name: "Save settings" }));
  await vi.waitFor(() => expect(screen.queryByRole("form", { name: "Notification settings" })).toBeNull());
  expect(onSave.mock.calls).toEqual([["w2", { direction: "outgoing", minUnits: "2000000000000000000" }]]);
});

test("Turn off alerts saves no rule, and a failed save says so instead of blaming the amount", async () => {
  const onSave = page();
  fireEvent.click(within(row("Tracked")).getByRole("button", { name: "Set alerts, Tracked" }));
  expect(screen.queryByRole("button", { name: "Turn off alerts" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  fireEvent.click(within(row("Main")).getByRole("button", { name: "Edit alerts, Main" }));
  fireEvent.click(screen.getByRole("button", { name: "Turn off alerts" }));
  await vi.waitFor(() => expect(onSave.mock.calls).toEqual([["w1", null]]));
  cleanup();
  const refusing = page();
  refusing.mockRejectedValue("denied");
  fireEvent.click(within(row("Main")).getByRole("button", { name: "Edit alerts, Main" }));
  fireEvent.click(screen.getByRole("button", { name: "Save settings" }));
  expect((await screen.findByRole("alert")).textContent).toBe("Your changes could not be saved.");
  expect(refusing.mock.calls).toEqual([["w1", RULE]]);
});

test("closing a row's settings gives focus back to the row's button, unless focus moved elsewhere meanwhile", async () => {
  const onSave = page();
  const settingsGone = () => vi.waitFor(() => expect(screen.queryByRole("form", { name: "Notification settings" })).toBeNull());
  const toggle = within(row("Tracked")).getByRole("button", { name: "Set alerts, Tracked" });
  fireEvent.click(toggle);
  screen.getByRole("button", { name: "Cancel" }).focus();
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(document.activeElement).toBe(toggle);

  fireEvent.click(toggle);
  fireEvent.change(screen.getByLabelText("Minimum"), { target: { value: "1" } });
  screen.getByRole("button", { name: "Save settings" }).focus();
  fireEvent.click(screen.getByRole("button", { name: "Save settings" }));
  await settingsGone();
  expect(document.activeElement).toBe(toggle);

  const edit = within(row("Main")).getByRole("button", { name: "Edit alerts, Main" });
  fireEvent.click(edit);
  screen.getByRole("button", { name: "Turn off alerts" }).focus();
  fireEvent.click(screen.getByRole("button", { name: "Turn off alerts" }));
  await settingsGone();
  expect(document.activeElement).toBe(edit);

  // Focus lost to the page while the save is under way, as a browser takes it from a button that
  // is disabled: here a control outside the page takes it and leaves.
  let finish = () => {};
  onSave.mockImplementation(() => new Promise<void>(resolve => { finish = resolve; }));
  fireEvent.click(edit);
  screen.getByRole("button", { name: "Save settings" }).focus();
  fireEvent.click(screen.getByRole("button", { name: "Save settings" }));
  const passing = document.body.appendChild(document.createElement("input"));
  passing.focus();
  passing.remove();
  expect(document.activeElement).toBe(document.body);
  await act(async () => finish());
  await settingsGone();
  expect(document.activeElement).toBe(edit);
  // Focus the holder moved to another control meanwhile stays there.
  fireEvent.click(edit);
  fireEvent.click(screen.getByRole("button", { name: "Save settings" }));
  toggle.focus();
  await act(async () => finish());
  await settingsGone();
  expect(document.activeElement).toBe(toggle);
});

test("the list shows each alert's words, and its hidden words in privacy mode", () => {
  const alert: ShownAlert = { key: "t:w1", walletId: "w1", text: { title: "Received", body: `100 ROOT from ${TRACKED} to Main ${MAIN}` }, hidden: { title: "Received", body: "Main. Open IceRoot for the details." }, network: "Devnet", nethash: net.chain.nethash };
  page({ alerts: [alert] });
  const list = within(screen.getByRole("list", { name: "Alerts while this profile is open" }));
  expect(list.getByText("Received")).toBeTruthy();
  expect(list.getByText(alert.text.body)).toBeTruthy();
  // Keep the network label on the alert.
  expect(list.getByText("Devnet")).toBeTruthy();
  cleanup();
  page({ alerts: [alert], privacy: true });
  const hidden = within(screen.getByRole("list", { name: "Alerts while this profile is open" }));
  expect(hidden.getByText("Main. Open IceRoot for the details.")).toBeTruthy();
  expect(hidden.queryByText(alert.text.body)).toBeNull();
});

test("a read error shows as one alert line with its text alone", () => {
  page();
  expect(screen.queryByRole("alert")).toBeNull();
  cleanup();
  page({ error: "The network is unavailable. Try again in a moment. (Main)" });
  expect(screen.getByRole("alert").textContent).toBe("The network is unavailable. Try again in a moment. (Main)");
});

test("addresses and alert text wrap and are never cut short", () => {
  const alert: ShownAlert = { key: "t:w1", walletId: "w1", text: { title: "Received", body: `100 ROOT from ${TRACKED} to Main ${MAIN}` }, hidden: { title: "Received", body: "Main. Open IceRoot for the details." }, network: "Devnet", nethash: net.chain.nethash };
  page({ alerts: [alert] });
  const sheet = loadSheet("notifications.css");
  const summary = within(row("Main")).getByText("Incoming · 1 to 500 ROOT");
  const entry = within(screen.getByRole("list", { name: "Alerts while this profile is open" })).getByText(alert.text.body);
  for (const element of [row("Main").querySelector("code")!, summary, entry]) expect(declared(sheet, element, "overflow-wrap")).toContain("anywhere");
  expect(sheet.ownerNode?.textContent).not.toContain("text-overflow");
});

test("recent alerts follow the active network even when both chains have the same name", () => {
  const secondNet = { ...net, chain: { ...net.chain, nethash: "d".repeat(64) } };
  const first: ShownAlert = { key: "one:w1", walletId: "w1", text: { title: "Received", body: "Alert on the first chain" }, hidden: { title: "Received", body: "Main" }, network: "Devnet", nethash: net.chain.nethash };
  const second = { ...first, key: "two:w1", nethash: secondNet.chain.nethash, text: { ...first.text, body: "Alert on the second chain" } };
  const show = (active: Network) => <NotificationsPage net={active} wallets={[main(RULE)]} alerts={[first, second]} error="" privacy={false} kindLabel={kindLabel} onTrack={onTrack} onSave={async () => {}} />;
  const { rerender } = render(show(net));
  expect(screen.getByText(first.text.body)).toBeTruthy();
  expect(screen.queryByText(second.text.body)).toBeNull();
  rerender(show(secondNet));
  expect(screen.getByText(second.text.body)).toBeTruthy();
  expect(screen.queryByText(first.text.body)).toBeNull();
  rerender(show(net));
  expect(screen.getByText(first.text.body)).toBeTruthy();
});

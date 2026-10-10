// @vitest-environment jsdom
import { afterEach, beforeAll, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { Address, profiles, type Network } from "@iceroot-network/sdk";
import { TrackWalletFlow } from "./TrackWalletFlow";
import type { WalletReference } from "./storage";
import { historyOf } from "./walletData";
import { RELAY, recordedAddresses, recordedHistories, recordedNetwork } from "./test/replay";

let net: Network;
beforeAll(async () => { ({ net } = await recordedNetwork()); });
afterEach(() => { cleanup(); });

const BODY = "Get alerts about any address on the IceRoot network without creating or importing a wallet. You name it and enter its address next, then set the amount range. Checks run with each new block while the app is open and this profile is connected.";
const NOTE = "Tracking is read-only and uses public data read from the IceRoot network. You can't send, sign or vote from a tracked wallet; only its recovery phrase can authorize its transactions. Alerts work while IceRoot is open and connected.";

function flow(wallets: WalletReference[] = []) {
  const onSave = vi.fn(async (_wallet: WalletReference) => {});
  const onExit = vi.fn();
  const { rerender } = render(<TrackWalletFlow net={net} wallets={wallets} onSave={onSave} onExit={onExit} />);
  /** Gives the open flow `connection` as its network, as the app does when it drops or returns. */
  const connect = (connection: Network | null) => rerender(<TrackWalletFlow net={connection} wallets={wallets} onSave={onSave} onExit={onExit} />);
  return { onSave, onExit, connect };
}
/** Continues past the first step and fills the name and address. */
function toAddress(name: string, address: string) {
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  fireEvent.change(screen.getByLabelText("Wallet name"), { target: { value: name } });
  fireEvent.change(screen.getByLabelText(/^Address/), { target: { value: address } });
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
}

test("the first step says what tracking is, word for word", () => {
  flow();
  expect(screen.getByRole("heading", { name: "Track another wallet", level: 1 })).toBeTruthy();
  expect(screen.getByRole("heading", { name: "Before you track", level: 2 })).toBeTruthy();
  expect(screen.getAllByText("Name and address").length).toBeGreaterThan(0);
  expect(screen.getAllByText("Notification settings").length).toBeGreaterThan(0);
  expect(screen.getByText(BODY)).toBeTruthy();
  expect(screen.getByText(NOTE)).toBeTruthy();
  expect(screen.getByRole("button", { name: "Continue" })).toBeTruthy();
});

test("an address of another network is refused at the address step, as is text that is no address", async () => {
  // A recorded wallet's key, and its address on a devnet of another network byte: well formed and
  // checksummed, so only the network refuses it.
  const [own] = recordedHistories();
  const { records } = await historyOf(net, own);
  const key = records.find(record => record.sender === own)!.senderPublicKey;
  expect(Address.fromPublicKey(key, net).toString()).toBe(own);
  const elsewhere = Address.fromPublicKey(key, profiles.devnet({ relays: [RELAY], networkByte: 91 })).toString();
  expect(Address.check(elsewhere, net)).toMatchObject({ ok: false, reason: "wrong-network" });

  const { onSave } = flow();
  toAddress("Savings", "not an address");
  expect(screen.getByRole("alert").textContent).toMatch(/^This is not an address of the connected network \(.+\)\.$/);
  fireEvent.change(screen.getByLabelText(/^Address/), { target: { value: elsewhere } });
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  expect(screen.getByRole("alert").textContent).toBe("This is not an address of the connected network (wrong-network).");
  expect(screen.queryByRole("form", { name: "Notification settings" })).toBeNull();
  // The same key's address on the connected network goes on to the settings.
  fireEvent.change(screen.getByLabelText(/^Address/), { target: { value: own } });
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  expect(screen.getByRole("form", { name: "Notification settings" })).toBeTruthy();
  expect(onSave).not.toHaveBeenCalled();
});

test("an address the profile already holds is refused at the address step", () => {
  const [address] = recordedAddresses();
  const { onSave } = flow([{ id: "w1", name: "Main", kind: "watch", address, createdAt: "2026-01-01" }]);
  toAddress("Savings", ` ${address} `);
  expect(screen.getByRole("alert").textContent).toBe("This address is already a wallet of this profile.");
  expect(onSave).not.toHaveBeenCalled();
});

test("the settings step shows its heading once, and the settings are named by it", () => {
  const [, address] = recordedAddresses();
  flow();
  toAddress("Savings", address);
  const headings = screen.getAllByRole("heading", { name: "Notification settings" });
  expect(headings.map(heading => heading.tagName)).toEqual(["H2"]);
  expect(screen.getByRole("form", { name: "Notification settings" }).getAttribute("aria-labelledby")).toBe(headings[0].id);
});

test("the settings step says to connect first while the connection is down, and shows the settings once it is back", () => {
  const [, address] = recordedAddresses();
  const { onSave, connect } = flow();
  toAddress("Savings", address);
  expect(screen.getByRole("form", { name: "Notification settings" })).toBeTruthy();
  expect(screen.queryByText("Connect to the network first.")).toBeNull();
  connect(null);
  expect(screen.queryByRole("form", { name: "Notification settings" })).toBeNull();
  const step = screen.getByRole("heading", { name: "Notification settings", level: 2 }).closest("section")!;
  expect(within(step).getByText("Connect to the network first.")).toBeTruthy();
  connect(net);
  expect(screen.getByRole("form", { name: "Notification settings" })).toBeTruthy();
  expect(screen.queryByText("Connect to the network first.")).toBeNull();
  expect(onSave).not.toHaveBeenCalled();
});

test("leaving at any step saves nothing, through the flow's Cancel or the settings' own", () => {
  const [, address] = recordedAddresses();
  for (const [step, through] of [[0, "flow"], [1, "flow"], [2, "flow"], [2, "settings"]] as const) {
    const { onSave, onExit } = flow();
    if (step >= 1) fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    if (step === 2) {
      fireEvent.change(screen.getByLabelText("Wallet name"), { target: { value: "Savings" } });
      fireEvent.change(screen.getByLabelText(/^Address/), { target: { value: address } });
      fireEvent.click(screen.getByRole("button", { name: "Continue" }));
      fireEvent.change(screen.getByLabelText("Minimum"), { target: { value: "1" } });
    }
    const where = through === "flow" ? within(document.querySelector<HTMLElement>(".flow-topline")!) : within(screen.getByRole("form", { name: "Notification settings" }));
    fireEvent.click(where.getByRole("button", { name: "Cancel" }));
    expect(onExit).toHaveBeenCalledTimes(1);
    expect(onSave).not.toHaveBeenCalled();
    cleanup();
  }
});

test("a valid run saves the tracked wallet and its rule together, once", async () => {
  const [, address] = recordedAddresses();
  const { onSave } = flow();
  toAddress(" Savings ", ` ${address} `);
  fireEvent.change(screen.getByLabelText("Minimum"), { target: { value: "1" } });
  fireEvent.click(screen.getByRole("button", { name: "Incoming" }));
  fireEvent.click(screen.getByRole("button", { name: "Save settings" }));
  await vi.waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
  expect(onSave.mock.calls[0][0]).toEqual({ id: expect.any(String), name: "Savings", kind: "watch", address, createdAt: expect.any(String), alerts: { direction: "incoming", minUnits: "100000000" } });
});

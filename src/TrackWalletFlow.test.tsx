// @vitest-environment jsdom
import { afterEach, beforeAll, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { Network } from "./chainTypes";
import { TrackWalletFlow } from "./TrackWalletFlow";
import type { WalletReference } from "./storage";
import { recordedAddresses, recordedHistories, recordedNetwork } from "./test/replay";

let net: Network;
beforeAll(async () => { ({ net } = await recordedNetwork()); });
afterEach(() => { cleanup(); });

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

test("local names are cleaned before a tracked wallet reaches the next step", () => {
  const [, address] = recordedAddresses();
  flow();
  toAddress("New\twallet", address);
  const progress = within(screen.getByRole("navigation", { name: "Track another wallet steps" }));
  fireEvent.click(progress.getByRole("button", { name: "Return to step 2: Name and address" }));
  expect(screen.getByLabelText<HTMLInputElement>("Wallet name").value).toBe("New wallet");
  expect(screen.getByLabelText<HTMLInputElement>(/^Address/).value).toBe(address);
});

test("the first step explains address tracking, transfer filters, alert availability and read-only access", () => {
  flow();
  expect(screen.getByRole("heading", { name: "Track another wallet", level: 1 })).toBeTruthy();
  expect(screen.getByRole("heading", { name: "Before you track", level: 2 })).toBeTruthy();
  expect(screen.getAllByText("Name and address").length).toBeGreaterThan(0);
  expect(screen.getAllByText("Notification settings").length).toBeGreaterThan(0);
  const tips = within(screen.getByRole("list", { name: "How tracking works" })).getAllByRole("listitem");
  expect(tips).toHaveLength(3);
  expect(tips[0].textContent).toMatch(/public IceRoot address.*No recovery phrase needed/);
  expect(tips[1].textContent).toMatch(/incoming.*outgoing.*minimum or maximum/);
  expect(tips[2].textContent).toMatch(/each new block.*open.*connected/);
  expect(screen.getByRole("note").textContent).toMatch(/read-only.*can’t send, sign or vote/);
  expect(screen.getByRole("button", { name: "Continue" })).toBeTruthy();
});

test("returning to earlier steps preserves the wallet details without saving them", () => {
  const [, address] = recordedAddresses();
  const { onSave } = flow();
  toAddress("Savings", address);
  const progress = within(screen.getByRole("navigation", { name: "Track another wallet steps" }));
  fireEvent.click(progress.getByRole("button", { name: "Return to step 2: Name and address" }));
  fireEvent.click(screen.getByRole("button", { name: "Back" }));
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  expect(screen.getByLabelText<HTMLInputElement>("Wallet name").value).toBe("Savings");
  expect(screen.getByLabelText<HTMLInputElement>(/^Address/).value).toBe(address);
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  expect(screen.getByRole("form", { name: "Notification settings" })).toBeTruthy();
  expect(onSave).not.toHaveBeenCalled();
});

test("an address of another network is refused at the address step, as is text that is no address", async () => {
  // The recorded wallet's address, and the same address written for another network prefix: well formed and
  // checksummed (recorded once, computed from the address's own data), so only the network refuses it.
  const [own] = recordedHistories();
  const elsewhere = "tbrt1a6tx5cs3yja4fnf2tya27kkkrn65f0yy6a3gjq9rxve2y2uvyzzsv7d47k";
  expect(own.slice("tice".length)).toBe(elsewhere.slice("tbrt".length, -6) + own.slice(-6));

  const { onSave } = flow();
  toAddress("Savings", "not an address");
  expect(screen.getByRole("alert").textContent).toMatch(/^This is not an address of the connected network \(.+\)\.$/);
  fireEvent.change(screen.getByLabelText(/^Address/), { target: { value: elsewhere } });
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  expect(screen.getByRole("alert").textContent).toBe("This is not an address of the connected network (wrong prefix, expected tice).");
  expect(screen.queryByRole("form", { name: "Notification settings" })).toBeNull();
  // The recorded address on the connected network goes on to the settings.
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

test("notification settings keep the address checked at Continue without looking up the name again", async () => {
  const [, holder] = recordedAddresses();
  const { net, requests } = await recordedNetwork({ overrides: { "/name": { name: { name: "orchard", holder } } } });
  const onSave = vi.fn(async (_wallet: WalletReference) => {});
  render(<TrackWalletFlow net={net} wallets={[]} onSave={onSave} onExit={vi.fn()} />);
  toAddress("Savings", "ORCHARD");
  expect(screen.queryByRole("form", { name: "Notification settings" })).toBeNull();
  expect(await screen.findByText(holder)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  fireEvent.change(screen.getByLabelText("Minimum"), { target: { value: "1" } });
  fireEvent.click(screen.getByRole("button", { name: "Save settings" }));
  await vi.waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
  expect(onSave.mock.calls[0][0]).toMatchObject({ name: "Savings", address: holder, kind: "watch" });
  expect(JSON.stringify(onSave.mock.calls)).not.toMatch(/orchard/i);
  expect(requests.filter(route => route === "POST /name")).toHaveLength(1);
});

test("a valid run saves the tracked wallet and its rule together, once", async () => {
  const [, address] = recordedAddresses();
  const { onSave } = flow();
  toAddress(" Savings ", ` ${address} `);
  fireEvent.change(screen.getByLabelText("Minimum"), { target: { value: "1" } });
  fireEvent.click(screen.getByRole("button", { name: "Incoming" }));
  fireEvent.click(screen.getByRole("button", { name: "Save settings" }));
  await vi.waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
  expect(onSave.mock.calls[0][0]).toEqual({ id: expect.any(String), name: "Savings", kind: "watch", address, createdAt: expect.any(String), alerts: { direction: "incoming", minUnits: "1000000000000000000" } });
});

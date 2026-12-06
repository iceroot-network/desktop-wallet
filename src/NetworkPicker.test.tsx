// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { NetworkPicker } from "./NetworkPicker";
import { ChainError } from "./heartwood";
import { RECORDED, replay } from "./test/heartwoodReplay";

afterEach(() => { cleanup(); vi.unstubAllEnvs(); });

const field = (name: RegExp) => screen.getByLabelText<HTMLInputElement>(name);

test("offers disabled Mainnet and Testnet, selectable Devnet and selected Custom", () => {
  render(<NetworkPicker confirmLabel="Use" onConfirm={vi.fn()} post={replay().post} />);
  const choices = within(screen.getByRole("radiogroup", { name: "Select network" }));
  expect(choices.getByRole<HTMLButtonElement>("radio", { name: /Mainnet\s*Not live yet/ }).disabled).toBe(true);
  expect(choices.getByRole<HTMLButtonElement>("radio", { name: /Testnet\s*Not available yet/ }).disabled).toBe(true);
  expect(choices.getByRole<HTMLButtonElement>("radio", { name: /^Devnet/ }).disabled).toBe(false);
  expect(choices.getByRole("radio", { name: /Custom/ }).getAttribute("aria-checked")).toBe("true");
  expect(choices.queryByRole("radio", { name: /Legacy devnet/ })).toBeNull();
  expect(field(/^Node address/).value).toBe("127.0.0.1:27669");
});

test("a custom node is read before it is confirmed: name, chain id, height, finality and the indexer", async () => {
  const onConfirm = vi.fn();
  const { post, calls } = replay();
  render(<NetworkPicker confirmLabel="Use this network" onConfirm={onConfirm} post={post} />);
  fireEvent.change(field(/^Node address/), { target: { value: "127.0.0.1:27669" } });
  fireEvent.change(field(/^Indexer address/), { target: { value: "127.0.0.1:28670" } });
  fireEvent.click(screen.getByRole("button", { name: "Check connection" }));
  const summary = await screen.findByRole("status", { name: "The node" });
  expect(summary.textContent).toContain("devnet");
  expect(summary.textContent).toContain("27668");
  expect(summary.textContent).toContain(String(RECORDED.status.current_block_identifier.index));
  expect(summary.textContent).toContain("Not enforced on this network");
  expect(summary.textContent).toContain("following");
  expect(screen.getByText("Development network. Its tokens have no value.")).toBeTruthy();
  expect(screen.queryByText("This connection is not encrypted.")).toBeNull();
  expect(calls.map(call => call.base)).toContain("http://127.0.0.1:27669/api");
  expect(calls.map(call => call.base)).toContain("http://127.0.0.1:28670/api");
  expect(onConfirm).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: /Use this network/ }));
  await vi.waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(1));
  expect(onConfirm.mock.calls[0]?.[0]).toEqual({ kind: "custom", relay: "http://127.0.0.1:27669/api", indexer: "http://127.0.0.1:28670/api" });
  expect(onConfirm.mock.calls[0]?.[1]).toMatchObject({ config: { chainId: 27668 } });
});

test("the indexer defaults to the node's next port", async () => {
  const { post, calls } = replay();
  render(<NetworkPicker confirmLabel="Use" onConfirm={vi.fn()} post={post} />);
  fireEvent.click(screen.getByRole("button", { name: "Check connection" }));
  await screen.findByRole("status", { name: "The node" });
  expect(calls.find(call => call.route === "/indexer/status")?.base).toBe("http://127.0.0.1:27670/api");
});

test("a plain-http node that is not on this machine is flagged as not encrypted", async () => {
  render(<NetworkPicker confirmLabel="Use" onConfirm={vi.fn()} post={replay().post} />);
  fireEvent.change(field(/^Node address/), { target: { value: "nas.example.org:27669" } });
  fireEvent.click(screen.getByRole("button", { name: "Check connection" }));
  expect((await screen.findByText("This connection is not encrypted.")).closest("[role=alert]")).not.toBeNull();
});

test("an address that is not host:port is refused with a sentence before anything is sent", () => {
  const { post, calls } = replay();
  render(<NetworkPicker confirmLabel="Use" onConfirm={vi.fn()} post={post} />);
  fireEvent.change(field(/^Node address/), { target: { value: "not an address" } });
  fireEvent.click(screen.getByRole("button", { name: "Check connection" }));
  return screen.findByRole("alert").then(alert => {
    expect(alert.textContent).toMatch(/host:port/);
    expect(calls).toEqual([]);
  });
});

test("a node that does not answer is an error, and cannot be confirmed", async () => {
  render(<NetworkPicker confirmLabel="Use" onConfirm={vi.fn()} post={replay({ "/network/list": new ChainError("unavailable", "The network is unavailable. Try again in a moment.") }).post} />);
  fireEvent.click(screen.getByRole("button", { name: "Check connection" }));
  expect((await screen.findByRole("alert")).textContent).toBe("The network is unavailable. Try again in a moment.");
  expect(screen.queryByRole("button", { name: /Use/ })).toBeNull();
});

test("an indexer that cannot be read blocks the confirmation, and editing an address clears what was read", async () => {
  render(<NetworkPicker confirmLabel="Use" onConfirm={vi.fn()} post={replay({ "/indexer/status": new ChainError("unavailable", "down") }).post} />);
  fireEvent.click(screen.getByRole("button", { name: "Check connection" }));
  await screen.findByText(/The indexer did not answer. History and blocks need it./);
  expect(screen.getByRole<HTMLButtonElement>("button", { name: /Use/ }).disabled).toBe(true);
  fireEvent.change(field(/^Node address/), { target: { value: "127.0.0.1:27700" } });
  expect(screen.queryByRole("status", { name: "The node" })).toBeNull();
  expect(screen.getByRole("button", { name: "Check connection" })).toBeTruthy();
});

test("the picker lists exactly Mainnet, Testnet, Devnet and Custom", () => {
  render(<NetworkPicker confirmLabel="Review" onConfirm={vi.fn()} post={replay().post} />);
  const choices = within(screen.getByRole("radiogroup", { name: "Select network" }));
  expect(choices.getAllByRole("radio").map(choice => choice.querySelector("strong")?.textContent)).toEqual(["Mainnet", "Testnet", "Devnet", "Custom"]);
  expect(choices.queryByRole("radio", { name: /Legacy devnet/ })).toBeNull();
});

test("Devnet checks the preset DNS endpoints and reopens on the saved preset", async () => {
  const { post, calls } = replay();
  const onConfirm = vi.fn();
  const view = render(<NetworkPicker confirmLabel="Use" onConfirm={onConfirm} post={post} />);
  fireEvent.click(screen.getByRole("radio", { name: /^Devnet/ }));
  expect(screen.queryByLabelText(/^Node address/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Check connection" }));
  await screen.findByRole("status", { name: "The node" });
  expect(screen.queryByText("This connection is not encrypted.")).toBeNull();
  const preset = { kind: "custom", relay: "https://api-devnet.iceroot.com/api", indexer: "https://api-devnet.iceroot.com/indexer/api" };
  expect(calls.find(call => call.route === "/network/configuration")?.base).toBe(preset.relay);
  expect(calls.find(call => call.route === "/indexer/status")?.base).toBe(preset.indexer);
  fireEvent.click(screen.getByRole("button", { name: "Use" }));
  expect(onConfirm).toHaveBeenCalledWith(preset, expect.objectContaining({ config: expect.objectContaining({ chainId: 27668, hrp: "tice" }) }));
  view.unmount();
  render(<NetworkPicker initial={preset} confirmLabel="Use" onConfirm={onConfirm} post={post} />);
  expect(screen.getByRole("radio", { name: /^Devnet/ }).getAttribute("aria-checked")).toBe("true");
});

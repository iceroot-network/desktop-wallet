// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { devnetNetwork, testnetNetwork } from "./networks";
import { NetworkFlow } from "./NetworkFlow";
import { defaultNetwork } from "./network";
import { NetworkPicker } from "./NetworkPicker";
import { ChainError } from "./heartwood";
import { RECORDED, replay } from "./test/heartwoodReplay";

afterEach(() => { cleanup(); vi.unstubAllEnvs(); });

const field = (name: RegExp) => screen.getByLabelText<HTMLInputElement>(name);

test.each([false, true])("Testnet is the default with Dev mode set to %s", devMode => {
  const { post, calls } = replay();
  render(<NetworkPicker devMode={devMode} confirmLabel="Use" onConfirm={vi.fn()} post={post} />);
  const choices = within(screen.getByRole("radiogroup", { name: "Select network" }));
  expect(choices.getByRole<HTMLButtonElement>("radio", { name: /^Mainnet/ }).disabled).toBe(true);
  expect(choices.getByRole("radio", { name: /^Testnet/ }).getAttribute("aria-checked")).toBe("true");
  expect(choices.getByRole<HTMLButtonElement>("radio", { name: /^Devnet/ }).disabled).toBe(false);
  expect(Boolean(choices.queryByRole("radio", { name: /^Custom/ }))).toBe(devMode);
  expect(screen.queryByLabelText(/^Node address/)).toBeNull();
  expect(defaultNetwork).toEqual(testnetNetwork());
  expect(defaultNetwork.kind).toBe("testnet");
  expect(calls).toEqual([]);
});

test.each(["custom", "default", "devnet", "editing"] as const)(
  "a saved custom connection explains the Dev mode requirement only when needed (%s)", variant => {
    const current = variant === "default" ? defaultNetwork : variant === "devnet" ? devnetNetwork()!
      : { kind: "custom" as const, relay: "https://other.invalid:9443/api" };
    const onSwitch = vi.fn();
    render(<NetworkFlow current={current} pinned devMode={variant === "editing"} onExit={vi.fn()} onSwitch={onSwitch} />);
    const guidance = screen.queryByText("Turn on Dev mode in Settings to edit your custom network.");
    expect(!!guidance).toBe(variant === "custom");
    expect(!!screen.queryByRole("radio", { name: /^Custom/ })).toBe(variant === "editing");
    expect(document.body.textContent).not.toContain("other.invalid");
    expect(screen.queryByLabelText(/^Node address/)).toBeNull();
    expect(onSwitch).not.toHaveBeenCalled();
  },
);

test("a saved custom node or stale menu choice cannot open address entry without Dev mode", () => {
  const initial = { kind: "custom", relay: "https://example.org/api" };
  render(<NetworkPicker initial={initial} initialChoice="custom" confirmLabel="Use" onConfirm={vi.fn()} post={replay().post} />);
  expect(screen.getByRole("radio", { name: /^Testnet/ }).getAttribute("aria-checked")).toBe("true");
  expect(screen.queryByRole("radio", { name: /^Custom/ })).toBeNull();
  expect(screen.queryByLabelText(/^Node address/)).toBeNull();
  expect(screen.queryByLabelText(/^Indexer address/)).toBeNull();
});

test("a custom node is read before it is confirmed: name, chain id, height, finality and the indexer", async () => {
  const onConfirm = vi.fn();
  const { post, calls } = replay();
  render(<NetworkPicker devMode initialChoice="custom" confirmLabel="Use this network" onConfirm={onConfirm} post={post} />);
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

test.each(["menu", "settings", "different node", "clear", "edit"] as const)(
  "a saved indexer stays with its custom node when using %s", async action => {
    const { post, calls } = replay();
    const initial = { kind: "custom", relay: "https://one.invalid:9443/api", indexer: "https://history.invalid:9445/api" };
    const onConfirm = vi.fn();
    render(<NetworkPicker devMode initial={initial} initialChoice={action === "menu" ? "custom" : "testnet"}
      confirmLabel="Use" onConfirm={onConfirm} post={post} />);
    const select = (name: RegExp) => fireEvent.click(screen.getByRole("radio", { name }));
    if (action !== "menu") select(/^Custom/);
    const node = () => field(/^Node address/);
    const history = () => field(/^Indexer address/);
    const change = (input: HTMLInputElement, value: string) => fireEvent.change(input, { target: { value } });
    expect(history().value).toBe("https://history.invalid:9445");

    if (action === "different node") {
      change(node(), "https://two.invalid:9443");
      expect(history().value).toBe("");
    }
    if (action === "edit" || action === "clear") {
      const value = action === "edit" ? "https://edited.invalid:9555" : "";
      change(history(), value);
      select(/^Testnet/);
      select(/^Custom/);
      expect(history().value).toBe(value);
      change(node(), "https://two.invalid:9443");
      expect(history().value).toBe("");
      change(node(), "https://one.invalid:9443");
      expect(history().value).toBe(value);
    }
    expect(calls).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Check connection" }));
    await screen.findByRole("status", { name: "The node" });
    const expected = action === "different node" ? "https://two.invalid:9444/api"
      : action === "clear" ? "https://one.invalid:9444/api"
      : action === "edit" ? "https://edited.invalid:9555/api" : initial.indexer;
    expect(calls.find(call => call.route === "/indexer/status")?.base).toBe(expected);
    fireEvent.click(screen.getByRole("button", { name: /Use/ }));
    await vi.waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(1));
    const explicit = action !== "different node" && action !== "clear";
    expect(onConfirm.mock.calls[0][0].indexer).toBe(explicit ? expected : undefined);
  },
);

test("the indexer defaults to the node's next port", async () => {
  const { post, calls } = replay();
  render(<NetworkPicker devMode initialChoice="custom" confirmLabel="Use" onConfirm={vi.fn()} post={post} />);
  fireEvent.click(screen.getByRole("button", { name: "Check connection" }));
  await screen.findByRole("status", { name: "The node" });
  expect(calls.find(call => call.route === "/indexer/status")?.base).toBe("http://127.0.0.1:27670/api");
});

test("a plain-http node that is not on this machine is flagged as not encrypted", async () => {
  render(<NetworkPicker devMode initialChoice="custom" confirmLabel="Use" onConfirm={vi.fn()} post={replay().post} />);
  fireEvent.change(field(/^Node address/), { target: { value: "nas.example.org:27669" } });
  fireEvent.click(screen.getByRole("button", { name: "Check connection" }));
  expect((await screen.findByText("This connection is not encrypted.")).closest("[role=alert]")).not.toBeNull();
});

test("an address that is not host:port is refused with a sentence before anything is sent", () => {
  const { post, calls } = replay();
  render(<NetworkPicker devMode initialChoice="custom" confirmLabel="Use" onConfirm={vi.fn()} post={post} />);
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
  render(<NetworkPicker devMode initialChoice="custom" confirmLabel="Use" onConfirm={vi.fn()} post={replay({ "/indexer/status": new ChainError("unavailable", "down") }).post} />);
  fireEvent.click(screen.getByRole("button", { name: "Check connection" }));
  await screen.findByText(/The indexer did not answer. History and blocks need it./);
  expect(screen.getByRole<HTMLButtonElement>("button", { name: /Use/ }).disabled).toBe(true);
  fireEvent.change(field(/^Node address/), { target: { value: "127.0.0.1:27700" } });
  expect(screen.queryByRole("status", { name: "The node" })).toBeNull();
  expect(screen.getByRole("button", { name: "Check connection" })).toBeTruthy();
});

test("with Dev mode the picker lists exactly Mainnet, Testnet, Devnet and Custom", () => {
  render(<NetworkPicker devMode confirmLabel="Review" onConfirm={vi.fn()} post={replay().post} />);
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

test("checking the default accepts the matching Testnet only after confirmation", async () => {
  const { post, calls } = replay({
    "/network/configuration": { ...RECORDED.configuration, chain_id: 17668, hrp: "tice" },
    "/network/status": { ...RECORDED.status, metadata: { ...RECORDED.status.metadata, chain_id: 17668 } },
    "/indexer/status": { ...RECORDED.indexerStatus, chain_id: 17668 },
  });
  const onConfirm = vi.fn();
  render(<NetworkPicker confirmLabel="Use" onConfirm={onConfirm} post={post} />);
  fireEvent.click(screen.getByRole("button", { name: "Check connection" }));
  await screen.findByRole("status", { name: "The node" });
  expect(calls.find(call => call.route === "/network/configuration")?.base).toBe(defaultNetwork.relay);
  expect(calls.find(call => call.route === "/indexer/status")?.base).toBe(defaultNetwork.indexer);
  expect(onConfirm).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Use" }));
  expect(onConfirm).toHaveBeenCalledWith(defaultNetwork, expect.objectContaining({ config: expect.objectContaining({ chainId: 17668 }) }));
});

test("Testnet is selectable and checks the preset DNS endpoints, which answer for chain 17668 only", async () => {
  const wrong = replay();
  const view = render(<NetworkPicker confirmLabel="Use" onConfirm={vi.fn()} post={wrong.post} />);
  fireEvent.click(screen.getByRole("radio", { name: /^Testnet/ }));
  expect(screen.getByRole("radio", { name: /^Testnet/ }).getAttribute("aria-checked")).toBe("true");
  expect(screen.queryByLabelText(/^Node address/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Check connection" }));
  // The recorded node is the devnet (chain 27668): the pinned testnet preset refuses it.
  expect((await screen.findByRole("alert")).textContent).toMatch(/chain 27668, not the pinned chain 17668|27668/);
  expect(wrong.calls.find(call => call.route === "/network/configuration")?.base).toBe("https://api-testnet.iceroot.com/api");
  view.unmount();
  const preset = { kind: "testnet", relay: "https://api-testnet.iceroot.com/api", indexer: "https://api-testnet.iceroot.com/indexer/api" };
  render(<NetworkPicker initial={preset} confirmLabel="Use" onConfirm={vi.fn()} post={wrong.post} />);
  expect(screen.getByRole("radio", { name: /^Testnet/ }).getAttribute("aria-checked")).toBe("true");
});

test("a node that could not be read keeps the choice: Try again checks it again, and the two failures read differently", async () => {
  const down = new ChainError("unavailable", "The wallet could not reach the node. Try again in a moment.", { reason: "unreachable" });
  const slow = new ChainError("unavailable", "The node did not answer in time. Try again in a moment.", { reason: "timeout" });
  let failure: ChainError | null = down;
  const answers = replay();
  const post = vi.fn(async (base: string, route: string, body: unknown) => { if (failure) throw failure; return answers.post(base, route, body); });
  render(<NetworkPicker devMode initialChoice="custom" confirmLabel="Use" onConfirm={vi.fn()} post={post} />);
  fireEvent.change(field(/^Node address/), { target: { value: "127.0.0.1:27680" } });
  fireEvent.click(screen.getByRole("button", { name: "Check connection" }));
  expect((await screen.findByRole("alert")).textContent).toBe("The wallet could not reach the node. Try again in a moment.");
  // The choice and the typed address stay, and the button says Try again.
  expect(field(/^Node address/).value).toBe("127.0.0.1:27680");
  failure = slow;
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await vi.waitFor(() => expect(screen.getByRole("alert").textContent).toBe("The node did not answer in time. Try again in a moment."));
  failure = null;
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await screen.findByRole("status", { name: "The node" });
  expect(screen.queryByRole("alert")).toBeNull();
});

test("Continue without a connection hands the unread choice on, only when the caller offers it and only after the node could not be read", async () => {
  const down = new ChainError("unavailable", "The wallet could not reach the node. Try again in a moment.", { reason: "unreachable" });
  const onOffline = vi.fn();
  const { rerender } = render(<NetworkPicker devMode initialChoice="custom" confirmLabel="Use" onConfirm={vi.fn()} onOffline={onOffline} post={replay({ "/network/list": down }).post} />);
  expect(screen.queryByRole("button", { name: "Continue without a connection" })).toBeNull();
  fireEvent.change(field(/^Node address/), { target: { value: "127.0.0.1:27680" } });
  fireEvent.click(screen.getByRole("button", { name: "Check connection" }));
  await screen.findByRole("alert");
  fireEvent.click(screen.getByRole("button", { name: "Continue without a connection" }));
  expect(onOffline).toHaveBeenCalledWith({ kind: "custom", relay: "http://127.0.0.1:27680/api" });
  // Editing the address drops the offer: the new one was not tried.
  fireEvent.change(field(/^Node address/), { target: { value: "127.0.0.1:27681" } });
  expect(screen.queryByRole("button", { name: "Continue without a connection" })).toBeNull();
  // A node that refused, or an address that is no address, is not "offline".
  fireEvent.click(screen.getByRole("button", { name: "Check connection" }));
  await screen.findByRole("alert");
  fireEvent.change(field(/^Node address/), { target: { value: "not an address" } });
  fireEvent.click(screen.getByRole("button", { name: "Check connection" }));
  expect(screen.queryByRole("button", { name: "Continue without a connection" })).toBeNull();
  // Without the callback the picker has no such button at all.
  rerender(<NetworkPicker devMode initialChoice="custom" confirmLabel="Use" onConfirm={vi.fn()} post={replay({ "/network/list": down }).post} />);
  fireEvent.change(field(/^Node address/), { target: { value: "127.0.0.1:27682" } });
  fireEvent.click(screen.getByRole("button", { name: "Check connection" }));
  await screen.findByRole("alert");
  expect(screen.queryByRole("button", { name: "Continue without a connection" })).toBeNull();
});

test.each([false, true])("arrow keys skip unavailable and hidden choices with Dev mode set to %s", devMode => {
  render(<NetworkPicker devMode={devMode} confirmLabel="Use" onConfirm={vi.fn()} post={replay().post} />);
  const radios = () => within(screen.getByRole("radiogroup", { name: "Select network" })).getAllByRole("radio");
  const checked = () => radios().find(radio => radio.getAttribute("aria-checked") === "true")!;
  const names = () => radios().map(radio => radio.querySelector("strong")!.textContent);
  expect(names()).toContain("Mainnet");
  expect(checked().querySelector("strong")!.textContent).toBe("Testnet");
  expect(radios().filter(radio => radio.tabIndex === 0)).toEqual([checked()]);
  checked().focus();
  const visit: string[] = [];
  for (let step = 0; step < 4; step += 1) {
    fireEvent.keyDown(document.activeElement!, { key: "ArrowRight" });
    visit.push(checked().querySelector("strong")!.textContent!);
    expect(document.activeElement).toBe(checked());
    expect(radios().filter(radio => radio.tabIndex === 0)).toEqual([checked()]);
  }
  // It wraps around and never lands on the unavailable Mainnet.
  expect(visit).not.toContain("Mainnet");
  expect(visit).toEqual(devMode ? ["Devnet", "Custom", "Testnet", "Devnet"] : ["Devnet", "Testnet", "Devnet", "Testnet"]);
  fireEvent.keyDown(document.activeElement!, { key: "ArrowLeft" });
  const back = checked().querySelector("strong")!.textContent;
  expect(back).not.toBe("Mainnet");
  expect(document.activeElement).toBe(checked());
});

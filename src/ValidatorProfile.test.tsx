// @vitest-environment jsdom
import { createElement } from "react";
import { afterEach, beforeAll, expect, test } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { PUBLIC_PAGES } from "./publicPages";
import { openHeartwood } from "./heartwoodNetwork";
import { INDEXER_BASE, RECORDED, RELAY_BASE, replay } from "./test/heartwoodReplay";
import type { Network, ValidatorInfo, ValidatorStatus } from "./chainTypes";
import { ValidatorProfile } from "./ValidatorProfile";
import { formatAmount, loadWalletData, type WalletData, type WalletView } from "./walletData";
import type { WalletReference } from "./storage";
import { recordedAddresses, recordedNetwork } from "./test/replay";
import { loadSheet, reachable } from "./test/stylesheets";

/** The part of Node's `fs` module used here (the project has no Node types). */
interface NodeFs {
  readdirSync(path: URL, options: { recursive: true }): string[];
}
// Imported by a name held in a variable, which the type checker accepts without type declarations.
const fsModule: string = "node:fs";
const fs: NodeFs = await import(/* @vite-ignore */ fsModule);
/** The src directory, which holds this file. Built from a variable: Vite rewrites a literal one. */
const here: string = "./";
const src = new URL(here, import.meta.url);
/** Every stylesheet under src/, since the build puts them all into the one sheet every page loads. */
const sheets = fs.readdirSync(src, { recursive: true }).map(path => path.split("\\").join("/")).filter(path => path.endsWith(".css")).sort().map(file => loadSheet(file));

let net: Network;
// A wallet from a recovery phrase on a recorded account that is no validator, its read data, and
// the first validator of the recorded list and the address of another one.
let ref: WalletReference;
let data: WalletData;
let recorded: ValidatorInfo;
let otherAddress: string;
beforeAll(async () => {
  ({ net } = await recordedNetwork());
  const [, address] = recordedAddresses();
  ref = { id: "wallet", name: "Main", kind: "phrase", address, index: 0, createdAt: "2026-01-01" };
  data = await loadWalletData(net, [ref]);
  [recorded] = data.validators;
  otherAddress = data.validators[1].address;
});
afterEach(cleanup);

/** `data` with its wallet's account read with `info` spread in. */
const withInfo = (info: Partial<WalletView["info"]>): WalletData =>
  ({ ...data, wallets: data.wallets.map(view => ({ ...view, info: { ...view.info, ...info } })) });
/** The account as the recorded validator, its list entry under `address` (the account's own unless given), changed by `entry`. */
function asValidator(entry: Partial<ValidatorInfo> = {}, address = data.wallets[0].info.address): WalletData {
  const named = withInfo({ validatorName: recorded.name });
  return { ...named, validators: data.validators.map(each => each.name === recorded.name ? { ...each, address, ...entry } : each) };
}
function show(given: WalletData, selected: WalletReference | null = ref, hideBalances = false) {
  return render(createElement(ValidatorProfile, { net, data: given, selectedWalletId: selected?.id ?? "", onSelectWallet: () => {}, hideBalances, selected }));
}
/** The facts shown, as [label, value] pairs in order. */
const facts = () => [...document.querySelectorAll("dl.flow-facts > div")].map(row => [row.querySelector("dt")?.textContent, row.querySelector("dd")?.textContent]);

test.each([true, false])("a missing directory does not infer registration from the account name (%s)", named => {
  show({ ...(named ? asValidator({}) : withInfo({ validatorName: undefined })), validators: [], directoryUnavailable: true });
  expect(screen.getByRole("alert").textContent).toContain("Could not load all validators.");
  expect(screen.queryByText("Not registered")).toBeNull();
  expect(screen.queryByText(/does not show it under/)).toBeNull();
});

test("the account's own validator, as the network lists it under the account's address", () => {
  const address = data.wallets[0].info.address;
  const status: ValidatorStatus = "active";
  show(asValidator({ status }));
  expect(screen.getByRole("heading", { name: "This wallet's validator", level: 2 })).toBeTruthy();
  expect(facts()).toEqual([
    ["Name", recorded.name],
    ["Address", address],
    ["Status", "registered"],
    ["Rank", recorded.rank === undefined ? "No rank" : String(recorded.rank)],
    ["Vote weight", formatAmount(net, recorded.voteWeight)],
  ]);
  // The whole address, in a code element.
  expect(document.querySelector("dl.flow-facts code")?.textContent).toBe(address);
});

test.each(["automatic", "missing height", "other reason", "absent", "permanent", "future"] as const)(
  "the profile explains only verified network inactivity (%s)", async mode => {
    const setting = { kind: "custom" as const, relay: RELAY_BASE, indexer: INDEXER_BASE,
      chainId: String(RECORDED.configuration.chain_id), nethash: RECORDED.configuration.genesis_hash };
    const entry = { ...RECORDED.validators.validators[0]!, registration_height: 20,
      status: mode === "permanent" ? "resigned_permanent" : "resigned_temporary", ranking: null,
      resignation: mode === "absent" ? undefined : {
        reason: mode === "other reason" ? "unknown" : "inactivity", height: mode === "future" ? 1201 : 1100,
        last_inactive_round: 110, earliest_revoke_height: mode === "missing height" ? null : 1299,
      },
    };
    const page = { ...RECORDED.validators, block_identifier: { index: 1200, hash: "b".repeat(64) },
      validators: [entry], total_count: 1, next_offset: null };
    const { net: local } = await openHeartwood(setting, replay({ "/validator/list": page }).post);
    const listing = (await loadWalletData(local, [])).validators;
    expect(listing).toHaveLength(1);
    const own = listing[0]!;
    show(asValidator({ ...own, name: recorded.name, address: data.wallets[0]!.info.address }));
    const explained = mode === "automatic" || mode === "missing height";
    expect(!!screen.queryByText("The network temporarily resigned this validator for inactivity.")).toBe(explained);
    expect(!!screen.queryByText("Revocation still depends on the network’s other checks.")).toBe(explained);
    expect(facts().find(([key]) => key === "Last inactive round")?.[1]).toBe(explained ? "110" : undefined);
    expect(facts().find(([key]) => key === "Earliest block to revoke")?.[1]).toBe(mode === "automatic" ? "1299" : undefined);
  },
);

test("each status in words and the rank or its absence", () => {
  const words: [ValidatorStatus, string][] = [["active", "registered"], ["standby", "on standby"], ["resigned-temporary", "resigned for now"], ["resigned-permanent", "resigned for good"]];
  for (const [status, word] of words) {
    show(asValidator({ status }));
    expect([status, facts()[2]]).toEqual([status, ["Status", word]]);
    cleanup();
  }
  show(asValidator({ rank: 7 }));
  expect(facts()[3]).toEqual(["Rank", "7"]);
  cleanup();
  show(asValidator({ rank: undefined }));
  expect(facts()[3]).toEqual(["Rank", "No rank"]);
  cleanup();
});

test("the page shows no production figure of its own: the profile has no lifetime counters, the Validator page has the real ones", () => {
  show(asValidator({ production: { ...recorded.production, produced: 0n, missed: 0n } }));
  expect(document.body.textContent).not.toContain("Lifetime block production");
  expect(document.body.textContent).not.toContain("No slots yet");
  expect(document.body.textContent).not.toContain("0 blocks");
  expect(screen.queryByRole("button", { name: "Open the Validator page" })).toBeNull();
  cleanup();
  let opened = 0;
  render(createElement(ValidatorProfile, { net, data: asValidator(), selectedWalletId: ref.id, onSelectWallet: () => {}, hideBalances: false, selected: ref, onOpenDashboard: () => { opened += 1; } }));
  screen.getByRole("button", { name: "Open the Validator page" }).click();
  expect(opened).toBe(1);
});

test("privacy mode hides the address and the vote weight", () => {
  show(asValidator(), ref, true);
  expect(facts()[1]).toEqual(["Address", "••••••••••••"]);
  expect(facts()[4]).toEqual(["Vote weight", "••••"]);
  expect(facts()[0]).toEqual(["Name", recorded.name]);
  expect(screen.queryByText(data.wallets[0].info.address)).toBeNull();
});

test("a tracked wallet shows its validator too", () => {
  show(asValidator(), { ...ref, kind: "watch" });
  expect(facts()[0]).toEqual(["Name", recorded.name]);
});

test("the setup guide explains the work before registration and the forger and seat afterwards", async () => {
  show(data);
  expect(screen.getByText(/won’t start a node or guarantee a seat/)).toBeTruthy();
  const list = screen.getByRole("list");
  expect(list.textContent).toMatch(/Try Testnet first.+relay.+sync.+forger.+seat/);
  fireEvent.click(screen.getByRole("button", {name: "Read the validator setup guide"}));
  expect(await screen.findByText(PUBLIC_PAGES.validatorGuide)).toBeTruthy();
});

test("each state without a validator to show says why, and shows no facts", () => {
  const states: [string, WalletData, WalletReference | null, string][] = [
    ["no wallet", { ...data, wallets: [] }, null, "No wallet yet, so there is no validator to show. Create, import or track a wallet first."],
    ["unread", { ...data, wallets: [] }, ref, "Select a wallet that can be read on this network."],
    ["no validator", data, ref, "Not registered"],
    ["name under another address", asValidator({}, otherAddress), ref, `This account has the validator name ${recorded.name}, but the network's validator list does not show it under this account's address.`],
  ];
  for (const [name, given, selected, sentence] of states) {
    show(given, selected);
    expect([name, screen.getByText(sentence).textContent]).toEqual([name, sentence]);
    expect([name, document.querySelector("dl.flow-facts")]).toEqual([name, null]);
    cleanup();
  }
});

/** `element` and every element around it up to, not including, `container`. */
function around(element: Element, container: Element): Element[] {
  const elements: Element[] = [];
  for (let node: Element | null = element; node && node !== container; node = node.parentElement) elements.push(node);
  return elements;
}

test("the address shows whole and wraps on any screen", () => {
  const { container } = show(asValidator());
  const address = container.querySelector("dl.flow-facts code");
  expect(address?.textContent).toBe(data.wallets[0].info.address);
  if (!address) return;
  const elements = around(address, container);
  const declared = (...properties: string[]) => elements.flatMap(element => properties.flatMap(property => reachable(sheets, element, property, "screen")));
  expect(reachable(sheets, address, "overflow-wrap", "screen")).toContain("anywhere");
  expect(declared("overflow-wrap", "word-wrap").filter(value => value !== "anywhere")).toEqual([]);
  expect(declared("white-space").filter(value => !["normal", "pre-wrap", "pre-line", "break-spaces"].includes(value))).toEqual([]);
  expect(declared("text-wrap", "text-wrap-mode").filter(value => !["wrap", "balance", "pretty", "stable"].includes(value))).toEqual([]);
  expect(declared("text-overflow").filter(value => value !== "clip")).toEqual([]);
  expect(declared("line-clamp", "-webkit-line-clamp").filter(value => value !== "none")).toEqual([]);
}, 30_000);

test("the operations are offered only when the page is given them, and the profile itself reads only", async () => {
  const { container } = show(asValidator({ status: "active" }));
  expect(screen.queryByRole("button", { name: /Register as a validator|Resign|Revoke/ })).toBeNull();
  expect(container.querySelector(".validator-actions")).toBeNull();
  cleanup();
  const operations = { pin: () => null, identity: async () => ({ name: recorded.name, vote: [], validator: true, nonce: 3n }), ticker: "ROOT", isUnlocked: () => true, requireIdentity: () => {}, unlock: async () => {}, balance: async () => 0n, validatorSession: () => { throw new Error("not opened"); } };
  render(createElement(ValidatorProfile, { net, data: asValidator({ status: "active" }), selectedWalletId: ref.id, onSelectWallet: () => {}, selected: ref,
    actions: { operations: operations as never, canSign: true, onVote: () => {}, onActivity: () => {}, onChanged: () => {} } }));
  expect(await screen.findByRole("button", { name: "Resign as a validator for now" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Resign as a validator for good" })).toBeTruthy();
});

test("a payment refresh withholds registration advice from an old balance", async () => {
  const operations = {
    pin: () => null, ticker: "ROOT",
    identity: async () => ({ name: null, vote: [], validator: false, nonce: 0n }),
  };
  const current = { ...data, wallets: [{ ...data.wallets[0], balance: 0n }] };
  function profile(snapshot: WalletData) {
    return createElement(ValidatorProfile, { net, data: snapshot, selectedWalletId: ref.id, onSelectWallet: () => {}, selected: ref,
      actions: { operations: operations as never, canSign: true, onVote: () => {}, onActivity: () => {}, onChanged: () => {} } });
  }
  const view = render(profile({ ...current, wallets: [{ ...current.wallets[0], awaitingRefresh: true }] }));
  await screen.findByText("Updating…");
  expect(screen.queryByText(/this account holds/)).toBeNull();
  expect(screen.queryByRole("button", { name: "Register as a validator" })).toBeNull();
  view.rerender(profile(current));
  expect(await screen.findByText(/this account holds/)).toBeTruthy();
});

test("a wallet that is no validator is offered the registration", async () => {
  const operations = { pin: () => null, identity: async () => ({ name: null, vote: [], validator: false, nonce: 0n }), ticker: "ROOT", isUnlocked: () => true, requireIdentity: () => {}, unlock: async () => {}, balance: async () => 0n, validatorSession: () => { throw new Error("not opened"); } };
  render(createElement(ValidatorProfile, { net, data, selectedWalletId: ref.id, onSelectWallet: () => {}, selected: ref,
    actions: { operations: operations as never, canSign: true, onVote: () => {}, onActivity: () => {}, onChanged: () => {} } }));
  expect(await screen.findByRole("button", { name: "Register as a validator" })).toBeTruthy();
});

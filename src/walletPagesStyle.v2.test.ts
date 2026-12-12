// @vitest-environment jsdom
// The wallet pages show each address whole and let it wrap on any screen. This renders the
// components the app uses, Activity with the transfers of the recorded devnet history, expanded,
// and the Governance validator directory, and reads every stylesheet under src/, since the build
// puts them all into the one sheet every page loads. The sheets are read through
// src/test/stylesheets.ts, so the rules are the ones the test document's CSS parser built, with
// comments dropped: style rules at the top level, in every `@media` rule that can apply on a
// screen, and in `@supports`, `@container` and `@layer` blocks, read as if their condition held.
// Each rule counts alone, with no cascade, so a value that another rule would override still fails.
//
// On each address (every `code` in a transaction's facts and in a validator dialog) and on every
// element around it inside the component:
// - it can wrap: no `overflow-wrap` or `word-wrap` other than `anywhere`, and that or a `word-break`
//   of `break-all` or `break-word` is declared; no `white-space` other than normal, pre-wrap,
//   pre-line or break-spaces, and no `text-wrap` or `text-wrap-mode` other than wrap, balance,
//   pretty or stable, keeps it on one line;
// - nothing cuts it short: no `text-overflow` other than clip, and no line clamp. An
//   `overflow: hidden` cuts an unbroken line short only with a `white-space` that keeps the line
//   whole, which fails above.
// The facts' descriptions, the recipient's address and the validator's address each declare
// `overflow-wrap: anywhere` themselves. A recipient's address sits in its facts term, a flex item:
// each term's `flex-shrink` is a positive number (or `initial`, which is 1), so the term can shrink
// for the address to wrap, and no `flex` hides it behind `var()`. The text of each address is the
// whole address the node reported. wallet-pages.css holds no `text-overflow` at all and a rule for
// `.tx-facts dt`, and WalletPages.tsx and ValidatorTable.tsx write the two class names.
//
// The reader walks no style rule nested in another, and the parser drops what it cannot read. So in
// each sheet the blocks that declare a property read here are listed twice, from the text and from
// the rules the reader walks, and a sheet where the two lists differ fails.

import { createElement } from "react";
import { afterEach, expect, test } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { WalletGovernance } from "./GovernancePage";
import { WalletActivity } from "./WalletPages";
import type { WalletReference } from "./storage";
import { historyOf, loadWalletData } from "./walletData";
import { recordedHistories, recordedNetwork } from "./test/replay";
import { loadSheet, reachable } from "./test/stylesheets";

/** The part of Node's `fs` module used here (the project has no Node types). */
interface NodeFs {
  readFileSync(path: URL, encoding: "utf8"): string;
  readdirSync(path: URL, options: { recursive: true }): string[];
}
// Imported by a name held in a variable, which the type checker accepts without type declarations.
const fsModule: string = "node:fs";
const fs: NodeFs = await import(/* @vite-ignore */ fsModule);

/** The src directory, which holds this file. Built from a variable: Vite rewrites a literal one. */
const here: string = "./";
const src = new URL(here, import.meta.url);
const read = (file: string) => fs.readFileSync(new URL(file, src), "utf8");

/** Every stylesheet under src/, as a path relative to it with `/` between segments, sorted. */
const files = fs.readdirSync(src, { recursive: true }).map(path => path.split("\\").join("/")).filter(path => path.endsWith(".css")).sort();
const sheets = files.map(file => loadSheet(file));

afterEach(cleanup);

/** The properties read here. */
const READ = ["overflow-wrap", "word-wrap", "word-break", "white-space", "text-wrap", "text-wrap-mode", "text-overflow", "line-clamp", "-webkit-line-clamp", "flex", "flex-shrink"];
const declaration = new RegExp(`(?:^|;)\\s*(${READ.join("|")})\\s*:`, "g");

/** The style rules the reader can walk: at the top level and in grouping rules, `@media` for any medium included, none nested in a style rule. */
function styleRules(rules: CSSRuleList): CSSStyleRule[] {
  return Array.from(rules).flatMap(rule => rule instanceof CSSStyleRule ? [rule] : rule instanceof CSSGroupingRule ? styleRules(rule.cssRules) : []);
}

/** `element` and every element around it up to, not including, `container`. */
function around(element: Element, container: Element): Element[] {
  const elements: Element[] = [];
  for (let node: Element | null = element; node && node !== container; node = node.parentElement) elements.push(node);
  return elements;
}

/** The values read so far, for each element and property: the elements around the addresses repeat. */
const known = new WeakMap<Element, Map<string, string[]>>();

/** What the sheets declare for `property` on `element`, in rules that can apply on a screen. */
function onScreen(element: Element, property: string): string[] {
  const values = known.get(element) ?? new Map<string, string[]>();
  known.set(element, values);
  const declared = values.get(property) ?? reachable(sheets, element, property, "screen");
  values.set(property, declared);
  return declared;
}

/** What the sheets declare for any of `properties` on any of `elements`, in rules that can apply on a screen. */
const declaredOn = (elements: Element[], ...properties: string[]) =>
  elements.flatMap(element => properties.flatMap(property => onScreen(element, property)));

/** Fails unless `address` can wrap and nothing on it or around it inside `container` cuts it short. */
function expectWraps(address: Element, container: Element) {
  const elements = around(address, container);
  const name = `around ${address.textContent}`;
  const wraps = declaredOn(elements, "overflow-wrap", "word-wrap");
  expect(wraps.filter(value => value !== "anywhere"), `overflow-wrap ${name}`).toEqual([]);
  expect([...wraps, ...declaredOn(elements, "word-break").filter(value => value === "break-all" || value === "break-word")], `a break ${name}`).not.toEqual([]);
  expect(declaredOn(elements, "white-space").filter(value => !["normal", "pre-wrap", "pre-line", "break-spaces"].includes(value)), `white-space ${name}`).toEqual([]);
  expect(declaredOn(elements, "text-wrap", "text-wrap-mode").filter(value => !["wrap", "balance", "pretty", "stable"].includes(value)), `text-wrap ${name}`).toEqual([]);
  expect(declaredOn(elements, "text-overflow").filter(value => value !== "clip"), `text-overflow ${name}`).toEqual([]);
  expect(declaredOn(elements, "line-clamp", "-webkit-line-clamp").filter(value => value !== "none"), `line clamp ${name}`).toEqual([]);
}

/** A watched wallet on the first address whose history the recording holds, and its data. */
async function recordedWallet() {
  const { net } = await recordedNetwork();
  const [address] = recordedHistories();
  const wallet: WalletReference = { id: "wallet", name: "Watched", kind: "watch", address, createdAt: "2026-01-01" };
  return { net, wallet, data: await loadWalletData(net, [wallet]) };
}

test("the reader sees every declaration that decides how an address wraps", () => {
  expect(files).toContain("wallet-pages.css");
  let blocks = 0;
  files.forEach((file, index) => {
    // The innermost blocks of the text, comments dropped, and the rules the reader walks: for each
    // that declares a property read here, the properties it declares.
    const written = [...read(file).replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/\{([^{}]*)\}/g)]
      .map(([, body]) => [...body.matchAll(declaration)].map(([, property]) => property)).filter(properties => properties.length > 0);
    const parsed = styleRules(sheets[index].cssRules)
      .map(rule => READ.filter(property => rule.style.getPropertyValue(property) !== "")).filter(properties => properties.length > 0);
    expect(parsed.length, file).toBe(written.length);
    written.forEach((properties, block) => expect(parsed[block], `${file}, block ${block + 1}`).toEqual(expect.arrayContaining(properties)));
    blocks += written.length;
  });
  expect(blocks).toBeGreaterThan(0);
});

/** Each element is read against every rule of every sheet, which takes seconds, more on a busy machine. */
const READ_TIME = 30_000;

test("a transfer's addresses show whole and wrap, and its facts terms can shrink", async () => {
  const { net, wallet, data } = await recordedWallet();
  const { records } = await historyOf(net, wallet.address);
  const recipients = records.flatMap(record => record.details.kind === "transfer" ? record.details.recipients.map(recipient => recipient.address) : []);
  expect(recipients.length).toBeGreaterThan(0);

  const { container } = render(createElement(WalletActivity, { net, data, selectedWalletId: wallet.id, onSelectWallet: () => {} }));
  await screen.findAllByText(/confirmed in block \d+/);
  // A transaction's facts show while it is expanded.
  for (const details of container.querySelectorAll("details")) details.open = true;
  expect(container.querySelectorAll("dl.tx-facts").length).toBe(records.length);
  expect([...container.querySelectorAll(".tx-facts dt > code")].map(code => code.textContent)).toEqual(recipients);

  for (const code of container.querySelectorAll(".tx-facts code")) expectWraps(code, container);
  for (const element of container.querySelectorAll(".tx-facts dd, .tx-facts dt > code")) {
    expect(onScreen(element, "overflow-wrap"), `overflow-wrap on ${element.tagName} ${element.textContent}`).toContain("anywhere");
  }
  for (const term of container.querySelectorAll(".tx-facts dt")) {
    const name = `the facts term ${term.textContent}`;
    expect(onScreen(term, "flex-shrink").filter(value => !(Number(value) > 0) && value !== "initial"), name).toEqual([]);
    expect(onScreen(term, "flex").filter(value => value.includes("var(")), name).toEqual([]);
  }

  expect(read("wallet-pages.css")).not.toMatch(/text-overflow/);
  expect(styleRules(sheets[files.indexOf("wallet-pages.css")].cssRules).flatMap(rule => rule.selectorText.split(",").map(item => item.trim()))).toContain(".tx-facts dt");
  expect(read("WalletPages.tsx")).toContain('className="tx-facts"');
}, READ_TIME);

test("a validator's address shows whole and wraps", async () => {
  const { net, wallet, data } = await recordedWallet();
  expect(data.validators.length).toBeGreaterThan(0);

  render(createElement(WalletGovernance, { net, data, selectedWalletId: wallet.id, onSelectWallet: () => {}, selected: wallet }));
  for (const validator of data.validators) {
    fireEvent.click(screen.getByRole("button", { name: `Details for ${validator.name}` }));
    const code = screen.getByRole("dialog").querySelector(".vt-address > code")!;
    expect(code.textContent).toBe(validator.address);
    expectWraps(code, document.body);
    expect(onScreen(code, "overflow-wrap"), `overflow-wrap on ${code.textContent}`).toContain("anywhere");
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
  }
  expect(read("ValidatorTable.tsx")).toContain('className="vt-address"');
}, READ_TIME);

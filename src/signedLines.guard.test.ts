// @vitest-environment jsdom
// The lines of what is signed, the list `.signed-lines` of wallet-flows.css, show no bullet, and a
// line too long for the width wraps with a hanging indent: each line's `text-indent` is its
// `padding-left` negated, so the continuation of a long line sits further in than its start, and
// its end never reads as a line of its own.
//
// The sheet is read from disk with `node:fs`, since in tests Vite loads a `?raw` import of it empty,
// and parsed by the test document's CSS parser. Every style rule whose selector names the class
// counts, wherever it sits in the sheet and in its selector list: at the top level, in a grouping
// rule such as `@media`, `@supports` or `@layer`, or nested in a style rule, read with each selector
// around it in place of `&`, or before the nested selector when it has none; a block of declarations
// nested in a style rule takes that rule's selectors. Each rule counts alone, with no cascade, so a
// value that another rule would override still fails:
// - the rules for `.signed-lines li` declare `padding-left`, every one the same length above zero;
// - they declare `text-indent`, and each `text-indent` that a rule naming the class declares is
//   that length negated, in the same unit;
// - the rules for `.signed-lines` declare `list-style`, and each `list-style`, `list-style-type` and
//   `list-style-image` that a rule naming the class declares is `none`.
// A value that is not a plain length, such as one built with `var()` or `calc()`, fails. The parser
// drops a rule it cannot read, so the class is counted twice, in the sheet's text with comments
// dropped and in the selectors of the rules read, and a sheet whose counts differ fails.

import { expect, test } from "vitest";

/** The part of Node's `fs` module used here (the project has no Node types). */
interface NodeFs {
  readFileSync(path: URL, encoding: "utf8"): string;
}
// Imported by a name held in a variable, which the type checker accepts without type declarations.
const fsModule: string = "node:fs";
const fs: NodeFs = await import(/* @vite-ignore */ fsModule);

/** The src directory, which holds this file. Built from a variable: Vite rewrites a literal one. */
const here: string = "./";
const src = new URL(here, import.meta.url);

/** wallet-flows.css as it is on disk. */
const readSheet = () => fs.readFileSync(new URL("wallet-flows.css", src), "utf8");

/** The selectors whose rules give the bullet and the hanging indent. */
const LIST = ".signed-lines";
const LINES = ".signed-lines li";

/** How many times `text` names the class. */
const named = (text: string) => text.match(/\.signed-lines(?![\w-])/g)?.length ?? 0;

/** `text` parsed by the test document's CSS parser. */
function parse(text: string): CSSStyleSheet {
  const style = document.createElement("style");
  style.textContent = text;
  document.head.append(style);
  const sheet = style.sheet;
  style.remove();
  if (!sheet) throw new Error("the stylesheet could not be parsed");
  return sheet;
}

/** A selector list split at its top-level commas, each selector with its spaces collapsed. */
function selectors(list: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = "";
  for (const char of list) {
    if (char === "(" || char === "[") depth += 1;
    if (char === ")" || char === "]") depth -= 1;
    if (char === "," && depth === 0) { parts.push(current); current = ""; }
    else current += char;
  }
  parts.push(current);
  return parts.map(part => part.trim().replace(/\s+/g, " ")).filter(Boolean);
}

/** `selector`, nested in a style rule for `outer`, with `outer` in place of each `&`, or before it when it has none. */
const nested = (selector: string, outer: string) => selector.includes("&") ? selector.split("&").join(outer) : `${outer} ${selector}`;

/** A style rule, or a block of declarations nested in one, with the selectors it applies to. */
type Block = { readonly selectors: readonly string[]; readonly style: CSSStyleDeclaration };

/**
 * Every style rule of `rules` and every block of declarations nested in one, at any depth, each
 * with its selectors; `around` holds the selectors of the style rule they are nested in.
 */
function blocksOf(rules: CSSRuleList, around: readonly string[] | null): Block[] {
  return Array.from(rules).flatMap((rule): Block[] => {
    // A style rule is a grouping rule too, for the rules nested in it: it is checked first.
    if (rule instanceof CSSStyleRule) {
      const own = selectors(rule.selectorText).flatMap(selector => around ? around.map(outer => nested(selector, outer)) : [selector]);
      return [{ selectors: own, style: rule.style }, ...blocksOf(rule.cssRules, own)];
    }
    if (rule instanceof CSSNestedDeclarations) return around ? [{ selectors: around, style: rule.style }] : [];
    if (rule instanceof CSSGroupingRule) return blocksOf(rule.cssRules, around);
    return [];
  });
}

/** How many times the style rules of `rules`, at any depth, name the class in their own selectors. */
function namedInRules(rules: CSSRuleList): number {
  let count = 0;
  for (const rule of Array.from(rules)) {
    if (rule instanceof CSSStyleRule) count += named(rule.selectorText);
    if (rule instanceof CSSGroupingRule) count += namedInRules(rule.cssRules);
  }
  return count;
}

/** A value a block declares, with the selectors of the block. */
type Declared = { readonly where: string; readonly value: string };

/** What `blocks`, or those of them for `selector`, declare for `property`. */
function declared(blocks: readonly Block[], property: string, selector?: string): Declared[] {
  return blocks.filter(block => selector === undefined || block.selectors.includes(selector))
    .map(block => ({ where: block.selectors.join(", "), value: block.style.getPropertyValue(property) }))
    .filter(({ value }) => value !== "");
}

/** A length: its number and its unit. */
type Length = { readonly number: number; readonly unit: string };

/** `value` as a length, or null when it is not a plain length. */
function length(value: string): Length | null {
  const match = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+))([a-z]+|%)$/.exec(value.trim().toLowerCase());
  return match ? { number: Number(match[1]), unit: match[2] } : null;
}

/** What is wrong with the stylesheet `text` for the lines of what is signed. */
function problems(text: string): string[] {
  const sheet = parse(text);
  const found: string[] = [];
  const inText = named(text.replace(/\/\*[\s\S]*?\*\//g, ""));
  const inRules = namedInRules(sheet.cssRules);
  if (inText !== inRules) found.push(`the class: ${inText} in the text, ${inRules} in the rules read`);
  const blocks = blocksOf(sheet.cssRules, null).filter(block => block.selectors.some(selector => named(selector) > 0));

  if (declared(blocks, "list-style", LIST).length === 0) found.push(`${LIST}: no list-style`);
  for (const property of ["list-style", "list-style-type", "list-style-image"]) {
    for (const { where, value } of declared(blocks, property)) if (value.trim().toLowerCase() !== "none") found.push(`${where}: ${property} ${value}`);
  }

  const paddings = declared(blocks, "padding-left", LINES);
  if (paddings.length === 0) found.push(`${LINES}: no padding-left`);
  const padding = paddings.length > 0 ? length(paddings[0].value) : null;
  for (const { where, value } of paddings) {
    const own = length(value);
    if (!own || !padding || !(own.number > 0) || own.number !== padding.number || own.unit !== padding.unit) found.push(`${where}: padding-left ${value}`);
  }
  if (declared(blocks, "text-indent", LINES).length === 0) found.push(`${LINES}: no text-indent`);
  for (const { where, value } of declared(blocks, "text-indent")) {
    const own = length(value);
    if (!own || !padding || own.unit !== padding.unit || own.number !== -padding.number) found.push(`${where}: text-indent ${value}`);
  }
  return found;
}

test("wallet-flows.css shows the lines of what is signed with no bullet and a hanging indent", () => {
  expect(problems(readSheet())).toEqual([]);
});

test("the check fails on a copy of wallet-flows.css with its text-indent declaration removed", () => {
  const text = readSheet();
  const copy = text.replace(/text-indent\s*:[^;}]*;?/gi, "");
  expect(copy).not.toBe(text);
  expect(problems(copy)).toEqual([".signed-lines li: no text-indent"]);
});

const LIST_RULE = ".signed-lines { list-style: none; padding: 0; }";
const LINES_RULE = ".signed-lines li { padding-left: 2em; text-indent: -2em; }";

test("the check reads the bullet and the hanging indent wherever their rules sit", () => {
  expect(problems(`${LIST_RULE}\n${LINES_RULE}`)).toEqual([]);
  // The rules in the other order, the declarations swapped, another length, selector lists.
  expect(problems(`.signed-lines li { text-indent: -1.5rem; padding-left: 1.5rem; }\n${LIST_RULE}`)).toEqual([]);
  expect(problems(".a, .signed-lines li, .b { padding-left: 2em; text-indent: -2em; }\n.b, .signed-lines { list-style: none; }")).toEqual([]);
  // Under a condition, nested in the list's rule, and from a `padding` shorthand.
  expect(problems(`@media screen { ${LINES_RULE} }\n${LIST_RULE}`)).toEqual([]);
  expect(problems(".signed-lines { list-style: none; & li { padding: 0 0 0 2em; text-indent: -2em; } }")).toEqual([]);
});

test("the check fails without the bullet's removal or the hanging indent, and on a rule that would undo either", () => {
  expect(problems("")).toEqual([".signed-lines: no list-style", ".signed-lines li: no padding-left", ".signed-lines li: no text-indent"]);
  expect(problems(`.signed-lines { list-style: disc; }\n${LINES_RULE}`)).toEqual([".signed-lines: list-style disc"]);
  // A text-indent that is not the padding negated, or a padding that is no plain length above zero.
  expect(problems(`${LIST_RULE}\n.signed-lines li { padding-left: 2em; text-indent: -1em; }`)).toEqual([".signed-lines li: text-indent -1em"]);
  expect(problems(`${LIST_RULE}\n.signed-lines li { padding-left: 2em; text-indent: 2em; }`)).toEqual([".signed-lines li: text-indent 2em"]);
  expect(problems(`${LIST_RULE}\n.signed-lines li { padding-left: 2em; text-indent: -2rem; }`)).toEqual([".signed-lines li: text-indent -2rem"]);
  expect(problems(`${LIST_RULE}\n.signed-lines li { padding-left: 0; text-indent: 0; }`)).toEqual([".signed-lines li: padding-left 0px"]);
  expect(problems(`${LIST_RULE}\n.signed-lines li { padding-left: var(--hang); text-indent: -2em; }`)).toEqual([".signed-lines li: padding-left var(--hang)", ".signed-lines li: text-indent -2em"]);
  // A rule that would undo either: for the lines under a condition, nested, for another selector of
  // the class, or a bullet on the lines.
  expect(problems(`${LIST_RULE}\n${LINES_RULE}\n@media (max-width: 600px) { .signed-lines li { text-indent: 0; } }`)).toEqual([".signed-lines li: text-indent 0px"]);
  expect(problems(`${LIST_RULE}\n${LINES_RULE}\n.signed-lines { & > li { text-indent: 0; } }`)).toEqual([".signed-lines > li: text-indent 0px"]);
  expect(problems(`${LIST_RULE}\n${LINES_RULE}\nol.signed-lines li { padding-left: 2em; text-indent: -1em; }`)).toEqual(["ol.signed-lines li: text-indent -1em"]);
  expect(problems(`${LIST_RULE}\n${LINES_RULE}\n.signed-lines li { list-style: disc; }`)).toEqual([".signed-lines li: list-style disc"]);
  // A rule the parser drops still names the class in the text.
  expect(problems(`${LIST_RULE}\n${LINES_RULE}\n@unknown { .signed-lines li { text-indent: 0; } }`)).toEqual(["the class: 3 in the text, 2 in the rules read"]);
});

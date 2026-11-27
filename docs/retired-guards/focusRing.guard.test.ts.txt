// @vitest-environment jsdom
// Every stylesheet under src/: a rule that takes the focus outline away (`outline: none` or `0`,
// `outline-style: none`, `outline-width: 0`) has, for each of its selectors, a `:focus-visible`
// rule of that same selector, at the top level or under the same conditions, that draws a visible
// outline. The global `:focus-visible` ring does not count: the removing rule is more specific and
// wins. Pairing only: the contrast of the ring is not checked here.
//
// Sheets are read from disk with `node:fs`, since in tests Vite loads most stylesheets empty, and
// parsed by the test document's CSS parser. A sheet whose text removes an outline more often than
// the style rules read from it do fails, so a rule the parser dropped, or a declaration outside a
// style rule, cannot hide a missing ring.

import { expect, test } from "vitest";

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

/** Every stylesheet under src/, as a path relative to it with `/` between segments, sorted. */
function cssFiles(): string[] {
  return fs.readdirSync(src, { recursive: true }).map(path => path.split("\\").join("/")).filter(path => path.endsWith(".css")).sort();
}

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
    if (char === "(") depth += 1;
    if (char === ")") depth -= 1;
    if (char === "," && depth === 0) { parts.push(current); current = ""; }
    else current += char;
  }
  parts.push(current);
  return parts.map(part => part.trim().replace(/\s+/g, " ")).filter(Boolean);
}

/** Whether a style declaration takes the outline away. */
function removesOutline(style: CSSStyleDeclaration): boolean {
  const outline = style.getPropertyValue("outline").trim().toLowerCase();
  const width = style.getPropertyValue("outline-width").trim().toLowerCase();
  const kind = style.getPropertyValue("outline-style").trim().toLowerCase();
  return /^(none|0|0px)$/.test(outline) || /(^|\s)none(\s|$)/.test(outline) || /^(0|0px)(\s|$)/.test(outline)
    || /^(0|0px)$/.test(width) || kind === "none";
}

/** Whether a style declaration draws a visible outline: a shorthand with a style, and no zero width. */
function drawsOutline(style: CSSStyleDeclaration): boolean {
  const outline = style.getPropertyValue("outline").trim().toLowerCase();
  return outline !== "" && !removesOutline(style) && /\b(solid|dashed|dotted|double|groove|ridge|inset|outset|auto)\b/.test(outline);
}

type Found = { readonly selector: string; readonly conditions: string };

/** Every selector of `sheet` whose rule removes the outline, and every one whose rule draws one, with the conditions around it. */
function outlineRules(sheet: CSSStyleSheet): { removing: Found[]; drawing: Found[] } {
  const removing: Found[] = [];
  const drawing: Found[] = [];
  const visit = (rules: CSSRuleList, conditions: string) => {
    for (const rule of Array.from(rules)) {
      if (rule instanceof CSSStyleRule) {
        for (const selector of selectors(rule.selectorText)) {
          if (removesOutline(rule.style)) removing.push({ selector, conditions });
          if (drawsOutline(rule.style)) drawing.push({ selector, conditions });
        }
      } else if (rule instanceof CSSMediaRule) visit(rule.cssRules, `${conditions}@media ${rule.media.mediaText};`);
      else if (rule instanceof CSSGroupingRule) visit(rule.cssRules, `${conditions}${rule.cssText.slice(0, rule.cssText.indexOf("{")).trim()};`);
    }
  };
  visit(sheet.cssRules, "");
  return { removing, drawing };
}

/**
 * The selectors of `sheet` that remove the outline without a visible `:focus-visible` outline for
 * that same selector at the top level or under the same conditions. A selector that is itself a
 * `:focus-visible` one and removes the outline is never paired.
 */
function unpaired(sheet: CSSStyleSheet): string[] {
  const { removing, drawing } = outlineRules(sheet);
  return removing.filter(({ selector, conditions }) => selector.includes(":focus-visible")
    || !drawing.some(ring => ring.selector === `${selector}:focus-visible` && (ring.conditions === "" || ring.conditions === conditions)))
    .map(({ selector, conditions }) => conditions ? `${conditions} ${selector}` : selector);
}

/** How many declarations in `text`, outside comments, remove the outline. */
function removalsInText(text: string): number {
  return text.replace(/\/\*[\s\S]*?\*\//g, "").match(/outline(?:-style|-width)?\s*:\s*(?:none|0)\b/gi)?.length ?? 0;
}

test("the checker fails an unpaired removal and passes a paired one", () => {
  expect(unpaired(parse(".a { outline: none; }"))).toEqual([".a"]);
  expect(unpaired(parse(".a { outline: 0; }"))).toEqual([".a"]);
  expect(unpaired(parse(".a { outline-style: none; }"))).toEqual([".a"]);
  expect(unpaired(parse(".a { outline-width: 0; }"))).toEqual([".a"]);
  expect(unpaired(parse(".a { outline: none; } .a:focus-visible { outline: 2px solid red; }"))).toEqual([]);
  expect(unpaired(parse(".a h2 { outline: none; } .a h2:focus-visible { outline: 2px solid var(--accent-border); }"))).toEqual([]);
  // A ring that is not visible, one for another selector, the global ring, or one only for print.
  expect(unpaired(parse(".a { outline: none; } .a:focus-visible { outline: none; }"))).toEqual([".a", ".a:focus-visible"]);
  expect(unpaired(parse(".a { outline: none; } .a:focus-visible { outline: 0 solid red; }"))).toEqual([".a", ".a:focus-visible"]);
  expect(unpaired(parse(".a { outline: none; } .b:focus-visible { outline: 2px solid red; }"))).toEqual([".a"]);
  expect(unpaired(parse(":focus-visible { outline: 2px solid red; } .a { outline: none; }"))).toEqual([".a"]);
  expect(unpaired(parse(".a { outline: none; } @media print { .a:focus-visible { outline: 2px solid red; } }"))).toEqual([".a"]);
  // Each selector of a list needs its own ring; a removal under conditions takes a top-level ring.
  expect(unpaired(parse(".a, .b { outline: none; } .a:focus-visible { outline: 2px solid red; }"))).toEqual([".b"]);
  expect(unpaired(parse("@media (max-width: 600px) { .a { outline: none; } } .a:focus-visible { outline: 2px solid red; }"))).toEqual([]);
  expect(unpaired(parse(".a:focus-visible { outline: none; }"))).toEqual([".a:focus-visible"]);
});

test("the text count catches a removal the parser dropped", () => {
  expect(removalsInText(".a { outline: none; } /* outline: none */ .b { outline-offset: 0; outline-width: 0 }")).toBe(2);
  expect(outlineRules(parse(".a { outline: none; } .b { outline-width: 0 }")).removing).toHaveLength(2);
});

test("every stylesheet under src pairs each outline it removes with a visible focus-visible ring", () => {
  const files = cssFiles();
  expect(files).toEqual(expect.arrayContaining(["styles.css", "flow.css", "create-wallet.css", "design-system/tokens.css"]));
  const removed: string[] = [];
  for (const file of files) {
    const text = fs.readFileSync(new URL(file, src), "utf8");
    const sheet = parse(text);
    const { removing } = outlineRules(sheet);
    expect(removing.length, `${file}: rules the parser read`).toBe(removalsInText(text));
    expect(unpaired(sheet), file).toEqual([]);
    removed.push(...removing.map(({ selector }) => `${file} ${selector}`));
  }
  // Calibration: the two removals with a ring at this point are both found.
  expect(removed).toEqual(expect.arrayContaining(["flow.css .flow-panel-heading h2", "create-wallet.css .wallet-welcome h1"]));
});

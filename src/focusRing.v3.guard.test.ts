// @vitest-environment jsdom
// Every stylesheet under src/: each style rule that takes the focus outline away has, for each of
// its selectors, a `:focus-visible` rule of that same selector that draws a visible outline, at the
// top level or under the same conditions. A declaration takes the outline away when it is an
// `outline` with `none` or a zero length (`0`, `0px`, `0em`, any unit) among its parts, an
// `outline` with no line style among its parts (solid, dashed, dotted, double, groove, ridge, inset,
// outset or auto), which sets the style to none, `outline-style: none`, or an `outline-width` of zero
// length. So `outline: 2px red`, `outline: transparent` and `outline: var(--ring)` take it away, and
// `outline: revert`, which gives the browser's own outline, does not. `initial`, `unset` and
// `inherit` on `outline` or `outline-style` count too: the first two give the initial style, none,
// and the third gives the parent's outline, no ring of its own. The global `:focus-visible` ring does
// not count: the removing rule is more specific and wins. An `outline` or `outline-style` removal
// declared `!important` wins over any declaration that is not, whatever its selector: it pairs only
// with a ring whose `outline` is `!important` too. Pairing only: the contrast of the ring is not
// checked here.
//
// Style rules nested in style rules count, as do declarations nested in them. A nested selector is
// read with each `&` standing for the selector around it, or `:is()` of the selectors around it when
// there are several or the one is not a single compound selector; a ring pairs with it read the same
// way, nested or written out at the top level.
//
// Sheets are read from disk with `node:fs`, since in tests Vite loads most stylesheets empty, and
// parsed by the test document's CSS parser. The removing declarations are counted twice, in the
// rules the parser read and in the sheet's text, and a sheet whose counts differ fails. So a rule
// the parser dropped, a declaration outside a style rule (in `@keyframes`, say), or a property given
// twice in one rule, which the parser keeps once, cannot hide a missing ring. The `!important`
// removals are counted twice the same way: the parser drops `!important` from a value that holds
// `var()`, and such a removal would otherwise pair with a ring that is not `!important`. A ring whose
// value holds `var()` is read as not `!important` either, so it does not pair with an `!important`
// removal: that fails, the safe direction.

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

/** `selector`, nested in a style rule whose selectors are `around`, with each `&` read as them. */
function resolve(selector: string, around: readonly string[]): string {
  const outer = around.length === 1 && !/[\s>+~]/.test(around[0]) ? around[0] : `:is(${around.join(", ")})`;
  return selector.includes("&") ? selector.split("&").join(outer) : `${outer} ${selector}`;
}

/** A zero length: a number equal to zero, with or without a unit. */
const ZERO = /^[+-]?(0+\.?0*|\.0+)[a-z]*$/;
/** The style keywords and CSS-wide keywords that leave no outline. */
const NO_STYLE = new Set(["none", "initial", "unset", "inherit"]);
/** The line styles: an `outline` shorthand without one of them sets the style to none. */
const LINE_STYLES = new Set(["solid", "dashed", "dotted", "double", "groove", "ridge", "inset", "outset", "auto"]);

/** Whether the declaration `property: value` takes the outline away. */
function removes(property: string, value: string): boolean {
  const parts = value.toLowerCase().replace(/!\s*important\s*$/, "").trim().split(/\s+/);
  switch (property.trim().toLowerCase()) {
    case "outline": return parts.some(part => NO_STYLE.has(part) || ZERO.test(part))
      || !(parts.some(part => LINE_STYLES.has(part)) || parts.join(" ") === "revert");
    case "outline-style": return parts.some(part => NO_STYLE.has(part));
    case "outline-width": return parts.some(part => ZERO.test(part));
    default: return false;
  }
}

/** How many `outline` and `outline-style` declarations of `style` take the outline away and are declared `!important`. */
function importantRemovalsIn(style: CSSStyleDeclaration): number {
  return ["outline", "outline-style"].filter(property => style.getPropertyPriority(property) === "important" && removes(property, style.getPropertyValue(property))).length;
}

/** How many declarations of `style` take the outline away. */
function removalsIn(style: CSSStyleDeclaration): number {
  let count = 0;
  for (let at = 0; at < style.length; at += 1) if (removes(style.item(at), style.getPropertyValue(style.item(at)))) count += 1;
  return count;
}

/** Whether `style`, which takes nothing away, draws a visible outline: a shorthand with a line style. */
function draws(style: CSSStyleDeclaration): boolean {
  return style.getPropertyValue("outline").trim().toLowerCase().split(/\s+/).some(part => LINE_STYLES.has(part));
}

/** A selector with its conditions; `important` when its removal, or its ring, is declared `!important`. */
type Found = { readonly selector: string; readonly conditions: string; readonly important: boolean };
type Read = { readonly removals: number; readonly importantRemovals: number; readonly removing: Found[]; readonly drawing: Found[] };

/**
 * What the parser read from `sheet`: how many declarations take the outline away, how many of them
 * are an `outline` or `outline-style` declared `!important`, the selectors of the rules that hold
 * them, and the selectors of the rules that draw one, each with the conditions around it. A block of
 * declarations nested in a style rule takes that rule's selectors.
 */
function read(sheet: CSSStyleSheet): Read {
  let removals = 0;
  let importantRemovals = 0;
  const removing: Found[] = [];
  const drawing: Found[] = [];
  const note = (style: CSSStyleDeclaration, own: readonly string[], conditions: string) => {
    const count = removalsIn(style);
    removals += count;
    if (count > 0) {
      const importantCount = importantRemovalsIn(style);
      importantRemovals += importantCount;
      const important = importantCount > 0;
      removing.push(...own.map(selector => ({ selector, conditions, important })));
    } else if (draws(style)) {
      const important = style.getPropertyPriority("outline") === "important";
      drawing.push(...own.map(selector => ({ selector, conditions, important })));
    }
  };
  const visit = (rules: CSSRuleList, conditions: string, around: readonly string[] | null) => {
    for (const rule of Array.from(rules)) {
      // A style rule is a grouping rule too, for the rules nested in it: it is checked first.
      if (rule instanceof CSSStyleRule) {
        const own = selectors(rule.selectorText).map(selector => around ? resolve(selector, around) : selector);
        note(rule.style, own, conditions);
        visit(rule.cssRules, conditions, own);
      } else if (rule instanceof CSSNestedDeclarations) {
        if (around) note(rule.style, around, conditions);
      } else if (rule instanceof CSSGroupingRule) visit(rule.cssRules, `${conditions}${rule.cssText.slice(0, rule.cssText.indexOf("{")).trim()};`, around);
    }
  };
  visit(sheet.cssRules, "", null);
  return { removals, importantRemovals, removing, drawing };
}

/**
 * The selectors of `found` that take the outline away without a visible `:focus-visible` outline
 * for that same selector at the top level or under the same conditions, an `!important` one for a
 * removal declared `!important`. A selector that is itself a `:focus-visible` one and takes the
 * outline away is never paired.
 */
function unpaired({ removing, drawing }: Read): string[] {
  return removing.filter(({ selector, conditions, important }) => selector.includes(":focus-visible")
    || !drawing.some(ring => ring.selector === `${selector}:focus-visible` && (ring.conditions === "" || ring.conditions === conditions) && (ring.important || !important)))
    .map(({ selector, conditions }) => conditions ? `${conditions} ${selector}` : selector);
}

/** The declarations in `text`, outside comments, that take the outline away, as property and value. A declaration ends at `;` or `}`, a selector or a condition at `{`. */
function removingInText(text: string): Array<[string, string]> {
  const declarations = text.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/(?<![\w-])(outline(?:-style|-width)?)\s*:\s*([^;{}]*)(?=[;}]|$)/gi);
  return [...declarations].map(([, property, value]): [string, string] => [property, value]).filter(([property, value]) => removes(property, value));
}

/** How many declarations in `text`, outside comments, take the outline away. */
function removalsInText(text: string): number {
  return removingInText(text).length;
}

/** How many of those are an `outline` or `outline-style` declared `!important`. */
function importantRemovalsInText(text: string): number {
  return removingInText(text).filter(([property, value]) => /^outline(-style)?$/i.test(property) && /!\s*important\s*$/i.test(value)).length;
}

/**
 * What is wrong with the stylesheet `text`: removals, or `!important` removals, counted differently
 * in its text and its rules, then each removal without its ring.
 */
function problems(text: string): string[] {
  const found = read(parse(text));
  const inText = removalsInText(text);
  const importantInText = importantRemovalsInText(text);
  return [
    ...(found.removals === inText ? [] : [`removals: ${inText} in the text, ${found.removals} in the rules read`]),
    ...(found.importantRemovals === importantInText ? [] : [`!important removals: ${importantInText} in the text, ${found.importantRemovals} in the rules read`]),
    ...unpaired(found),
  ];
}

const RING = "outline: 2px solid red;";

test("a removal passes with its ring, and each selector of a list needs its own", () => {
  expect(problems(`.a { outline: none; } .a:focus-visible { ${RING} }`)).toEqual([]);
  expect(problems(`.a h2 { outline: none; } .a h2:focus-visible { outline: 2px solid var(--accent-border); }`)).toEqual([]);
  // A selector list: one declaration, two selectors, a ring for each.
  expect(problems(`.a, .b { outline: none; } .a:focus-visible, .b:focus-visible { ${RING} }`)).toEqual([]);
  expect(problems(`.a, .b { outline: none; } .a:focus-visible { ${RING} }`)).toEqual([".b"]);
  // Two removals in one rule are both counted, and its selectors still need a ring each.
  expect(problems(`.a { outline-style: none; outline-width: 0; } .a:focus-visible { ${RING} }`)).toEqual([]);
  expect(problems(`.a, .b { outline: none; outline-width: 0; } .a:focus-visible { ${RING} }`)).toEqual([".b"]);
  expect(problems(`.a { outline: none; } .b { outline: none; outline-style: none; } .a:focus-visible { ${RING} }`)).toEqual([".b"]);
  // A removal under conditions takes a top-level ring or one under the same conditions.
  expect(problems(`@media (max-width: 600px) { .a { outline: none; } } .a:focus-visible { ${RING} }`)).toEqual([]);
  expect(problems(`@media (max-width: 600px) { .a { outline: none; } .a:focus-visible { ${RING} } }`)).toEqual([]);
});

test("every way of taking the outline away is a removal", () => {
  for (const declaration of ["outline: none", "outline: 0", "outline: 0px", "outline: 0em", "outline: .0rem", "outline: -0px", "outline: 0.0px",
    "outline: 0 solid red", "outline: solid 0px red", "outline: red dashed 0", "outline: none 2px", "outline: NONE", "outline: 0 !important",
    "outline-style: none", "outline-width: 0", "outline-width: 0px", "outline-width: 0em !important",
    "outline: initial", "outline: unset", "outline: inherit", "outline-style: initial", "outline-style: unset", "outline-style: inherit",
    // A shorthand with no line style sets the style to none.
    "outline: 2px red", "outline: transparent", "outline: red", "outline: 2px", "outline: thin", "outline: 0.5px red", "outline: currentColor",
    "outline: 2px red !important", "outline: var(--ring)", "outline: revert-layer"]) {
    expect(problems(`.a { ${declaration}; }`), declaration).toEqual([".a"]);
  }
  // Not removals: a visible outline, an offset, a thin or a fractional width, and a reverted value.
  for (const declaration of ["outline: 2px solid red", "outline-offset: 0", "outline-width: thin", "outline: 0.5px solid red", "outline: revert"]) {
    expect(problems(`.a { ${declaration}; }`), declaration).toEqual([]);
  }
  // Each line style draws, in any case and at any place in the shorthand.
  for (const style of ["solid", "dashed", "dotted", "double", "groove", "ridge", "inset", "outset", "auto"]) {
    for (const declaration of [`outline: ${style}`, `outline: 2px ${style} red`, `outline: red 2px ${style.toUpperCase()}`]) {
      expect(problems(`.a { ${declaration}; }`), declaration).toEqual([]);
    }
  }
});

test("an outline or outline-style removal declared !important pairs only with a ring declared !important", () => {
  expect(problems(".a { outline: none !important } .a:focus-visible { outline: 2px solid red }")).toEqual([".a"]);
  expect(problems(".a { outline: none !important } .a:focus-visible { outline: 2px solid red !important }")).toEqual([]);
  expect(problems(".a { outline: none ! important; } .a:focus-visible { outline: 2px solid red; }")).toEqual([".a"]);
  expect(problems(".a { outline-style: none !important; } .a:focus-visible { outline: 2px solid red; }")).toEqual([".a"]);
  expect(problems(".a { outline-style: none !important; } .a:focus-visible { outline: 2px solid red !important; }")).toEqual([]);
  expect(problems(".a { outline: 2px red !important; } .a:focus-visible { outline: 2px solid red; }")).toEqual([".a"]);
  // A removal that is not !important takes either ring.
  expect(problems(".a { outline: none; } .a:focus-visible { outline: 2px solid red !important; }")).toEqual([]);
  // One !important removal among others in a rule, each selector of a list, and under conditions.
  expect(problems(".a { outline-width: 0; outline: none !important; } .a:focus-visible { outline: 2px solid red; }")).toEqual([".a"]);
  expect(problems(".a, .b { outline: none !important; } .a:focus-visible { outline: 2px solid red !important; } .b:focus-visible { outline: 2px solid red; }")).toEqual([".b"]);
  expect(problems("@media (max-width: 600px) { .a { outline: none !important; } } .a:focus-visible { outline: 2px solid red; }")).toEqual(["@media (max-width: 600px); .a"]);
  expect(problems("@media (max-width: 600px) { .a { outline: none !important; } } .a:focus-visible { outline: 2px solid red !important; }")).toEqual([]);
  // Nested, with the ring nested or written out at the top level.
  expect(problems(".c { & .d { outline: none !important; } & .d:focus-visible { outline: 2px solid red; } }")).toEqual([".c .d"]);
  expect(problems(".c { & .d { outline: none !important; } } .c .d:focus-visible { outline: 2px solid red !important; }")).toEqual([]);
  expect(problems(".c { outline: none !important; &:focus-visible { outline: 2px solid red !important; } }")).toEqual([]);
  // The test document's parser drops `!important` from a value that holds `var()`: the text count
  // of `!important` removals then differs from the rules read, and the sheet fails.
  expect(problems(".a { outline: var(--none) !important; } .a:focus-visible { outline: 2px solid red; }")).not.toEqual([]);
  expect(problems(".a { outline: var(--width) none !important; } .a:focus-visible { outline: 2px solid red; }")).not.toEqual([]);
});

test("a ring that draws nothing, one for another selector, the global ring, or one only under other conditions pairs with nothing", () => {
  expect(problems(".a { outline: none; } .a:focus-visible { outline: none; }")).toEqual([".a", ".a:focus-visible"]);
  expect(problems(".a { outline: none; } .a:focus-visible { outline: 0 solid red; }")).toEqual([".a", ".a:focus-visible"]);
  expect(problems(".a { outline: none; } .a:focus-visible { outline: 0em solid red; }")).toEqual([".a", ".a:focus-visible"]);
  expect(problems(".a { outline: none; } .a:focus-visible { outline: 2px solid red; outline-width: 0; }")).toEqual([".a", ".a:focus-visible"]);
  expect(problems(".a { outline: none; } .a:focus-visible { outline-style: solid; outline-width: 2px; }")).toEqual([".a"]);
  // A ring with no line style takes the outline away itself.
  expect(problems(".a { outline: none; } .a:focus-visible { outline: var(--ring); }")).toEqual([".a", ".a:focus-visible"]);
  expect(problems(".a { outline: none; } .a:focus-visible { outline: 2px red; }")).toEqual([".a", ".a:focus-visible"]);
  expect(problems(`.a { outline: none; } .b:focus-visible { ${RING} }`)).toEqual([".a"]);
  expect(problems(`:focus-visible { ${RING} } .a { outline: none; }`)).toEqual([".a"]);
  expect(problems(`.a { outline: none; } @media print { .a:focus-visible { ${RING} } }`)).toEqual([".a"]);
  expect(problems(`@media (max-width: 600px) { .a { outline: none; } } @media print { .a:focus-visible { ${RING} } }`)).toEqual(["@media (max-width: 600px); .a"]);
  expect(problems(".a:focus-visible { outline: none; }")).toEqual([".a:focus-visible"]);
  expect(problems(`.a:focus-visible { outline: none; } .a:focus-visible:focus-visible { ${RING} }`)).toEqual([".a:focus-visible"]);
});

test("a removal nested in a style rule needs a ring for the selector it reads as", () => {
  // Behind a paired selector list, a nested removal without a ring.
  expect(problems(`.a, .b { outline: none; } .a:focus-visible, .b:focus-visible { ${RING} } .c { & .d { outline: none; } }`)).toEqual([".c .d"]);
  expect(problems(`.c { & + & { outline: none; } }`)).toEqual([".c + .c"]);
  expect(problems(`.c, .e { & .d { outline: none; } }`)).toEqual([":is(.c, .e) .d"]);
  expect(problems(`.c > .e { & .d { outline: none; } }`)).toEqual([":is(.c > .e) .d"]);
  // Declarations nested in a style rule, after a nested rule or under conditions, take its selector.
  expect(problems(`.c { & .d { color: red; } outline: none; }`)).toEqual([".c"]);
  expect(problems(`.c { @media (max-width: 600px) { outline: none; } }`)).toEqual(["@media (max-width: 600px); .c"]);
  // Paired: a nested ring, or the ring written out at the top level.
  expect(problems(`.c { & .d { outline: none; } & .d:focus-visible { ${RING} } }`)).toEqual([]);
  expect(problems(`.c { & .d { outline: none; } } .c .d:focus-visible { ${RING} }`)).toEqual([]);
  expect(problems(`.c { outline: none; &:focus-visible { ${RING} } }`)).toEqual([]);
  expect(problems(`.c { @media (max-width: 600px) { outline: none; } } .c:focus-visible { ${RING} }`)).toEqual([]);
});

test("the text count reads every removing declaration and nothing else, so one the rules do not hold fails the sheet", () => {
  expect(removalsInText(".a { outline: none; } /* outline: none */ .b { outline-offset: 0; outline-width: 0px } .c { outline: 0em solid; }")).toBe(3);
  expect(removalsInText(".outline:hover { color: red; } .e { --outline: none; --focus-outline-width: 0; outline: 2px solid red; }")).toBe(0);
  expect(removalsInText(".a{outline:0}.b{OUTLINE-STYLE:NONE}")).toBe(2);
  // A shorthand with no line style is counted; `outline:` in a selector or a condition is not a declaration.
  expect(removalsInText(".a { outline: 2px red; } .b { outline: transparent }")).toBe(2);
  expect(removalsInText("a.outline:hover, .outline:focus { color: red; } @supports (outline: 2px red) { .c { color: red; } }")).toBe(0);
  // The `!important` removals of `outline` and `outline-style` are counted again on their own.
  expect(importantRemovalsInText(".a { outline: none !important; outline-style: none ! IMPORTANT } .b { outline-width: 0 !important; outline: 2px solid red !important; } .c { outline: none; }")).toBe(2);
  // Outside a style rule, or given twice in one rule: the parser holds fewer than the text.
  expect(problems(`@keyframes pulse { from { outline: none; } } .a { ${RING} }`)).toEqual(["removals: 1 in the text, 0 in the rules read"]);
  expect(problems(`.a { outline: none; outline: 0; } .a:focus-visible { ${RING} }`)).toEqual(["removals: 2 in the text, 1 in the rules read"]);
  // Behind a paired selector list, a removal in a rule the parser drops.
  expect(problems(`.a, .b { outline: none; } .a:focus-visible, .b:focus-visible { ${RING} } @unknown { .c { outline: none; } }`)).toEqual(["removals: 2 in the text, 1 in the rules read"]);
});

test("every stylesheet under src pairs each outline it removes with a visible focus-visible ring", () => {
  const files = cssFiles();
  expect(files).toEqual(expect.arrayContaining(["styles.css", "flow.css", "create-wallet.css", "design-system/tokens.css"]));
  const removed: string[] = [];
  for (const file of files) {
    const text = fs.readFileSync(new URL(file, src), "utf8");
    expect(problems(text), file).toEqual([]);
    removed.push(...read(parse(text)).removing.map(({ selector }) => `${file} ${selector}`));
  }
  // Calibration: the two removals with a ring at this point are both found.
  expect(removed).toEqual(expect.arrayContaining(["flow.css .flow-panel-heading h2", "create-wallet.css .wallet-welcome h1"]));
});

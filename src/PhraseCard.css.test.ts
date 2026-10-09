// The rules of phrase-grid.css for the phrase card and its cover, read as text from disk: in tests
// Vite loads that stylesheet empty, a `?raw` import of it included (vite.config.ts).
import { expect, test } from "vitest";

/** The part of Node's `fs` module used here (the project has no Node types). */
interface NodeFs {
  readFileSync(path: URL, encoding: "utf8"): string;
}
// Imported by a name held in a variable, which the type checker accepts without type declarations.
const fsModule: string = "node:fs";
const fs: NodeFs = await import(/* @vite-ignore */ fsModule);

const css = fs.readFileSync(new URL("phrase-grid.css", import.meta.url), "utf8").split("\r\n").join("\n");

type Rule = { selectors: string[]; declarations: Map<string, string>; within: string[] };

/** Every style rule of `text`: its selectors, its declarations by property, and the at-rules around it, outermost first. */
function rules(text: string): Rule[] {
  const found: Rule[] = [];
  const open: string[] = [];
  let pending = "";
  for (const char of text.replace(/\/\*[\s\S]*?\*\//g, "")) {
    if (char === "{") { open.push(pending.trim()); pending = ""; }
    else if (char === "}") {
      const prelude = open.pop() ?? "";
      if (!prelude.startsWith("@")) {
        const declarations = new Map<string, string>();
        for (const part of pending.split(";")) {
          const colon = part.indexOf(":");
          if (colon > 0) declarations.set(part.slice(0, colon).trim().toLowerCase(), part.slice(colon + 1).trim());
        }
        found.push({ selectors: prelude.split(",").map(selector => selector.trim()), declarations, within: [...open] });
      }
      pending = "";
    } else pending += char;
  }
  return found;
}

const all = rules(css);
const forPrint = (rule: Rule) => rule.within.some(at => /^@media\s+print$/i.test(at));

test("the stylesheet is read from disk, not as the empty text tests load", () => {
  expect(css).toContain(".phrase-word { -webkit-user-select: none; user-select: none; }");
  expect(all.length).toBeGreaterThan(10);
  expect(all.some(rule => rule.selectors.includes(".phrase-word") && rule.declarations.get("user-select") === "none")).toBe(true);
});

test("the cover's placeholders cannot be selected", () => {
  const placeholder = all.filter(rule => rule.selectors.includes(".phrase-placeholder") && rule.within.length === 0);
  expect(placeholder.length).toBeGreaterThan(0);
  expect(placeholder.some(rule => rule.declarations.get("user-select") === "none" && rule.declarations.get("-webkit-user-select") === "none")).toBe(true);
});

test("print hides the whole card, the cover and the grid, and no rule shows anything again", () => {
  const hidden = all.filter(rule => forPrint(rule) && rule.declarations.get("visibility") === "hidden").flatMap(rule => rule.selectors);
  expect(hidden).toEqual(expect.arrayContaining([".phrase-card", ".phrase-cover", ".phrase-grid"]));
  // Any other visibility, for print or for every medium, could undo the hidden one.
  for (const rule of all.filter(rule => rule.declarations.has("visibility"))) {
    expect(rule.declarations.get("visibility"), rule.selectors.join(", ")).toBe("hidden");
    expect(forPrint(rule), rule.selectors.join(", ")).toBe(true);
  }
});

/** The values each stylesheet that sets the app's colour tokens declares for the custom property `name`. */
function tokenValues(name: string): string[] {
  const sheets = ["styles.css", "design-system/tokens.css", "design-system/adapter.css"];
  return sheets.flatMap(sheet => rules(fs.readFileSync(new URL(sheet, import.meta.url), "utf8")).flatMap(rule => rule.declarations.get(name) ?? []));
}

test("the label and the reminder sit on a panel whose background is the card's own opaque surface", () => {
  const panel = all.filter(rule => rule.selectors.includes(".phrase-cover-panel"));
  expect(panel.some(rule => rule.within.length === 0)).toBe(true);
  // Every background the panel is given is the card's surface token; at least one is given.
  const card = all.find(rule => rule.selectors.includes(".phrase-card") && rule.within.length === 0)!;
  expect(card.declarations.get("background")).toBe("var(--surface-high)");
  const backgrounds = panel.flatMap(rule => ["background", "background-color"].flatMap(property => rule.declarations.get(property) ?? []));
  expect(backgrounds.length).toBeGreaterThan(0);
  for (const value of backgrounds) expect(value).toBe(card.declarations.get("background"));
  // Nothing makes the panel see-through, or lifts it over the button's label.
  for (const rule of panel) for (const property of ["opacity", "background-image", "mix-blend-mode", "z-index"]) expect(rule.declarations.has(property), `${property} of ${rule.selectors.join(", ")}`).toBe(false);
  // The token is an opaque colour in every theme: each value is six hex digits, or a token whose values are.
  const surface = tokenValues("--surface-high");
  const opaque = surface.flatMap(value => /^var\((--[a-z0-9-]+)\)$/.exec(value)?.[1] ?? []).flatMap(tokenValues).concat(surface.filter(value => !value.startsWith("var(")));
  expect(surface.length).toBeGreaterThanOrEqual(3);
  expect(opaque.length).toBeGreaterThanOrEqual(4);
  for (const value of opaque) expect(value).toMatch(/^#[0-9a-f]{6}$/i);
});

test("no rule takes the focus ring away or clips it", () => {
  for (const rule of all) {
    const name = rule.selectors.join(", ");
    for (const property of ["outline", "outline-style"]) expect(rule.declarations.get(property) ?? "", `${property} of ${name}`).not.toMatch(/^(none|0)\b/);
    for (const property of ["overflow", "overflow-x", "overflow-y", "clip-path", "clip"]) expect(rule.declarations.has(property), `${property} of ${name}`).toBe(false);
    expect(rule.declarations.get("contain") ?? "", `contain of ${name}`).not.toMatch(/paint|strict|content/);
  }
});

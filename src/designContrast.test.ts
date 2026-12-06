import { expect, test } from "vitest";
import tokens from "./design-system/tokens.json";

/** The part of Node's `fs` module used here (the project has no Node types). */
interface NodeFs {
  readFileSync(path: URL, encoding: "utf8"): string;
}
// Imported by a name held in a variable, which the type checker accepts without type declarations.
const fsModule: string = "node:fs";
const fs: NodeFs = await import(/* @vite-ignore */ fsModule);

type Theme = Record<string, string>;
const themes = tokens.themes as Record<"dark" | "light", Theme>;

/** What the app's own stylesheet sets over a theme's tokens: `[data-theme="light"] { --ir-color-x: #rrggbb; }`. */
function overrides(theme: string): Theme {
  const css = fs.readFileSync(new URL("./styles.css", import.meta.url), "utf8");
  const found: Theme = {};
  for (const rule of css.matchAll(new RegExp(`\\[data-theme="${theme}"\\]\\s*\\{([^}]*)\\}`, "g"))) {
    for (const declaration of rule[1]!.matchAll(/--ir-color-([a-z-]+):\s*(#[0-9a-fA-F]{6})\s*;/g)) found[declaration[1]!] = declaration[2]!;
  }
  return found;
}

function channel(hex: string, from: number): number {
  const value = parseInt(hex.slice(from, from + 2), 16) / 255;
  return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
}
/** WCAG relative luminance of `#rrggbb` (an alpha part is ignored: only opaque tokens are paired). */
function luminance(hex: string): number {
  return 0.2126 * channel(hex, 1) + 0.7152 * channel(hex, 3) + 0.0722 * channel(hex, 5);
}
function contrast(a: string, b: string): number {
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (high! + 0.05) / (low! + 0.05);
}

/** Text tokens, and the surfaces they sit on, as the app uses them: text on every surface, hovered ones included. */
const TEXT = ["text", "muted", "faint", "accent-text", "danger", "success", "warning"];
const GROUNDS = ["canvas", "surface", "raised", "low", "hover", "field"];

test("the contrast function agrees with known WCAG values", () => {
  expect(contrast("#000000", "#ffffff")).toBeCloseTo(21, 5);
  expect(contrast("#777777", "#ffffff")).toBeCloseTo(4.48, 2);
  expect(contrast("#ffffff", "#ffffff")).toBeCloseTo(1, 5);
});

for (const name of ["dark", "light"] as const) {
  test(`every text token reads at 4.5:1 or more on every surface of the ${name} theme, with the app's own overrides`, () => {
    const theme = { ...themes[name], ...overrides(name) };
    const low: string[] = [];
    for (const foreground of TEXT) for (const ground of GROUNDS) {
      const ratio = contrast(theme[foreground]!, theme[ground]!);
      if (ratio < 4.5) low.push(`${foreground} on ${ground}: ${ratio.toFixed(2)}`);
    }
    expect(low).toEqual([]);
  });
}

test("the light theme's success text is the darkened one, not the design system's 4.46:1 green", () => {
  expect(themes.light.success).toBe("#257550");
  expect(contrast(themes.light.success!, themes.light.canvas!)).toBeLessThan(4.5);
  expect(overrides("light")["success"]).toBe("#1f6a47");
});

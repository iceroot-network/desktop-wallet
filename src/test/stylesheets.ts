// Stylesheets read from disk for tests: in tests Vite loads only the stylesheets vite.config.ts
// names, so the rules of any other sheet are read here and added to the test's document.

/** The part of Node's `fs` module used here (the project has no Node types). */
interface NodeFs {
  readFileSync(path: URL, encoding: "utf8"): string;
}
// Imported by a name held in a variable, which the type checker accepts without type declarations.
const fsModule: string = "node:fs";
const fs: NodeFs = await import(/* @vite-ignore */ fsModule);

/** The src directory, the parent of this file's, which sheets are named from. A variable: Vite rewrites a literal URL. */
const parent: string = "../";
const src = new URL(parent, import.meta.url);

/** Adds the stylesheet `file`, a path under src/, to the document, read from disk. */
export function loadSheet(file: string): CSSStyleSheet {
  const style = document.createElement("style");
  style.textContent = fs.readFileSync(new URL(file, src), "utf8");
  document.head.append(style);
  return style.sheet!;
}

/**
 * The values that the rules of `sheet` declare for `property` on `element`, in rules for the
 * screen or, with `media`, only in `@media` rules whose condition is `media`. jsdom computes no
 * cascade for these properties, so the rules are read directly.
 */
export function declared(sheet: CSSStyleSheet, element: Element, property: string, media = ""): string[] {
  const values: string[] = [];
  const visit = (rules: CSSRuleList, inMedia: string) => {
    for (const rule of Array.from(rules)) {
      if (rule instanceof CSSStyleRule) { if (inMedia === media && element.matches(rule.selectorText)) values.push(rule.style.getPropertyValue(property)); }
      else if (rule instanceof CSSMediaRule) visit(rule.cssRules, rule.media.mediaText);
    }
  };
  visit(sheet.cssRules, "");
  return values.filter(Boolean);
}

export type Medium = "screen" | "print";

/**
 * Whether the rules of an `@media` rule with the list `media` can apply in `medium`: some query
 * names it or `all`, names no media type, or is negated (read as possibly applying).
 */
export function reaches(media: MediaList, medium: Medium): boolean {
  return Array.from(media).some(query => {
    const type = /^(?:only\s+)?([a-z-]+)/i.exec(query)?.[1].toLowerCase();
    return type === undefined || type === "not" || type === "all" || type === medium;
  });
}

/**
 * The values that every rule of `sheets` that can apply in `medium` declares for `property` on
 * `element`: rules at the top level, in `@media` rules that reach the medium, and in other
 * conditional groups (`@supports`, `@container`, `@layer`), read as if their condition held.
 */
export function reachable(sheets: CSSStyleSheet[], element: Element, property: string, medium: Medium): string[] {
  const values: string[] = [];
  const visit = (rules: CSSRuleList) => {
    for (const rule of Array.from(rules)) {
      if (rule instanceof CSSStyleRule) { if (element.matches(rule.selectorText)) values.push(rule.style.getPropertyValue(property)); }
      else if (rule instanceof CSSMediaRule) { if (reaches(rule.media, medium)) visit(rule.cssRules); }
      else if (rule instanceof CSSGroupingRule) visit(rule.cssRules);
    }
  };
  for (const sheet of sheets) visit(sheet.cssRules);
  return values.filter(Boolean);
}

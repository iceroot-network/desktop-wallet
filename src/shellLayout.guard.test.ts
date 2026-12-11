// @vitest-environment jsdom
import { describe, expect, test } from "vitest";
import { loadSheet } from "./test/stylesheets";

// The desktop frame is a fixed-height shell: the window never scrolls, the sidebar's list and the page scroll on their
// own (e2e/sidebar-layout.e2e.ts shows it in a browser at small laptop sizes). jsdom lays nothing out, so the rules
// that make it so are read here, and a change that brings the document scroll back fails.
const sheet = loadSheet("styles.css");

function rule(selector: string, media = ""): CSSStyleDeclaration {
  const found: CSSStyleDeclaration[] = [];
  const visit = (rules: CSSRuleList, inMedia: string) => {
    for (const item of Array.from(rules)) {
      if (item instanceof CSSStyleRule) { if (inMedia === media && item.selectorText === selector) found.push(item.style); }
      else if (item instanceof CSSMediaRule) visit(item.cssRules, item.media.mediaText);
      else if (item instanceof CSSSupportsRule) visit(item.cssRules, inMedia);
    }
  };
  visit(sheet.cssRules, "");
  expect(found.length, `${selector} ${media}`).toBe(1);
  return found[0]!;
}

describe("the app shell", () => {
  test("is as tall as the window and does not let the document scroll", () => {
    const shell = rule(".app-shell");
    expect(shell.getPropertyValue("height")).toMatch(/100d?vh/);
    expect(shell.getPropertyValue("overflow")).toBe("hidden");
    expect(shell.getPropertyValue("min-height")).toBe("");
  });

  test("lets the sidebar be as tall as the window leaves, with no minimum of its own", () => {
    const sidebar = rule(".sidebar");
    expect(sidebar.getPropertyValue("position")).toBe("relative");
    expect(sidebar.getPropertyValue("min-height")).toBe("0px");
    expect(sidebar.getPropertyValue("height")).toBe("");
    expect(rule(".sidebar", "(max-width: 800px)").getPropertyValue("min-height")).toBe("");
  });

  test("scrolls the sidebar's list and the page on their own, and shows the list's scrollbar", () => {
    expect(rule(".sidebar nav").getPropertyValue("overflow-y")).toBe("auto");
    expect(rule(".sidebar nav").getPropertyValue("min-height")).toBe("0px");
    expect(rule(".sidebar nav").getPropertyValue("overscroll-behavior")).toBe("contain");
    expect(rule(".content").getPropertyValue("overflow-y")).toBe("auto");
    for (const name of [".app-main", ".workspace-row", ".content"]) expect(rule(name).getPropertyValue("min-height"), name).toBe("0px");
    const css = sheet.cssRules.length > 0 ? Array.from(sheet.cssRules).map(item => item.cssText).join("\n") : "";
    expect(css).toContain(".sidebar nav::-webkit-scrollbar");
    expect(css).not.toMatch(/\.sidebar nav::-webkit-scrollbar\s*\{\s*display:\s*none/);
    expect(css).not.toMatch(/scrollbar-width:\s*none/);
  });

  test("fades the list's ends, with a chevron, only while items are hidden there", () => {
    expect(rule(".nav-fade").getPropertyValue("pointer-events")).toBe("none");
    expect(rule(".nav-fade").getPropertyValue("opacity")).toBe("0");
    expect(rule(".sidebar-nav[data-more-above] > .nav-fade-top, .sidebar-nav[data-more-below] > .nav-fade-bottom").getPropertyValue("opacity")).toBe("1");
  });

  test("takes less room per item in a short window", () => {
    expect(rule(".nav-link", "(max-height: 820px) and (min-width: 801px)").getPropertyValue("height")).toBe("38px");
    expect(rule(".nav-link", "(max-height: 640px) and (min-width: 801px)").getPropertyValue("height")).toBe("34px");
    expect(rule(".sidebar.is-expanded .nav-label, .sidebar.is-expanded .network-select small", "(max-height: 820px) and (min-width: 801px)").getPropertyValue("display")).toBe("none");
  });
});

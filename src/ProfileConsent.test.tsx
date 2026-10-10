// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Onboarding } from "./ProfileScreens";
// The website capability as text, through Vite's `?raw` import, to check each link lies in its scope.
import websiteText from "../src-tauri/capabilities/website.json?raw";

// In the desktop app a website link goes to the opener plugin; in the browser preview the link opens
// a tab by itself. Both are replaced here.
const bridge = vi.hoisted(() => ({ native: false, openUrl: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => bridge.native, invoke: vi.fn() }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: bridge.openUrl }));

const CONSENT = "By continuing, you agree to IceRoot's Terms of Use and Privacy Notice.";
const HINT = " (opens in your browser)";
const WEBSITE = "https://iceroot.com/";

beforeEach(() => {
  bridge.native = false; bridge.openUrl.mockReset(); bridge.openUrl.mockResolvedValue(undefined);
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
});
afterEach(() => { cleanup(); bridge.native = false; vi.unstubAllGlobals(); });

function renderFirstStep() {
  render(<Onboarding theme="dark" onFinish={async () => {}} onBack={() => {}} />);
}

/**
 * Both consent links, by their accessible names: the approved text and the screen reader hint. The
 * hint's leading space is optional here, since dom-accessibility-api trims it where browsers keep it;
 * the first test checks the hint's exact text.
 */
function consentLinks(): HTMLAnchorElement[] {
  return ["Terms of Use", "Privacy Notice"].map(text => screen.getByRole("link", { name: new RegExp(`^${text} ?\\(opens in your browser\\)$`) }) as HTMLAnchorElement);
}

/** The text an element shows, without the hints only screen readers get. */
function visibleText(element: Element): string {
  const shown = element.cloneNode(true) as Element;
  shown.querySelectorAll(".website-link-hint").forEach(hint => hint.remove());
  return shown.textContent ?? "";
}

/**
 * The values that loaded stylesheet rules declare for `property` on `element`, media rules
 * included; with `state`, only rules for that state (`:hover`, `:focus-visible`) of a selector that
 * matches the element. jsdom computes no cascade for these properties, so the rules are read directly.
 */
function declared(element: Element, property: string, state = ""): string[] {
  const values: string[] = [];
  const matches = (selectorText: string) => selectorText.split(",").map(selector => selector.trim()).some(selector => state
    ? selector.endsWith(state) && element.matches(selector.slice(0, -state.length) || "*")
    : element.matches(selector));
  const visit = (rules: CSSRuleList) => {
    for (const rule of Array.from(rules)) {
      if (rule instanceof CSSStyleRule) { if (matches(rule.selectorText)) values.push(rule.style.getPropertyValue(property)); }
      else if ("cssRules" in rule) visit((rule as CSSGroupingRule).cssRules);
    }
  };
  for (const sheet of Array.from(document.styleSheets)) visit(sheet.cssRules);
  return values.filter(Boolean);
}

test("the first step shows the approved consent line under Continue", () => {
  renderFirstStep();
  const links = consentLinks();
  const line = links[0].closest("p")!;
  expect(links[1].closest("p")).toBe(line);
  expect(visibleText(line)).toBe(CONSENT);
  for (const link of links) expect(link.querySelector(".website-link-hint")?.textContent).toBe(HINT);
  const next = screen.getByRole("button", { name: "Continue" });
  expect(next.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

test("each link points to the address the website capability allows, without opener or referrer", () => {
  const capability = JSON.parse(websiteText) as { permissions: (string | { identifier: string; allow?: { url: string }[] })[] };
  const allowed = capability.permissions.flatMap(permission => typeof permission === "string" ? [] : (permission.allow ?? []).map(entry => entry.url));
  renderFirstStep();
  for (const link of consentLinks()) {
    expect(link.getAttribute("href")).toBe(WEBSITE);
    expect(allowed).toContain(link.getAttribute("href"));
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.rel.split(/\s+/)).toEqual(expect.arrayContaining(["noopener", "noreferrer"]));
  }
});

test("in the desktop app a click hands the address to the default browser, and the wallet page stays", () => {
  bridge.native = true;
  renderFirstStep();
  for (const link of consentLinks()) {
    // `fireEvent` returns false when the default action, following the link, was prevented.
    expect(fireEvent.click(link)).toBe(false);
    expect(bridge.openUrl).toHaveBeenLastCalledWith(WEBSITE);
    expect(fireEvent.contextMenu(link)).toBe(false);
    expect(link.getAttribute("draggable")).toBe("false");
  }
  expect(bridge.openUrl).toHaveBeenCalledTimes(2);
});

test("in the browser preview the link opens a tab by itself", () => {
  renderFirstStep();
  for (const link of consentLinks()) {
    expect(fireEvent.click(link)).toBe(true);
    expect(fireEvent.contextMenu(link)).toBe(true);
    expect(link.getAttribute("draggable")).toBeNull();
  }
  expect(bridge.openUrl).not.toHaveBeenCalled();
});

test("when the browser cannot be opened, the line is followed by the address to visit", async () => {
  bridge.native = true;
  bridge.openUrl.mockRejectedValue(new Error("not allowed"));
  renderFirstStep();
  const [terms] = consentLinks();
  fireEvent.click(terms);
  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toBe(`Could not open your browser. Visit ${WEBSITE} to read it.`);
  expect(terms.closest("p")!.compareDocumentPosition(alert) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

test("a later open that reaches the browser takes the failure away", async () => {
  bridge.native = true;
  bridge.openUrl.mockRejectedValueOnce(new Error("not allowed"));
  renderFirstStep();
  const [terms, privacy] = consentLinks();
  fireEvent.click(terms);
  await screen.findByRole("alert");
  fireEvent.click(privacy);
  await act(async () => {});
  expect(bridge.openUrl).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole("alert")).toBeNull();
});

test("each failed open is shown as a new alert", async () => {
  bridge.native = true;
  bridge.openUrl.mockRejectedValue(new Error("not allowed"));
  renderFirstStep();
  const [terms, privacy] = consentLinks();
  fireEvent.click(terms);
  const first = await screen.findByRole("alert");
  // The new attempt takes the earlier failure away at once, so its own failure is announced again.
  fireEvent.click(privacy);
  expect(screen.queryByRole("alert")).toBeNull();
  const second = await screen.findByRole("alert");
  expect(second).not.toBe(first);
  expect(second.textContent).toBe(`Could not open your browser. Visit ${WEBSITE} to read it.`);
});

test("the links are underlined in the accent text colour, keep it on hover and show a focus ring", () => {
  renderFirstStep();
  const [link] = consentLinks();
  const hint = link.querySelector(".website-link-hint")!;
  // The profile flows' and the website link's stylesheets are loaded in tests (vite.config.ts).
  expect(declared(link, "color")).toContain("var(--ir-color-accent-text)");
  expect(declared(link, "text-decoration")).toContain("underline");
  // A thicker underline marks hover; a lighter colour would fall below 4.5:1 on the light screen.
  expect(declared(link, "text-decoration-thickness", ":hover")).toContain("2px");
  expect(declared(link, "opacity", ":hover")).toEqual([]);
  expect(declared(link, "color", ":hover").every(value => value === "var(--ir-color-accent-text)")).toBe(true);
  expect(declared(link, "outline", ":focus-visible").join(" ")).toMatch(/^2px solid /);
  expect(declared(hint, "position")).toContain("absolute");
  expect(declared(hint, "clip-path")).toContain("inset(50%)");
});

test("the profile name hint on the first step gives no example name", () => {
  renderFirstStep();
  expect(screen.getByLabelText<HTMLInputElement>("Profile name").placeholder).toBe("A name or nickname");
});

// @vitest-environment jsdom
import { afterEach, expect, test } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { RecoveryPhraseLink, type RecoveryPhraseVariant } from "./RecoveryPhraseDialog";

afterEach(() => { cleanup(); });

const TITLE = "What is a recovery phrase?";
const KEYSTORE = [
  "Your recovery phrase, also called a seed phrase, is a list of 24 words, in a fixed order, that gives you access to and control of your IceRoot wallet. Your wallet's keys are created from it, so the words restore the wallet on another device, after it is removed from this device, or if you forget your password.",
  "The password you set in the Password step only unlocks the encrypted copy of your recovery phrase kept on this device. It does not replace the words.",
  "Anyone who has these words has full control of your wallet, on any device and without your password. For example, they can:",
];
const BULLETS = [
  "Send all your funds to any address",
  "Approve transactions in your name",
  "Open the other addresses created from this phrase",
  "Resign your validator for good, if your account is one",
];
const CLOSING = "Keep the words on paper, in order, and offline. Never share them, and never enter them on a website. IceRoot cannot recover them.";

const SESSION = [
  "Your recovery phrase, also called a seed phrase, is a list of 24 words, in a fixed order, that gives you access to and control of your IceRoot wallet. Your wallet's keys are created from it. This wallet does not keep your recovery phrase, so you enter it each time you sign after this session, on this device or another.",
  "Anyone who has these words has full control of your wallet, on any device. For example, they can:",
];

/** The link's accessible name: the words it shows, then the hint only screen readers get. */
const LINK_NAME = "recovery phrase, what is a recovery phrase?";
const HINT = ", what is a recovery phrase?";

/** The link in an intro paragraph of a themed page, with another control beside it. */
function renderLink(theme: "light" | "dark" = "dark", variant: RecoveryPhraseVariant = "keystore") {
  const view = render(<div data-theme={theme}><p>This is your wallet's <RecoveryPhraseLink variant={variant} />.</p><button type="button">Continue</button></div>);
  return { ...view, link: screen.getByRole("button", { name: LINK_NAME }), other: screen.getByRole("button", { name: "Continue" }) };
}

/** The text an element shows, without the hints only screen readers get. */
function visibleText(element: Element): string {
  const shown = element.cloneNode(true) as Element;
  shown.querySelectorAll(".recovery-phrase-link-hint").forEach(hint => hint.remove());
  return shown.textContent ?? "";
}

/**
 * The values that loaded stylesheet rules declare for `property` on `element`; with `state`, only
 * rules for that state of a selector that matches the element. jsdom computes no cascade for these
 * properties, so the rules are read directly (profile-flows.css loads in tests, vite.config.ts).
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

test("the link shows the words 'recovery phrase', and screen readers also hear what it opens", () => {
  const { link } = renderLink();
  const hint = link.querySelector(".recovery-phrase-link-hint")!;
  expect(hint.textContent).toBe(HINT);
  expect(link.lastChild).toBe(hint);
  expect(visibleText(link)).toBe("recovery phrase");
  expect(visibleText(link.closest("p")!)).toBe("This is your wallet's recovery phrase.");
  expect(link.getAttribute("aria-haspopup")).toBe("dialog");
  // Out of sight, but still read: not hidden from the accessibility tree.
  expect(hint.closest("[aria-hidden]")).toBeNull();
  expect(declared(hint, "position")).toContain("absolute");
  expect(declared(hint, "clip-path")).toContain("inset(50%)");
  expect(declared(hint, "display")).toEqual([]);
});

test("the keystore variant says what the phrase is, what the password does and what anyone who has it can do", () => {
  const { link } = renderLink();
  expect(link.getAttribute("type")).toBe("button");
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.click(link);
  const dialog = screen.getByRole("dialog", { name: TITLE });
  expect(dialog.getAttribute("aria-modal")).toBe("true");
  expect([...dialog.querySelectorAll("p")].map(paragraph => paragraph.textContent)).toEqual([...KEYSTORE, CLOSING]);
  expect(within(dialog).getAllByRole("listitem").map(item => item.textContent)).toEqual(BULLETS);
  expect(within(dialog).getAllByRole("button").map(button => button.textContent)).toEqual(["Got it"]);
  // Its whole text is the approved copy: the dialog takes no phrase, so no word of one can be in it.
  expect(dialog.textContent).toBe([TITLE, ...KEYSTORE, ...BULLETS, CLOSING, "Got it"].join(""));
});

test("the session variant says the wallet does not keep the phrase, and names no password", () => {
  const { link } = renderLink("dark", "session");
  fireEvent.click(link);
  const dialog = screen.getByRole("dialog", { name: TITLE });
  expect([...dialog.querySelectorAll("p")].map(paragraph => paragraph.textContent)).toEqual([...SESSION, CLOSING]);
  expect(within(dialog).getAllByRole("listitem").map(item => item.textContent)).toEqual(BULLETS);
  expect(dialog.textContent).toBe([TITLE, ...SESSION, ...BULLETS, CLOSING, "Got it"].join(""));
  expect(dialog.textContent).not.toMatch(/password/i);
});

test("it opens in the page's theme, takes the focus, and leaves the page behind it inert", () => {
  const { link, other } = renderLink("light");
  fireEvent.click(link);
  const dialog = screen.getByRole("dialog", { name: TITLE });
  expect(dialog.closest("[data-theme]")?.getAttribute("data-theme")).toBe("light");
  expect(document.activeElement).toBe(within(dialog).getByRole("heading", { name: TITLE }));
  expect(link.closest("[inert]")).not.toBeNull();
  expect(other.closest("[inert]")).not.toBeNull();
  expect(dialog.closest("[inert]")).toBeNull();
});

test("Got it and Escape close it, and focus returns to the link", () => {
  const { link, other } = renderLink();
  fireEvent.click(link);
  fireEvent.click(screen.getByRole("button", { name: "Got it" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(link);
  expect(link.closest("[inert]")).toBeNull();
  expect(other.closest("[inert]")).toBeNull();

  fireEvent.click(link);
  // Escape closes it wherever focus is.
  (document.activeElement as HTMLElement).blur();
  fireEvent.keyDown(document.body, { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(link);
  expect(link.closest("[inert]")).toBeNull();
});

test("closing it keeps inert what was inert before, and a dialog that goes with its page leaves nothing inert", () => {
  const before = document.body.appendChild(document.createElement("div"));
  before.setAttribute("inert", "");
  try {
    const { link, container, unmount } = renderLink();
    fireEvent.click(link);
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(before.hasAttribute("inert")).toBe(true);

    // The inactivity lock replaces the page while the dialog is open.
    fireEvent.click(link);
    expect(container.hasAttribute("inert")).toBe(true);
    unmount();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(container.hasAttribute("inert")).toBe(false);
    expect(before.hasAttribute("inert")).toBe(true);
  } finally { before.remove(); }
});

test("the link is underlined in the accent text colour, keeps it on hover, shows a focus ring and stays put when pressed", () => {
  const { link } = renderLink();
  expect(declared(link, "color")).toContain("var(--ir-color-accent-text)");
  expect(declared(link, "text-decoration")).toContain("underline");
  // A thicker underline marks hover; a lighter colour would fall below 4.5:1 on the light screen.
  expect(declared(link, "text-decoration-thickness", ":hover")).toContain("2px");
  expect(declared(link, "opacity", ":hover")).toEqual([]);
  expect(declared(link, "color", ":hover").every(value => value === "var(--ir-color-accent-text)")).toBe(true);
  expect(declared(link, "outline", ":focus-visible").join(" ")).toMatch(/^2px solid /);
  expect(declared(link, "outline")).toEqual([]);
  // A word in a sentence does not move down like a pressed button.
  expect(declared(link, "transform", ":active:not(:disabled)")).toContain("none");
});

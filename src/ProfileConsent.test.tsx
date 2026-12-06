// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { Onboarding } from "./ProfileScreens";

const CONSENT = "By continuing, you agree to IceRoot's Terms of Use and Privacy Notice.";
const DOCUMENTS = ["Terms of Use", "Privacy Notice"];
const PAGES = ["https://iceroot.com/terms", "https://iceroot.com/privacy"];
const FIRST_STEP = "What should we call you?";

beforeEach(() => { vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function renderFirstStep(theme: "light" | "dark" = "dark") {
  return render(<Onboarding theme={theme} onFinish={async () => {}} onBack={() => {}} />);
}

/** Both consent buttons, by the document names they show. */
function consentButtons(): HTMLButtonElement[] {
  return DOCUMENTS.map(name => screen.getByRole("button", { name }) as HTMLButtonElement);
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
  const buttons = consentButtons();
  const line = buttons[0].closest("p")!;
  expect(buttons[1].closest("p")).toBe(line);
  expect(line.textContent).toBe(CONSENT);
  const next = screen.getByRole("button", { name: "Continue" });
  expect(next.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

test("each document is a button that opens a dialog, with no address", () => {
  renderFirstStep();
  for (const button of consentButtons()) {
    expect(button.tagName).toBe("BUTTON");
    expect(button.getAttribute("type")).toBe("button");
    expect(button.getAttribute("aria-haspopup")).toBe("dialog");
    expect(button.hasAttribute("href")).toBe(false);
  }
});

test("each button opens a modal dialog named after its words, with a summary, the address of the full text and I agree", () => {
  renderFirstStep();
  for (const [index, button] of consentButtons().entries()) {
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(button);
    const dialog = screen.getByRole("dialog", { name: DOCUMENTS[index] });
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    // Not empty: sentences of the published page, then where the full text is.
    const sentences = within(dialog).getAllByRole("listitem");
    expect(sentences.length).toBeGreaterThan(2);
    for (const sentence of sentences) expect(sentence.textContent!.trim().length).toBeGreaterThan(30);
    expect(within(dialog).getByText(PAGES[index])).toBeTruthy();
    expect(within(dialog).getAllByRole("button").map(item => item.textContent)).toEqual(["Copy address", "I agree"]);
    expect(declared(dialog, "max-width")).toContain("520px");
    fireEvent.click(within(dialog).getByRole("button", { name: "I agree" }));
  }
});

test("the Terms of Use summary says the keys stay with the holder, and the Privacy Notice what stays on the device and what leaves it", () => {
  renderFirstStep();
  const [terms, privacy] = consentButtons();
  fireEvent.click(terms);
  let dialog = screen.getByRole("dialog", { name: "Terms of Use" });
  expect(dialog.textContent).toContain("You control your own keys. We never hold your keys or funds.");
  expect(dialog.textContent).toContain("We cannot recover a lost recovery phrase or password.");
  fireEvent.click(within(dialog).getByRole("button", { name: "I agree" }));
  fireEvent.click(privacy);
  dialog = screen.getByRole("dialog", { name: "Privacy Notice" });
  // What stays on the device.
  expect(dialog.textContent).toContain("never sends your private keys, recovery phrase or password off the device");
  expect(dialog.textContent).toContain("Settings and wallet records are stored locally.");
  // What leaves it: the node requests.
  expect(dialog.textContent).toContain("connect to a network endpoint");
  expect(dialog.textContent).toContain("any signed transactions you submit");
});

test("Copy address puts the page's address on the clipboard and says so", async () => {
  const writeText = vi.fn(async () => {});
  vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
  renderFirstStep();
  const [terms, privacy] = consentButtons();
  fireEvent.click(terms);
  fireEvent.click(screen.getByRole("button", { name: "Copy address" }));
  await screen.findByText("Address copied");
  expect(writeText).toHaveBeenLastCalledWith("https://iceroot.com/terms");
  fireEvent.click(screen.getByRole("button", { name: "I agree" }));
  fireEvent.click(privacy);
  fireEvent.click(screen.getByRole("button", { name: "Copy address" }));
  await screen.findByText("Address copied");
  expect(writeText).toHaveBeenLastCalledWith("https://iceroot.com/privacy");
});

test("opening and closing a document neither submits the form nor changes the step, and the typed name stays", () => {
  renderFirstStep();
  const name = screen.getByLabelText<HTMLInputElement>("Profile name");
  fireEvent.change(name, { target: { value: "Savings" } });
  const submitted = vi.fn();
  name.closest("form")!.addEventListener("submit", submitted);
  const [terms, privacy] = consentButtons();
  fireEvent.click(terms);
  fireEvent.click(screen.getByRole("button", { name: "I agree" }));
  fireEvent.click(privacy);
  fireEvent.keyDown(document.body, { key: "Escape" });
  expect(submitted).not.toHaveBeenCalled();
  expect(screen.getByRole("heading", { name: FIRST_STEP })).toBeTruthy();
  expect(screen.getByLabelText<HTMLInputElement>("Profile name").value).toBe("Savings");
});

test("while a document is open it takes the page's theme and the focus, and leaves the page behind it inert", () => {
  renderFirstStep("light");
  const [terms] = consentButtons();
  const next = screen.getByRole("button", { name: "Continue" });
  fireEvent.click(terms);
  const dialog = screen.getByRole("dialog", { name: "Terms of Use" });
  expect(dialog.closest("[data-theme]")?.getAttribute("data-theme")).toBe("light");
  expect(document.activeElement).toBe(within(dialog).getByRole("heading", { name: "Terms of Use" }));
  expect(terms.closest("[inert]")).not.toBeNull();
  expect(next.closest("[inert]")).not.toBeNull();
  expect(dialog.closest("[inert]")).toBeNull();
});

test("I agree and Escape close a document, and focus returns to its button", () => {
  renderFirstStep();
  const [terms, privacy] = consentButtons();
  fireEvent.click(terms);
  fireEvent.click(screen.getByRole("button", { name: "I agree" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(terms);
  expect(terms.closest("[inert]")).toBeNull();

  fireEvent.click(privacy);
  // Escape closes it wherever focus is.
  (document.activeElement as HTMLElement).blur();
  fireEvent.keyDown(document.body, { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(privacy);
  expect(privacy.closest("[inert]")).toBeNull();
});

test("the first step holds no link to another site, and an open dialog holds none either", () => {
  const { container } = renderFirstStep();
  fireEvent.click(consentButtons()[1]);
  expect(document.body.querySelectorAll("a")).toHaveLength(0);
  fireEvent.click(screen.getByRole("button", { name: "I agree" }));
  expect(screen.queryAllByRole("link")).toEqual([]);
  expect(container.querySelectorAll("a")).toHaveLength(0);
});

test("the consent buttons are underlined in the accent text colour, keep it on hover, show a focus ring and stay put when pressed", () => {
  renderFirstStep();
  const [button] = consentButtons();
  // The profile flows' stylesheet is loaded in tests (vite.config.ts).
  expect(declared(button, "color")).toContain("var(--ir-color-accent-text)");
  expect(declared(button, "text-decoration")).toContain("underline");
  // A thicker underline marks hover; a lighter colour would fall below 4.5:1 on the light screen.
  expect(declared(button, "text-decoration-thickness", ":hover")).toContain("2px");
  expect(declared(button, "opacity", ":hover")).toEqual([]);
  expect(declared(button, "color", ":hover").every(value => value === "var(--ir-color-accent-text)")).toBe(true);
  expect(declared(button, "outline", ":focus-visible").join(" ")).toMatch(/^2px solid /);
  expect(declared(button, "outline")).toEqual([]);
  // A word in a sentence does not move down like a pressed button.
  expect(declared(button, "transform", ":active:not(:disabled)")).toContain("none");
});

test("the profile name hint on the first step gives no example name", () => {
  renderFirstStep();
  expect(screen.getByLabelText<HTMLInputElement>("Profile name").placeholder).toBe("A name or nickname");
});

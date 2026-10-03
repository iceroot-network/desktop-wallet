// @vitest-environment jsdom
import { afterEach, expect, test } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { SendFlow } from "./SendFlow";
import { recordedAddresses, recordedNetwork } from "./test/replay";

afterEach(cleanup);

/**
 * The values that the loaded stylesheet rules matching `element` declare for `property`, media
 * rules included. jsdom computes no cascade for these properties, so the rules are read directly.
 */
function declared(element: Element, property: string): string[] {
  const values: string[] = [];
  const visit = (rules: CSSRuleList) => {
    for (const rule of Array.from(rules)) {
      if (rule instanceof CSSStyleRule) { if (element.matches(rule.selectorText)) values.push(rule.style.getPropertyValue(property)); }
      else if ("cssRules" in rule) visit((rule as CSSGroupingRule).cssRules);
    }
  };
  for (const sheet of Array.from(document.styleSheets)) visit(sheet.cssRules);
  return values.filter(Boolean);
}

test("the recipient picker shows each contact's full address, never cut off", async () => {
  const { net } = await recordedNetwork();
  const [own, friend] = recordedAddresses();
  // The send flow's stylesheet is loaded in tests (vite.config.ts), so its rules can be read.
  const loaded = Array.from(document.styleSheets).flatMap(sheet => Array.from(sheet.cssRules)).some(rule => rule instanceof CSSStyleRule && rule.selectorText.includes(".contact-picker"));
  expect(loaded).toBe(true);
  {
    render(<SendFlow profileId="profile" selected={{ id: "wallet", name: "Main", kind: "phrase", address: own, index: 0, createdAt: "2026-01-01" }} contacts={[{ id: "contact", name: "Friend", address: friend, note: "" }]} privateMode={false} net={net} onChanged={async () => {}} onExit={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "Choose from contacts" }));
    const shown = screen.getByText(friend);
    expect(shown.textContent).toBe(friend);
    expect(declared(shown, "text-overflow")).not.toContain("ellipsis");
    expect(declared(shown, "white-space")).not.toContain("nowrap");
  }
});

// @vitest-environment jsdom
import { afterEach, expect, test } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { Mnemonic } from "@iceroot-network/sdk";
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
  render(<SendFlow profileId="profile" selected={{ id: "wallet", name: "Main", kind: "phrase", address: own, index: 0, createdAt: "2026-01-01" }} contacts={[{ id: "contact", name: "Friend", address: friend, note: "" }]} privateMode={false} net={net} onChanged={async () => {}} onExit={() => {}} />);
  fireEvent.click(screen.getByRole("button", { name: "Choose from contacts" }));
  const shown = screen.getByText(friend);
  expect(shown.textContent).toBe(friend);
  expect(declared(shown, "text-overflow")).not.toContain("ellipsis");
  expect(declared(shown, "white-space")).not.toContain("nowrap");
});

test("the review counts the recipients the draft on screen pays, for one and for several", async () => {
  const { net } = await recordedNetwork();
  const [first, second] = recordedAddresses();
  // A new account, released at once: the flow builds from its public key.
  const account = net.keys.fromPhrase(Mnemonic.generate());
  const wallet = { id: "wallet", name: "Main", kind: "phrase" as const, address: account.address, publicKey: account.publicKey, index: 0, createdAt: "2026-01-01" };
  account.release();
  render(<SendFlow profileId="profile" selected={wallet} contacts={[]} privateMode={false} net={net} onChanged={async () => {}} onExit={() => {}} />);
  /** The review's count of recipients, as it reads. */
  const stated = () => screen.getByText(/ one transaction$/).textContent;
  /** The recipients the draft on screen pays: its "Send" lines in what is signed. */
  const paid = () => within(screen.getByRole("list", { name: "What you sign" })).getAllByRole("listitem").filter(item => item.textContent?.startsWith("Send ")).length;

  fireEvent.change(screen.getByLabelText("Recipient address"), { target: { value: first } });
  fireEvent.change(screen.getByLabelText(`Amount in ${net.token.symbol}`), { target: { value: "1" } });
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  await screen.findByRole("list", { name: "What you sign" });
  expect([stated(), paid()]).toEqual(["1 recipient · one transaction", 1]);

  fireEvent.click(screen.getByRole("button", { name: "Edit details" }));
  fireEvent.click(screen.getByRole("button", { name: "Multiple recipients" }));
  [first, second].forEach((address, index) => {
    fireEvent.change(screen.getByLabelText(`Recipient ${index + 1}`), { target: { value: address } });
    fireEvent.change(screen.getByLabelText(`Amount ${index + 1}`), { target: { value: "1" } });
  });
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  await screen.findByRole("list", { name: "What you sign" });
  expect([stated(), paid()]).toEqual(["2 recipients · one transaction", 2]);
});

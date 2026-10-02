// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { NoWalletOverlay, assetsCopy } from "./NoWallet";

afterEach(cleanup);

test("the offer's steps take the focus with them, so a keyboard user lands on each new step", () => {
  const onTrack = vi.fn();
  render(<NoWalletOverlay name="Test" copy={assetsCopy} onCreate={() => {}} onImport={() => {}} onTrack={onTrack}><p>Page</p></NoWalletOverlay>);
  const track = screen.getByRole("button", { name: /Track a wallet instead/ });
  track.focus();
  fireEvent.click(track);
  expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Track a wallet's assets" }));

  fireEvent.click(screen.getByRole("button", { name: "Back" }));
  expect(document.activeElement).toBe(screen.getByRole("button", { name: /Track a wallet instead/ }));

  fireEvent.click(screen.getByRole("button", { name: /Track a wallet instead/ }));
  fireEvent.click(screen.getByRole("button", { name: /Continue/ }));
  expect(onTrack).toHaveBeenCalledOnce();
});

test("the page behind the offer takes no input and is hidden from assistive technology", () => {
  render(<NoWalletOverlay name="Test" copy={assetsCopy} onCreate={() => {}} onImport={() => {}}><button type="button">Behind</button></NoWalletOverlay>);
  const behind = document.querySelector(".no-wallet-behind")!;
  expect(behind.hasAttribute("inert")).toBe(true);
  expect(behind.getAttribute("aria-hidden")).toBe("true");
  // Without a tracking handler, the page offers no tracking.
  expect(screen.queryByRole("button", { name: /Track a wallet instead/ })).toBeNull();
});

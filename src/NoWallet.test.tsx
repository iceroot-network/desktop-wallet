// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { EmptyWalletCard, SigningWalletPrompt, assetsCopy, overviewCopy } from "./NoWallet";
import type { WalletReference } from "./storage";
import { declared, loadSheet } from "./test/stylesheets";

afterEach(cleanup);

test("EmptyWalletCard renders inline without hiding or blurring the page and wires Create, Import, and Track", () => {
  const onCreate = vi.fn();
  const onImport = vi.fn();
  const onTrack = vi.fn();
  render(<EmptyWalletCard name="Test" copy={overviewCopy} onCreate={onCreate} onImport={onImport} onTrack={onTrack} />);
  expect(document.querySelector(".no-wallet-behind")).toBeNull();
  expect(screen.getByText("Hello, Test.")).toBeTruthy();
  expect(screen.getByRole("heading", { name: "You haven't added a wallet yet" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Create wallet" }));
  fireEvent.click(screen.getByRole("button", { name: "Import wallet" }));
  fireEvent.click(screen.getByRole("button", { name: "Track wallet" }));
  expect(onCreate).toHaveBeenCalledOnce();
  expect(onImport).toHaveBeenCalledOnce();
  expect(onTrack).toHaveBeenCalledOnce();
});

test("EmptyWalletCard renders page-specific copy and optional status notice", () => {
  render(<EmptyWalletCard name="Test" copy={assetsCopy} notice="Ready when you are." onCreate={() => {}} onImport={() => {}} onTrack={() => {}} />);
  expect(screen.getByRole("heading", { name: "Your assets will appear here" })).toBeTruthy();
  expect(screen.getByRole("status").textContent).toBe("Ready when you are.");
});

test("long wallet names wrap in the view-only heading and signing wallet choices", () => {
  const name = "W".repeat(78);
  const select = vi.fn();
  const wallet: WalletReference = { id: "main", name, kind: "phrase", address: "sample", index: 0, createdAt: "2026-01-01" };
  render(<SigningWalletPrompt trackedWalletName={name} actionLabel="send ROOT" signingWallets={[wallet]}
    onSelectWallet={select} onCreate={vi.fn()} onImport={vi.fn()} />);
  const sheet = loadSheet("no-wallet.css");
  const heading = screen.getByRole("heading", { name: name + " is view-only" });
  const button = screen.getByRole("button", { name: "Use " + name });
  expect(declared(sheet, heading, "overflow-wrap")).toContain("anywhere");
  expect(declared(sheet, button, "white-space")).toContain("normal");
  expect(declared(sheet, button, "overflow-wrap")).toContain("anywhere");
  fireEvent.click(button);
  expect(select).toHaveBeenCalledWith(wallet.id);
});

test("SigningWalletPrompt offers a quick switcher when signing wallets exist and Create/Import actions", () => {
  const onCreate = vi.fn();
  const onImport = vi.fn();
  const onSelectWallet = vi.fn();
  const signingWallets: WalletReference[] = [
    { id: "main-1", name: "Main wallet", kind: "phrase", address: "tice1main", index: 0, createdAt: "2026-01-01" },
    { id: "main-2", name: "Savings", kind: "phrase", address: "tice1save", index: 1, createdAt: "2026-01-01" },
  ];
  render(
    <SigningWalletPrompt
      trackedWalletName="Watch only"
      actionLabel="send ROOT"
      signingWallets={signingWallets}
      onSelectWallet={onSelectWallet}
      onCreate={onCreate}
      onImport={onImport}
    />
  );
  expect(screen.getByRole("heading", { name: "Watch only is view-only" })).toBeTruthy();
  expect(screen.getByText(/Switch to a signing wallet, or create or import one to send ROOT\./)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Use Main wallet" }));
  expect(onSelectWallet).toHaveBeenCalledWith("main-1");
  fireEvent.click(screen.getByRole("button", { name: "Create wallet" }));
  fireEvent.click(screen.getByRole("button", { name: "Import wallet" }));
  expect(onCreate).toHaveBeenCalledOnce();
  expect(onImport).toHaveBeenCalledOnce();
});

// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { Network } from "./chainTypes";
import { Onboarding } from "./ProfileScreens";
import { ZeroBalanceNote } from "./WalletPages";
import type { WalletView } from "./walletData";
import { PUBLIC_PAGES } from "./publicPages";
import { TEST_ROOT_URL } from "./testRoot";
import { PUBLIC_PAGE_NAMES, canOpenPages, openPublicPage } from "./openPage";
import { recordedNetwork } from "./test/replay";
import rustText from "../src-tauri/src/lib.rs?raw";
import openPageText from "./openPage.ts?raw";
import capabilityText from "../src-tauri/capabilities/main.json?raw";

// The desktop app's native side, replaced: `native` says whether the page believes it runs inside the app.
const native = vi.hoisted(() => ({ inApp: true, invoke: vi.fn(async (_command: string, _args?: unknown): Promise<unknown> => undefined) }));
vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => native.inApp, invoke: native.invoke }));

beforeEach(() => {
  native.inApp = true;
  native.invoke.mockReset();
  native.invoke.mockResolvedValue(undefined);
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

/** Opens the consent document the button with this name shows, on the first step of a new profile. */
function openDocument(name: "Terms of Use" | "Privacy Notice") {
  render(<Onboarding theme="dark" onFinish={async () => {}} onBack={() => {}} />);
  fireEvent.click(screen.getByRole("button", { name }));
  return screen.getByRole("dialog", { name });
}

test("outside the app nothing opens and the native command is never called", async () => {
  native.inApp = false;
  expect(canOpenPages()).toBe(false);
  expect(await openPublicPage("terms")).toEqual({ opened: false, reason: "Only the desktop app opens pages." });
  expect(native.invoke).not.toHaveBeenCalled();
});

test("inside the app a page is opened by its name alone, and a refusal comes back as its reason", async () => {
  expect(canOpenPages()).toBe(true);
  for (const page of PUBLIC_PAGE_NAMES) {
    expect(await openPublicPage(page)).toEqual({ opened: true });
    expect(native.invoke).toHaveBeenLastCalledWith("open_public_page", { page });
  }
  native.invoke.mockRejectedValueOnce("This page is not available yet.");
  expect(await openPublicPage("test-root")).toEqual({ opened: false, reason: "This page is not available yet." });
});

test("the page code holds one native call, with a page name, and no address or opener plugin", () => {
  expect(openPageText.match(/invoke\(/g)).toHaveLength(1);
  expect(openPageText).toContain('invoke("open_public_page", { page })');
  expect(openPageText).not.toMatch(/https?:\/\/(?!tauri)/);
  expect(openPageText).not.toMatch(/plugin-opener|window\.open|location\.href|<a /);
  // The main capability grants no opener permission: the commands of that plugin are not reachable.
  expect(capabilityText).not.toMatch(/opener/i);
});

test("the names and addresses of the pages are the same on the native side as here", () => {
  // The native enum's variants, in kebab-case, are the names the page sends.
  const enumBody = /enum PublicPage \{([^}]*)\}/.exec(rustText)![1]!;
  const variants = enumBody.split(",").map(item => item.trim()).filter(Boolean).map(item => item.replace(/([a-z])([A-Z])/g, "$1-$2").toLowerCase());
  expect(variants).toEqual([...PUBLIC_PAGE_NAMES]);
  expect(/#\[serde\(rename_all = "kebab-case"\)\]\s*enum PublicPage/.test(rustText)).toBe(true);
  // The displayed addresses match the pages the command opens.
  expect(/PublicPage::Terms => Some\("([^"]+)"\)/.exec(rustText)![1]).toBe(PUBLIC_PAGES.terms);
  expect(/PublicPage::Privacy => Some\("([^"]+)"\)/.exec(rustText)![1]).toBe(PUBLIC_PAGES.privacy);
  expect(/PublicPage::ValidatorGuide =>\s*(?:\{\s*)?Some\("([^"]+)"\)/.exec(rustText)![1]).toBe(PUBLIC_PAGES.validatorGuide);
  expect(/PublicPage::ValidatorSetup =>\s*(?:\{\s*)?Some\("([^"]+)"\)/.exec(rustText)![1]).toBe(PUBLIC_PAGES.validatorSetup);
  expect(/PublicPage::ValidatorFirstBlock =>\s*(?:\{\s*)?Some\("([^"]+)"\)/.exec(rustText)![1]).toBe(PUBLIC_PAGES.validatorFirstBlock);
  // The test ROOT page is held on both sides until it is decided; set it in both in one change.
  const held = /const TEST_ROOT_ADDRESS: Option<&str> = (None|Some\("([^"]+)"\));/.exec(rustText)!;
  expect(held[2] ?? null).toBe(TEST_ROOT_URL);
});

test("in the app each consent dialog offers Open in browser before Copy address, and opens its own page by name", async () => {
  for (const [name, page] of [["Terms of Use", "terms"], ["Privacy Notice", "privacy"]] as const) {
    native.invoke.mockClear();
    const dialog = openDocument(name);
    expect(within(dialog).getAllByRole("button").map(item => item.textContent)).toEqual(["Open in browser", "Copy address", "I agree"]);
    expect(dialog.textContent).toContain("Open it in your browser, or copy the address.");
    fireEvent.click(within(dialog).getByRole("button", { name: "Open in browser" }));
    expect(await within(dialog).findByText("Opened in your browser")).toBeTruthy();
    expect(native.invoke).toHaveBeenCalledTimes(1);
    expect(native.invoke).toHaveBeenCalledWith("open_public_page", { page });
    cleanup();
  }
});

test("when the browser cannot be opened the dialog says so and Copy address still works", async () => {
  const writeText = vi.fn(async () => {});
  vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
  native.invoke.mockRejectedValue("The page could not be opened in your browser.");
  const dialog = openDocument("Terms of Use");
  fireEvent.click(within(dialog).getByRole("button", { name: "Open in browser" }));
  expect(await within(dialog).findByText("Your browser could not be opened. Copy the address instead.")).toBeTruthy();
  fireEvent.click(within(dialog).getByRole("button", { name: "Copy address" }));
  expect(await within(dialog).findByText("Address copied")).toBeTruthy();
  expect(writeText).toHaveBeenLastCalledWith(PUBLIC_PAGES.terms);
});

test("outside the app the dialog keeps its old words and only Copy address", () => {
  native.inApp = false;
  const dialog = openDocument("Privacy Notice");
  expect(within(dialog).getAllByRole("button").map(item => item.textContent)).toEqual(["Copy address", "I agree"]);
  expect(dialog.textContent).toContain("This wallet opens no web page: copy the address into your browser to read it.");
});

const wallet = { balance: 0n } as unknown as WalletView;
let net: Network;
const testnet = (): Network => ({ ...net, chain: { ...net.chain, name: "devnet" } });

test("the zero-balance line opens the test ROOT page by its name once an address is set, and keeps the address to copy", async () => {
  ({ net } = await recordedNetwork());
  const url = "https://iceroot.example/test-root";
  const { container } = render(<ZeroBalanceNote net={testnet()} wallet={wallet} url={url} />);
  expect(container.querySelector("code")!.textContent).toBe(url);
  fireEvent.click(screen.getByRole("button", { name: "Open in browser" }));
  await vi.waitFor(() => expect(native.invoke).toHaveBeenCalledWith("open_public_page", { page: "test-root" }));
  expect(container.textContent).not.toContain("could not be opened");
  native.invoke.mockRejectedValueOnce("This page is not available yet.");
  fireEvent.click(screen.getByRole("button", { name: "Open in browser" }));
  expect(await screen.findByText(/Your browser could not be opened\. Copy the address instead\./)).toBeTruthy();
  expect(container.querySelector("code")!.textContent).toBe(url);
});

test("the zero-balance line has no Open button while the page is held, or outside the app", async () => {
  ({ net } = await recordedNetwork());
  const held = render(<ZeroBalanceNote net={testnet()} wallet={wallet} />);
  expect(held.container.textContent).toBe("This wallet holds no test ROOT yet.");
  expect(screen.queryByRole("button", { name: "Open in browser" })).toBeNull();
  held.unmount();
  native.inApp = false;
  render(<ZeroBalanceNote net={testnet()} wallet={wallet} url="https://iceroot.example/test-root" />);
  expect(screen.queryByRole("button", { name: "Open in browser" })).toBeNull();
});

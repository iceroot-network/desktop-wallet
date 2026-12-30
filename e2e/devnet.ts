// Shared by the devnet read run: what the run is told, how the page reaches the node, and the steps
// a holder takes. Nothing here starts a process; `playwright.config.ts` serves the built app.
import { expect, type APIRequestContext, type Page, type Route } from "@playwright/test";
import { readFileSync } from "node:fs";

function needed(name: string, value: string | undefined): string {
  if (!value) throw new Error(`devnet read run: set ${name} (see scripts/e2e-devnet.sh)`);
  return value;
}

/** The first devnet, from the environment: relay and indexer as host:port, and a funded public address. */
export function devnetFromEnv() {
  const relay = needed("E2E_RELAY", process.env.E2E_RELAY);
  const split = /^(.+):(\d+)$/.exec(relay);
  if (!split) throw new Error("E2E_RELAY must be host:port");
  const indexer = process.env.E2E_INDEXER || `${split[1]}:${Number(split[2]) + 1}`;
  let address = process.env.E2E_ADDRESS;
  if (!address && process.env.E2E_WALLETS) address = JSON.parse(readFileSync(process.env.E2E_WALLETS, "utf8")).accounts?.[0]?.address;
  return { relay, indexer, address: needed("E2E_ADDRESS (or E2E_WALLETS)", address) };
}
export type Devnet = ReturnType<typeof devnetFromEnv>;

/**
 * Whether the app must flag the configured node as "not encrypted": the relay or the indexer is plain http
 * (no https:// prefix) to a host that is not this machine (localhost, 127.x.x.x, ::1), as the app itself decides.
 */
export function expectsUnencryptedNote(net: Devnet): boolean {
  return [net.relay, net.indexer].some(address => {
    if (/^https:\/\//i.test(address)) return false;
    const host = address.replace(/^http:\/\//i, "").replace(/\/.*$/, "").replace(/:\d+$/, "").replace(/^\[(.*)\]$/, "$1");
    return !(host === "localhost" || /^127(\.\d{1,3}){3}$/.test(host) || host === "::1");
  });
}

/** A host name the page is given for the node in the banner test; the page's requests to it are served by the real node. */
export const ALIAS_HOST = "devnet.example";

type Options = {
  /** Rewrites every answer's chain id, as a node of another chain would answer. */
  chainId?: { from: number; to: number };
};

/**
 * Serves the page's node requests. The page is a browser here, not the app, so its requests leave
 * through `fetch` and the node answers without CORS headers: each request is made by the test and
 * handed back with them. Requests to `ALIAS_HOST` go to the real node of the same port.
 */
export async function serveNode(page: Page, net: Devnet, options: Options = {}) {
  const ports = new Map<number, string>([[Number(net.relay.split(":").pop()), net.relay], [Number(net.indexer.split(":").pop()), net.indexer]]);
  const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "content-type, accept", "access-control-allow-methods": "POST, OPTIONS" };
  const seen: string[] = [];
  await page.route(url => /\/api\//.test(url.pathname) && url.port !== new URL(page.url() || "http://127.0.0.1").port, async (route: Route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
    expect(request.postDataJSON(), "the unconfigured devnet does not accept a history version").not.toHaveProperty("history_version");
    const url = new URL(request.url());
    seen.push(`${url.hostname}:${url.port}${url.pathname}`);
    const real = url.hostname === ALIAS_HOST ? ports.get(Number(url.port)) : null;
    try {
      const answer = await route.fetch(real ? { url: `http://${real}${url.pathname}` } : {});
      let body = await answer.text();
      if (options.chainId) body = body.replaceAll(new RegExp(`("chain_id"\\s*:\\s*)${options.chainId.from}\\b`, "g"), `$1${options.chainId.to}`);
      await route.fulfill({ status: answer.status(), headers: { ...answer.headers(), ...cors }, body });
    } catch (error) {
      // A poll still in flight when the test ends has no one to answer: its page or context is closing and Playwright
      // has disposed the response. Any other failure of the route is real.
      if (!page.isClosed() && !/disposed|has been closed/i.test(String(error))) throw error;
    }
  });
  return seen;
}

/** The node's own answer to one route, read by the test, for what the pages must show. */
export async function ask(request: APIRequestContext, base: string, route: string, body: unknown) {
  const answer = await request.post(`http://${base}/api${route}`, { data: { network_identifier: { blockchain: "iceroot", network: "devnet" }, ...(body as object) } });
  expect(answer.status(), `${route} answers 200`).toBe(200);
  return await answer.json();
}

/** 33947999931750000000000000 with 18 decimals reads as "33,947,999.93175". */
export function formatRoot(units: string): string {
  const whole = BigInt(units) / 10n ** 18n;
  const fraction = (BigInt(units) % 10n ** 18n).toString().padStart(18, "0").replace(/0+$/, "");
  return `${whole.toLocaleString("en")}${fraction ? `.${fraction}` : ""}`;
}

/** Devnet fixtures enter a custom node. Start with the device preference enabled for setup only. */
export async function startProfile(page: Page, name = "Tester", devMode = true) {
  await page.goto("/");
  await page.getByRole("button", { name: "Create profile" }).click();
  // Wait for the step heading to take focus before WebKit fills the profile name.
  await expect(page.getByRole("heading", { name: "Profile", exact: true, level: 2 })).toBeFocused();
  await page.getByRole("textbox").first().fill(name);
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByRole("heading", { name: "Select network." })).toBeVisible();
  const mode = page.getByRole("switch", { name: "Dev mode" });
  if (devMode && await mode.getAttribute("aria-checked") === "false") await mode.click();
  await expect(mode).toHaveAttribute("aria-checked", String(devMode));
}

/** On the Network step: choose Custom, type the node (and indexer) address, read the node. */
export async function checkNode(page: Page, relay: string, indexer: string) {
  await page.getByRole("radio", { name: /^Custom/ }).click();
  await page.getByRole("textbox", { name: /^Node address/ }).fill(relay);
  await page.getByRole("textbox", { name: /^Indexer address/ }).fill(indexer);
  await page.getByRole("button", { name: "Check connection" }).click();
}

/** Default profile password used by the automated devnet flows. */
export const TEST_PROFILE_PASSWORD = "a long test password 2026";

/** Confirm the network step, set the profile password, and create the encrypted profile vault. */
export async function completeProfilePassword(page: Page, password = TEST_PROFILE_PASSWORD) {
  await page.getByRole("button", { name: "Continue" }).click();
  // Wait for the new step's heading to take focus before WebKit fills the first field.
  await expect(page.getByRole("heading", { name: "Password & create", level: 2 })).toBeFocused();
  await page.getByLabel(/^Profile password/).fill(password);
  await page.getByLabel(/^Confirm profile password/).fill(password);
  await page.getByRole("checkbox").check();
  await page.getByRole("button", { name: /^Create profile/ }).click();
  await expect(page.getByRole("heading", { name: "Overview", level: 1 })).toBeVisible({ timeout: 30_000 });
  // Restore the normal sidebar, including on compact screens where the control is offscreen.
  await page.locator("button.dev-mode-switch").evaluate(button => {
    if (button.getAttribute("aria-checked") === "true") (button as HTMLButtonElement).click();
  });
}

/** Select a locked profile on the chooser and unlock it with its profile password. */
export async function unlockProfile(page: Page, name: string, password = TEST_PROFILE_PASSWORD) {
  await page.getByRole("button", { name: new RegExp(name) }).first().click();
  await page.getByLabel(/^Profile password/).fill(password);
  await page.getByRole("button", { name: "Unlock profile" }).click();
}

/** Confirm the node, create the profile with a password, and follow `address` through the Track a wallet flow. */
export async function finishProfileAndTrack(page: Page, address: string, password = TEST_PROFILE_PASSWORD) {
  await completeProfilePassword(page, password);
  await page.getByRole("button", { name: "Notifications", exact: true }).first().click();
  await page.getByRole("button", { name: /Track a wallet/ }).first().click();
  await page.getByRole("button", { name: /Continue/ }).click();
  await expect(page.getByRole("heading", { name: "Name and address", level: 2 })).toBeFocused();
  await page.getByLabel("Wallet name").fill("Funded");
  await page.getByRole("textbox", { name: /^Address\b/ }).fill(address);
  await page.getByRole("button", { name: /Continue/ }).click();
  await page.getByLabel("Minimum").fill("0.1");
  await page.getByRole("button", { name: "Save settings" }).click();
  await expect(page.getByText("Tracking Funded.")).toBeVisible();
}

/** The sidebar contains only destinations that do not require a specific wallet. */
export async function openPage(page: Page, name: "Overview" | "Wallets" | "Contacts" | "Validators") {
  const nav = page.getByRole("navigation", { name: "Main navigation" });
  await nav.getByRole("button", { name, exact: true }).click();
  await expect(page.getByRole("heading", { name, level: 1, exact: true })).toBeVisible();
}

/** Each test profile holds a single signing or tracked wallet. */
export async function openWalletDetails(page: Page) {
  await openPage(page, "Wallets");
  await page.locator(".wallet-card").click();
  const detail = page.locator(".wallet-detail-shell");
  await expect(detail).toBeVisible();
  return detail;
}

export async function openWalletAction(page: Page, name: "Send" | "Receive" | "Validator dashboard" | "Validator profile") {
  const detail = await openWalletDetails(page);
  if (name === "Send" || name === "Receive") {
    await detail.locator(".wallet-band-actions").getByRole("button", { name, exact: true }).click();
  } else {
    await detail.getByRole("button", { name: "More wallet actions" }).click();
    await detail.getByRole("button", { name, exact: true }).click({ timeout: 30_000 });
  }
}

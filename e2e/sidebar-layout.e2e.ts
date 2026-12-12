// The app shell at the sizes of small laptops: the window does not scroll, the sidebar's list scrolls on its own with a
// scrollbar and the fades that say more items follow, the page scrolls on its own, the page's item is brought into view,
// the keyboard reaches every item, and validator tools open from the tracked wallet. The node answers come from
// src/test recordings served by this file. No devnet or E2E_RELAY is needed. Screenshots go to E2E_SHOTS (default test-results/layout).
import { expect, test, type Page } from "@playwright/test";
import { mkdirSync, readFileSync } from "node:fs";
import { bridgeSent, installBridge } from "./mockBridge";
import { checkNode, completeProfilePassword, finishProfileAndTrack, openPage, openWalletAction, openWalletDetails, startProfile } from "./devnet";

const recording = (name: string) => JSON.parse(readFileSync(new URL(`../src/test/${name}.json`, import.meta.url), "utf8"));
const heartwood = recording("heartwood-answers");
const validators = recording("validator-answers");
const listed = heartwood.validators.validators[1];
const shots = process.env.E2E_SHOTS ?? "test-results/layout";
mkdirSync(shots, { recursive: true });

/** The recorded answers for the node's routes, with the account of `listed` a registered validator. */
async function serveRecorded(page: Page, vote: { validator: string; basis_points: number }[] = []) {
  const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "content-type, accept", "access-control-allow-methods": "POST, OPTIONS" };
  const table: Record<string, (body: Record<string, any>) => unknown> = {
    "/network/list": () => heartwood.list,
    "/network/configuration": () => heartwood.configuration,
    "/network/status": () => heartwood.status,
    "/indexer/status": () => heartwood.indexerStatus,
    "/account/balance": () => heartwood.balance,
    "/account/details": body => body.account_identifier?.address === listed.address
      ? { ...heartwood.details, address: listed.address, validator: { name: listed.name, status: "active" }, ever_validator: true } : { ...heartwood.details, vote },
    "/search/transactions": () => heartwood.history,
    "/search/blocks": () => heartwood.blocks,
    "/validator/list": () => heartwood.validators,
    "/validator": () => ({ ...validators.seated.record, validator: { ...validators.seated.record.validator, name: listed.name, address: listed.address } }),
    "/finality/validator": () => validators.seated.seat,
  };
  await page.route(url => /\/api\//.test(url.pathname) && url.port !== new URL(page.url() || "http://127.0.0.1").port, async route => {
    const request = route.request();
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
    const answer = table[new URL(request.url()).pathname.replace(/^.*\/api/, "")];
    if (!answer) return route.fulfill({ status: 404, headers: cors, body: "{}" });
    return route.fulfill({ status: 200, headers: { ...cors, "content-type": "application/json" }, body: JSON.stringify(answer(request.postDataJSON() ?? {})) });
  });
}

async function openWallet(page: Page) {
  await serveRecorded(page);
  await startProfile(page);
  await checkNode(page, "127.0.0.1:27669", "127.0.0.1:28670");
  await finishProfileAndTrack(page, listed.address);
  await openPage(page, "Overview");
  await expect(page.getByRole("button", { name: /^(Send|Receive|Vote|Start voting|Change Vote)$/ })).toHaveCount(0);
  await expect.poll(() => menuItems(page)).toEqual(destinations);
}

const destinations = ["Overview", "Wallets", "Contacts", "Validators"];
const menuItems = (page: Page) => page.locator("nav[aria-label='Main navigation'] button")
  .evaluateAll(buttons => buttons.map(button => button.getAttribute("aria-label")));

/** The shorter menu normally fits. Constrain just its viewport to exercise the overflow fallback. */
async function limitMenu(page: Page) {
  await page.locator(".sidebar-nav").evaluate(wrap => { wrap.style.maxHeight = "110px"; });
  await expect.poll(async () => (await measure(page)).more.below).toBe(true);
}

/** Where the shell's scrollers stand. */
async function measure(page: Page) {
  return await page.evaluate(() => {
    const nav = document.querySelector("nav[aria-label='Main navigation']") as HTMLElement;
    const content = document.querySelector("main.content") as HTMLElement;
    const sidebar = document.querySelector(".sidebar") as HTMLElement;
    const wrap = document.querySelector(".sidebar-nav") as HTMLElement;
    const root = document.scrollingElement as HTMLElement;
    return {
      innerHeight: window.innerHeight, innerWidth: window.innerWidth,
      documentScrollable: root.scrollHeight > root.clientHeight || root.scrollWidth > root.clientWidth,
      sidebarBottom: sidebar.getBoundingClientRect().bottom,
      nav: { top: nav.scrollTop, client: nav.clientHeight, scroll: nav.scrollHeight, overflowY: getComputedStyle(nav).overflowY },
      more: { above: wrap.hasAttribute("data-more-above"), below: wrap.hasAttribute("data-more-below") },
      content: { top: content.scrollTop, client: content.clientHeight, scroll: content.scrollHeight },
      scrollY: window.scrollY,
    };
  });
}

/** Whether the item named `name` lies fully inside the visible part of the sidebar's list. */
async function itemShown(page: Page, name: string): Promise<boolean> {
  return await page.evaluate(label => {
    const nav = document.querySelector("nav[aria-label='Main navigation']") as HTMLElement;
    const item = Array.from(nav.querySelectorAll("button")).find(button => button.getAttribute("aria-label") === label);
    if (!item) return false;
    const box = nav.getBoundingClientRect(), row = item.getBoundingClientRect();
    return row.top >= box.top - 0.5 && row.bottom <= box.bottom + 0.5;
  }, name);
}

const SIZES: ReadonlyArray<readonly [number, number, string]> = [
  [1280, 800, "default-1280x800"],
  [1366, 768, "laptop-1366x768"],
  [1280, 720, "laptop-1280x720"],
  [1280, 600, "short-1280x600"],
  [1093, 614, "1366x768-at-125pct"],
  [1024, 480, "1280x600-at-125pct"],
];

test.describe("the app shell on small windows", () => {
  for (const [width, height, name] of SIZES) {
    test(`${name}: nothing scrolls but the list and the page, and the Validator and Profile items are reachable`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await openWallet(page);
      const nav = page.getByRole("navigation", { name: "Main navigation" });

      if (height === 600) await limitMenu(page);
      const start = await measure(page);
      expect(start.documentScrollable, "the window does not scroll").toBe(false);
      expect(start.sidebarBottom, "the sidebar ends inside the window").toBeLessThanOrEqual(height);
      expect(start.nav.overflowY).toBe("auto");
      if (start.nav.scroll > start.nav.client) {
        expect(start.more.below, "the fade says more items follow").toBe(true);
        expect(start.more.above).toBe(false);
        await expect(page.locator(".nav-fade-bottom")).toHaveCSS("opacity", "1");
      }
      await page.screenshot({ path: `${shots}/${name}-1-start.png` });

      // The list scrolls on its own: the wheel over it moves it, not the page and not the window.
      if (start.nav.scroll > start.nav.client) {
        await nav.hover();
        await page.mouse.wheel(0, 2000);
        await expect.poll(async () => (await measure(page)).nav.top).toBeGreaterThan(0);
        const bottom = await measure(page);
        expect(bottom.scrollY).toBe(0);
        expect(bottom.content.top, "the page did not move").toBe(start.content.top);
        expect(bottom.more.above, "the fade says items are above").toBe(true);
        expect(bottom.more.below, "the list is at its end").toBe(false);
        expect(await itemShown(page, "Validators"), "Validators, the last item, is shown").toBe(true);
        expect(await itemShown(page, "Overview"), "the first item is scrolled out above").toBe(false);
        await page.screenshot({ path: `${shots}/${name}-2-list-scrolled.png` });
      }

      await nav.getByRole("button", { name: "Validators", exact: true }).click();
      await expect(page.getByRole("heading", { name: "Validators", level: 1 })).toBeVisible();
      expect(await itemShown(page, "Validators")).toBe(true);

      // Both validator tools belong to this tracked wallet, which has no signing actions.
      const wallet = await openWalletDetails(page);
      await expect(wallet.locator(".wallet-band-actions").getByRole("button", { name: "Receive" })).toBeVisible();
      await expect(wallet.getByRole("button", { name: /^(Send|Vote|Start voting|Change Vote)$/ })).toHaveCount(0);
      await wallet.getByRole("button", { name: "More wallet actions" }).click();
      await expect(wallet.getByRole("button", { name: /^(Burn|Locks|Swap|Account keys)$/ })).toHaveCount(0);
      await wallet.getByRole("button", { name: "Validator profile" }).click();
      await expect(page.getByRole("heading", { name: "Validator profile", level: 1, exact: true })).toBeVisible();
      await openWalletAction(page, "Validator dashboard");
      await expect(page.getByRole("heading", { name: "Validator", level: 1 })).toBeVisible();
      expect(await measure(page).then(state => state.documentScrollable)).toBe(false);
      await page.screenshot({ path: `${shots}/${name}-3-validator-page.png` });

      // The page scrolls on its own: the wheel over it moves it, not the list and not the window.
      const detail = await openWalletDetails(page);
      await expect(detail.locator(".wt-history")).toBeVisible();
      await page.locator("main.content").evaluate(content => { const filler = document.createElement("div"); filler.style.height = "1600px"; filler.dataset.filler = "1"; content.appendChild(filler); });
      const before = await measure(page);
      await page.locator("main.content").hover({ position: { x: 300, y: 200 } });
      await page.mouse.wheel(0, 700);
      await expect.poll(async () => (await measure(page)).content.top).toBeGreaterThan(0);
      const after = await measure(page);
      expect(after.scrollY, "the window did not scroll").toBe(0);
      expect(after.nav.top, "the list did not move").toBe(before.nav.top);
      expect(await page.locator(".sidebar").boundingBox().then(box => box!.y), "the sidebar stayed in place").toBeGreaterThanOrEqual(0);
      await page.screenshot({ path: `${shots}/${name}-4-page-scrolled.png` });
    });
  }

  for (const hasVote of [false, true]) {
    const label = hasVote ? "Change Vote" : "Start voting";
    test(`the signing wallet offers ${label} for the recorded vote state`, async ({ page }) => {
      await installBridge(page, { address: heartwood.address, preview: { contacts: [] } });
      await serveRecorded(page, hasVote ? [{ validator: listed.name, basis_points: 500 }] : []);
      await startProfile(page);
      await checkNode(page, "127.0.0.1:27669", "127.0.0.1:28670");
      await completeProfilePassword(page);
      await expect(page.getByRole("button", { name: /^(Send|Receive|Vote|Start voting|Change Vote)$/ })).toHaveCount(0);
      const wallet = await openWalletDetails(page);
      const actions = wallet.locator(".wallet-band-actions");
      await expect(actions.getByRole("button", { name: label, exact: true })).toBeVisible();
      await expect(actions.getByRole("button", { name: /^(Vote|Start voting|Change Vote)$/ })).toHaveCount(1);
      await actions.getByRole("button", { name: label, exact: true }).click();
      await expect(page.getByRole("heading", { name: "Vote", level: 1, exact: true })).toBeVisible();
      expect(await bridgeSent(page)).toEqual([]);
    });
  }

  test("the keyboard reaches every item, and the list follows the focus", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 600 });
    await openWallet(page);
    await limitMenu(page);
    const names = await menuItems(page);
    expect(names).toEqual(destinations);
    await page.locator("nav[aria-label='Main navigation'] button").first().focus();
    const reached: Array<string | null> = [];
    for (let step = 0; step < names.length; step++) {
      reached.push(await page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? null));
      expect(await itemShown(page, reached[step]!), `${reached[step]} is in view when it has focus`).toBe(true);
      if (step + 1 < names.length) await page.keyboard.press(step % 2 === 0 ? "ArrowDown" : "Tab");
    }
    expect(reached).toEqual(names);
    await page.keyboard.press("Home");
    expect(await page.evaluate(() => document.activeElement?.getAttribute("aria-label"))).toBe(names[0]);
    await page.keyboard.press("End");
    expect(await page.evaluate(() => document.activeElement?.getAttribute("aria-label"))).toBe(names[names.length - 1]);
    expect((await measure(page)).documentScrollable).toBe(false);
    await page.screenshot({ path: `${shots}/keyboard-end-of-list.png` });
  });

  test("the label toggle stays by the sidebar logo when the menu scrolls", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 600 });
    await openWallet(page);
    await limitMenu(page);
    const header = page.locator(".sidebar-top");
    const network = page.locator(".sidebar .network-select");
    const show = header.getByRole("button", { name: "Show labels" });
    const hide = header.getByRole("button", { name: "Hide labels" });
    await expect(page.locator(".sidebar-bottom, .topbar").getByRole("button", { name: /^(Show|Hide) labels$/ })).toHaveCount(0);
    await expect(show).toBeInViewport({ ratio: 1 });
    const start = (await show.boundingBox())!;
    const mark = (await header.locator(".brand-mark").boundingBox())!;
    expect(start.y).toBeGreaterThanOrEqual(mark.y + mark.height);
    expect(start.y + start.height).toBeLessThanOrEqual((await network.boundingBox())!.y);
    await page.getByRole("navigation", { name: "Main navigation" }).getByRole("button").first().press("End");
    await expect.poll(async () => (await measure(page)).nav.top).toBeGreaterThan(0);
    expect(await show.boundingBox()).toEqual(start);
    await network.press("Shift+Tab");
    await expect(show).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(hide).toBeInViewport({ ratio: 1 });
    await expect(page.locator(".sidebar.is-expanded")).toBeVisible();
    const expanded = (await hide.boundingBox())!;
    const logo = (await header.locator(".brand-lockup").boundingBox())!;
    const bounds = (await header.boundingBox())!;
    expect(expanded.x).toBeGreaterThanOrEqual(logo.x + logo.width);
    expect(expanded.x + expanded.width).toBeLessThanOrEqual(bounds.x + bounds.width);
    expect(expanded.y + expanded.height).toBeLessThanOrEqual((await network.boundingBox())!.y);
    await expect(hide).toBeFocused();
    await page.keyboard.press("Space");
    await expect(show).toBeInViewport({ ratio: 1 });
    await expect(page.locator(".sidebar.is-expanded")).toHaveCount(0);
  });

  test("the expanded menu keeps the four destinations and only dev mode adds Peers", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await openWallet(page);
    await page.getByRole("button", { name: "Show labels" }).click();
    await expect(page.locator(".sidebar.is-expanded")).toBeVisible();
    await expect(page.locator(".sidebar .nav-label").first()).toBeHidden();
    expect(await menuItems(page)).toEqual(destinations);
    await page.screenshot({ path: `${shots}/labels-1280x720.png` });
    await page.setViewportSize({ width: 1280, height: 900 });
    await expect(page.locator(".sidebar .nav-label").first()).toBeVisible();
    await page.screenshot({ path: `${shots}/labels-1280x900.png` });
    const dev = page.getByRole("switch", { name: "Dev mode" });
    await dev.click();
    await expect.poll(() => menuItems(page)).toEqual([...destinations, "Peers"]);
    await dev.click();
    await expect.poll(() => menuItems(page)).toEqual(destinations);
  });

  test("the narrow-window menu opens from the header and closes after navigation", async ({ page }) => {
    await openWallet(page);
    await page.setViewportSize({ width: 760, height: 600 });
    const open = page.locator(".topbar").getByRole("button", { name: "Open menu" });
    await expect(open).toHaveAttribute("aria-expanded", "false");
    await expect(page.getByRole("button", { name: /^(Show|Hide) labels$/ })).toHaveCount(0);
    const drawer = page.locator("#wallet-navigation");
    await expect(drawer).toHaveAttribute("inert", "");
    await expect(drawer).not.toBeInViewport();
    const nav = page.getByRole("navigation", { name: "Main navigation" });
    await expect(nav).toHaveCount(0);
    await open.press("Enter");
    await expect(open).toHaveAttribute("aria-expanded", "true");
    await expect(nav).toBeInViewport({ ratio: 1 });
    const show = drawer.locator(".sidebar-top").getByRole("button", { name: "Show labels" });
    await expect(show).toBeInViewport({ ratio: 1 });
    await show.click();
    await expect(drawer).toHaveClass(/is-expanded/);
    await expect(drawer.getByRole("button", { name: "Hide labels" })).toBeInViewport({ ratio: 1 });
    expect(await menuItems(page)).toEqual(destinations);
    await openPage(page, "Contacts");
    await expect(open).toHaveAttribute("aria-expanded", "false");
    await expect(nav).toHaveCount(0);
    await expect(drawer).toHaveAttribute("inert", "");
    await expect(drawer).not.toBeInViewport();
    await expect(page.getByRole("button", { name: /^(Show|Hide) labels$/ })).toHaveCount(0);
  });
});

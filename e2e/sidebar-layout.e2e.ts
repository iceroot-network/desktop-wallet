// The app shell at the sizes of small laptops: the window does not scroll, the sidebar's list scrolls on its own with a
// scrollbar and the fades that say more items follow, the page scrolls on its own, the page's item is brought into view,
// the keyboard reaches every item, and validator tools open from the tracked wallet. The node answers come from
// src/test recordings served by this file. No devnet or E2E_RELAY is needed. Screenshots go to E2E_SHOTS (default test-results/layout).
import { expect, test, type Page } from "@playwright/test";
import { mkdirSync, readFileSync } from "node:fs";
import { bridgeSent, installBridge } from "./mockBridge";
import { checkNode, completeProfilePassword, finishProfileAndTrack, openPage, openWalletAction, openWalletDetails, startProfile, TEST_PROFILE_PASSWORD } from "./devnet";

const recording = (name: string) => JSON.parse(readFileSync(new URL(`../src/test/${name}.json`, import.meta.url), "utf8"));
const heartwood = recording("heartwood-answers");
const validators = recording("validator-answers");
const listed = heartwood.validators.validators[1];
const shots = process.env.E2E_SHOTS ?? "test-results/layout";
mkdirSync(shots, { recursive: true });

/** The recorded answers for the node's routes, with the account of `listed` a registered validator. */
async function serveRecorded(page: Page, vote: { validator: string; basis_points: number }[] = [], overrides: Record<string, unknown> = {}) {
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
    "/validator/list": () => ({ ...heartwood.validators, total_count: heartwood.validators.validators.length, next_offset: null }),
    "/validator": () => ({ ...validators.seated.record, validator: { ...validators.seated.record.validator, name: listed.name, address: listed.address } }),
    "/finality/validator": () => validators.seated.seat,
  };
  await page.route(url => /\/api\//.test(url.pathname) && url.port !== new URL(page.url() || "http://127.0.0.1").port, async route => {
    const request = route.request();
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
    const path = new URL(request.url()).pathname.replace(/^.*\/api/, "");
    const answer = table[path];
    if (!answer) return route.fulfill({ status: 404, headers: cors, body: "{}" });
    const reply = overrides[path] ?? answer;
    const value = typeof reply === "function" ? reply(request.postDataJSON() ?? {}) : reply;
    return route.fulfill({ status: 200, headers: { ...cors, "content-type": "application/json" }, body: JSON.stringify(value) });
  });
}

async function openWallet(page: Page, overrides: Record<string, unknown> = {}) {
  await serveRecorded(page, [], overrides);
  await startProfile(page);
  await checkNode(page, "127.0.0.1:27669", "127.0.0.1:28670");
  await finishProfileAndTrack(page, listed.address);
  await openPage(page, "Overview");
  await expect(page.getByRole("button", { name: /^(Send|Receive|Vote|Start voting|Change Vote)$/ })).toHaveCount(0);
  await expect.poll(() => menuItems(page)).toEqual(destinations);
}

const destinations = ["Overview", "Wallets", "Contacts", "Validators"];

test("an incomplete validator list keeps the wallet available and Retry follows short pages", async ({ page }) => {
  let complete = false;
  const offsets: number[] = [];
  await openWallet(page, { "/validator/list": ({ offset }: { offset: number }) => {
    offsets.push(offset);
    const rows = heartwood.validators.validators;
    const row = complete ? rows[offset] : rows[0];
    return { ...heartwood.validators, validators: row ? [row] : [], total_count: rows.length, next_offset: offset === 0 ? 1 : null };
  } });
  const warning = page.getByText("Could not load all validators. Check your connection and try again.");
  await openWalletAction(page, "Validator profile");
  await expect(warning).toBeVisible();
  await expect(page.getByText("Not registered")).toHaveCount(0);
  await openPage(page, "Validators");
  await expect(warning).toBeVisible();
  const table = page.getByRole("table", { name: "Validator directory" });
  await expect(table).toHaveCount(0);
  await expect(page.locator(".validator-metrics dd")).toHaveText(["—", "—", "—", "—"]);
  complete = true;
  offsets.length = 0;
  await page.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(warning).toHaveCount(0);
  await expect(table.locator("tbody tr")).toHaveCount(2);
  await expect(page.locator(".validator-metrics dd").first()).toHaveText("2");
  expect(offsets.slice(0, 2)).toEqual([0, 1]);
  await openWalletAction(page, "Validator dashboard");
  await expect(page.getByRole("heading", { name: "Validator", level: 1 })).toBeVisible();
});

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

test("fresh setup preselects Testnet without offering custom addresses", async ({ page }) => {
  await startProfile(page, "Tester", false);
  await expect(page.getByRole("radio", { name: /^Testnet/ })).toBeChecked();
  await expect(page.getByRole("radio", { name: /^Devnet/ })).toBeEnabled();
  await expect(page.getByRole("radio", { name: /^Custom/ })).toHaveCount(0);
  await expect(page.getByLabel(/^Node address/)).toHaveCount(0);
  const mode = page.getByRole("switch", { name: "Dev mode" });
  await mode.click();
  await page.getByRole("radio", { name: /^Custom/ }).click();
  await expect(page.getByLabel(/^Node address/)).toBeVisible();
  await mode.click();
  await expect(page.getByRole("radio", { name: /^Testnet/ })).toBeChecked();
  await expect(page.getByLabel(/^Node address/)).toHaveCount(0);
});

/** Relative luminance of an opaque sRGB color from getComputedStyle. */
function luminance(color: string) {
  const rgb = /^rgb\((\d+), (\d+), (\d+)\)$/.exec(color);
  if (!rgb) throw new Error(`Expected an opaque RGB color, got ${color}`);
  const [r, g, b] = rgb.slice(1).map(channel => {
    const c = Number(channel) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(foreground: string, background: string) {
  const a = luminance(foreground), b = luminance(background);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

for (const theme of ["dark", "light"]) {
  test(`Dev mode indicators stay visible in the ${theme} theme`, async ({ page }) => {
    await openWallet(page);
    if (theme === "light") await page.getByRole("button", { name: "Use light theme" }).click();
    await expect(page.locator(".app-shell")).toHaveAttribute("data-theme", theme);
    const mode = page.getByRole("switch", { name: "Dev mode" });
    await page.getByRole("button", { name: "Show labels" }).click();
    const track = mode.locator(".dev-switch-track");
    await expect(track).toBeVisible();
    for (const on of [false, true]) {
      if (on) await mode.press("Space");
      await expect(mode).toHaveAttribute("aria-checked", String(on));
      const colors = await track.evaluate(async element => {
        await Promise.all(element.getAnimations({ subtree: true }).map(animation => animation.finished));
        return {
          track: getComputedStyle(element).backgroundColor,
          thumb: getComputedStyle(element, "::after").backgroundColor,
        };
      });
      expect.soft(luminance(colors.track) > 0.5, "track follows the theme").toBe(theme === "light");
      expect.soft(contrast(colors.thumb, colors.track), "thumb against track").toBeGreaterThanOrEqual(3);
    }

    await page.getByRole("button", { name: "Hide labels" }).click();
    await expect(track).toBeHidden();
    const dot = await mode.evaluate(button => ({
      content: getComputedStyle(button, "::after").content,
      color: getComputedStyle(button, "::after").backgroundColor,
      background: getComputedStyle(button).backgroundColor,
    }));
    expect(dot.content).not.toBe("none");
    expect.soft(contrast(dot.color, dot.background), "dot against button").toBeGreaterThanOrEqual(3);
    await mode.click();
    await expect(mode).toHaveAttribute("aria-checked", "false");
    expect(await mode.evaluate(button => getComputedStyle(button, "::after").content)).toBe("none");
  });
}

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

  for (const [units, amount] of [
    ["198765432000000000000", "198.765432"],
    ["99999999987654321012345678", "99,999,999.987654321012345678"],
    [String((1n << 128n) - 1n), "340,282,366,920,938,463,463.374607431768211455"],
  ]) {
    test(`a narrow window fits ${amount} tROOT and shows the wallet's public name and Names action`, async ({ page }) => {
      await page.setViewportSize({ width: 1000, height: 560 });
      await installBridge(page, { address: heartwood.address, preview: { contacts: [] } });
      const chain_id = 17668;
      await serveRecorded(page, [], {
        "/network/configuration": { ...heartwood.configuration, chain_id, network: "testnet" },
        "/network/status": { ...heartwood.status, metadata: { ...heartwood.status.metadata, chain_id } },
        "/indexer/status": { ...heartwood.indexerStatus, chain_id },
        "/account/balance": { ...heartwood.balance, balances: [{ ...heartwood.balance.balances[0], value: units }] },
        "/account/details": { ...heartwood.details, name: "everpine" },
      });
      await startProfile(page);
      await checkNode(page, "127.0.0.1:27669", "127.0.0.1:28670");
      await completeProfilePassword(page);
      const balance = page.locator(".portfolio-copy h2");
      await expect(balance).toHaveText(`${amount} tROOT`);
      await page.evaluate(() => document.fonts.ready);
      for (const width of [1000, 760, 540, 391]) {
        await page.setViewportSize({ width, height: 560 });
        const fits = await balance.evaluate(heading => {
          const number = heading.querySelector(".portfolio-number")!;
          const text = document.createRange();
          text.selectNodeContents(number);
          const ticker = number.nextElementSibling!.getBoundingClientRect();
          return text.getClientRects().length === 1 && text.getBoundingClientRect().right <= ticker.left &&
            ticker.right <= heading.getBoundingClientRect().right + 1;
        });
        expect(fits, `the whole number and ticker fit on one line at ${width}px`).toBe(true);
      }
      await page.setViewportSize({ width: 1000, height: 560 });
      await page.screenshot({ path: `${shots}/balance-${units}.png` });
      const wallet = await openWalletDetails(page);
      await expect(wallet.locator(".wallet-band-name")).toHaveText("Registered name everpine");
      await expect(wallet.getByRole("button", { name: "More wallet actions" })).toHaveAttribute("aria-expanded", "false");
      const names = wallet.getByRole("button", { name: "Names" });
      await expect(names).toBeInViewport({ ratio: 1 });
      await page.screenshot({ path: `${shots}/registered-name-${units}.png` });
      await names.click();
      await expect(page.getByRole("group", { name: "Registered name" })).toContainText("everpine");
      expect(await bridgeSent(page)).toEqual([]);
    });
  }

  for (const hasVote of [false, true]) {
    const label = hasVote ? "Change Vote" : "Start voting";
    test(`the signing wallet offers ${label} for the recorded vote state`, async ({ page }) => {
      await installBridge(page, { address: heartwood.address, preview: { contacts: [] } });
      const allocation = Array.from({ length: 20 }, (_, i) => ({
        validator: i === 0 ? listed.name : "maple" + String.fromCharCode(97 + i), basis_points: 500,
      }));
      await serveRecorded(page, hasVote ? allocation : []);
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

  test("header Back, Alt+Left and Lock now work in wide and compact windows", async ({ page }) => {
    await openWallet(page);
    const header = page.locator(".topbar");
    const back = header.getByRole("button", { name: "Back to previous page" });
    const lock = header.getByRole("button", { name: "Lock now" });
    await expect(back).toHaveAttribute("aria-keyshortcuts", "Alt+ArrowLeft");
    await page.getByRole("button", { name: "Show labels" }).click();
    await page.getByRole("switch", { name: "Dev mode" }).click();
    await openWalletAction(page, "Receive");
    await openPage(page, "Contacts");
    await back.click();
    await expect(page.locator(".wallet-trail-identity strong")).toHaveText("Funded");
    await expect(page.getByRole("heading", { name: "Receive", level: 1 })).toBeVisible();
    for (const width of [1280, 1000, 801, 760, 540, 391]) {
      await page.setViewportSize({ width, height: 560 });
      for (const control of [back, header.locator(".connection-chip"), lock, header.locator(".theme-toggle"), header.locator(".account-pill")]) {
        await expect(control).toBeInViewport({ ratio: 1 });
        await control.click({ trial: true });
      }
      await header.screenshot({ path: `${shots}/header-${width}.png` });
    }
    await page.keyboard.press("Alt+ArrowLeft");
    await expect(page.locator(".wallet-band-title h2")).toHaveText("Funded");
    await back.click();
    await expect(page.getByRole("heading", { name: "Wallets", level: 1 })).toBeVisible();
    await lock.click();
    await expect(page.getByRole("button", { name: "Unlock profile" })).toBeVisible();
    await expect(back).toHaveCount(0);
    await page.getByLabel(/^Profile password/).fill(TEST_PROFILE_PASSWORD);
    await page.getByRole("button", { name: "Unlock profile" }).click();
    await expect(page.getByRole("heading", { name: "Wallets", level: 1 })).toBeVisible();
    await expect(back).toBeDisabled();
    await page.keyboard.press("Alt+ArrowLeft");
    await expect(page.getByRole("heading", { name: "Wallets", level: 1 })).toBeVisible();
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

test("Desktop portal sign-in reviews the account and message before requesting a signature", async ({ page }) => {
  await installBridge(page, { address: listed.address, portal: true });
  const chain_id = 17668;
  const genesis_hash = "355df584875be7a1f2d5c581afc3e6cb161e70fc9ea114922336139c16a9f454";
  await serveRecorded(page, [], {
    "/network/configuration": { ...heartwood.configuration, chain_id, genesis_hash, network: "testnet" },
    "/network/status": { ...heartwood.status, genesis_block_identifier: { index: 1, hash: genesis_hash }, metadata: { ...heartwood.status.metadata, chain_id } },
    "/indexer/status": { ...heartwood.indexerStatus, chain_id, genesis_hash },
  });
  await startProfile(page);
  await checkNode(page, "127.0.0.1:27669", "127.0.0.1:28670");
  await completeProfilePassword(page);
  await openWalletAction(page, "Validator profile");
  await page.setViewportSize({ width: 1000, height: 620 });
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await button("Portal sign-in").click();
  const publicKey = await page.getByRole("textbox", { name: "Public key" }).inputValue();
  expect(publicKey).toBe("ab".repeat(1952));
  const issued = Date.now();
  const date = (time: number) => new Date(time).toISOString().split(".")[0] + "Z";
  const message = [
    "IceRoot Validator Portal sign-in", "Version: 2", "Origin: https://validators.iceroot.com",
    "URI: https://validators.iceroot.com/login", "Network: testnet", "Algorithm: ml-dsa-65",
    `Public key: ${publicKey}`, `Address: ${listed.address}`, `Nonce: ${"fe".repeat(32)}`,
    `Issued at: ${date(issued)}`, `Expires at: ${date(issued + 300000)}`,
    "Intent: Sign in to manage your validator proposal and contributions.", "No transaction or transfer is authorized.",
  ].join("\n");
  await page.getByRole("textbox", { name: "Sign-in message" }).fill(message);
  await button("Review message").click();
  await expect(page.getByRole("textbox", { name: "Exact sign-in message" })).toHaveValue(message);
  await expect(page.getByText("fefefefefefe", { exact: true })).toBeVisible();
  await expect(button("Sign message")).toBeDisabled();
  await page.getByRole("checkbox", { name: /codes match/ }).check();
  await expect(button("Sign message")).toBeEnabled();
  expect(await page.locator(".flow-panel.is-current").evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await button("Sign message").click();
  await expect(page.getByRole("textbox", { name: "Signature" })).toHaveValue("cd".repeat(3309));
  await expect(button("Copy signature")).toBeVisible();
  expect(await bridgeSent(page)).toEqual([]);
  await button("Done").click();
  await expect(button("Portal sign-in")).toBeVisible();
});

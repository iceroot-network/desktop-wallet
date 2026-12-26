// Offline only. Exercise browser input, focus and scrolling with the mock bridge and public test vectors.
import { expect, test, type Locator, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { checkNode, completeProfilePassword, openPage, startProfile, TEST_PROFILE_PASSWORD } from "./devnet";
import { bridgeCalls, bridgeKeystores, bridgePageStorage, installBridge } from "./mockBridge";

test.use({ trace: "off" });

const recorded = JSON.parse(readFileSync(new URL("../src/test/heartwood-answers.json", import.meta.url), "utf8"));
const words = "legal winner thank year wave sausage worth useful legal winner thank year wave sausage worth useful legal winner thank year wave sausage worth title".split(" ");
const word = (page: Page, n: number) => page.getByLabel(`Word ${n} of 24`, { exact: true });
const inputs = (page: Page) => page.getByLabel(/^Word \d+ of \d+$/);
const importWallet = (page: Page) => page.getByRole("button", { name: "Import wallet", exact: true });

async function openProfile(page: Page) {
  await installBridge(page, { address: recorded.address });
  const headers = { "access-control-allow-origin": "*", "access-control-allow-headers": "content-type, accept", "access-control-allow-methods": "POST, OPTIONS" };
  const responses: Record<string, unknown> = {
    "/network/list": recorded.list, "/network/configuration": recorded.configuration,
    "/network/status": recorded.status, "/indexer/status": recorded.indexerStatus,
    "/account/balance": recorded.balance, "/account/details": recorded.details,
    "/search/transactions": recorded.history, "/search/blocks": recorded.blocks,
    "/validator/list": { ...recorded.validators, total_count: recorded.validators.validators.length, next_offset: null },
  };
  await page.route("**/api/**", route => {
    const request = route.request();
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers });
    const path = new URL(request.url()).pathname.slice("/api".length);
    return route.fulfill({ headers, status: Object.hasOwn(responses, path) ? 200 : 404, json: responses[path] ?? {} });
  });
  await startProfile(page);
  await checkNode(page, "127.0.0.1:27669", "127.0.0.1:28670");
  await completeProfilePassword(page);
}

async function paste(field: Locator) {
  await field.focus();
  await field.evaluate((element, text) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", text);
    element.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
  }, `  ${words.join(" \n\t ").toUpperCase()}  `);
}

async function expectUnobscured(target: Locator) {
  await expect(target).toBeInViewport({ ratio: 0.99 });
  // A sticky header can cover a field even when the browser counts it as in the viewport.
  await expect.poll(() => target.evaluate(element => {
    const { left, width, top, bottom } = element.getBoundingClientRect();
    return [top + 2, bottom - 2].every(y => document.elementFromPoint(left + width / 2, y) === element);
  })).toBe(true);
}

for (const theme of ["dark", "light"]) {
  test(`Import in ${theme} mode keeps the active word visible and saves only after confirmation`, async ({ page }) => {
    await openProfile(page);
    if (theme === "light") await page.getByRole("button", { name: "Use light theme" }).click();
    await importWallet(page).click();
    await expect(page.locator(".profile-flow-screen")).toHaveAttribute("data-theme", theme);
    await expect(page.getByRole("heading", { name: "Recovery phrase", exact: true })).toBeFocused();
    await expect(inputs(page)).toHaveCount(24);
    await expect(word(page, 1)).toHaveAttribute("type", "text");
    await word(page, 1).fill(words[0]!);
    await page.keyboard.press("Enter");
    await expect(word(page, 2)).toBeFocused();
    await page.keyboard.press("Backspace");
    await expect(word(page, 1)).toBeFocused();
    await page.keyboard.press("Space");
    await expect(word(page, 2)).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(word(page, 3)).toBeFocused();

    const width = theme === "light" ? 580 : 375;
    await page.setViewportSize({ width, height: 780 });
    const columns = await inputs(page).evaluateAll(fields => new Set(fields.map(el => Math.round(el.getBoundingClientRect().left))).size);
    expect([2, 3]).toContain(columns);
    await word(page, 23).focus();
    // Shorten the visible area with the cursor already in a lower row, as a soft keyboard would.
    await page.setViewportSize({ width, height: 330 });
    await expect(word(page, 23)).toBeFocused();
    await expectUnobscured(word(page, 23));
    await page.keyboard.press("Tab");
    await expect(word(page, 24)).toBeFocused();
    await expectUnobscured(word(page, 24));
    for (let n = 24; n > 1; --n) await page.keyboard.press("Backspace");
    await expect(word(page, 1)).toBeFocused();
    await expectUnobscured(word(page, 1));
    await word(page, 1).fill("ab");
    await expectUnobscured(page.getByRole("listbox").getByRole("option").first());
    await expectUnobscured(word(page, 1));
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await expect(word(page, 1)).toHaveValue("abandon");
    await expect(word(page, 2)).toBeFocused();

    const next = page.getByRole("button", { name: "Continue" });
    await paste(word(page, 13));
    await expect(next).toBeEnabled();
    await page.getByRole("button", { name: "Hide words" }).click();
    await expect(word(page, 1)).toHaveAttribute("type", "password");
    await page.getByRole("button", { name: "Show words" }).click();
    await expect(word(page, 1)).toHaveAttribute("type", "text");
    const typo = word(page, 6);
    await typo.fill("saussage");
    await expect(typo).toHaveAttribute("aria-invalid", "true");
    await expect(next).toBeDisabled();
    await typo.fill("saus");
    await page.getByRole("option", { name: "sausage", exact: true }).click();
    await expect(word(page, 7)).toBeFocused();
    await expectUnobscured(word(page, 7));
    await expect(next).toBeEnabled();
    expect(await inputs(page).evaluateAll((fields, expected) =>
      fields.every((field, i) => (field as HTMLInputElement).value === expected[i]), words)).toBe(true);

    await next.click();
    await expect(page.getByLabel("Wallet name")).toBeVisible();
    expect((await bridgeKeystores(page)).length).toBe(0);
    expect((await bridgeCalls(page)).some(call => call.command === "vault_seal_typed_wallet")).toBe(false);
    expect((await bridgePageStorage(page)).includes(words.join(" "))).toBe(false);
    await importWallet(page).click();
    await expect(page.getByRole("heading", { name: "Overview", level: 1 })).toBeVisible();
    expect((await bridgeCalls(page)).filter(c => c.command === "vault_seal_typed_wallet").map(c => c.args.phrase)).toEqual(["bytes"]);
    expect((await bridgeKeystores(page)).length).toBe(1);
  });
}

test("Import from Wallets supports every allowed length and discards entries on cancel", async ({ page }) => {
  await openProfile(page);
  await openPage(page, "Wallets");
  await importWallet(page).click();
  const length = page.getByLabel("Phrase length");
  for (const count of [18, 21, 24]) {
    await length.selectOption(String(count));
    await expect(inputs(page)).toHaveCount(count);
    await expect(page.getByLabel(`Word ${count} of ${count}`)).toBeVisible();
  }
  await paste(word(page, 24));
  await expect(page.getByRole("button", { name: "Continue" })).toBeEnabled();
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(inputs(page)).toHaveCount(0);
  await importWallet(page).click();
  await expect(inputs(page)).toHaveCount(24);
  expect(await inputs(page).evaluateAll(fields => fields.every(field => !(field as HTMLInputElement).value))).toBe(true);
  expect((await bridgeKeystores(page)).length).toBe(0);
});

test("The three missing words can be typed during backup verification", async ({ page }) => {
  await openProfile(page);
  await page.getByRole("button", { name: "Create wallet", exact: true }).click();
  await page.getByRole("button", { name: "Reveal recovery phrase" }).click();
  const backup = await page.locator(".phrase-card .phrase-word").allTextContents();
  await page.getByRole("button", { name: /I.ve written it down/ }).click();
  await expect(page.getByRole("heading", { name: "Verify", exact: true })).toBeFocused();
  const slots = await page.locator("li.verify-open .phrase-index").allInnerTexts();
  expect(slots).toHaveLength(3);
  for (const slot of slots.map(Number)) await word(page, slot).fill(backup[slot - 1]!);
  await page.getByRole("button", { name: /Verify phrase/ }).click();
  await expect(page.getByLabel("Wallet name")).toBeVisible();
  expect((await bridgeKeystores(page)).length).toBe(0);
});

test("Lock now discards a phrase entered word by word", async ({ page }) => {
  await openProfile(page);
  await importWallet(page).click();
  await expect(page.getByRole("heading", { name: "Recovery phrase", exact: true })).toBeFocused();
  await page.setViewportSize({ width: 390, height: 350 });
  await word(page, 1).click();
  for (const [index, value] of words.entries()) {
    await page.keyboard.type(value);
    await expect(word(page, index + 1)).toBeFocused();
    await expectUnobscured(word(page, index + 1));
    if (index < words.length - 1) await page.keyboard.press(["Tab", "Enter", "Space"][index % 3]!);
  }
  await expect(page.getByRole("button", { name: "Continue" })).toBeEnabled();
  await page.getByRole("button", { name: "Lock now" }).click();
  await expect(inputs(page)).toHaveCount(0);
  expect((await bridgeKeystores(page)).length).toBe(0);
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.getByLabel(/^Profile password/).fill(TEST_PROFILE_PASSWORD);
  await page.getByRole("button", { name: "Unlock profile" }).click();
  await importWallet(page).click();
  await expect(inputs(page)).toHaveCount(24);
  expect(await inputs(page).evaluateAll(fields => fields.every(field => !(field as HTMLInputElement).value))).toBe(true);
});

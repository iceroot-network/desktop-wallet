// Offline transfer checks. Only the local bridge receives payment details.
import { expect, test, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { checkNode, completeProfilePassword, openPage, startProfile, unlockProfile } from "./devnet";
import { bridgeCalls, bridgeSent, installBridge } from "./mockBridge";

const recorded = JSON.parse(readFileSync(new URL("../src/test/heartwood-answers.json", import.meta.url), "utf8"));
const transfer = {
  other: recorded.validators.validators[0].address,
  tracked: recorded.validators.validators[1].address,
  contact: recorded.blocks.blocks[0].producer,
};

const asset = { value: "9007199254740993001", currency: { decimals: 3, symbol: "GOLD", metadata: { asset_id: "a".repeat(64) } } };

async function openSend(page: Page, withAsset = false, resolve?: (name: string) => string | null, unansweredSend = false) {
  await installBridge(page, { address: recorded.address, transfer, unansweredSend });
  const headers = { "access-control-allow-origin": "*", "access-control-allow-headers": "content-type, accept", "access-control-allow-methods": "POST, OPTIONS" };
  let spendable = "725684301000000000001";
  const responses: Record<string, unknown> = {
    "/network/list": recorded.list, "/network/configuration": recorded.configuration,
    "/network/status": recorded.status, "/indexer/status": recorded.indexerStatus,
    "/search/transactions": recorded.history, "/search/blocks": recorded.blocks,
    "/validator/list": { ...recorded.validators, total_count: recorded.validators.validators.length, next_offset: null },
  };
  await page.route("**/api/**", async route => {
    const request = route.request();
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers });
    const path = new URL(request.url()).pathname.slice("/api".length);
    if (unansweredSend && path === "/search/transactions" && request.postDataJSON().transaction_identifier) {
      return route.fulfill({ headers, json: {
        block_identifier: recorded.status.current_block_identifier, timestamp: recorded.status.current_block_timestamp,
        transactions: [], total_count: 0,
      } });
    }
    if (unansweredSend && path === "/mempool/transaction") {
      return route.fulfill({ headers, status: 404, json: { code: 2001, message: "transaction_not_found" } });
    }
    if (path === "/name" && resolve) {
      const name: string = request.postDataJSON().name;
      const holder = resolve(name);
      return holder ? route.fulfill({ headers, json: { name: { name, holder } } })
        : route.fulfill({ headers, status: 404, json: { code: 2003, message: "name_not_found" } });
    }
    const address = request.postDataJSON()?.account_identifier?.address;
    if (path === "/account/details") return route.fulfill({ headers, json: { ...recorded.details, address } });
    if (path === "/account/balance") {
      const value = address === transfer.other ? spendable : "2000000000000000000";
      return route.fulfill({ headers, json: { ...recorded.balance, balances: [{ ...recorded.balance.balances[0], value }, ...(withAsset ? [asset] : [])] } });
    }
    return route.fulfill({ headers, status: Object.hasOwn(responses, path) ? 200 : 404, json: responses[path] ?? {} });
  });
  await startProfile(page);
  await checkNode(page, "127.0.0.1:27669", "127.0.0.1:28670");
  await completeProfilePassword(page);
  await openPage(page, "Wallets");
  await page.locator(".wallet-card").filter({ hasText: "Main wallet" }).click();
  await page.locator(".wallet-band-actions").getByRole("button", { name: "Send", exact: true }).click();
  await page.setViewportSize({ width: 1000, height: 560 });
  return (units: string) => { spendable = units; };
}

test("change sender, recalculate Max on review and read the entire result in a short window", async ({ page }) => {
  const updateBalance = await openSend(page);
  const from = page.getByLabel("From wallet");
  await expect(from.locator("option")).toHaveCount(2);
  await from.selectOption("second");
  await expect(from).toHaveValue("second");
  const address = page.getByLabel("Recipient address", { exact: true });
  const review = page.getByRole("button", { name: "Review transaction" });
  await address.fill("bad-address");
  const error = page.locator("#send-recipient-error");
  await expect(error).toBeVisible();
  await expect(address).toHaveAttribute("aria-describedby", "send-recipient-error");
  await expect(review).toBeDisabled();
  await page.getByRole("button", { name: "Choose from contacts and wallets" }).click();
  await page.getByRole("group", { name: "My wallets" }).getByRole("button", { name: /Main wallet/ }).click();
  await expect(address).toHaveValue(recorded.address);
  await expect(error).toHaveCount(0);
  const max = page.getByRole("button", { name: "Max" });
  const amount = page.getByLabel("Amount in ROOT");
  await max.click();
  await expect(amount).toHaveValue("725.683301000000000001");
  await expect(page.getByText(/minus the 0\.001 ROOT network fee/)).toBeVisible();
  const memo = page.getByLabel(/^Memo/);
  await memo.fill("Transfer test");
  await expect(review).toBeDisabled();
  await expect(amount).toHaveValue("725.683301000000000001");
  await expect(memo).toBeFocused();
  updateBalance("725684301000000000000");
  await review.click();
  await expect(amount).toHaveValue("725.683301");
  await expect(page.getByRole("alert").filter({ hasText: /balance or fee changed/i })).toBeVisible();
  expect(await bridgeSent(page)).toEqual([]);
  await review.click();
  const facts = page.getByLabel("What you sign");
  await expect(facts).toContainText(transfer.other);
  await expect(facts).toContainText(recorded.address);
  await expect(facts).toContainText("725.684301 ROOT");
  await expect(facts).toContainText("0.001 ROOT");
  const calls = (await bridgeCalls(page)).map(c => c.command);
  expect(calls.filter(c => c.endsWith("id_draft_transfer"))).toHaveLength(4);
  expect(calls.filter(c => c.endsWith("id_draft_sign"))).toHaveLength(0);
  await page.getByRole("button", { name: "Sign and send" }).click();
  const result = page.locator(".flow-result");
  const id = result.locator("code");
  const done = result.getByRole("button", { name: "Done" });
  await expect(id).toHaveText(/^[0-9a-f]{64}$/);
  expect(await bridgeSent(page)).toEqual([{ id: await id.innerText(), outputs: [{ address: recorded.address, amount: "725683301000000000000" }], memo: "Transfer test" }]);
  for (const width of [1000, 760]) {
    await page.setViewportSize({ width, height: 560 });
    await done.scrollIntoViewIfNeeded();
    await expect(done).toBeInViewport({ ratio: 0.99 });
    await expect(id).toBeInViewport({ ratio: 0.99 });
    expect(await result.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  }
  await done.click();
  await expect(page.locator(".wallet-detail-shell")).toContainText("Reserve");
});

test("each recipient has separate wallet and contact choices", async ({ page }) => {
  await openSend(page);
  await page.getByRole("button", { name: "Multiple recipients" }).click();
  await expect(page.getByRole("button", { name: "Max" })).toBeDisabled();
  for (const [number, group, name, address] of [[1, "My wallets", /Reserve/, transfer.other], [2, "Contacts", /Harbour/, transfer.contact]] as const) {
    await page.getByRole("button", { name: "Choose from contacts and wallets for recipient " + number }).click();
    await expect(page.getByRole("group", { name: "Tracked wallets" }).getByRole("button", { name: /Studio/ })).toBeVisible();
    await page.getByRole("group", { name: group }).getByRole("button", { name }).click();
    await expect(page.getByLabel("Recipient " + number, { exact: true })).toHaveValue(address);
    await page.getByLabel("Amount in ROOT for recipient " + number).fill("0.25");
  }
  await page.getByRole("button", { name: "Review transaction" }).click();
  const facts = page.getByLabel("What you sign");
  for (const address of [recorded.address, transfer.other, transfer.contact]) await expect(facts).toContainText(address);
  expect(await bridgeSent(page)).toEqual([]);
});

test("Max sends all units of the chosen asset and pays the fee separately in ROOT", async ({ page }) => {
  await openSend(page, true);
  await page.getByRole("button", { name: "Send from Assets" }).click();
  await page.getByRole("button", { name: "Send GOLD" }).click();
  await page.getByLabel("Recipient address").fill(transfer.other);
  const max = page.getByRole("button", { name: "Max" });
  await max.click();
  await expect(page.getByLabel("Amount in GOLD")).toHaveValue("9007199254740993.001");
  await expect(page.getByText(/The 0\.001 ROOT fee/)).toBeVisible();
  expect(await bridgeSent(page)).toEqual([]);
  await page.getByRole("button", { name: "Review transaction" }).click();
  const facts = page.getByLabel("What you sign");
  await expect(facts).toContainText("9007199254740993.001 GOLD");
  await expect(facts).toContainText("0.001 ROOT");
  await expect(facts).toContainText(asset.currency.metadata.asset_id);
  await page.getByRole("button", { name: "Sign and send" }).click();
  await expect(page.getByRole("heading", { name: "Sent to the network. Waiting for a block to include it." })).toBeVisible();
  await expect(page.getByText("If included, 9007199254740993.001 GOLD will be sent. Network fee: 0.001 ROOT.", { exact: true })).toBeVisible();
  expect(await bridgeSent(page)).toMatchObject([{ asset: asset.currency.metadata.asset_id, outputs: [{ address: transfer.other, amount: asset.value }] }]);
});

async function unansweredAsset(page: Page) {
  await openSend(page, true, undefined, true);
  await page.getByRole("button", { name: "Send from Assets" }).click();
  await page.getByRole("button", { name: "Send GOLD" }).click();
  await page.getByLabel("Recipient address").fill(transfer.other);
  await page.getByLabel("Amount in GOLD").fill("1");
  await expect(page.getByRole("alert")).toHaveCount(0);
  await page.getByRole("button", { name: "Review transaction" }).click();
  await page.getByRole("button", { name: "Sign and send" }).click();
  await page.getByRole("button", { name: "Do not send" }).click();
  await expect(page.getByRole("alert")).toContainText(/The network may already have received this transaction/);
  await expect(page.getByRole("button", { name: "Review transaction" })).toBeDisabled();
  expect(await bridgeSent(page)).toEqual([]);
}

test("an asset send that got no answer is warned about on the next review of the same wallet", async ({ page }) => {
  await unansweredAsset(page);
  const notice = page.locator(".flow-panel.is-current .transaction-notice");
  await notice.getByRole("button", { name: "Check again" }).click();
  const review = notice.getByRole("button", { name: "Review new transaction" });
  await expect(review).toBeDisabled();
  await notice.getByRole("checkbox", { name: /I checked Activity/ }).check();
  expect((await bridgeCalls(page)).filter(call => call.command.endsWith("id_draft_asset_transfer"))).toHaveLength(1);
  await review.click();
  await expect(page.getByLabel("What you sign")).toBeVisible();
  await expect(notice).toContainText("An earlier transaction may still go through.");
  const calls = await bridgeCalls(page);
  expect(calls.filter(call => call.command.endsWith("id_draft_sign"))).toHaveLength(1);
  expect(calls.filter(call => call.command.endsWith("id_signed_submit"))).toHaveLength(1);
  expect(await bridgeSent(page)).toEqual([]);
});

test("a reloaded profile warns in Send about an unanswered asset transfer before drafting", async ({ page }) => {
  await unansweredAsset(page);
  await page.reload();
  await unlockProfile(page, "Tester");
  await openPage(page, "Wallets");
  await page.locator(".wallet-card").filter({ hasText: "Main wallet" }).click();
  await page.locator(".wallet-band-actions").getByRole("button", { name: "Send", exact: true }).click();
  const notice = page.locator(".flow-panel.is-current .transaction-notice");
  await expect(notice).toContainText("An earlier transaction may still go through.");
  await page.getByLabel("Recipient address").fill(transfer.other);
  await page.getByLabel("Amount in ROOT").fill("1");
  await expect(page.getByRole("button", { name: "Review transaction" })).toBeDisabled();
  await notice.getByRole("button", { name: "Check again" }).click();
  await expect(notice.getByRole("checkbox", { name: /I checked Activity/ })).not.toBeChecked();
  await expect(notice.getByRole("button", { name: "Review new transaction" })).toBeDisabled();
  const calls = await bridgeCalls(page);
  expect(calls.some(call => /id_draft_|id_signed_submit/.test(call.command))).toBe(false);
  expect(await bridgeSent(page)).toEqual([]);
});

test("making a swap offer is refused while the account has a transaction waiting", async ({ page }) => {
  await openSend(page, true);
  const headers = { "access-control-allow-origin": "*", "access-control-allow-headers": "content-type, accept", "access-control-allow-methods": "POST, OPTIONS" };
  // Registered after openSend's routes, so these answer first: swaps are on, and the account has a transaction in the pool.
  await page.route("**/api/network/configuration", route => route.fulfill({ headers, json: { ...recorded.configuration, seedbed: { assets: true, time_locks: true, htlc: true, swaps: true } } }));
  await page.route("**/api/account/details", route => route.fulfill({ headers, json: { ...recorded.details, address: route.request().postDataJSON()?.account_identifier?.address, mempool_nonce: String(Number(recorded.details.nonce) + 1) } }));
  await page.getByRole("navigation", { name: "Main navigation" }).getByRole("button", { name: "Wallets", exact: true }).click();
  await page.locator(".wallet-card").filter({ hasText: "Main wallet" }).click();
  await page.getByRole("button", { name: "More wallet actions" }).click();
  await page.getByRole("button", { name: "Swap", exact: true }).click();
  await page.getByRole("button", { name: "Make an offer" }).click();
  await page.getByRole("combobox", { name: /^You want/ }).selectOption(asset.currency.metadata.asset_id);
  await page.getByLabel("Amount you give in ROOT").fill("1");
  await page.getByLabel("Amount you want", { exact: true }).fill("2");
  await page.getByLabel("Expiry block").fill("100000");
  await page.getByRole("button", { name: "Review the offer" }).click();
  await expect(page.getByRole("alert")).toContainText("You have a transaction waiting to confirm. Make the offer once it is in a block.");
  await expect(page.getByRole("button", { name: "Sign the offer" })).toHaveCount(0);
  expect(await bridgeCalls(page).then(calls => calls.map(call => call.command))).not.toContain("plugin:iceroot|id_draft_offer");
});

for (const token of ["ROOT", "GOLD"]) {
  const custom = token === "GOLD";
  test(`${token} Max reviews the current name holder and vetoes a change before signing`, async ({ page }) => {
    let holder = transfer.other;
    const requests: string[] = [];
    await openSend(page, custom, name => {
      requests.push(name);
      return name === "genesisbr" ? holder : null;
    });
    if (custom) {
      await page.getByRole("button", { name: "Send from Assets" }).click();
      await page.getByRole("button", { name: "Send GOLD" }).click();
    }
    const recipient = page.getByLabel("Recipient address", { exact: true });
    const max = page.getByRole("button", { name: "Max", exact: true });
    const review = page.getByRole("button", { name: "Review transaction" });
    const sign = page.getByRole("button", { name: "Sign and send" });
    const facts = page.getByLabel("What you sign");
    await recipient.fill("NoSuchName");
    await expect(page.getByText(/No registered name found for nosuchname/)).toBeVisible();
    await expect(max).toBeDisabled();
    await expect(review).toBeDisabled();
    await recipient.fill("GenEsisBR");
    await expect(page.locator(".recipient-resolution")).toHaveText("genesisbr → " + holder);
    await max.click();
    await expect(page.getByLabel("Amount in " + token)).toHaveValue(custom ? "9007199254740993.001" : "1.999");
    holder = transfer.tracked;
    await review.click();
    await expect(facts.locator(".recipient-resolution")).toHaveText("genesisbr → " + holder);
    const alert = page.getByRole("alert").filter({ hasText: "The registered owner of genesisbr has changed." });
    await expect(alert).toContainText(transfer.other);
    await expect(alert).toContainText(holder);
    await expect(sign).toBeDisabled();
    await page.getByRole("checkbox", { name: /I checked the new/ }).check();
    holder = transfer.contact;
    await sign.click();
    await expect(alert).toContainText(holder);
    await expect(alert).toContainText(transfer.tracked);
    await expect(sign).toBeDisabled();
    expect((await bridgeCalls(page)).some(call => call.command.endsWith("id_draft_sign"))).toBe(false);
    await page.getByRole("button", { name: "Edit details" }).click();
    await expect(page.locator(".flow-panel-content.is-entering .recipient-resolution")).toHaveText("genesisbr → " + holder);
    await review.click();
    await expect(facts.locator(".recipient-resolution")).toHaveText("genesisbr → " + holder);
    await sign.click();
    await expect(page.getByRole("button", { name: "Done", exact: true })).toBeVisible();
    expect(await bridgeSent(page)).toMatchObject([{ outputs: [{ address: holder, amount: custom ? asset.value : "1999000000000000000" }] }]);
    expect(requests).toEqual(["nosuchname", ...Array(5).fill("genesisbr")]);
  });

  test(`${token} signs only the addresses of a mixed recipient list`, async ({ page }) => {
    await openSend(page, custom, name => name === "genesisbr" ? transfer.other : null);
    if (custom) {
      await page.getByRole("button", { name: "Send from Assets" }).click();
      await page.getByRole("button", { name: "Send GOLD" }).click();
    }
    await page.getByRole("button", { name: custom ? "Add recipient" : "Multiple recipients" }).click();
    for (const [index, to] of ["GenesisBR", transfer.tracked].entries()) {
      await page.getByLabel(`Recipient ${index + 1}${custom ? " address" : ""}`, { exact: true }).fill(to);
      await page.getByLabel(`Amount in ${token} for recipient ${index + 1}`).fill("0.25");
    }
    const mapping = "genesisbr → " + transfer.other;
    await expect(page.locator(".recipient-resolution")).toHaveText(mapping);
    await page.getByRole("button", { name: "Review transaction" }).click();
    const facts = page.getByLabel("What you sign");
    await expect(facts.locator(".recipient-resolution")).toHaveText(mapping);
    await expect(facts).toContainText(transfer.tracked);
    await page.getByRole("button", { name: "Sign and send" }).click();
    await expect(page.getByRole("button", { name: "Done", exact: true })).toBeVisible();
    const amount = custom ? "250" : "250000000000000000";
    expect(await bridgeSent(page)).toMatchObject([{ outputs: [{ address: transfer.other, amount }, { address: transfer.tracked, amount }] }]);
  });
}

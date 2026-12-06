// Read run against the first devnet: pick Custom, enter host:port, confirm the chain, follow a funded
// account and see its balance, history, the newest blocks and the validators; a node of another
// chain id is refused; the banners show. Needs E2E_RELAY and a funded address (see
// scripts/e2e-devnet.sh). Sending is covered by devnet-send.e2e.ts (a mock native side) and src-tauri/tests/native_flow.rs.
import { expect, test } from "@playwright/test";
import { ALIAS_HOST, ask, checkNode, devnetFromEnv, expectsUnencryptedNote, finishProfileAndTrack, formatRoot, openPage, serveNode, skipWalletWelcome, startProfile } from "./devnet";

const net = devnetFromEnv();

test("the picker offers Mainnet (not live), Testnet (not available) and Custom", async ({ page }) => {
  await serveNode(page, net);
  await startProfile(page);
  const choices = page.getByRole("radiogroup", { name: "Select network" });
  await expect(choices.getByRole("radio", { name: /^Mainnet/ })).toBeDisabled();
  await expect(choices.getByRole("radio", { name: /^Mainnet/ })).toContainText("Not live yet");
  await expect(choices.getByRole("radio", { name: /^Testnet/ })).toBeDisabled();
  await expect(choices.getByRole("radio", { name: /^Custom/ })).toBeEnabled();
});

test("Custom host:port shows the node's name, chain id and height before it is confirmed", async ({ page, request }) => {
  await serveNode(page, net);
  await startProfile(page);
  await checkNode(page, net.relay, net.indexer);
  const config = await ask(request, net.relay, "/network/configuration", {});
  const look = page.getByRole("status", { name: "The node" });
  await expect(look).toContainText(String(config.network));
  await expect(look).toContainText(String(config.chain_id));
  const height = Number((await look.locator("dd").nth(2).innerText()).replaceAll(",", ""));
  const now = (await ask(request, net.relay, "/network/status", {})).current_block_identifier.index;
  expect(height).toBeGreaterThan(0);
  expect(Math.abs(now - height)).toBeLessThan(50);
  await expect(look).toContainText(/following|synced|live/i);
  await expect(page.getByText(/pinned on first connection/)).toBeVisible();
});

test("a followed funded account shows balance, history, newest blocks and validators of the devnet", async ({ page, request }) => {
  await serveNode(page, net);
  await startProfile(page);
  await checkNode(page, net.relay, net.indexer);
  await expect(page.getByRole("status", { name: "The node" })).toBeVisible();
  await finishProfileAndTrack(page, net.address);

  // Overview: balance equal to the node's, network panel, newest blocks, recent activity.
  await openPage(page, "Overview");
  const balance = await ask(request, net.relay, "/account/balance", { account_identifier: { address: net.address } });
  const units: string = balance.balances[0].value;
  expect(BigInt(units)).toBeGreaterThan(0n);
  await expect(page.getByText(`${formatRoot(units)} ROOT`).first()).toBeVisible();
  await expect(page.getByText(/^Block [\d,]+ · \d+ transactions? · by tice1/).first()).toBeVisible();
  await expect(page.getByText("Known to the chain")).toBeVisible();

  // Assets: the account's facts.
  await openPage(page, "Assets");
  await expect(page.getByText(`${formatRoot(units)} ROOT`).first()).toBeVisible();
  await expect(page.getByText("Authentication")).toBeVisible();

  // Activity: as many rows as the indexer has for the address (first page), the funding among them.
  await openPage(page, "Activity");
  const history = await ask(request, net.indexer, "/search/transactions", { address: net.address, offset: 0, limit: 25 });
  const rows = page.getByText(/ · (Sent|Received|To self) · confirmed in block \d+/);
  await expect(rows).toHaveCount(Math.min(history.total_count, 25));
  await expect(page.getByText(/Not final: this network has no finality\./).first()).toBeVisible();

  // The block-1 genesis credit is the account's oldest record, so on a chain that has grown it is on the last page,
  // not the first. The indexer says how many pages there are and that its oldest record is in block 1; the page then
  // gets there the way a holder does, with "Older", one page at a time (the screen has no jump to a page).
  const oldest = await ask(request, net.indexer, "/search/transactions", { address: net.address, offset: history.total_count - 1, limit: 1 });
  expect(oldest.transactions[0].block_identifier.index, "the indexer's oldest record of the account is in block 1").toBe(1);
  const lastPage = Math.ceil(history.total_count / 25);
  test.setTimeout(60_000 + lastPage * 2_000);
  const genesis = page.getByText(/genesis issue · Received · confirmed in block 1 /);
  const older = page.getByRole("button", { name: "Older" });
  // The chain may add records while the pages are turned, which can add one page at the end: a few spare steps.
  for (let step = 1; step < lastPage + 3 && !(await genesis.isVisible()); step++) {
    await expect(older, `stalled on page ${step} of ${lastPage}: Older is not enabled`).toBeEnabled({ timeout: 20_000 });
    const read = page.waitForResponse(response => response.url().includes("/search/transactions") && response.request().postData()?.includes(`"offset":${step * 25}`) === true, { timeout: 20_000 });
    await older.click();
    await read.catch(() => { throw new Error(`stalled on page ${step} of ${lastPage}: no answer for the next page (offset ${step * 25})`); });
    await expect(page.getByText(`Page ${step + 1}`, { exact: true }), `stalled on page ${step} of ${lastPage}: page ${step + 1} did not show`).toBeVisible();
    // Let the page take the answer before the button and the rows are read again.
    await page.evaluate(() => new Promise(done => requestAnimationFrame(() => setTimeout(done))));
  }
  await expect(genesis, `the genesis credit is not on the last page the walk reached (${lastPage} pages read at the start)`).toBeVisible();
  await expect(older).toBeDisabled();

  // Validators: the directory has the node's count and shows addresses and status.
  await openPage(page, "Validators");
  const validators = await ask(request, net.relay, "/validator/list", { offset: 0, limit: 100 });
  const entries: { address: string }[] = validators.validators;
  expect(entries.length).toBeGreaterThan(0);
  await expect(page.getByText("Validator directory")).toBeVisible();
  await expect(page.getByText(entries[0]!.address)).toBeVisible();
  await expect(page.locator(".validator-row")).toHaveCount(entries.length);
  await expect(page.locator(".panel-head", { hasText: "Validator directory" }).locator("span")).toHaveText(String(entries.length));
  await expect(page.getByText(/^Vote weight [\d,.]+ ROOT$/).first()).toBeVisible();
});

test("a node that now answers for another chain id is refused, with a plain sentence", async ({ page }) => {
  const config = await (await page.request.post(`http://${net.relay}/api/network/configuration`, { data: { network_identifier: { blockchain: "iceroot", network: "devnet" } } })).json();
  const chain = Number(config.chain_id);
  // First connection: the chain id and genesis hash are pinned in the profile.
  const first = await serveNode(page, net);
  await startProfile(page);
  await checkNode(page, net.relay, net.indexer);
  await page.getByRole("button", { name: "Review" }).click();
  await page.getByRole("button", { name: /^Create profile/ }).click();
  await skipWalletWelcome(page);
  await expect(page.getByText("Development network. Its tokens have no value.").first()).toBeVisible();
  expect(first.length).toBeGreaterThan(0);

  // Later: the same address answers for another chain id. A fresh page, so the old routes are gone.
  const later = await page.context().newPage();
  await serveNode(later, net, { chainId: { from: chain, to: chain + 1 } });
  await later.goto("/");
  await later.getByRole("button", { name: /Tester/ }).first().click();
  await expect(later.getByRole("alert").filter({ hasText: `This node serves chain ${chain + 1}, not the pinned chain ${chain}. It was not used.` })).toBeVisible({ timeout: 20_000 });
  await expect(later.getByRole("button", { name: /Connection status: Untrusted RPC/ })).toBeVisible();
  // Nothing of the other chain is read for this profile.
  await expect(later.getByText(/Read at block/)).toHaveCount(0);
});

test("the banners show: development network, and an unencrypted remote address", async ({ page }) => {
  await serveNode(page, net);
  await startProfile(page);
  await checkNode(page, net.relay, net.indexer);
  await expect(page.getByText("Development network. Its tokens have no value.")).toBeVisible();
  // The configured node: flagged exactly when it is plain http to a host that is not this machine.
  if (expectsUnencryptedNote(net)) await expect(page.getByText("This connection is not encrypted").first()).toBeVisible();
  else await expect(page.getByText("This connection is not encrypted")).toHaveCount(0);
  await page.getByRole("button", { name: "Change" }).click();

  // The same node under a host name that is not this machine, over plain http.
  const [, relayPort] = /:(\d+)$/.exec(net.relay)!;
  const [, indexerPort] = /:(\d+)$/.exec(net.indexer)!;
  await checkNode(page, `${ALIAS_HOST}:${relayPort}`, `${ALIAS_HOST}:${indexerPort}`);
  await expect(page.getByText("This connection is not encrypted")).toBeVisible();
  await expect(page.getByText("Development network. Its tokens have no value.")).toBeVisible();

  // The banner stays on the pages once the profile is made.
  await page.getByRole("button", { name: "Review" }).click();
  await page.getByRole("button", { name: /^Create profile/ }).click();
  await skipWalletWelcome(page);
  await expect(page.getByText("Development network. Its tokens have no value.").first()).toBeVisible();
  await expect(page.getByText("This connection is not encrypted").first()).toBeVisible();
  await expect(page.getByRole("button", { name: /choose network/ }).first()).toBeVisible();
});

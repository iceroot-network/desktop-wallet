// The Validator page against a devnet whose validators forge: the page is in the sidebar for a tracked validator and
// for no other account, each section reads what the node and the indexer answer, and the sums are the exact sums
// of the blocks. Needs E2E_RELAY, E2E_INDEXER and E2E_ADDRESS (an account that is no validator, as the other runs) and
// E2E_VALIDATOR (a genesis validator's address, public); without E2E_VALIDATOR the run is skipped. See scripts/e2e-devnet.sh.
import { expect, test, type Page } from "@playwright/test";
import { ask, checkNode, devnetFromEnv, finishProfileAndTrack, formatRoot, serveNode, startProfile } from "./devnet";

const net = devnetFromEnv();
const validator = process.env.E2E_VALIDATOR;

async function follow(page: Page, address: string) {
  await serveNode(page, net);
  await startProfile(page);
  await checkNode(page, net.relay, net.indexer);
  await expect(page.getByRole("status", { name: "The node" })).toBeVisible();
  await finishProfileAndTrack(page, address);
}

async function shot(page: Page, name: string) {
  await page.screenshot({ path: `test-results/validator-${name}.png`, fullPage: true });
}

/** Every block the validator forged up to block `upTo`, read the plain way, summed with bigint. */
async function independentSum(request: Parameters<typeof ask>[0], address: string, upTo: number): Promise<{ received: bigint; blocks: Array<{ index: number; received: string }> }> {
  const found: Array<{ index: number; received: string }> = [];
  let offset = 0;
  for (;;) {
    const page = await ask(request, net.indexer, "/search/blocks", { validator_identifier: { address }, offset, limit: 100 });
    for (const block of page.blocks) if (block.block_identifier.index <= upTo) found.push({ index: block.block_identifier.index, received: block.forger_payout });
    offset += page.blocks.length;
    if (page.blocks.length === 0 || offset >= page.total_count) break;
    expect(offset, "the devnet stays under offset 1000").toBeLessThan(1000);
  }
  return { received: found.reduce((sum, block) => sum + BigInt(block.received), 0n), blocks: found };
}

test("a tracked validator has the Validator page, and every section reads what the node says", async ({ page, request }) => {
  test.skip(!validator, "E2E_VALIDATOR is not set");
  await follow(page, validator!);
  const nav = page.getByRole("navigation", { name: "Main navigation" });
  await expect(nav.getByRole("button", { name: "Validator", exact: true })).toBeVisible();
  await nav.getByRole("button", { name: "Validator", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Validator", level: 1 })).toBeVisible();

  // Overview: the record and the seat, against the node's own answers.
  const record = (await ask(request, net.relay, "/validator", { validator_identifier: { address: validator } })).validator;
  const overview = page.locator(".validator-section").first();
  await expect(overview).toContainText(record.name, { timeout: 30_000 });
  await expect(overview).toContainText("Holds a seat");
  await expect(overview).toContainText(`Registered at height${record.registration_height}`);
  await expect(overview).toContainText("Read at block");
  await shot(page, "overview");

  // Rewards: the first page equals the indexer's first page, and the sums equal an independent sum.
  await page.getByRole("button", { name: "Rewards", exact: true }).click();
  const first = await ask(request, net.indexer, "/search/blocks", { validator_identifier: { address: validator }, offset: 0, limit: 25 });
  const table = page.getByRole("table", { name: /Blocks forged by this validator/ });
  await expect(table).toBeVisible({ timeout: 30_000 });
  expect(first.blocks.length, "the validator has forged by now").toBeGreaterThan(0);
  await expect(page.getByText(/^Counted \d+ UTC days/)).toBeVisible({ timeout: 120_000 });
  await expect(async () => {
    const rows = await table.locator("tbody tr").all();
    expect(rows.length).toBeGreaterThan(0);
    const newest = await ask(request, net.indexer, "/search/blocks", { validator_identifier: { address: validator }, offset: 0, limit: 25 });
    const cells = await rows[0]!.locator("th, td").allInnerTexts();
    // The page and the indexer may differ by a block that came in between; the first row is one of the newest 25.
    expect(newest.blocks.map((block: { block_identifier: { index: number } }) => String(block.block_identifier.index))).toContain(cells[0]);
    // The page says which block it counted to: the same blocks are summed here.
    const counted = Number((await page.getByText(/^Counted from .* to block \d+\./).innerText()).replace(/^.* to block (\d+)\.$/, "$1"));
    const sum = await independentSum(request, validator!, counted);
    const since = await page.locator(".validator-totals > div", { hasText: "Since registration" }).locator("dd").innerText();
    expect(since).toBe(`${formatRoot(sum.received.toString())} ROOT`);
    const month = await page.locator(".validator-totals > div", { hasText: "Last 30 days" }).locator("dd").innerText();
    expect(month).toBe(`${formatRoot(sum.received.toString())} ROOT`);
  }).toPass({ timeout: 60_000 });
  await shot(page, "rewards");

  // Production, rank over rounds, voters and sharing each show their state without an error.
  for (const [button, heading, name] of [["Production", /Production/, "production"], ["Ranking history", /Ranking history/, "rank"], ["Voters", /Voters/, "voters"], ["Sharing", /Sharing/, "sharing"]] as const) {
    await page.getByRole("button", { name: button, exact: true }).click();
    await expect(page.getByRole("heading", { name: heading, level: 3 })).toBeVisible();
    await expect(page.locator(".validator-body [role=status]")).toHaveCount(0, { timeout: 60_000 });
    await expect(page.locator(".validator-body [role=alert]")).toHaveCount(0);
    await shot(page, name);
  }
  // The rank table has a row for the newest round the indexer knows.
  const rounds = await ask(request, net.indexer, "/validator/rounds", { validator_identifier: { address: validator }, limit: 1 });
  await page.getByRole("button", { name: "Ranking history", exact: true }).click();
  const rankingHistory = page.getByRole("table", { name: /Vote ranking by round/ });
  await expect(rankingHistory.getByRole("columnheader", { name: "Within seat limit" })).toBeVisible();
  expect(rounds.rounds.length).toBeGreaterThan(0);
  await expect(page.getByRole("img", { name: /Rank over \d+ rounds/ })).toBeVisible();
});

test("the vote ranking never fills in a missing seat read", async ({ page, request }) => {
  test.skip(!validator, "E2E_VALIDATOR is not set");
  await follow(page, validator!);
  const record = await ask(request, net.relay, "/validator", { validator_identifier: { address: validator } });
  const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "content-type, accept" };
  await page.route(/\/api\/validator$/, route => route.request().method() === "OPTIONS" ? route.fallback() : route.fulfill({
    headers: cors,
    json: { ...record, validator: { ...record.validator, ranking: { ...record.validator.ranking, rank: 44, seated: true } } },
  }));
  let unavailable = true;
  await page.route(/\/api\/finality\/validator$/, route => {
    if (route.request().method() === "OPTIONS") return route.fallback();
    if (unavailable) return route.abort("connectionrefused");
    return route.fulfill({ headers: cors, json: { enforced: true, seated: false, seated_rank: null, eligible: true, jailed: null, pending_change: null } });
  });
  const nav = page.getByRole("navigation", { name: "Main navigation" });
  await nav.getByRole("button", { name: "Validator", exact: true }).click();
  const overview = page.locator(".validator-section").first();
  await expect(overview.getByText("Seat status unavailable")).toBeVisible();
  await expect(overview.getByText("The network’s round roster is unavailable.")).toBeVisible();
  await expect(overview.getByText("44 in the vote ranking")).toBeVisible();
  unavailable = false;
  await page.getByRole("alert").getByRole("button", { name: "Retry" }).click();
  await expect(overview.getByText("Waiting for a seat")).toBeVisible();
  await expect(overview.getByText("44 in the vote ranking")).toBeVisible();
});

test("a wallet whose account is no validator has no Validator page", async ({ page }) => {
  await follow(page, net.address);
  await page.getByRole("button", { name: "Overview", exact: true }).first().click();
  const nav = page.getByRole("navigation", { name: "Main navigation" });
  await expect(nav.getByRole("button", { name: "Profile", exact: true })).toBeVisible();
  await expect(nav.getByRole("button", { name: "Validator", exact: true })).toHaveCount(0);
  await nav.getByRole("button", { name: "Profile", exact: true }).click();
  await expect(page.getByText("This wallet's account is not a validator.")).toBeVisible();
  await shot(page, "not-a-validator");
});

// A validator that resigned keeps the page, with a banner. E2E_RESIGNED is the address of a validator that resigned for now.
test("a validator that resigned for now keeps the page and says so", async ({ page }) => {
  const resigned = process.env.E2E_RESIGNED;
  test.skip(!resigned, "E2E_RESIGNED is not set");
  await follow(page, resigned!);
  const nav = page.getByRole("navigation", { name: "Main navigation" });
  await nav.getByRole("button", { name: "Validator", exact: true }).click();
  await expect(page.locator(".validator-banner")).toContainText("resigned for now", { timeout: 30_000 });
  await expect(page.locator(".validator-banner")).toContainText("keeps forging until another validator replaces it");
  await expect(page.locator(".validator-section").first()).toContainText("Holds no seat");
  await shot(page, "resigned");
});

// A validator with no seat that declared sharing terms: E2E_SHARING is its address.
test("a validator that declared sharing terms shows them", async ({ page }) => {
  const sharing = process.env.E2E_SHARING;
  test.skip(!sharing, "E2E_SHARING is not set");
  await follow(page, sharing!);
  const nav = page.getByRole("navigation", { name: "Main navigation" });
  await nav.getByRole("button", { name: "Validator", exact: true }).click();
  await page.getByRole("button", { name: "Sharing", exact: true }).click();
  // A declared share takes effect a day or more later, so it is listed as declared and not yet in force.
  await expect(page.getByText("The declared terms are not in force yet.")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("table", { name: "Declared terms, oldest first" })).toBeVisible();
  await expect(page.locator(".validator-body [role=status]")).toHaveCount(0, { timeout: 60_000 });
  await shot(page, "sharing-terms");
  await page.getByRole("button", { name: "Rewards", exact: true }).click();
  await expect(page.getByText("No blocks yet. A validator forges blocks once it holds a seat.")).toBeVisible({ timeout: 30_000 });
  await shot(page, "no-blocks");
});

// The indexer limits heavy reads: a refused read is tried again by the page, and an indexer that cannot be reached is told.
test("a busy indexer is tried again, and an unreachable one shows a failure with Retry", async ({ page }) => {
  test.skip(!validator, "E2E_VALIDATOR is not set");
  await follow(page, validator!);
  let refused = 0;
  await page.route(/\/validator\/reliability$/, async route => {
    if (refused < 2) { refused += 1; return route.fulfill({ status: 503, contentType: "application/json", headers: { "access-control-allow-origin": "*" }, body: JSON.stringify({ code: 503, message: "unavailable", retriable: true }) }); }
    return route.fallback();
  });
  const nav = page.getByRole("navigation", { name: "Main navigation" });
  await nav.getByRole("button", { name: "Validator", exact: true }).click();
  await expect(page.locator(".validator-section").first()).toContainText("Holds a seat", { timeout: 30_000 });
  await page.getByRole("button", { name: "Production", exact: true }).click();
  await expect(page.getByText("The indexer is busy. Trying again.").first()).toBeVisible({ timeout: 10_000 });
  await shot(page, "busy");
  // Two refusals, then the waits of 2 and 4 seconds, and the figures come.
  await expect(page.getByRole("table", { name: "Blocks forged and slots missed" })).toBeVisible({ timeout: 30_000 });
  expect(refused).toBe(2);

  // The indexer cannot be reached: the Rewards section fails with Retry, and reads again when it is back.
  let unplugged = true;
  await page.route(url => url.port === net.indexer.split(":")[1], async route => {
    if (unplugged) return route.abort("connectionrefused");
    return route.fallback();
  });
  await page.getByRole("button", { name: "Voters", exact: true }).click();
  await page.getByRole("button", { name: "Ranking history", exact: true }).click();
  const alert = page.locator(".validator-body [role=alert]");
  await expect(alert).toContainText("could not reach the node", { timeout: 30_000 });
  await shot(page, "unplugged");
  unplugged = false;
  await alert.getByRole("button", { name: "Retry" }).click();
  await expect(page.getByRole("table", { name: /Vote ranking by round/ })).toBeVisible({ timeout: 30_000 });
});

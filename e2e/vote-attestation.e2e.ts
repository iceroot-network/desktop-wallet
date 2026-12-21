// Offline. The bridge stands in for the native plugin, including the submit refusal.
// No transaction leaves the browser and all node reads use recorded answers.
import { expect, test, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { checkNode, completeProfilePassword, openWalletDetails, startProfile } from "./devnet";
import { bridgeCalls, bridgeSent, installBridge } from "./mockBridge";

const recorded = JSON.parse(readFileSync(new URL("../src/test/heartwood-answers.json", import.meta.url), "utf8"));
const [first, second] = recorded.validators.validators;
const alder = { ...first, name: "alder", attestation: undefined };
const birch = { ...second, name: "birch" };
const cedar = { ...first, name: "cedar", address: recorded.blocks.blocks[0].producer, ranking: { ...first.ranking, rank: 3 } };

async function serveVote(page: Page, current: { validator: string; basis_points: number }[] = []) {
  let omitCedar = false;
  const vote = { minEntries: 1, maxEntries: 3, maxBasisPointsPerValidator: 10_000 };
  const responses: Record<string, unknown> = {
    "/network/list": recorded.list,
    "/network/configuration": { ...recorded.configuration, milestone: { ...recorded.configuration.milestone, vote } },
    "/network/status": recorded.status,
    "/indexer/status": recorded.indexerStatus,
    "/account/balance": recorded.balance,
    "/account/details": { ...recorded.details, vote: current },
    "/finality/validator": { enforced: true, seated: true, eligible: true, pending_change: null },
    "/search/transactions": recorded.history,
    "/search/blocks": recorded.blocks,
  };
  const headers = { "access-control-allow-origin": "*", "access-control-allow-headers": "content-type, accept", "access-control-allow-methods": "POST, OPTIONS" };
  await page.route("**/api/**", async route => {
    const request = route.request();
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers });
    const path = new URL(request.url()).pathname.slice("/api".length);
    if (path === "/validator/list") {
      // A second validator loses its attestation after review. The refusal itself carries only a code.
      const refused = (await bridgeCalls(page)).some(call => call.command.endsWith("id_signed_submit"));
      const validators = [alder, refused ? { ...birch, attestation: null } : birch];
      if (!omitCedar) validators.push(cedar);
      return route.fulfill({ headers, json: { ...recorded.validators, total_count: validators.length, next_offset: null, validators } });
    }
    return route.fulfill({ headers, status: Object.hasOwn(responses, path) ? 200 : 404, json: responses[path] ?? {} });
  });
  return (omit: boolean) => { omitCedar = omit; };
}

test("short addresses expand on demand and the vote split stays in view while scrolling", async ({ page }) => {
  await installBridge(page, { address: recorded.address, preview: { contacts: [] } });
  await serveVote(page, [{ validator: "birch", basis_points: 10_000 }]);
  await startProfile(page);
  await checkNode(page, "127.0.0.1:27669", "127.0.0.1:28670");
  await completeProfilePassword(page);
  const wallet = await openWalletDetails(page);
  await wallet.getByRole("button", { name: "Voting", exact: true }).click();
  const nameSize = await wallet.getByText("birch", { exact: true }).evaluate(el => getComputedStyle(el).fontSize);
  await wallet.getByRole("button", { name: "Open Validators" }).click();
  const details = page.getByRole("button", { name: "Details for birch" });
  const short = `${birch.address.slice(0, 10)}…${birch.address.slice(-6)}`;
  await expect(details.locator("strong")).toHaveCSS("font-size", nameSize);
  await expect(details.locator("code")).toHaveText(short);
  await expect(details).toHaveAttribute("title", birch.address);
  await details.click();
  await expect(page.getByRole("dialog").getByText(birch.address)).toBeVisible();
  await page.getByRole("button", { name: "Close", exact: true }).click();

  await openWalletDetails(page);
  await wallet.getByRole("button", { name: "Change Vote" }).click();
  await page.setViewportSize({ width: 1000, height: 480 });
  const summary = page.locator(".vt-summary");
  await expect(details.locator("code")).toHaveText(short);
  await expect(summary).toContainText("100.00%");
  await page.getByRole("checkbox", { name: /^cedar/ }).check();
  await page.getByText(/^Current vote ·/).click();
  const current = page.getByRole("list", { name: "Vote allocation" });
  await expect(current.getByText(birch.address)).toBeHidden();
  await current.getByText(short).click();
  await expect(current.getByText(birch.address)).toBeVisible();
  const content = page.locator(".content");
  const distance = await content.evaluate(el => { el.scrollTop = el.scrollHeight; return el.scrollTop; });
  expect(distance).toBeGreaterThan(200);
  await expect(summary).toBeInViewport({ ratio: 0.99 });
  await expect(summary.locator(".vt-selection strong")).toHaveText("2");
  await expect(summary).toContainText("50.00%");
  const top = (el: Element) => el.getBoundingClientRect().top;
  expect(Math.abs(await summary.evaluate(top) - await content.evaluate(top))).toBeLessThan(1);
});

test("vote flags missing attestations, preserves other picks and names a validator lost at submission", async ({ page }) => {
  await installBridge(page, {
    address: recorded.address,
    voteRefusal: {
      validator: birch.name,
      error: {
        code: "NotSent", message: "the relay did not take the transaction: it was not sent",
        details: { reason: "validator_offline", refusal: "validator_offline" },
      },
    },
  });
  const omitCedar = await serveVote(page);
  await startProfile(page);
  await checkNode(page, "127.0.0.1:27669", "127.0.0.1:28670");
  await completeProfilePassword(page);
  const wallet = await openWalletDetails(page);
  await wallet.getByRole("button", { name: "Start voting" }).click();
  const pick = (name: string) => page.getByRole("checkbox", { name: new RegExp("^" + name) });
  const remove = page.getByRole("button", { name: /Remove flagged/ });
  const review = page.getByRole("button", { name: "Review transaction" });
  const sign = page.getByRole("button", { name: "Sign and send" });

  await expect(page.getByRole("row").filter({ has: pick("alder") })).toContainText("No attestation");
  for (const name of ["alder", "birch", "cedar"]) await pick(name).check();
  const warning = page.getByRole("alert").filter({ hasText: "No recent attestation for alder" });
  await expect(warning).toBeVisible();
  await review.click();
  await expect(sign).toBeDisabled();
  await expect(warning).toBeVisible();
  const ring = page.locator(".vote-review .split-chart");
  const slices = ring.locator("circle[stroke-dasharray]");
  const shares = page.getByRole("region", { name: "Validator shares and addresses" });
  await expect(ring).toBeVisible();
  await expect(slices).toHaveCount(3);
  await page.getByRole("button", { name: "View all 3 validators" }).click();
  const flagged = shares.getByRole("listitem").filter({ hasText: "alder" });
  await expect(flagged).toContainText("No attestation");
  await expect(flagged).toContainText(alder.address);
  await expect(sign).toBeDisabled();
  await remove.click();
  await expect(pick("alder")).not.toBeChecked();
  await expect(pick("birch")).toBeChecked();
  await expect(pick("cedar")).toBeChecked();
  await review.click();
  await expect(slices).toHaveCount(2);
  await page.getByRole("button", { name: "View all 2 validators" }).click();
  await expect(shares.getByRole("listitem")).toContainText(["birch", "cedar"]);
  await expect(shares.getByText("5000 basis points")).toHaveCount(2);
  await shares.getByRole("listitem").filter({ hasText: "birch" }).hover();
  await expect(ring).toContainText("birch");
  await expect(ring).toContainText("50%");
  expect((await bridgeCalls(page)).some(call => call.command.endsWith("id_draft_sign"))).toBe(false);

  // On a short window an expanded review can leave the warning above the visible area.
  await page.setViewportSize({ width: 1024, height: 480 });
  omitCedar(true);
  await sign.click();
  const incomplete = page.getByRole("alert").filter({ hasText: "Could not verify every selected validator." });
  await expect(incomplete).toBeInViewport({ ratio: 0.99 });
  await expect(sign).toBeDisabled();
  omitCedar(false);
  await incomplete.getByRole("button", { name: "Check again" }).click();
  await expect(sign).toBeEnabled();
  await expect(shares.getByText("5000 basis points")).toHaveCount(2);
  expect((await bridgeCalls(page)).some(call => call.command.endsWith("id_draft_sign"))).toBe(false);
  await sign.click();
  const refusal = page.getByRole("alert").filter({ hasText: "birch has not confirmed it is online (no recent attestation)" });
  await expect(refusal).toContainText("Remove it from your vote or try later.");
  await expect(refusal).toBeInViewport({ ratio: 0.99 });
  await expect(page.getByText(/validator_offline/)).toHaveCount(0);
  await remove.click();
  await expect(pick("birch")).not.toBeChecked();
  await expect(pick("cedar")).toBeChecked();
  const commands = (await bridgeCalls(page)).map(call => call.command);
  expect(commands.filter(name => name.endsWith("id_signed_submit"))).toHaveLength(1);
  expect(commands).toContain("plugin:iceroot|id_signed_release");
  await review.click();
  await expect(slices).toHaveCount(1);
  await expect(page.locator(".vote-review .vote-stat").first()).toContainText("100%");
  expect(await bridgeSent(page)).toEqual([]);
  await sign.click();
  await expect.poll(() => bridgeSent(page)).toEqual([
    expect.objectContaining({ entries: [{ validator: "cedar", basisPoints: 10_000 }] }),
  ]);
});

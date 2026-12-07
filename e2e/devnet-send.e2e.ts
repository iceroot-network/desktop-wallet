// Create, receive, send and restore through the screens, against the first devnet's reads, with a MOCK of the
// app's native side (mockBridge.ts). This run proves the screens and the page's logic; it proves nothing about
// keys, signatures or the network accepting a transaction: the mock never signs and never broadcasts. The native
// side is proven by src-tauri/tests/native_flow.rs.
// (scripts/e2e-devnet.sh does that) and E2E_RELAY plus a funded address like the read run.
import { expect, test, type Page } from "@playwright/test";
import { ask, checkNode, devnetFromEnv, formatRoot, openPage, serveNode, startProfile } from "./devnet";
import { bridgeCalls, bridgeKeystores, bridgePageStorage, bridgeSent, installBridge } from "./mockBridge";

const net = devnetFromEnv();
const PASSWORD = "a long test password 2026";
const WORDS = "abandon ability able about above absent absorb abstract absurd abuse access accident account accuse achieve acid acoustic acquire across act action actor actress actual".split(" ");
/** A valid address of this devnet's prefix that is not the wallet's (a throwaway of an earlier native test); nothing is sent to it here. */
const RECIPIENT = "tice1x2jhlemk9nnu02md2ae3gleqvphaepncx3el9karzmtfr2mref6q8yg7ks";

async function open(page: Page) {
  await installBridge(page, { address: net.address });
  await serveNode(page, net);
}

/** Profile on the devnet, then a new wallet: backup words, verify, password, saved. */
async function createWallet(page: Page) {
  await startProfile(page);
  await checkNode(page, net.relay, net.indexer);
  await page.getByRole("button", { name: "Review" }).click();
  await page.getByRole("button", { name: /^Create profile/ }).click();
  await page.getByRole("button", { name: /Create a new wallet/ }).click();
  await page.getByRole("button", { name: "Reveal recovery phrase" }).click();
  await page.getByRole("button", { name: /I.ve written it down/ }).click();
  // Place the missing words in the order of their empty slots.
  const slots = await page.locator("li.verify-open .phrase-index").allInnerTexts();
  for (const slot of slots.map(Number).sort((a, b) => a - b)) {
    await page.getByRole("group", { name: "Word bank" }).getByRole("button", { name: WORDS[slot - 1]!, exact: true }).click();
  }
  await page.getByRole("button", { name: /Verify phrase/ }).click();
  const fields = page.locator("input[type=password]");
  await fields.nth(0).fill(PASSWORD);
  await fields.nth(1).fill(PASSWORD);
  await page.getByRole("checkbox").check();
  await page.getByRole("button", { name: /Create wallet/ }).click();
  await expect(page.getByRole("heading", { name: "Overview", level: 1 })).toBeVisible({ timeout: 30_000 });
}

const row = (page: Page, label: string) => page.locator("[aria-label='What you sign'] > div").filter({ has: page.locator("dt", { hasText: new RegExp(`^${label}$`) }) });

async function fillSend(page: Page, recipient: string, amount: string, memo = "") {
  await page.getByLabel("Recipient address").fill(recipient);
  await page.getByLabel("Amount in ROOT").fill(amount);
  if (memo) await page.getByLabel(/^Memo/).fill(memo);
}

test("create: a new wallet takes its address from the (mock) key, saves a keystore and passes no secret as plain text", async ({ page, request }) => {
  await open(page);
  await createWallet(page);
  // The wallet is the funded address (the mock's one key), and its balance is the node's own.
  const balance = await ask(request, net.relay, "/account/balance", { account_identifier: { address: net.address } });
  await expect(page.getByText(`${formatRoot(balance.balances[0].value)} ROOT`).first()).toBeVisible({ timeout: 30_000 });
  const calls = await bridgeCalls(page);
  const names = calls.map(call => call.command.replace("plugin:iceroot|", ""));
  // The create order: the (mock) plugin makes and holds a phrase, shows its words once, seals it by number, then the keystore is saved.
  expect(names.indexOf("wallet_phrase_new")).toBeGreaterThanOrEqual(0);
  for (const [before, after] of [["wallet_phrase_new", "wallet_phrase_words"], ["wallet_phrase_words", "wallet_seal_new"], ["wallet_seal_new", "save_keystore"]] as const) {
    expect(names.indexOf(before), `${before} before ${after}`).toBeLessThan(names.indexOf(after));
  }
  // A password crosses only as bytes, a new phrase only as its number; the page never calls a raw phrase or keystore command, or anything that returns a key or a signature.
  for (const call of calls) {
    for (const [name, kind] of Object.entries(call.args)) {
      if (/password|text/.test(name) && call.command.startsWith("plugin:")) expect(kind, `${call.command}.${name}`).toBe("bytes");
      if (name === "phrase" && call.command.endsWith("wallet_seal_new")) expect(kind).toBe("number");
    }
  }
  for (const raw of ["id_key_info", "phrase_generate", "keystore_encrypt", "keystore_decrypt", "keystore_inspect", "keystore_reencrypt", "keystore_armor", "keystore_dearmor", "id_key_from_phrase", "id_key_unlock"]) expect(names, raw).not.toContain(raw);
  // The keystore saved is the SDK's text form, not the words.
  const saved = await bridgeKeystores(page);
  expect(saved).toHaveLength(1);
  expect(saved[0]).toMatch(/^irks:[A-Za-z0-9_-]+$/);
  // The words and the password are in no page storage.
  const everything = await bridgePageStorage(page);
  expect(everything).not.toContain(WORDS[0]! + " " + WORDS[1]!);
  expect(everything).not.toContain(PASSWORD);
});

test("receive: the wallet's address is shown for the network, with the funded address's own history behind it", async ({ page }) => {
  await open(page);
  await createWallet(page);
  await openPage(page, "Receive");
  await expect(page.getByText(net.address)).toBeVisible();
  await expect(page.getByRole("heading", { name: "Receive", exact: true })).toBeVisible();
  await openPage(page, "Activity");
  await expect(page.getByText(/ · (Sent|Received|To self) · confirmed in block \d+/).first()).toBeVisible({ timeout: 30_000 });
});

test("send: password, details, the preview, confirm, send; the mock records it and nothing leaves the machine", async ({ page, request }) => {
  await open(page);
  await createWallet(page);
  await page.getByRole("button", { name: "Send", exact: true }).first().click();
  await fillSend(page, RECIPIENT, "1.5", "e2e memo");

  // A wrong password opens nothing and says so in words.
  await page.getByLabel(/^Password of/).fill("not the right password");
  await page.getByRole("button", { name: "Review transaction" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "The password is wrong, or this keystore is damaged." })).toBeVisible();

  // The right one: the review shows what the (mock) draft says.
  await page.getByLabel(/^Password of/).fill(PASSWORD);
  await page.getByRole("button", { name: "Review transaction" }).click();
  await expect(page.getByText("This is exactly what you sign:")).toBeVisible({ timeout: 30_000 });
  await expect(row(page, "To")).toContainText(RECIPIENT);
  await expect(row(page, "To")).toContainText("1.5 ROOT · 1500000000000000000 base units");
  await expect(row(page, "From")).toContainText(net.address);
  await expect(row(page, "Memo")).toContainText("e2e memo");
  await expect(row(page, "Fee")).toContainText("fee floor");
  await expect(row(page, "Total leaving the account")).toContainText("1.501 ROOT");
  await expect(page.getByRole("button", { name: "Sign and send" })).toBeVisible();
  expect(await page.locator("body").innerText()).not.toMatch(/signature|witness/i);
  const id = (await row(page, "Transaction id").locator("code").innerText()).trim();

  // Editing the details drops the draft; nothing was signed or sent yet.
  await page.getByRole("button", { name: "Edit details" }).click();
  expect(await bridgeSent(page)).toEqual([]);
  await page.getByRole("button", { name: "Review transaction" }).click();
  await expect(page.getByText("This is exactly what you sign:")).toBeVisible({ timeout: 30_000 });
  // The review of the edited details replaces the first one: wait for the new id before reading it, so that a
  // review still on its way is never read as an empty or the old id.
  // An empty id (the review still being drawn) is neither the old id nor the new one.
  await expect.poll(async () => {
    const shown = (await row(page, "Transaction id").locator("code").innerText()).trim();
    return /^[0-9a-f]{64}$/.test(shown) && shown !== id;
  }, { timeout: 30_000 }).toBe(true);
  const second = (await row(page, "Transaction id").locator("code").innerText()).trim();
  expect(second).toMatch(/^[0-9a-f]{64}$/);
  expect(second).not.toBe(id);

  await page.getByRole("button", { name: "Sign and send" }).click();
  await expect(page.getByRole("status").filter({ hasText: second })).toBeVisible({ timeout: 30_000 });
  const sent = await bridgeSent(page);
  expect(sent).toHaveLength(1);
  expect(sent[0]).toEqual({ id: second, outputs: [{ address: RECIPIENT, amount: "1500000000000000000" }], memo: "e2e memo" });
  const names = (await bridgeCalls(page)).map(call => call.command.replace("plugin:iceroot|", ""));
  expect(names.filter(name => name === "id_draft_sign")).toHaveLength(1);
  expect(names.indexOf("id_draft_sign")).toBeLessThan(names.indexOf("id_signed_submit"));
  // The mock did not broadcast: the node's history of the sender does not list this id.
  const history = await ask(request, net.indexer, "/search/transactions", { address: net.address, offset: 0, limit: 25 });
  expect(JSON.stringify(history)).not.toContain(second);
});

test("send: a bad address, a bad amount and zero are refused before anything is built", async ({ page }) => {
  await open(page);
  await createWallet(page);
  await page.getByRole("button", { name: "Send", exact: true }).first().click();
  await page.getByLabel(/^Password of/).fill(PASSWORD);
  // The send form's own errors: scoped to its region, so the connection banner (also an alert) is never matched.
  const errors = page.getByRole("region", { name: "Send a transfer" }).getByRole("alert");
  await fillSend(page, "not-an-address", "1");
  await page.getByRole("button", { name: "Review transaction" }).click();
  await expect(errors.filter({ hasText: "This is not an address of the connected network" })).toBeVisible();
  await fillSend(page, RECIPIENT, "0");
  await page.getByRole("button", { name: "Review transaction" }).click();
  await expect(errors.filter({ hasText: "must be more than zero" })).toBeVisible();
  await fillSend(page, RECIPIENT, "1,5");
  await page.getByRole("button", { name: "Review transaction" }).click();
  await expect(errors.filter({ hasText: "Enter the amount" })).toBeVisible();
  expect((await bridgeCalls(page)).some(call => call.command.endsWith("id_draft_transfer"))).toBe(false);
});

test("restore: after a reload the wallet is back from its saved keystore, locked, and opens to the same address", async ({ page }) => {
  await open(page);
  await createWallet(page);
  await page.reload();
  // The profile and its wallet come back from the saved state; the key does not (the page held it).
  await page.getByRole("button", { name: /Tester/ }).first().click();
  await expect(page.getByRole("heading", { name: "Overview", level: 1 })).toBeVisible({ timeout: 30_000 });
  await page.getByRole("button", { name: "Send", exact: true }).first().click();
  await fillSend(page, RECIPIENT, "1");
  await expect(page.getByLabel(/^Password of/)).toBeVisible();
  await page.getByLabel(/^Password of/).fill("wrong wrong wrong wrong");
  await page.getByRole("button", { name: "Review transaction" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "The password is wrong, or this keystore is damaged." })).toBeVisible();
  await page.getByLabel(/^Password of/).fill(PASSWORD);
  await page.getByRole("button", { name: "Review transaction" }).click();
  await expect(page.getByText("This is exactly what you sign:")).toBeVisible({ timeout: 30_000 });
  await expect(row(page, "From")).toContainText(net.address);
  // Nothing was signed on the way.
  expect(await bridgeSent(page)).toEqual([]);
});

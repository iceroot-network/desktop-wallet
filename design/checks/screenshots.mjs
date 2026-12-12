// Run with Node >= 24 from the desktop wallet root. All data is synthetic or from test recordings.
// The browser is ephemeral. There is no native app, key, account, signing or external API.
// Example: node design/checks/screenshots.mjs overview vote validators daybreak
// Use --watch for the browser-only tracked-wallet flow, otherwise use a test bridge stub.
import { mkdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { chromium } from "../../e2e/node_modules/playwright/index.mjs";
import { completeProfilePassword } from "../../e2e/devnet.ts";
import { installBridge, bridgeSent } from "../../e2e/mockBridge.ts";
import { addressFor } from "../../src/test/addresses.ts";

const root = fileURLToPath(new URL("../../", import.meta.url));
const watch = process.argv.includes("--watch");
const out = join(root, "design/checks", watch ? "watch" : "shots");
mkdirSync(out, { recursive: true });
const recording = readFileSync(join(root, "src/test/heartwood-answers.json"), "utf8");
const d = JSON.parse(recording.replaceAll(JSON.parse(recording).address, addressFor("offline-design-wallet")));
// Fulfil every request from the build and fixtures. There is no HTTP server.
const origin = "http://127.0.0.1:5196";
const interactive = process.argv.includes("--preview");
const smoke = process.argv.includes("--smoke");
const headful = interactive && !smoke;
const validatorDemo = process.argv.includes("--validator");
const requested = process.argv.slice(2).filter(s=>!s.startsWith("--")).map(s=>s.toLowerCase());
if (interactive && watch) throw Error("Use --preview or --watch separately");
const sampleNames = "northstar aurora glacier evergreen summit tundra frostbyte atlas arctic cedar juniper boreal polaris orbital beacon ember avalanche cascade zephyr nebula moraine silverpine firn caldera obsidian altitude horizon pines serenity ridge basalt snowcap cobalt spruce evergreenlabs harbor skyward winter solstice mercury alpine rainier sapphire oakline ripple drift cypress meadow anchor cardinal riverstone fjord summitlabs lakeside northwind moonbeam icefield sprucepoint helios elm".split(" ");
const entries = sampleNames.map((name, i) => ({
  ...d.validators.validators[0], name, address: addressFor(name),
  status: i === 59 ? "resigned_temporary" : "active",
  ranking: { round: 4, seated: i < 53, rank: i + 1, vote_weight: String(BigInt(1200345 - 19070 * i - ((i * 1617) % 17936)) * 10n ** 18n), voters: 672 - 10 * i + (i * 23) % 37 },
}));
d.validators = { ...d.validators, validators: entries, total_count: entries.length, next_offset: null };
d.details.vote = validatorDemo ? [] : entries.slice(0,40).filter((_, i) => i%2 === 0).map(({ name }) => ({ validator: name, basis_points: 500 }));
d.configuration.seedbed = { assets: true, time_locks: true, htlc: true, swaps: true };
d.configuration.milestone.vote = { minEntries: 20, maxEntries: 53, maxBasisPointsPerValidator: 500 };
d.configuration.network = d.list.network_identifiers[0].network = "testnet";
d.indexerStatus.chain_id = d.status.metadata.chain_id = d.configuration.chain_id = 17668;
d.balance.balances[0].value = "18425670000000000000000";
for (const [i, [symbol, amount]] of [["FROST", 2400], ["CEDAR", 750], ["WAVE", 108]].entries()) {
  d.balance.balances.push({ value: String(amount*100), currency: { symbol, decimals: 2, metadata: { asset_id: String(i+1).repeat(64) } } });
}
const hash = text => createHash("sha256").update(text).digest("hex");
const transactions = [480, -120, 1500, 35, -245, 190, -80, 1430, 520, -150, 710, -475].map((amount, i) => {
  const t = structuredClone(d.history.transactions[0]);
  t.block_identifier.index = 163 - 9*i;
  t.block_identifier.hash = hash("block-"+i);
  const tx = t.transaction;
  tx.transaction_identifier.hash = hash("history-"+i);
  const other = entries[i].address, outgoing = amount < 0;
  const [sender, recipient] = outgoing ? [d.address,other] : [other,d.address];
  const value = String(BigInt(Math.abs(amount)) * 10n**18n);
  Object.assign(tx.metadata, { sender, confirmations: 2+9*i, nonce: String(15-i), memo: "", fee: "10000000000000000" });
  tx.metadata.body.outputs = [{ recipient, amount: value }];
  tx.operations = tx.operations.slice(0,3);
  tx.operations.forEach((o,k) => { o.account.address = k === 2 ? recipient : sender; o.amount.value = ["-"+tx.metadata.fee,"-"+value,value][k]; });
  if (i === 2 || i === 3) {
    tx.metadata.sender = d.address;
    tx.metadata.type_name = i === 2 ? "VOTE" : "VALIDATOR_REGISTER";
    tx.metadata.body = i === 2 ? { votes: d.details.vote } : { name: "glacier" };
    tx.operations = tx.operations.slice(0, 1);
    tx.operations[0].account.address = d.address;
  }
  t.finalized = true;
  return t;
});
d.history = { ...d.history, transactions, total_count: transactions.length, next_offset: null };
const methods = {
  "/account/locks": { locks: [], total_count: 0 },
  "/network/list": d.list, "/network/configuration": d.configuration, "/network/status": d.status,
  "/indexer/status": d.indexerStatus, "/account/balance": d.balance, "/account/details": d.details,
  "/search/transactions": d.history, "/search/blocks": d.blocks, "/validator/list": d.validators,
};
const cors = { "access-control-allow-origin":"*", "access-control-allow-headers":"content-type, accept", "access-control-allow-methods":"POST, OPTIONS" };
async function offline(route) {
  const req = route.request();
  const url = new URL(req.url());
  if (url.origin === origin && req.method() === "GET") {
    const asset = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
    if (asset !== "index.html" && !/^(assets|avatars|brand|scenery)\/[A-Za-z0-9_-]+\.(png|webp|svg|js|css|woff2)$/.test(asset)) {
      return route.abort("blockedbyclient");
    }
    return route.fulfill({path: join(root,"dist",asset)});
  }
  if (url.hostname !== "127.0.0.1" || !["27669","28670"].includes(url.port) || !url.pathname.startsWith("/api/")) return route.abort("blockedbyclient");
  if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
  const path = url.pathname.slice(4);
  if (req.method() !== "POST" || !(path in methods)) return route.fulfill({ status: 404, headers: cors, json: {} });
  const body = req.postDataJSON() ?? {};
  let json = methods[path];
  if (path === "/validator/list" && body.status?.includes("active")) {
    const validators = entries.filter(item => item.status === "active");
    json = { ...json, validators, total_count: validators.length };
  }
  return route.fulfill({ status: 200, headers: cors, json });
}

let browser, page;
try {
  browser = await chromium.launch({ executablePath: "/usr/bin/chromium", headless: !headful, chromiumSandbox:true, args: ["--window-size=1440,980","--disable-background-networking", "--disable-sync", "--disable-component-update", "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"] });
  const context = await browser.newContext({ baseURL: origin, locale: "en-US", serviceWorkers: "block", acceptDownloads:false, viewport: headful ? null : { width: 1440, height: 900 }, reducedMotion: interactive ? "no-preference" : "reduce" });
  await context.route("**/*", offline);
  await context.routeWebSocket("**/*", ws => ws.close());
  page = await context.newPage();
  if (!watch) await installBridge(page, {
    address: d.address,
    preview: { contacts: ["Aria", "Oliver", "Sage", "Alexandra"].map((name, i) => {
      const icon = ["avatar-02", "orbit", "S8"][i];
      return { id:"contact-"+i, address:entries[i].address, name, note:"", ...(icon ? { icon } : {}) };
    }) },
  });
  page.setDefaultTimeout(6000);
  page.on("pageerror", error => console.warn("UI error", error.message.slice(0,120)));
  const button = name => page.getByRole("button", { name, exact: true }).first();
  const sidebar = name => page.locator(".sidebar").getByRole("button", { name, exact: true });
  const click = name => button(name).click();
  async function navigate(name) {
    if (!headful) await page.setViewportSize({ width: 1440, height: 900 });
    // A tiled desktop can open the preview in its compact, closed-menu layout.
    if (await button("Open menu").isVisible() && await button("Open menu").getAttribute("aria-expanded") !== "true") {
      await click("Open menu");
    }
    await sidebar("Wallets").waitFor();
    if (await sidebar(name).isVisible()) {
      await sidebar(name).click();
    } else {
      await sidebar("Wallets").click();
      await page.locator("button.wallet-card").first().click();
      const detail = page.locator(".wallet-detail-shell");
      if (["Account keys","Names","Locks","Swap","Burn","Validator profile"].includes(name)) await click("More wallet actions");
      if (name === "Vote") await detail.getByRole("button", {name:/^(Change Vote|Start voting)$/}).click();
      else if (name === "Wallet voting") await detail.getByRole("button",{name:"Voting", exact:true}).click();
      else if (name !== "Activity") await detail.getByRole("button",{name, exact:true}).click();
    }
    await page.mouse.move(0,0);
    await page.waitForTimeout(250);
  }
  async function previewName() {
    await click("Register a name");
    await page.getByLabel("Name", {exact: true}).fill("silverpine");
    await page.getByRole("group",{name:"Name preview"}).getByText("silverpine").waitFor();
    if (!interactive) await capture("name-preview");
    await page.getByRole("main").getByRole("button",{name:"Back to wallet"}).click();
    await page.locator(".wallet-detail-shell").getByRole("heading", {name:"Main wallet"}).waitFor();
  }
  async function previewValidator() {
    const register = button("Register as a validator");
    await register.waitFor();
    if (!(await register.isDisabled())) throw Error("Registration should require confirmation");
    const network = page.getByRole("combobox", { name: /Which network/ });
    await network.selectOption({label: "Mainnet"});
    await page.getByText(/node and wallet are on different networks/).waitFor();
    if (!(await register.isDisabled())) throw Error("Network mismatch accepted");
    await network.selectOption({label: "Testnet"});
    if (!(await register.isDisabled())) throw Error("Confirmation was skipped");
    await page.getByRole("checkbox", {name: /set up my relay/}).check();
    if (!(await register.isEnabled())) throw Error("Matching, confirmed relay should allow registration");
    if (!interactive) await capture("validator-ready");
    await register.click();
    await page.getByLabel(/^Key file passphrase/).waitFor();
    if (!interactive) await capture("validator-details");
    await click("Cancel");
    if (!(await register.isDisabled())) throw Error("Registration retained an old confirmation");
  }
  async function previewTracking() {
    await click("Track a wallet");
    await page.locator(".track-benefits").waitFor();
    if (!interactive) await capture("track-wallet");
    await click("Continue");
    await page.getByPlaceholder("e.g. Savings").waitFor();
    await click("Cancel");
  }
  const sizes = [[1920,1080],[1440,900],[1280,800]];
  async function capture(name, anchor) {
    await page.mouse.move(0,0);
    await page.evaluate(() => { if (document.activeElement instanceof HTMLElement) document.activeElement.blur(); });
    const compact = ["welcome","wallets","wallet-icon","custom-icons","privacy","contacts","contact-avatar","contact-icon","contact-list","names","name-preview","locks","swap","burn","keys","receive","send","validator-profile","validator-ready","validator-details","track-wallet","assets"].includes(name);
    const variants = compact ? [[391,639], ...sizes] : sizes;
    if (name === "welcome") variants.push([1220,1818],[790,880]);
    for (const [width, height] of variants) {
      await page.setViewportSize({ width, height });
      const active = page.locator(".sidebar nav .nav-link.active").first();
      if (await active.isVisible()) await active.scrollIntoViewIfNeeded();
      await page.evaluate(async () => {
        await document.fonts.ready;
        await Promise.allSettled([...document.images].map(i => i.decode()));
        await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
      });
      if (anchor) await page.locator(anchor).first().evaluate(el => el.scrollIntoView({block:"start",behavior:"instant"}));
      const overflow = await page.evaluate(() => [...document.querySelectorAll("main,main table,main section.panel")].filter(el => el.scrollWidth-el.clientWidth > 2).map(el => el.tagName+" "+el.className));
      if (overflow.length) console.warn("Check overflow", name, width, overflow);
      await page.screenshot({ path: join(out, width+"x"+height+"-"+name+".png"), animations:"disabled" });
    }
    if (name === "avatars" || name === "appearance") {
      const portraits = name === "avatars";
      await page.setViewportSize({width:4868,height:2048});
      const cards = page.locator(portraits ? ".avatar-choice-art" : ".background-choice-preview");
      const max = await cards.evaluateAll(items=>Math.max(...items.map(el=>el.getBoundingClientRect().width)));
      const panelWidth = await page.locator("main .page-frame").evaluate(el=>el.clientWidth);
      if (max <= 0 || max > (portraits ? 109 : 311) || panelWidth > 1360) throw Error("Oversized "+name+": "+max+" / "+panelWidth);
      console.log("4868×2048:", name, max, "px, panel", panelWidth, "px");
      await page.setViewportSize({width:1440,height:900});
    }
    console.log("Captured", name);
  }
  async function previewWalletIcon() {
    const editor = page.getByRole("dialog");
    const save = async () => {
      await editor.getByRole("button", {name:"Save", exact:true}).click();
      await editor.waitFor({state:"hidden"});
    };
    const greeting = page.locator(".wallet-greeting");
    const portrait = greeting.getByAltText("Frost profile avatar");
    await portrait.waitFor();
    if (await portrait.getAttribute("src") !== await page.locator(".account-pill img").getAttribute("src")) throw Error("Greeting portrait mismatch");
    await click("Edit wallet icon, Main wallet");
    await editor.getByRole("button",{name:"Gem", exact:true}).click();
    if (!interactive) await capture("wallet-icon");
    await save();
    await page.locator(".wallet-card-item .wallet-symbol").waitFor();
    if (!interactive) await capture("custom-icons");
    await click("Open profile menu");
    const toggle = name => page.locator(".wallet-popover").getByRole("switch",{name,exact:true}).click();
    await toggle("Hide name");
    await greeting.getByText("Welcome back").waitFor();
    await portrait.waitFor();
    await greeting.getByText(/18,425/).waitFor();
    if (await page.getByText(/Alex Morgan/).count()) throw Error("Unmasked profile");
    if (!interactive) await capture("privacy");
    await toggle("Hide balances");
    await greeting.getByText(/18,425/).waitFor({state:"hidden"});
    await toggle("Hide name");
    await greeting.getByText("Hello, Alex Morgan.").waitFor();
    if (await greeting.getByText(/18,425/).count()) throw Error("Balance became visible with name");
    await toggle("Hide balances");
    await greeting.getByText(/18,425/).waitFor();
    await page.keyboard.press("Escape");
  }
  async function previewContacts() {
    const dialog = page.getByRole("dialog",{name:"Contact icon"});
    async function save() {
      await dialog.getByRole("button",{name:"Save",exact:true}).click();
      await dialog.waitFor({state:"hidden"});
    }
    await click("Edit contact icon, Aria");
    await click("Kira");
    if (!interactive) await capture("contact-avatar");
    await save();
    await button("Edit contact icon, Aria").locator('img[src$="avatar-04.png"]').waitFor();
    await click("Edit contact icon, Oliver");
    await click("Icons");
    await click("Pine tree");
    if (!interactive) await capture("contact-icon");
    await save();
    await click("List view");
    await click("Edit contact icon, Sage");
    await dialog.getByRole("textbox",{name:"Custom label"}).fill("a7");
    await save();
    await button("Edit contact icon, Sage").getByText("A7",{exact:true}).waitFor();
    await button("Edit contact icon, Oliver").locator(".symbol-mint").waitFor();
    await button("Edit contact icon, Aria").locator('img[src$="avatar-04.png"]').waitFor();
    if (smoke) {
      await click("Edit Aria");
      await button("Edit contact icon, Aria").locator('img[src$="avatar-04.png"]').waitFor();
      await click("Cancel");
      await navigate("Send");
      await click("Choose from contacts");
      const recipient = page.locator(".contact-picker button").filter({hasText:"Aria"});
      await recipient.locator('img[src$="avatar-04.png"]').waitFor();
      await recipient.click();
      if (await page.locator("#send-recipient").inputValue() !== entries[0].address) throw Error("Contact address changed");
    }
  }
  if (interactive) {
    await page.addInitScript(() => {
      window.addEventListener("DOMContentLoaded", () => {
        document.title = "IceRoot • Offline design preview";
        const style=document.createElement("style");
        style.textContent = `
          body:not(.demo-ready)::after{position:fixed;inset:0;z-index:9999;content:"Loading IceRoot preview…";display:grid;place-items:center;background:#0a1320;color:#a8e7ff;font:600 20px system-ui;pointer-events:none}
          .topbar-actions::before{content:"PREVIEW · SAMPLE DATA";color:var(--accent);background:var(--accent-soft);padding:5px 9px;border-radius:6px;font:600 11px system-ui;letter-spacing:.055em;margin-right:8px}
          @media(max-width:940px){.topbar-actions::before{content:"DEMO"}}
        `;
        document.head.append(style);
      },{once:true});
    });
  }
  await page.goto("/");
  if (!interactive && (!requested.length || requested.includes("welcome"))) {
    await button("Create profile").waitFor();
    const art = page.locator(".onboarding-aside");
    if (await art.getByRole("img").count() !== 1 || !await art.locator(".onboarding-brand").isVisible()) throw Error("Unexpected branding");
    await art.evaluate(async panel => {
      const image = new Image();
      image.src = "/scenery/welcome.webp";
      await image.decode();
      if (image.naturalHeight < 1500 || !getComputedStyle(panel).backgroundImage.includes(image.src)) throw Error("Welcome artwork missing");
    });
    await capture("welcome");
    await page.setViewportSize({width:1440,height:900});
  }
  await click("Create profile");
  await page.getByLabel("Profile name").fill("Alex Morgan");
  await click("Continue");
  await page.locator(".avatar-choice").filter({hasText:"Frost"}).click();
  await page.locator(".background-choice").filter({hasText:interactive ? "Borealis" : "Alpine"}).click();
  await click("Continue");
  await page.getByRole("radio", { name: /^Custom/ }).click();
  await page.getByRole("textbox", { name: /^Node address/ }).fill("127.0.0.1:27669");
  await page.getByRole("textbox", { name: /^Indexer address/ }).fill("127.0.0.1:28670");
  await click("Check connection");
  await completeProfilePassword(page);
  if (watch) {
    await click("Notifications");
    await page.getByRole("button",{name:/Track a wallet/}).first().click();
    await click("Continue");
    await page.getByLabel("Wallet name").fill("Main wallet");
    await page.getByPlaceholder("Paste an address").fill(d.address);
    await click("Continue");
    await page.getByLabel("Minimum").fill("0.1");
    await click("Save settings");
    await page.getByText("Tracking Main wallet.").waitFor({state:"visible"});
  }
  if (await button("Show labels").isVisible()) await click("Show labels");
  if (headful) console.log("Preview window", await page.evaluate(() => [innerWidth, innerHeight]));
  await navigate(headful ? validatorDemo ? "Validator profile" : "Names" : interactive ? "Wallets" : "Overview");
  await page.getByText(watch ? "Tracking Main wallet." : "Profile ready. Welcome to IceRoot.").waitFor({state:"hidden",timeout:9000});
  if (interactive) {
    await page.locator(headful ? validatorDemo ? ".validator-confirm" : ".name-panel" : ".wallet-greeting").waitFor();
    await page.evaluate(() => {
      // Prevent private material from being entered into the demonstration.
      const guard = () => {
        for (const el of document.querySelectorAll('input[type=password],input[autocomplete="one-time-code"],.phrase-grid input,textarea')) {
          el.readOnly = true;
          el.placeholder = "Unavailable in the offline preview";
        }
      };
      guard();
      new MutationObserver(guard).observe(document.body,{childList:true,subtree:true});
      document.addEventListener("click",e=>{
        const button=e.target.closest("button,a");
        if (!button) return;
        const label=(button.getAttribute("aria-label")||button.textContent).trim();
        if (button.tagName==="A" || /^(Import wallet|Create wallet|Add wallet|Import|New wallet|Show phrase|Show recovery phrase|Export|Delete profile|Remove profile|Reset all|Lock profile|Switch profile)/i.test(label)) {
          e.stopImmediatePropagation();
          e.preventDefault();
          const n=document.createElement("div");
          n.textContent="Offline preview · Wallet and profile changes are disabled.";
          n.setAttribute("style","position:fixed;z-index:10000;bottom:25px;left:50%;transform:translateX(-50%);padding:14px;background:#102338;color:#bdebf7;border-radius:10px;");
          document.body.append(n);setTimeout(()=>n.remove(),2500);
        }
      },true);
      document.body.classList.add("demo-ready");
    });
    await page.bringToFront();
    console.log("Offline preview ready", await page.evaluate(() => [innerWidth, innerHeight]));
    if (smoke && validatorDemo) {
      await navigate("Validator profile");
      await previewValidator();
      await navigate("Notifications");
      await previewTracking();
      if ((await bridgeSent(page)).length !== 0) throw Error("Unexpected mock transaction");
      console.log("Node confirmation and wallet tracking verified");
    } else if (smoke) {
      await previewWalletIcon();
      await navigate("Contacts");
      await previewContacts();
      await navigate("Names");
      await previewName();
      await navigate("Wallet voting");
      await page.locator(".split-chart").waitFor();
      await page.locator(".split-legend li").first().hover();
      await page.locator(".split-total").getByText("northstar").waitFor();
      await click("Change Vote");
      await page.getByRole("checkbox", {name:/^aurora /}).waitFor();
      await click("Back to wallet");
      await page.locator(".wallet-detail-shell").getByRole("heading", {name:"Main wallet"}).waitFor();
      await click("Open profile menu");
      await page.keyboard.press("Escape");
      await page.locator(".wallet-popover").waitFor({state:"hidden"});
      await click("Use light theme");
      for (const section of ["Send","Receive","Assets","Burn","Locks","Swap","Account keys","Names","Validator profile"]) {
        await navigate(section);
        const back = page.getByRole("main").getByRole("button", {name:"Back to wallet"});
        if (!(await back.isVisible()) || await back.innerText() !== "Back to wallet") throw Error("Missing return button on " + section);
        if (section === "Assets") {
          await page.locator(".wt-account-facts summary").click();
          await page.getByText("Nonce",{exact:true}).waitFor();
        }
        await back.click();
        await page.locator(".wallet-detail-shell").getByRole("heading",{name:"Main wallet"}).waitFor();
      }
      console.log("Wallet subpage return paths verified");
      await navigate("Profile");
      await click("Customize");
      await click("Choose background");
      await page.getByLabel("Daybreak", {exact:true}).check();
      await click("Save appearance");
      await click("Done");
      await navigate("Overview");
      await page.locator(".wallet-backdrop-daybreak").waitFor({state:"attached"});
      if ((await bridgeSent(page)).length !== 0) throw Error("Unexpected mock transaction");
      console.log("Offline appearance preview verified");
    } else {
      await page.waitForEvent("close",{timeout:0}).catch(()=>{});
    }
  } else {
    const daybreak = !requested.length || requested.includes("daybreak");
    for (const title of ["Overview","Vote","Validators","Assets","Activity","Send","Wallets","Receive","Names","Locks","Swap","Burn","Contacts","Notifications","Account keys","Validator profile","Settings","Profile"]) {
      if (watch && ["Vote","Send","Account keys","Locks","Swap","Burn"].includes(title)) continue;
      const name = title === "Account keys" ? "keys" : title.toLowerCase().replace(" ","-");
      if (requested.length && !requested.includes(name) && !(name==="vote" && requested.includes("vote-edit"))
          && !(name==="notifications" && requested.includes("track-wallet"))
          && !(name==="validator-profile" && requested.some(s=>s==="validator-ready" || s==="validator-details"))
          && !(name==="names" && requested.includes("name-preview"))
          && !(name==="profile" && (requested.includes("appearance") || daybreak))) continue;
      await navigate(title);
      if (watch && title === "Overview") {
        await page.locator(".scope-picker-button").click();
        await page.locator(".scope-picker button").filter({hasText:"Main wallet"}).first().click();
        await page.waitForTimeout(240);
      }
      await capture(name, title === "Activity" ? ".wt-history" : undefined);
      if (title === "Notifications" && !watch) await previewTracking();
      if (title === "Validator profile" && !watch) {
        // The standard sample has an active vote. Also demonstrate a wallet eligible to register.
        const vote = d.details.vote;
        d.details.vote = [];
        await navigate("Validator profile");
        await previewValidator();
        d.details.vote = vote;
      }
      if (title === "Names" && !watch) await previewName();
      if (title === "Vote" && !watch && (!requested.length || requested.includes("vote-edit") || requested.includes("vote"))) {
        await page.getByRole("checkbox", { name: /^aurora / }).check();
        await page.getByRole("button", { name: "Clear choice" }).waitFor();
        await page.waitForTimeout(200);
        await capture("vote-edit");
        await page.locator(".vt-page").getByRole("button", {name:"Cancel", exact:true}).click();
      }
      if (title === "Vote" && !watch) {
        for (const name of [/^northstar /, /^glacier /]) await page.getByRole("checkbox", { name }).uncheck();
        await page.getByText("Select 2 more. Minimum 20 validators needed.", {exact:true}).waitFor();
        await capture("vote-min");
        await page.locator(".vt-page").getByRole("button", {name:"Cancel", exact:true}).click();
      }
      if (title === "Wallets") {
        if (!watch) await previewWalletIcon();
        await page.locator("button.wallet-card").first().click();
        await page.waitForTimeout(300);
        await capture("wallet-detail");
        await click("More wallet actions");
        await capture("wallet-actions");
        await click("More wallet actions");
        await page.locator(".wallet-tabs button").nth(1).click();
        await capture("wallet-voting");
        await capture("allocation", ".wallet-vote");
      }
      if (title === "Contacts") {
        if (!watch) await previewContacts();
        else await click("List view");
        await capture("contact-list");
      }
      if (title==="Settings") {
        await capture("local-data", ".settings-data-groups");
        await page.locator("main.content").evaluate(el=>el.scrollTop=0);
      }
      if (title==="Profile" && (daybreak || requested.includes("appearance"))) {
        await click("Customize");
        await capture("avatars");
        await click("Choose background");
        await capture("appearance");
        if (daybreak) {
          await page.locator(".background-choice").filter({hasText:"Daybreak"}).click();
          await click("Save appearance");
          await click("Done");
          await click("Use light theme");
          await navigate("Overview");
          await capture("daybreak");
          if (!watch) {
            await navigate("Vote");
            await capture("daybreak-vote");
          }
        }
      }
    }
    if (!watch && (await bridgeSent(page)).length !== 0) throw Error("Unexpected mock transaction");
  }
} catch (error) {
  if (!interactive && page && !page.isClosed()) {
    await page.screenshot({ path:join(out,"setup-error.png") });
    console.warn((await page.locator("body").innerText()).slice(-600));
  }
  throw error;
} finally {
  await browser?.close();

}

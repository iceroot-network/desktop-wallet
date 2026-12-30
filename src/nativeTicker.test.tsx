// @vitest-environment jsdom
// The test network's coin is shown as "tROOT" in the wallet; the chain, the node API and the SDK keep "ROOT". It is decided by
// the chain the wallet is connected to (its id, then its name), never by the symbol a node reports, and an asset a holder made
// is never renamed.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { describeTransaction } from "./activityDetail";
import { rootRef, shownAsset, swapTakerRequest } from "./assetOps";
import { BurnPage, burnProblem } from "./BurnPage";
import type { Network } from "./chainTypes";
import { pqErrorText } from "./pqKeys";
import { PqError } from "./shared/wallet-ops/errors";
import { reviewRows } from "./shared/wallet-ops/review";
import { nativeTicker } from "./shared/wallet-ops/ticker";
import type { Review } from "./shared/wallet-ops/transferSession";
import { CHAINS, testOperationScreen } from "./test/operationScreen";
import { refusalSentence, registrationBlocker } from "./validatorOps";
import { formatAmount } from "./walletData";

afterEach(cleanup);

const net = (chain: Record<string, unknown>, symbol = "ROOT") => ({ chain: { nethash: "2".repeat(64), ...chain }, token: { assetId: "ROOT", name: symbol, symbol, decimals: 18 } }) as unknown as Network;

test("the testnet shows its coin as tROOT, decided by the chain id; mainnet, devnet and anything else show ROOT", () => {
  expect(nativeTicker({ chainId: 17668 })).toBe("tROOT");
  expect(nativeTicker({ chainId: "17668" })).toBe("tROOT");
  expect(nativeTicker({ chainId: 17668n })).toBe("tROOT");
  expect(nativeTicker({ chain: { chainId: 17668, name: "testnet" } })).toBe("tROOT");
  expect(nativeTicker({ chainId: 27668 })).toBe("ROOT");
  expect(nativeTicker({ chainId: "27668", name: "devnet" })).toBe("ROOT");
  expect(nativeTicker({ chainId: 1, name: "mainnet" })).toBe("ROOT");
  expect(nativeTicker(undefined)).toBe("ROOT");
  expect(nativeTicker(null)).toBe("ROOT");
});

test("the chain id decides before the name, and the name or the Testnet choice only while the id is not known", () => {
  expect(nativeTicker({ chainId: 27668, name: "testnet" })).toBe("ROOT");
  expect(nativeTicker({ chainId: 17668, name: "devnet" })).toBe("tROOT");
  expect(nativeTicker({ name: "testnet" })).toBe("tROOT");
  expect(nativeTicker({ network: "testnet" })).toBe("tROOT");
  expect(nativeTicker({ kind: "testnet" })).toBe("tROOT");
  expect(nativeTicker({ kind: "custom" })).toBe("ROOT");
  // A saved setting is read only when the connected network states no chain id.
  expect(nativeTicker({ chain: {} }, { kind: "testnet" })).toBe("tROOT");
  expect(nativeTicker({ chain: { chainId: 27668 } }, { kind: "testnet", chainId: "17668" })).toBe("ROOT");
});

test("the symbol a node reports never decides: a node that says tROOT on another chain is still shown as ROOT", () => {
  expect(nativeTicker(net({ chainId: 27668 }, "tROOT"))).toBe("ROOT");
  expect(formatAmount(net({ chainId: 27668 }, "tROOT"), 10n ** 18n)).toBe("1 ROOT");
  expect(nativeTicker(net({ chainId: 17668 }, "ROOT"))).toBe("tROOT");
});

test("amounts are written with the ticker of the connected network", () => {
  expect(formatAmount(net({ chainId: 17668, name: "testnet" }), 1_250_500_000_000_000_000n)).toBe("1.2505 tROOT");
  expect(formatAmount(net({ chainId: 27668, name: "devnet" }), 1_250_500_000_000_000_000n)).toBe("1.2505 ROOT");
  expect(formatAmount(net({ chainId: 1, name: "mainnet" }), 1_250_500_000_000_000_000n)).toBe("1.2505 ROOT");
});

test("only the native asset is written with the ticker: an asset a holder made keeps its name, even when it is called ROOT", () => {
  const made = { id: "ee".repeat(32), symbol: "ROOT", decimals: 2 };
  expect(shownAsset(made, "tROOT")).toBe(made);
  expect(shownAsset({ id: "0".repeat(64), symbol: "ROOT", decimals: 18 }, "tROOT").symbol).toBe("tROOT");
  expect(rootRef("tROOT")).toEqual({ id: "0".repeat(64), symbol: "tROOT", decimals: 18 });
});

for (const [chain, ticker] of [["testnet", "tROOT"], ["devnet", "ROOT"], ["mainnet", "ROOT"]] as const) {
  test(`the burn screen on ${chain} says ${ticker} in its words, its form and its review`, async () => {
    const { props } = testOperationScreen({ kind: "burn", operation: { amount: "1000000000000000000" }, memo: "" }, chain);
    render(<BurnPage {...props} />);
    expect(screen.getByText(`Burning permanently removes ${ticker} from your account.`)).toBeTruthy();
    fireEvent.change(screen.getByLabelText(`Amount in ${ticker}`), { target: { value: "1" } });
    fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
    expect(await screen.findByText(`1 ${ticker}`, { selector: "dd" })).toBeTruthy();
    expect(screen.getAllByText(`Burn ${ticker}`).length).toBeGreaterThan(0);
    expect(screen.getByText("Fee").nextSibling?.textContent).toBe(`0.000000000000001 ${ticker}`);
    expect(screen.getByText("Total leaving the account").nextSibling?.textContent).toBe(`1.000000000000001 ${ticker}`);
    fireEvent.click(screen.getByRole("button", { name: "Sign and send" }));
    expect(await screen.findByText(`If included, 1.000000000000001 ${ticker} will leave the account, fee included.`)).toBeTruthy();
    expect(screen.queryByText(/left the account/)).toBeNull();
  });
}

test("the smallest burn is worded with the ticker", () => {
  expect(burnProblem("0.00000000000000001", 20_000_000_000_000_000n, "tROOT")).toBe("The network's smallest burn is 0.02 tROOT. Enter that or more.");
  expect(burnProblem("0.00000000000000001", 20_000_000_000_000_000n)).toBe("The network's smallest burn is 0.02 ROOT. Enter that or more.");
});

test("a review written for the testnet names tROOT for the fee and the total, and ROOT for a devnet", async () => {
  for (const [chain, ticker] of [["testnet", "tROOT"], ["devnet", "ROOT"]] as const) {
    const { props } = testOperationScreen({ kind: "burn", operation: { amount: "1000000000000000000" }, memo: "" }, chain);
    const session = props.operations.session(() => undefined);
    await session.prepareOperation({ kind: "burn", amount: "1", memo: "" });
    const review = session.view.review as Review;
    const rows = reviewRows(review);
    expect(rows.find(row => row.label === "Operation")?.value).toBe(`Burn ${ticker}`);
    expect(rows.find(row => row.label === "Fee")?.value).toContain(` ${ticker}`);
    expect(rows.find(row => row.label === "Fee")?.note).toContain(`(0.000000000000001 ${ticker})`);
    expect(rows.find(row => row.style === "total")?.label).toBe(`Total ${ticker} leaving the account`);
    expect(rows.find(row => row.style === "total")?.value).toMatch(new RegExp(` ${ticker}$`));
    await session.close();
  }
});

test("a transfer review on the testnet is a Transfer of tROOT", async () => {
  const { props } = testOperationScreen({ kind: "transfer", operation: { outputs: [{ address: "tice1a6tx5cs3yja4fnf2tya27kkkrn65f0yy6a3gjq9rxve2y2uvyzzs4j38de", amount: "1000000000000000000" }] } }, "testnet");
  const session = props.operations.session(() => undefined);
  await session.prepare([{ recipient: "tice1a6tx5cs3yja4fnf2tya27kkkrn65f0yy6a3gjq9rxve2y2uvyzzs4j38de", amount: "1" }], "");
  const review = session.view.review as Review;
  expect(session.view.error).toBe("");
  const rows = reviewRows(review);
  expect(rows.find(row => row.label === "Operation")?.value).toBe("Transfer of tROOT");
  expect(rows.find(row => row.style === "total")?.label).toBe("Total leaving the account");
  expect(rows.find(row => row.style === "total")?.value).toMatch(/ tROOT$/);
  expect(rows.find(row => row.label === "To")?.note).toContain(" tROOT · ");
  expect(review.kind === "transaction" && review.details.amount).toMatchObject({ symbol: "tROOT", native: true });
  await session.close();
});

test("a node's refusal that names the coin is written with the ticker; other refusals are not touched", () => {
  const short = new PqError("NotSent", "The account does not hold enough ROOT for this amount and the fee.", { refusal: "insufficient_balance" });
  expect(pqErrorText(short, "x", "tROOT")).toBe("The account does not hold enough tROOT for this amount and the fee.");
  expect(pqErrorText(short, "x")).toBe("The account does not hold enough ROOT for this amount and the fee.");
  const other = new PqError("NotSent", "The ROOT of an unrelated sentence.", { refusal: "bad_nonce" });
  expect(pqErrorText(other, "x", "tROOT")).toBe("The ROOT of an unrelated sentence.");
  expect(pqErrorText(new Error("The key is ROOT"), "x", "tROOT")).toBe("The key is ROOT");
});

test("the validator pages word the registration surcharge and the refusals with the ticker", () => {
  const facts = { canSign: true, heldName: null, everValidator: false, takenNames: new Set<string>(), hasVote: false, balance: 10n ** 18n };
  expect(registrationBlocker(facts, "tROOT")?.text).toBe("Registering costs 250 tROOT plus the network fee, and this account holds 1 tROOT.");
  expect(registrationBlocker(facts)?.text).toBe("Registering costs 250 ROOT plus the network fee, and this account holds 1 ROOT.");
  expect(refusalSentence("insufficient_balance", "register", "tROOT")).toBe("The account does not hold enough tROOT for the 250 tROOT registration surcharge and the network fee. Nothing was sent.");
  expect(refusalSentence("insufficient_balance")).toContain("250 ROOT registration surcharge");
});

const OWN = "tice1t570a4fs7epum2rqszxp76xtpuza7s6xsv433rgyt787mg7qw5aspxxkr5";
const ZERO = "0".repeat(64);
const transfer = (currency: { id: string; symbol: string }, sender = OWN) => ({
  block_identifier: { index: 12, hash: "cc".repeat(32) },
  transaction: {
    transaction_identifier: { hash: "dd".repeat(32) },
    operations: [{ type: "TRANSFER", account: { address: sender }, amount: { value: "-5000000000000000000", currency: { symbol: currency.symbol, decimals: 18, metadata: { asset_id: currency.id } } } }],
    metadata: { type_name: "TRANSFER", sender, fee: "1000", memo: "", body: { outputs: [{ recipient: OWN, amount: "5000000000000000000" }] }, finalized: true },
  },
});

test("the history writes the native coin with the ticker, whatever symbol the indexer states, and keeps the symbol of an asset a holder made", () => {
  expect(describeTransaction(transfer({ id: ZERO, symbol: "ROOT" }), OWN, undefined, "tROOT")!.headline).toContain("5 tROOT");
  expect(describeTransaction(transfer({ id: ZERO, symbol: "ROOT" }), OWN)!.headline).toContain("5 ROOT");
  const made = describeTransaction(transfer({ id: "ee".repeat(32), symbol: "ROOT" }), OWN, undefined, "tROOT")!;
  expect(made.headline).toContain("5 ROOT");
  expect(made.headline).not.toContain("tROOT");
});

test("an asset named like the coin never reads like the coin in the history, and the row says to check it", () => {
  const fake = "cc".repeat(32);
  for (const ticker of ["ROOT", "tROOT"]) {
    const coin = describeTransaction(transfer({ id: ZERO, symbol: "ROOT" }), OWN, undefined, ticker)!;
    for (const symbol of ticker === "ROOT" ? ["ROOT", "R00T"] : ["ROOT", "TROOT"]) {
      const made = describeTransaction(transfer({ id: fake, symbol }), OWN, undefined, ticker)!;
      expect(made.headline).not.toBe(coin.headline);
      expect(made.headline).toMatch(/^To yourself · 5 [A-Z0-9]+ \(asset cccc…cccc, named by its creator\)$/);
      expect(made.lines.some(line => line.label === "Check the asset" && line.value.includes("is a different asset")), `${ticker} ${symbol}`).toBe(true);
      expect(made.lines.find(line => line.label.startsWith("To"))?.value).toContain("named by its creator");
    }
    expect(coin.lines.some(line => line.label === "Check the asset")).toBe(false);
    expect(coin.headline).not.toContain("named by its creator");
    // An ordinary asset is also named by its creator, but raises no warning.
    const gold = describeTransaction(transfer({ id: fake, symbol: "GLD" }), OWN, undefined, ticker)!;
    expect(gold.headline).toContain("named by its creator");
    expect(gold.lines.some(line => line.label === "Check the asset")).toBe(false);
  }
});

test("the swap review words the fee and both sides with the ticker of the chain", async () => {
  const GLD = { id: "ee".repeat(32), symbol: "GLD", decimals: 2 };
  const offer = { id: "dc".repeat(32), maker: OWN, give: { asset: GLD.id, amount: "500" }, want: { asset: ZERO, amount: "1000000000000000000" }, expiryHeight: 9, makerNonce: "3", signers: [], carriedKey: false };
  const platform = { lockSettled: async () => undefined, command: async <T,>() => ({ draft: 7, preview: JSON.stringify({ id: "ab".repeat(32), sender: OWN, nonce: "1", fee: "1", feeFloor: "1", memo: "", kind: "swap", chainId: CHAINS.testnet.chainId, network: "testnet", operation: { offer: { id: offer.id, maker: OWN, give: offer.give, want: offer.want, expiryHeight: 9, makerNonce: "3" } } }) }) as T };
  const request = swapTakerRequest(platform, "file", offer, { [GLD.id]: GLD, [ZERO]: rootRef("tROOT") }, "", "tROOT");
  const made = await request.build({ link: 5 } as never, 9);
  const review = request.check(made.preview, made);
  expect(review.rows.find(row => row.label === "You pay")?.value).toBe("1 tROOT");
  expect(review.rows.find(row => row.label === "What it means")?.value).toContain("in tROOT.");
  expect(review.rows.find(row => row.label === "You get")?.value).toBe("5 GLD (asset eeee\u2026eeee, named by its creator)");
});

// A connected trade uses the same pinned native drafts as manual swaps. Rebuild
// after review, compare the native preview and live terms, then claim once.
import { invoke } from "@tauri-apps/api/core";
import { parseOfferSummary, ROOT_ASSET_ID, rootRef, swapTakerRequest, type AssetRef, type OfferSummary } from "./assetOps";
import { ask, parseAccountRecord, readAssetInfo, readRelease } from "./chainReads";
import { addressProblemFor } from "./heartwood";
import { pqErrorText } from "./pqKeys";
import { PqError } from "./shared/wallet-ops/errors";
import type { HeartwoodReader } from "./shared/wallet-ops/heartwood";
import {
  closeLink, openLink, previewChainProblem, readDraft, releaseDraft, releaseSigned,
  sendOutcomeUnknown, sendWasAdmitted, type TrustedChain,
} from "./shared/wallet-ops/pqSend";
import { assertDeadline, currentSwapTip, SWAP_TESTNET, type SwapRequest, type SwapResult } from "./swapProtocol";
import { clearReceipt, loadReceipt, saveReceipt, trackReceipt, type SwapReceipt } from "./swapReceipt";
import type { AccountOperations } from "./walletOperations";

type Terms = Pick<OfferSummary, "maker" | "makerNonce" | "give" | "want" | "expiryHeight">;
export type Trade = Terms & {
  id: string; fee: string; send: AssetRef; receive: AssetRef;
  transactionId?: string; takerNonce?: string;
};
export type SwapReview = {
  account: string; accountKey: string | null; makerKey?: string | null;
  trade?: Trade; previous?: string | null;
};

export class SwapRefusal extends Error {}
function requireSwap(value: unknown, reason = "The request differs from the wallet’s preview. Start again on Swap."): asserts value {
  if (!value) throw new SwapRefusal(reason);
}

export function requireSwapNetwork(ops: AccountOperations) {
  ops.requireIdentity();
  const pin = ops.pin();
  requireSwap(pin?.chainId === String(SWAP_TESTNET.chainId) && pin.genesisHash === SWAP_TESTNET.genesisHash &&
    ops.hrp() === "tice" && ops.wallet().kind === "phrase", "Select a signing wallet on IceRoot Testnet first.");
  return pin;
}

async function checkTip(reader: HeartwoodReader) {
  const [config, release, stall, tip] = await Promise.all([
    reader.configuration(), readRelease(reader), ask(reader, "relay", "/finality/stall"), reader.status(),
  ]);
  requireSwap(config.name === "testnet" && config.chainId === SWAP_TESTNET.chainId &&
    config.genesisHash === SWAP_TESTNET.genesisHash && config.hrp === "tice" &&
    config.token.symbol === "ROOT" && config.token.decimals === 18 && currentSwapTip(tip),
    "The Testnet chain or current block could not be confirmed.");
  const block = stall.block_identifier as { index?: number; hash?: string } | undefined;
  requireSwap(release.swaps && stall.enforced === true && (stall.level === "ok" || stall.level === "stalled") &&
    block?.index === tip.height && block.hash === tip.hash,
    "Swaps are paused or unavailable on Testnet.");
  return tip;
}

const hash = (id: unknown): id is string => typeof id === "string" && /^[0-9a-f]{64}$/.test(id);

async function readTrader(reader: HeartwoodReader, address: string, role: SwapRequest["method"] | "counterparty") {
  const answer = await ask(reader, "relay", "/account/details", { account_identifier: { address }, include_keys: true });
  const record = parseAccountRecord(answer, address);
  const auth = answer.authentication as { key?: unknown };
  const { state, keyId } = record.authentication;
  const key = auth.key;
  requireSwap((state === "none" && record.nonce === 0n && key === undefined && keyId === undefined) ||
    (state === "key" && record.nonce > 0n && hash(keyId) && typeof key === "string" && /^[0-9a-f]{3904}$/.test(key)),
    role === "counterparty" ? "The maker must have a single-key account with a verifiable key."
      : "Swap requires a single-key account with a verifiable key.");
  requireSwap(record.nonce < (1n << 64n) - 1n && record.nonce === record.mempoolNonce,
    "An account has pending activity or cannot use another nonce. Wait and request fresh terms.");
  requireSwap(role === "connectSwap" || answer.exists === true, "Fund both Testnet accounts before trading.");
  const balances = new Map<string, bigint>();
  requireSwap(Array.isArray(answer.balances));
  for (const row of answer.balances) {
    const id = row?.currency?.metadata?.asset_id;
    requireSwap(hash(id) && !balances.has(id) && typeof row.value === "string" && /^(0|[1-9][0-9]{0,38})$/.test(row.value));
    balances.set(id, BigInt(row.value));
  }
  return {
    record, key: typeof key === "string" ? key : null, keyId: keyId ?? null,
    block: (answer.block_identifier as { hash: string }).hash,
    checkFunds(side: Terms["give"], fee: string) {
      const root = balances.get(ROOT_ASSET_ID) ?? 0n;
      const amount = BigInt(side.amount);
      const short = role === "signSwapOffer" ? "You do not have enough funds for this offer."
        : role === "counterparty" ? "The maker no longer has enough funds for this offer."
        : "The spendable balance does not cover this exchange and its network fee.";
      requireSwap(side.asset === ROOT_ASSET_ID ? root >= amount + BigInt(fee)
        : (balances.get(side.asset) ?? 0n) >= amount && root >= BigInt(fee), short);
    },
  };
}

type Trader = Awaited<ReturnType<typeof readTrader>>;

async function asset(reader: HeartwoodReader, id: string): Promise<AssetRef> {
  if (id === ROOT_ASSET_ID) return rootRef("tROOT");
  const { symbol, decimals } = await readAssetInfo(reader, id);
  requireSwap(symbol.length > 0 && symbol.length <= 32, "The asset’s units could not be verified.");
  return { id, symbol, decimals };
}

async function verifyOffer(offerFile: string, maker: Trader, takerNonce: string, id: string) {
  const verified = await invoke<string>("verify_swap_offer", { offerFile, key: maker.key, keyId: maker.keyId, takerNonce });
  requireSwap(verified === id, "The maker’s signature or offer ID could not be verified.");
}

function matchTerms(actual: Terms, expected: Terms) {
  requireSwap(actual.maker === expected.maker && actual.makerNonce === expected.makerNonce &&
    actual.expiryHeight === expected.expiryHeight && actual.give.asset === expected.give.asset &&
    actual.give.amount === expected.give.amount && actual.want.asset === expected.want.asset &&
    actual.want.amount === expected.want.amount);
}

export type SwapDraft = {
  review: SwapReview;
  dispose: () => Promise<void>;
  /** `refused` gets the reason of a refusal by the node: the reply to the site has no field for it. */
  execute?: (current: () => void, record: (receipt: SwapReceipt) => void, refused?: (reason: string) => void) => Promise<SwapResult>;
};

export async function prepareSwap(ops: AccountOperations, request: SwapRequest, current: () => void): Promise<SwapDraft> {
  const pin = requireSwapNetwork(ops);
  const account = ops.wallet().address;
  requireSwap(ops.isUnlocked() && (request.method === "connectSwap" || request.account === account));
  assertDeadline(request);
  const platform = ops.platform;
  const link = await openLink(platform, ops.profileId);
  let draft: number | undefined;
  const dispose = async () => {
    if (draft !== undefined) await releaseDraft(platform, draft);
    await closeLink(platform, link.link);
  };
  const check = () => {
    current();
    assertDeadline(request);
    requireSwap(ops.isUnlocked() && ops.wallet().address === account && !previewChainProblem(link, requireSwapNetwork(ops)));
  };
  try {
    check();
    requireSwap(link.network === "testnet" && link.pinned && link.hrp === "tice");
    let imported: OfferSummary | undefined;
    let previous: string | null = null;
    if (request.method === "takeSwapOffer") {
      const pending = await loadReceipt(ops);
      if (pending) {
        requireSwap((await trackReceipt(ops, pending)).resolved, "Wait for your previous take to settle before taking another offer.");
        previous = pending.transactionId;
      }
      const { offerFile, offerId } = request.payload;
      imported = parseOfferSummary(await platform.command<string>("id_offer_read", { link: link.link, offerFile }));
      requireSwap(imported.id === offerId && imported.signers.length === 1 && imported.signers[0] === 0 &&
        addressProblemFor(imported.maker, "tice") === null);
      requireSwap(imported.maker !== account, "You cannot take your own offer.");
    }
    const other = imported?.maker;
    const [tip, me, them] = await ops.read(reader => Promise.all([
      checkTip(reader), readTrader(reader, account, request.method),
      other ? readTrader(reader, other, "counterparty") : undefined,
    ]));
    for (const trader of [me, them]) {
      if (trader) requireSwap(trader.record.height === tip.height && trader.block === tip.hash,
        "The chain moved during the account check. Request fresh terms.");
    }
    const key = await ops.signingKey(me.record);
    requireSwap(key !== undefined, "Unlock the signing wallet first.");
    check();
    const review: SwapReview = { account, accountKey: me.keyId };
    if (request.method === "connectSwap") return { review, dispose };

    const maker = them ?? me;
    let terms: Terms;
    if (request.method === "signSwapOffer") {
      const p = request.payload;
      terms = {
        maker: account, makerNonce: p.makerNonce, expiryHeight: p.expiryHeight,
        give: { asset: p.giveAsset, amount: p.giveAmount }, want: { asset: p.wantAsset, amount: p.wantAmount },
      };
    } else {
      requireSwap(imported && them);
      terms = imported;
      const p = request.payload;
      requireSwap((me.record.nonce + 1n).toString() === p.takerNonce, "The taker nonce has changed.");
      await verifyOffer(p.offerFile, maker, p.takerNonce, imported.id);
      me.checkFunds(terms.want, p.fee);
    }
    requireSwap(terms.makerNonce === maker.record.nonce.toString(),
      them ? "The maker nonce has changed. Ask for a new offer." : "Your account has changed. Prepare a new offer.");
    requireSwap(terms.expiryHeight > tip.height + 1 && terms.expiryHeight <= 0xffffffff, "This offer cannot be filled in the next block.");
    maker.checkFunds(terms.give, "0");
    // The relay serves one asset lookup at a time. A cancelled review must not start the next one.
    check();
    const give = await ops.read(reader => asset(reader, terms.give.asset));
    check();
    const want = await ops.read(reader => asset(reader, terms.want.asset));
    check();
    review.makerKey = maker.keyId;
    if (request.method === "signSwapOffer") {
      const { give: g, want: w, expiryHeight, makerNonce } = terms;
      const made = await readDraft<Terms & TrustedChain & { kind: string; id: string; network: string }>(
        platform, "id_draft_offer", { link: link.link, key, terms: JSON.stringify({ give: g, want: w, expiryHeight, makerNonce }) });
      draft = made.draft;
      const shown = made.preview;
      requireSwap(shown.kind === "offer" && hash(shown.id) && shown.network === "testnet" && !previewChainProblem(shown, pin, link));
      matchTerms(shown, terms);
      check();
      review.trade = { ...terms, id: shown.id, send: give, receive: want, fee: "0" };
      return { review, dispose, execute: async assertCurrent => {
        await platform.lockSettled();
        check();
        assertCurrent();
        const { offer } = await platform.command<{ offer: string }>("id_offer_sign", { draft, carryKey: maker.key === null });
        draft = undefined;
        const signed = parseOfferSummary(await platform.command<string>("id_offer_read", { link: link.link, offerFile: offer }));
        requireSwap(signed.id === shown.id);
        matchTerms(signed, terms);
        await verifyOffer(offer, maker, "1", shown.id);
        assertCurrent();
        return { offerId: shown.id, offerFile: offer };
      } };
    }

    requireSwap(imported);
    const { offerFile, fee, takerNonce, offerId } = request.payload;
    const builder = swapTakerRequest(platform, offerFile, imported, { [give.id]: give, [want.id]: want }, "", "tROOT");
    const made = await builder.build(link, key);
    draft = made.draft;
    const shown = made.preview;
    requireSwap(!previewChainProblem(shown, pin, link) && shown.network === "testnet" && shown.sender === account &&
      shown.nonce === takerNonce && shown.memo === "" && hash(shown.id));
    requireSwap(shown.fee === fee && shown.feeFloor === fee, "The network fee changed. Request the current fee on Swap.");
    builder.check(shown, made);
    check();
    review.trade = { ...terms, id: offerId, send: want, receive: give, fee, takerNonce, transactionId: shown.id };
    review.previous = previous;
    return { review, dispose, execute: async (assertCurrent, record, refused) => {
      await platform.lockSettled();
      check();
      assertCurrent();
      const { signed, id } = await platform.command<{ signed: number; id: string }>("id_draft_sign", { draft });
      draft = undefined;
      try {
        requireSwap(id === shown.id);
        const receipt = { taker: account, offerId, transactionId: id, expiryHeight: terms.expiryHeight,
          chainId: request.chainId, genesisHash: request.genesisHash };
        assertCurrent();
        await saveReceipt(ops, receipt, previous);
        record(receipt);
        await platform.lockSettled();
        check();
        assertCurrent();
        let status: "submitted" | "unknown" = "unknown";
        try {
          const sent = await platform.command<{ id: string; broadcast: boolean }>("id_signed_submit", { signed }, "send");
          if (sent.id === id && sent.broadcast === true) status = "submitted";
        } catch (error) {
          if (error instanceof PqError && error.code === "NotSent" && !sendWasAdmitted(error) && !sendOutcomeUnknown(error)) {
            await clearReceipt(ops, receipt);
            refused?.(pqErrorText(error, "", "tROOT"));
            return { offerId, transactionId: id, status: "refused" };
          }
        }
        return { offerId, transactionId: id, status };
      } finally { await releaseSigned(platform, signed); }
    } };
  } catch (error) {
    await dispose();
    throw error;
  }
}

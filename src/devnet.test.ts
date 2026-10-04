// End to end on a local devnet, through the wallet's own modules: create a wallet, fund it from a
// devnet genesis account, send one transfer to two recipients through two contexts (the draft read
// without a network, as a sandbox page reads it, and on the connection), refuse a draft whose nonce
// was taken meanwhile, sign in to a website, vote in Diversity mode, read the newest governance
// events and check the kept selection.
//
//   npm run test:devnet
//
// `scripts/devnet-test.mjs` runs this file with ICEROOT_DEVNET_RELAY and ICEROOT_DEVNET_FUNDER set
// (see the script for where they come from). Without them the test is skipped, so `npm test`
// never needs a devnet. Devnet tokens have no value.

import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { Messages, SignIn, type Account, type Network } from "@iceroot-network/sdk";
import { openNetwork } from "./network";
import { lockAll, newPhrase, openNewWallet } from "./keys";
import { historyOf, loadWalletData } from "./walletData";
import { feeNote, isStaleNonce, prepareTransfer, prepareVote, restoreSigned, reviewDraft, send, signDraft, submitSigned } from "./session";
import { checkSignIn, signInProblem, signSignIn } from "./messages";
import { sameVote, voteProblem } from "./vote";
import { choose, keepSelection, readKeptSelection, readSnapshot, reviewLines, stalePicks } from "./voteModes";

const relay: string | undefined = import.meta.env.ICEROOT_DEVNET_RELAY;
const funderPassphrase: string | undefined = import.meta.env.ICEROOT_DEVNET_FUNDER;

describe.skipIf(!relay || !funderPassphrase)("the wallet on a local devnet", () => {
  let net: Network;
  let funder: Account;

  beforeAll(async () => {
    ({ net } = await openNetwork({ kind: "devnet", relay: relay! }));
    // Test setup only: a devnet's genesis accounts hold its supply under legacy passphrase keys.
    // The wallet itself never imports one.
    funder = net.keys.fromLegacyPassphrase(funderPassphrase!);
  });

  afterAll(() => {
    funder?.release();
    lockAll();
  });

  test("a new wallet is funded, sends one transfer and votes", async () => {
    const units = (whole: bigint) => whole * 10n ** BigInt(net.token.decimals);
    const wallet = openNewWallet(net, "wallet", newPhrase(), { index: 0 });
    const other = openNewWallet(net, "other", newPhrase(), { index: 0 });
    const refs = [{ id: "wallet", name: "Wallet", address: wallet.address }];

    // A new address reads as an empty account.
    expect((await loadWalletData(net, refs)).wallets[0].balance).toBe(0n);

    // Drafts are built with no key, from the sender's public key; the key only signs.
    const funding = await send(net, await prepareTransfer(net, funder.publicKey, [{ recipient: wallet.address, amount: "100" }], "funding"), funder);
    expect(funding.state).toBe("confirmed");
    expect((await loadWalletData(net, refs)).wallets[0].balance).toBe(units(100n));

    // One transfer, two recipients: one transaction, one fee. A second draft is built before the
    // first is sent, so both carry the same nonce.
    const recipients = [{ recipient: other.address, amount: "1.5" }, { recipient: funder.address, amount: "0.25" }];
    const draft = await prepareTransfer(net, wallet.publicKey, recipients, "desktop wallet check");
    const stale = await prepareTransfer(net, wallet.publicKey, [{ recipient: other.address, amount: "1" }], "");
    expect(draft.summary.amount).toBe(units(175n) / 100n);
    expect(draft.summary.total).toBe(draft.summary.amount + draft.fee);
    expect(draft.summary.lines.some(line => line.includes(other.address))).toBe(true);
    // Two contexts, as the browser wallet signs: the bytes travel to a context with the key and no
    // network, whose review reads the fee as unverified; on the connection it reads as the floor.
    const bytes = draft.serialize();
    const sandboxReview = reviewDraft(net.profile, bytes);
    expect(sandboxReview.summary.fee).toMatchObject({ amount: draft.fee, source: "unverified" });
    expect(feeNote(sandboxReview.summary)).not.toMatch(/minimum/i);
    const onConnection = reviewDraft(net, bytes);
    expect(onConnection.summary.fee).toMatchObject({ amount: draft.fee, source: "floor" });
    expect(feeNote(onConnection.summary, net)).toBe("The minimum fee under the connected network's rules.");
    const signedBytes = signDraft(net.profile, bytes, sandboxReview.summary, wallet).serialize();
    const sent = await submitSigned(net, restoreSigned(net, draft, signedBytes));
    expect(sent).toMatchObject({ state: "confirmed" });

    // The second draft's nonce is now taken: the node refuses it and the flow builds again.
    const refused = await send(net, stale, wallet);
    expect(refused.state).toBe("rejected");
    expect(isStaleNonce(refused)).toBe(true);

    const afterTransfer = await loadWalletData(net, refs);
    expect(afterTransfer.wallets[0].balance).toBe(units(100n) - draft.summary.total);
    const history = await historyOf(net, wallet.address);
    expect(history.records.find(record => record.id === sent.id)).toMatchObject({ direction: "sent", status: "confirmed" });

    // A website's sign-in: its server builds the challenge for the wallet's key; the wallet checks
    // it for the asking origin and signs it only through the checked path; the server verifies it.
    const origin = "https://portal.example";
    const now = new Date();
    const challenge = SignIn.build({ origin, publicKey: wallet.publicKey, nonce: "c3".repeat(32), issuedAt: now, expiresAt: new Date(now.getTime() + 120_000) }, net);
    expect(checkSignIn(net, challenge, { origin, address: wallet.address, publicKey: wallet.publicKey })).toMatchObject({ origin, address: wallet.address });
    const signedIn = signSignIn(wallet, challenge, origin);
    expect(Messages.verify({ message: challenge, ...signedIn }, net)).toBe(true);
    let relayed: unknown;
    try { signSignIn(wallet, challenge, "https://elsewhere.example"); } catch (error) { relayed = error; }
    expect(signInProblem(relayed)).toBe("Do not sign in: this request is for another website or another wallet.");

    // One vote, Diversity mode, 20 picks, each with its reasons. A node takes votes only for
    // validators whose node it has seen running (the list shows their node version); on a new
    // devnet they announce themselves as the chain runs, at the latest in its second round.
    for (let block = 0; ; block++) {
      const operating = (await loadWalletData(net, [])).validators.filter(validator => validator.status === "active" && validator.version !== undefined);
      if (operating.length >= 20) break;
      expect(block, `20 validators announce their node (${operating.length} so far)`).toBeLessThan(2 * net.economics.seats);
      await new Promise(resolve => setTimeout(resolve, net.economics.blockTimeSeconds * 1000));
    }
    const snapshot = await readSnapshot(net);
    const selection = choose(net, snapshot, wallet.address, "diversity", 20, 0);
    expect(reviewLines(selection).every(line => line.reasons.length > 0)).toBe(true);
    expect(voteProblem(net, selection.vote)).toBeNull();
    // The wallet has sent a transaction, so the node knows its public key: its address builds too.
    const voted = await send(net, await prepareVote(net, wallet.address, selection.vote), wallet);
    expect(voted.state).toBe("confirmed");
    const afterVote = await loadWalletData(net, refs);
    expect(sameVote(afterVote.wallets[0].info.vote, selection.vote)).toBe(true);

    // The newest governance events, a page of each source: votes, validator registrations,
    // resignations and revokes, and missed slots. A recording keeps these answers in the node's
    // shape; the vote just sent is listed with its sender's full address.
    const page = { page: 1, limit: 25 };
    const votes = await net.transactions.list({ kind: "vote", ...page });
    expect(votes.items.find(record => record.id === voted.id)?.sender).toBe(wallet.address);
    await net.transactions.list({ kind: "register-validator", ...page });
    await net.transactions.list({ kind: "resign-validator", ...page });
    await net.blocks.missed(page);

    // The kept selection, checked against a fresh snapshot, still meets its criteria.
    const kept = readKeptSelection(keepSelection(selection));
    expect(kept).not.toBeNull();
    expect(stalePicks(kept!, await readSnapshot(net))).toEqual([]);
  }, 600_000);
});

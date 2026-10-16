import { afterEach, beforeAll, expect, test, vi } from "vitest";
import { InvalidLink, Link, Mnemonic, messageAlgorithmOf, messageNetworkOf, profiles, type Account, type Network } from "@iceroot-network/sdk";
import { LINK_TITLE, MAX_MESSAGE_BYTES, REVOCATION_TITLE, checkLink, readMessageFile, recordFileName, signLink, signProblem, type LinkWallet } from "./link";
import { signText } from "./messages";
import { RELAY, recordedNetwork } from "./test/replay";

let net: Network;
const opened: Account[] = [];
beforeAll(async () => { ({ net } = await recordedNetwork()); });
afterEach(() => { for (const account of opened.splice(0)) account.release(); vi.restoreAllMocks(); });

const newAccount = () => { const account = net.keys.fromPhrase(Mnemonic.generate()); opened.push(account); return account; };
const walletOf = (account: Account, extra: Partial<LinkWallet> = {}): LinkWallet => ({ name: "Wallet", kind: "phrase", address: account.address, publicKey: account.publicKey, ...extra });

// A fictional GitHub id (test data uses ids from 9999999000 up).
const GITHUB_ID = 9999999001;
const minutesAgo = (minutes: number) => new Date(Math.floor(Date.now() / 1000) * 1000 - minutes * 60_000);

/** The link message the portal's wizard would build for `account`. */
const linkFor = (account: Account, issuedAt = minutesAgo(1)) => Link.build({ githubId: GITHUB_ID, publicKey: account.publicKey, issuedAt }, net);

test("checks a link against the selected wallet, then signs it with the checked path and the record verifies", () => {
  const account = newAccount();
  const wallet = walletOf(account);
  const message = linkFor(account);

  const check = checkLink(net, message, wallet);
  if (!check.ok) throw new Error(check.text);
  expect(check.fields).toMatchObject({ kind: "link", network: messageNetworkOf(net), githubId: GITHUB_ID, account: account.address, publicKey: account.publicKey });
  // Every line, exactly: nine, the SDK's first line, nothing trimmed or joined.
  expect(check.lines).toHaveLength(9);
  expect(check.lines.join("\n")).toBe(message);
  expect(check.lines[0]).toBe(LINK_TITLE);

  const sign = vi.spyOn(Link, "sign");
  const signed = signLink(net, account, message, wallet);
  expect(sign).toHaveBeenCalledExactlyOnceWith(account, message, expect.objectContaining({ now: expect.any(Date) }));
  expect(signed.record).toMatchObject({ message, publicKey: account.publicKey, algorithm: messageAlgorithmOf(net), network: messageNetworkOf(net) });
  // Verified independently of the wallet's own check, from the saved JSON text.
  expect(Link.verify(signed.json, net, { kind: "link", githubId: GITHUB_ID, address: account.address, publicKey: account.publicKey }, new Date())).toMatchObject({ account: account.address });
  // A changed signature does not verify.
  const forged = signed.json.replace(/"signature":"(.)/, (_, first: string) => `"signature":"${first === "0" ? "1" : "0"}`);
  expect(() => Link.verify(forged, net, {}, new Date())).toThrow(InvalidLink);
  expect(recordFileName(signed.fields)).toMatch(/^iceroot-account-link-9999999001-\d{8}T\d{6}Z\.json$/);
});

test("the saved record is byte for byte the SDK's record", () => {
  const account = newAccount();
  const message = linkFor(account);
  const signed = signLink(net, account, message, walletOf(account));
  // The SDK's writer, the compact JSON of the five members in order, and its reader agree.
  expect(signed.json).toBe(Link.toJson(signed.record));
  expect(signed.json).toBe(JSON.stringify({ message, publicKey: account.publicKey, signature: signed.record.signature, algorithm: messageAlgorithmOf(net), network: messageNetworkOf(net) }));
  expect(Link.toJson(Link.fromJson(signed.json))).toBe(signed.json);
  expect(signed.json).not.toMatch(/\s(?=["{}:,])|\n/);
  expect(signed.json).toContain("IceRoot account link\\nVersion: 1\\n");
});

test("refuses a message for another account, another key or another network before anything is signed", () => {
  const account = newAccount();
  const other = newAccount();
  const wallet = walletOf(account);
  const sign = vi.spyOn(Link, "sign");

  // Another account: the wizard built the message for another wallet of the holder.
  const forOther = linkFor(other);
  expect(checkLink(net, forOther, wallet)).toEqual({ ok: false, reason: "account", text: "Do not sign: this message is for another account, not the selected wallet. Select the wallet whose address is on the Account line." });

  // Another key: the saved public key is not the one in the message, although the address is.
  expect(checkLink(net, linkFor(account), { ...wallet, publicKey: other.publicKey })).toMatchObject({ ok: false, reason: "public-key", text: "Do not sign: the public key in the message is not the selected wallet's public key." });

  // Another network: the same key's message for a devnet of another network byte.
  const elsewhere = profiles.devnet({ relays: [RELAY], networkByte: 91 });
  expect(messageNetworkOf(elsewhere)).not.toBe(messageNetworkOf(net));
  const forElsewhere = Link.build({ githubId: GITHUB_ID, publicKey: account.publicKey, issuedAt: minutesAgo(1) }, elsewhere);
  expect(checkLink(net, forElsewhere, wallet)).toEqual({ ok: false, reason: "network", text: `Do not sign: this message is for another network. This wallet is on ${messageNetworkOf(net)}.` });

  expect(sign).not.toHaveBeenCalled();

  // The checked path refuses the same messages where the key signs, whatever the screen did.
  const error = (() => { try { signLink(net, account, forOther, wallet); } catch (reason) { return reason; } })();
  expect(error).toBeInstanceOf(InvalidLink);
  expect((error as InvalidLink).reason).toBe("mismatch");
  expect(signProblem(net, error, forOther)).toMatch(/^Do not sign: this message is for another account/);
  expect(() => signLink(net, account, forElsewhere, wallet)).toThrow(expect.objectContaining({ reason: "network" }));
  // An open key of another wallet never signs for the selected one.
  expect(() => signLink(net, other, forOther, wallet)).toThrow("The open key is not the selected wallet's. Nothing was signed.");
});

test("refuses a watch-only wallet, a future message, and text that is not the exact format", () => {
  const account = newAccount();
  const wallet = walletOf(account);
  const message = linkFor(account);
  expect(checkLink(net, message, { ...wallet, kind: "watch", publicKey: undefined })).toMatchObject({ ok: false, reason: "no-key" });

  const ahead = new Date(Date.now() + 10 * 60_000);
  expect(checkLink(net, linkFor(account, ahead), wallet, new Date())).toMatchObject({ ok: false, reason: "future" });
  // The same message checks once the clock has reached it: the time is the reader's.
  expect(checkLink(net, linkFor(account, ahead), wallet, ahead)).toMatchObject({ ok: true });

  // Never trimmed or normalised: an extra line break or Windows line endings are refused, with why.
  expect(checkLink(net, `${message}\n`, wallet)).toMatchObject({ ok: false, reason: "format", text: expect.stringMatching(/ends with an extra line break/) });
  expect(checkLink(net, message.replaceAll("\n", "\r\n"), wallet)).toMatchObject({ ok: false, reason: "format", text: expect.stringMatching(/Windows line endings/) });
  expect(checkLink(net, ` ${message}`, wallet)).toMatchObject({ ok: false, reason: "format" });
  expect(checkLink(net, message.replace("Issued at: ", "Issued at:  "), wallet)).toMatchObject({ ok: false, reason: "field" });
  expect(checkLink(net, "Sign this, please", wallet)).toMatchObject({ ok: false, reason: "format", text: "Do not sign: this is not an account link or revocation message. Copy the whole message from the validator portal's link wizard, exactly as it is shown." });
  expect(checkLink(net, 7 as unknown as string, wallet)).toMatchObject({ ok: false, reason: "not-text" });

  // A wallet saved without its public key is checked by its address alone.
  expect(checkLink(net, message, { ...wallet, publicKey: undefined })).toMatchObject({ ok: true });
});

test("checks and signs a revocation that names the link it ends", () => {
  const account = newAccount();
  const wallet = walletOf(account);
  const linkedAt = minutesAgo(60);
  const message = Link.buildRevocation({ githubId: GITHUB_ID, publicKey: account.publicKey, issuedAt: minutesAgo(1), endsLinkIssuedAt: linkedAt }, net);

  const check = checkLink(net, message, wallet);
  if (!check.ok) throw new Error(check.text);
  expect(check.lines).toHaveLength(10);
  expect(check.lines[0]).toBe(REVOCATION_TITLE);
  expect(check.fields).toMatchObject({ kind: "revocation", endsLinkIssuedAt: linkedAt.toISOString().replace(".000Z", "Z") });

  const signed = signLink(net, account, message, wallet);
  expect(Link.verify(signed.json, net, { kind: "revocation", address: account.address }, new Date())).toMatchObject({ kind: "revocation" });
  expect(recordFileName(signed.fields)).toMatch(/^iceroot-account-link-revocation-9999999001-/);

  // A revocation that ends a link issued after it is refused.
  const backwards = message.replace(`Ends link issued at: ${check.fields.endsLinkIssuedAt}`, `Ends link issued at: ${new Date(Date.now() + 3_600_000).toISOString().replace(/\.\d{3}Z$/, "Z")}`);
  expect(checkLink(net, backwards, wallet)).toMatchObject({ ok: false, reason: "ends-link" });
});

test("a link is never signed as a plain message", () => {
  const account = newAccount();
  // The SDK's plain message signing refuses link text: only the checked path signs it.
  expect(() => signText(account, linkFor(account))).toThrow(expect.objectContaining({ code: "InvalidArgument" }));
});

test("reads a message file exactly as it is, and refuses one larger than a message", async () => {
  const account = newAccount();
  const message = linkFor(account);
  expect(await readMessageFile(new Blob([message]))).toBe(message);
  expect(await readMessageFile(new Blob([`${message}\n`]))).toBe(`${message}\n`);
  await expect(readMessageFile(new Blob(["x".repeat(MAX_MESSAGE_BYTES + 1)]))).rejects.toThrow("This file is larger than a link message can be.");
});

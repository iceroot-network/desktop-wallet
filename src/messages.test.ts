import { afterEach, beforeAll, expect, test } from "vitest";
import { InvalidSignIn, Messages, Mnemonic, SignIn, type Account, type Network } from "@iceroot-network/sdk";
import { SIGN_IN_TITLE, checkSignIn, signInProblem, signSignIn, signText } from "./messages";
import { recordedNetwork } from "./test/replay";

let net: Network;
const opened: Account[] = [];
beforeAll(async () => { ({ net } = await recordedNetwork()); });
afterEach(() => { for (const account of opened.splice(0)) account.release(); });

const newAccount = () => { const account = net.keys.fromPhrase(Mnemonic.generate()); opened.push(account); return account; };

const ORIGIN = "https://portal.example";

/** A website's challenge for `account`, as its server builds it, issued `ageSeconds` ago. */
function challenge(account: Account, ageSeconds = 0): string {
  const issuedAt = new Date(Date.now() - ageSeconds * 1000);
  return SignIn.build({ origin: ORIGIN, publicKey: account.publicKey, nonce: "5a".repeat(32), issuedAt, expiresAt: new Date(issuedAt.getTime() + 120_000) }, net);
}

/** The error `run` throws. */
function thrown(run: () => unknown): unknown {
  try { run(); } catch (error) { return error; }
  throw new Error("nothing was thrown");
}

test("signs a text the holder was shown, and only text", () => {
  const account = newAccount();
  const signed = signText(account, "I agree to the terms of the devnet test.");
  expect(Messages.verify({ message: "I agree to the terms of the devnet test.", ...signed }, net)).toBe(true);
  // A plain-JS caller could pass bytes, such as a transaction's: refused before the SDK is asked.
  expect(() => signText(account, new Uint8Array([0xff, 0x01]) as unknown as string)).toThrow("Only text is signed as a message.");
  // An ownership proof is made only as a proof: the SDK refuses its text as a message.
  expect(thrown(() => signText(account, "IceRoot migration ownership proof\nVersion: 1"))).toMatchObject({ code: "InvalidArgument" });
});

test("never signs a website's sign-in as a plain message", () => {
  const account = newAccount();
  const message = challenge(account);
  expect(message.split("\n")[0]).toBe(SIGN_IN_TITLE);
  expect(() => signText(account, message)).toThrow("This is a website's sign-in message.");
});

test("signs a website's sign-in only for the asking origin, the selected wallet and in time", () => {
  const account = newAccount();
  const message = challenge(account);
  const request = { origin: ORIGIN, address: account.address, publicKey: account.publicKey };

  // Checked before the holder is asked, then signed after the checks run again where the key signs.
  expect(checkSignIn(net, message, request)).toMatchObject({ origin: ORIGIN, address: account.address, uri: `${ORIGIN}/login` });
  const signed = signSignIn(account, message, ORIGIN);
  expect(Messages.verify({ message, ...signed }, net)).toBe(true);

  // A page of another origin that relays the website's challenge.
  const relayed = thrown(() => signSignIn(account, message, "https://elsewhere.example"));
  expect(relayed).toBeInstanceOf(InvalidSignIn);
  expect(signInProblem(relayed)).toBe("Do not sign in: this request is for another website or another wallet.");
  expect(() => checkSignIn(net, message, { ...request, origin: "https://elsewhere.example" })).toThrow(InvalidSignIn);

  // Another wallet of the holder is selected, or another key would sign.
  const other = newAccount();
  expect(signInProblem(thrown(() => checkSignIn(net, message, { ...request, address: other.address, publicKey: other.publicKey })))).toMatch(/another website or another wallet/);
  expect(thrown(() => signSignIn(other, message, ORIGIN))).toMatchObject({ code: "InvalidSignIn", details: { reason: "mismatch" } });

  // A lapsed challenge: issued ten minutes ago, valid for two.
  const lapsed = challenge(account, 600);
  expect(signInProblem(thrown(() => checkSignIn(net, lapsed, request)))).toMatch(/^Do not sign in: this request has expired/);
  expect(thrown(() => signSignIn(account, lapsed, ORIGIN))).toMatchObject({ code: "InvalidSignIn", details: { reason: "expired" } });

  // Any text that is not a sign-in message.
  expect(signInProblem(thrown(() => signSignIn(account, "Sign in, please", ORIGIN)))).toBe("Do not sign in: this is not a valid sign-in request.");
});

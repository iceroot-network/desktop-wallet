import { describe, expect, test } from "vitest";
import { keyFileText, keyFilesSupported, nextSteps, passphraseProblem, refusalSentence, registrationBlocker, REGISTRATION_SURCHARGE, rootText, sentence, validatorNameProblem, validatorRefusal } from "./validatorOps";
import { PqError } from "./shared/wallet-ops/errors";

const base = { canSign: true, heldName: null, everValidator: false, takenNames: new Set<string>(), hasVote: false, balance: 1_000n * 10n ** 18n, keyFilesSupported: true };

describe("what stops a registration before anything is made", () => {
  test("nothing, for a wallet that can sign", () => expect(registrationBlocker(base)).toBeNull());
  test("a tracked wallet", () => expect(registrationBlocker({ ...base, canSign: false })?.code).toBe("watch-only"));
  test("a computer that cannot write the key files, said before anything is typed", () => {
    const blocker = registrationBlocker({ ...base, keyFilesSupported: false });
    expect(blocker?.code).toBe("unsupported-platform");
    expect(blocker?.text).toMatch(/Linux and macOS/);
  });
  test("Windows cannot, Linux and macOS can", () => {
    expect(keyFilesSupported("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Edg/140.0")).toBe(false);
    expect(keyFilesSupported("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15")).toBe(true);
    expect(keyFilesSupported("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15")).toBe(true);
  });
  test("an account that is or was a validator", () => expect(registrationBlocker({ ...base, everValidator: true })?.code).toBe("already-validator"));
  test("an active vote", () => {
    const blocker = registrationBlocker({ ...base, hasVote: true });
    expect(blocker?.code).toBe("active-vote");
    expect(blocker?.text).toMatch(/withdrawn/);
  });
  test("less than the surcharge, with both amounts", () => {
    const blocker = registrationBlocker({ ...base, balance: 12n * 10n ** 18n + 5n * 10n ** 17n });
    expect(blocker?.code).toBe("balance");
    expect(blocker?.text).toContain("250 ROOT");
    expect(blocker?.text).toContain("12.5 ROOT");
  });
  test("a balance not yet read does not block", () => expect(registrationBlocker({ ...base, balance: null })).toBeNull());
  test("exactly the surcharge is not yet enough only if the fee is added at the review, so it does not block here", () => {
    expect(registrationBlocker({ ...base, balance: REGISTRATION_SURCHARGE })).toBeNull();
  });
});

describe("names", () => {
  test("empty is not yet a problem", () => expect(validatorNameProblem("", new Set())).toBeNull());
  test("syntax", () => { for (const name of ["Alder", "al der", "a1", "abcdefghijklmnopqrstu"]) expect(validatorNameProblem(name, new Set())).not.toBeNull(); });
  test("a listed validator's name is taken", () => expect(validatorNameProblem("alder", new Set(["alder"]))).toMatch(/already has this name/));
  test("forbidden words", () => { expect(validatorNameProblem("iceroot", new Set())).toMatch(/cannot contain/); });
  test("a good name", () => expect(validatorNameProblem("alder", new Set(["maple"]))).toBeNull());
});

describe("passphrase", () => {
  test("8 to 1024 bytes of UTF-8", () => {
    expect(passphraseProblem("1234567")).not.toBeNull();
    expect(passphraseProblem("12345678")).toBeNull();
    expect(passphraseProblem("é".repeat(4))).toBeNull();
    expect(passphraseProblem("é".repeat(3))).not.toBeNull();
    expect(passphraseProblem("x".repeat(1024))).toBeNull();
    expect(passphraseProblem("x".repeat(1025))).not.toBeNull();
  });
});

test("amounts in sentences", () => {
  expect(rootText(250n * 10n ** 18n)).toBe("250");
  expect(rootText(1_234_500_000_000_000_000_000n)).toBe("1,234.5");
});

describe("the node's refusals", () => {
  test("known codes are worded and say nothing was sent", () => {
    for (const code of ["has_active_vote", "name_taken", "already_validator", "bad_name", "name_missing", "revoke_too_early", "too_few_validators"]) {
      expect(validatorRefusal(new PqError("NotSent", "x", { refusal: code }))).toBe(code);
      expect(refusalSentence(code)).toMatch(/Nothing was sent\.$/);
    }
  });
  test("other errors are not validator refusals", () => {
    expect(validatorRefusal(new PqError("NotSent", "x", { refusal: "pool_disabled" }))).toBeUndefined();
    expect(validatorRefusal(new PqError("Timeout", "x"))).toBeUndefined();
    expect(validatorRefusal(new Error("x"))).toBeUndefined();
  });
});

describe("the words for a refused registration, resignation or revocation", () => {
  test("a stale number says registration for a registration, and never transfer", () => {
    const text = refusalSentence("bad_nonce", "register");
    expect(text).toContain("Review the registration again");
    expect(text).not.toMatch(/transfer/);
    expect(refusalSentence("bad_nonce", "temporary")).toContain("Review the resignation again");
    expect(refusalSentence("bad_nonce", "revoke")).toContain("Review the revocation again");
  });
  test("a key the network already knows is not blamed on the new keys, and the saved files are kept", () => {
    const text = refusalSentence("key_in_use", "register");
    expect(text).toContain("another transaction from this account was sent meanwhile");
    expect(text).toContain("saved key files are used again");
    expect(text).not.toMatch(/register again to make new keys/i);
    expect(text).toMatch(/Nothing was sent\.$/);
  });
  test("every fee and key refusal names the operation", () => {
    for (const code of ["fee_below_floor", "fee_too_low", "key_missing"]) expect(refusalSentence(code, "register")).toContain("registration");
  });
});

describe("key files that are already there", () => {
  const exists = (details: Record<string, unknown>) => new PqError("KeyFileExists", "a key file of this name is already there; nothing was overwritten", details);
  test("the path and what to do about it are named", () => {
    const text = keyFileText(exists({ file: "/keys/my folder/iceroot-validator-keys/alder-node.key" }));
    expect(text).toContain("/keys/my folder/iceroot-validator-keys/alder-node.key");
    expect(text).toContain("mv '/keys/my folder/iceroot-validator-keys/alder-node.key' '/keys/my folder/iceroot-validator-keys/alder-node.key.old'");
    expect(text).toContain("choose another validator name");
    expect(text).toContain("keep it");
  });
  test("without a path it still says what to do", () => expect(keyFileText(exists({}))).toMatch(/Move it aside or choose another validator name/));
  test("other errors are not this one", () => { expect(keyFileText(new PqError("KeyFileCheck", "x"))).toBeNull(); expect(keyFileText(new Error("x"))).toBeNull(); });
  test("a sentence is ended once", () => {
    expect(sentence("nothing was overwritten")).toBe("nothing was overwritten.");
    expect(sentence("done.")).toBe("done.");
    expect(sentence("really? ")).toBe("really?");
  });
});

test("the commands name the files and the hosts", () => {
  const steps = nextSteps({ folder: "/h/iceroot-validator-keys", consensusFile: "/h/iceroot-validator-keys/alder-consensus.key", nodeFile: "/h/iceroot-validator-keys/alder-node.key", consensusKeyId: "a", nodeKeyId: "b" }, "iceroot1abc", "testnet");
  expect(steps.forger.join("\n")).toContain("heartwood config forger --network testnet --address iceroot1abc --consensus-keystore alder-consensus.key");
  expect(steps.relay.join("\n")).toContain("heartwood config node-key --network testnet --keystore alder-node.key");
  expect(steps.forger.join("\n")).toContain("scp -p /h/iceroot-validator-keys/alder-consensus.key");
});
test("a network name with odd characters is not put into a command", () => {
  const steps = nextSteps({ folder: "/f", consensusFile: "/f/a-consensus.key", nodeFile: "/f/a-node.key", consensusKeyId: "a", nodeKeyId: "b" }, "x", "test; rm -rf ~");
  expect(steps.forger.join("\n")).toContain("--network <network>");
});

test("a display label is not a network id: the commands then keep the placeholder", () => {
  const files = { folder: "/h/k", consensusFile: "/h/k/a-consensus.key", nodeFile: "/h/k/a-node.key", consensusKeyId: "a", nodeKeyId: "b" };
  expect(nextSteps(files, "iceroot1abc", "Testnet").forger.join("\n")).toContain("--network <network>");
});

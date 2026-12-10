import { describe, expect, test } from "vitest";
import { nextSteps, passphraseProblem, refusalSentence, registrationBlocker, REGISTRATION_SURCHARGE, rootText, validatorNameProblem, validatorRefusal } from "./validatorOps";
import { PqError } from "./shared/wallet-ops/errors";

const base = { canSign: true, heldName: null, everValidator: false, takenNames: new Set<string>(), hasVote: false, balance: 1_000n * 10n ** 18n };

describe("what stops a registration before anything is made", () => {
  test("nothing, for a wallet that can sign", () => expect(registrationBlocker(base)).toBeNull());
  test("a tracked wallet", () => expect(registrationBlocker({ ...base, canSign: false })?.code).toBe("watch-only"));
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
    expect(validatorRefusal(new PqError("NotSent", "x", { refusal: "bad_nonce" }))).toBeUndefined();
    expect(validatorRefusal(new PqError("Timeout", "x"))).toBeUndefined();
    expect(validatorRefusal(new Error("x"))).toBeUndefined();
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

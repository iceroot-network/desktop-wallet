import { afterEach, describe, expect, test, vi } from "vitest";
import { forgetReminders } from "./transactionReminders";
import { testReminders, transactionId } from "./test/operationScreen";
import { PqError } from "./shared/wallet-ops/errors";
import { ValidatorSession, type ValidatorDeps } from "./validatorSession";
import { MAY_HAVE_BEEN_RECEIVED } from "./shared/wallet-ops/pqSentences";
import { forgetUnresolved, holdUnresolved, unresolvedSend } from "./shared/wallet-ops/transferSession";
import { CONSENSUS_ID, FILES, FUNDED_ADDRESS, NODE_ID_KEY, ROOT, notSent, pin, validatorPlatform } from "./test/validatorPlatform";

const form = { name: "alder", heldName: null, passphrase: "correct horse battery", again: "correct horse battery" };

function open(platformOptions: Parameters<typeof validatorPlatform>[0] = {}, deps: Partial<ValidatorDeps> = {}) {
  const made = validatorPlatform(platformOptions);
  const session = new ValidatorSession({
    platform: made.platform, profileId: "profile", wallet: { address: FUNDED_ADDRESS }, keyHandle: async () => 2, pin,
    balance: async () => 1_000n * ROOT, reader: null, ...deps,
  });
  return { ...made, session };
}

test("closing during account signer selection stops registration before opening a link", async () => {
  let finish!: (key: number) => void;
  const key = new Promise<number>(resolve => { finish = resolve; });
  const { session, log } = open({}, { keyHandle: () => key });
  const preparing = session.prepareRegistration(form);
  await session.close();
  finish(5);
  await preparing;
  expect(log).toEqual([]);
});

describe("registration", () => {
  test("the review names the keys and the money and writes nothing to disk", async () => {
    const { session, log } = open();
    await session.prepareRegistration(form);
    const view = session.view;
    expect(view.stage).toBe("review");
    expect(view.review?.rows.map(row => [row.label, row.value])).toEqual(expect.arrayContaining([
      ["Validator name", "alder"], ["Consensus key id", CONSENSUS_ID], ["Node key id", NODE_ID_KEY], ["Registration surcharge", "250 ROOT"],
    ]));
    expect(view.review?.fee).toBe("250.00003125");
    expect(view.review?.balanceAfter).toBe("749.99996875");
    // Nothing was written, signed or sent while the holder only looks at the review.
    expect(log).not.toContain("id_validator_keys_save");
    expect(log).not.toContain("id_draft_sign");
    expect(log).not.toContain("id_signed_submit");
  });

  test("the key files are written and checked before the signature, and the signature before the send", async () => {
    const { session, log } = open();
    await session.prepareRegistration(form);
    await session.confirm(JSON.stringify(["alder", "alder"]));
    expect(session.view.stage).toBe("sent");
    expect(session.view.files).toMatchObject({ consensusFile: FILES.consensusFile, nodeFile: FILES.nodeFile });
    const order = (name: string) => log.indexOf(name);
    expect(order("id_validator_keys_save")).toBeGreaterThan(order("id_draft_validator_register_files"));
    expect(order("id_draft_sign")).toBeGreaterThan(order("id_validator_keys_save"));
    expect(order("id_signed_submit")).toBeGreaterThan(order("id_draft_sign"));
  });

  test("files that cannot be saved stop the registration before any signature", async () => {
    const { session, log } = open({ overrides: { id_validator_keys_save: () => { throw new PqError("KeyFileCheck", "the key file did not open again"); } } });
    await session.prepareRegistration(form);
    await session.confirm(JSON.stringify(["alder", "alder"]));
    expect(session.view.stage).toBe("details");
    expect(session.view.error).toContain("did not open again");
    expect(session.view.error).toContain("Nothing was signed or sent.");
    expect(log).not.toContain("id_draft_sign");
    expect(log).not.toContain("id_signed_submit");
    // The keys were wiped: the next try makes new ones.
    expect(log).toContain("id_validator_keys_release");
  });

  test("saved keys that disagree with the keys that were made stop before the signature", async () => {
    const { session, log } = open({ overrides: { id_validator_keys_save: () => ({ ...FILES, consensusKeyId: "d".repeat(64), nodeKeyId: NODE_ID_KEY }) } });
    await session.prepareRegistration(form);
    await session.confirm(JSON.stringify(["alder", "alder"]));
    expect(session.view.error).toContain("not the keys that were made");
    expect(log).not.toContain("id_draft_sign");
  });

  test("abandoning the review leaves no files and wipes the keys", async () => {
    const { session, log } = open();
    await session.prepareRegistration(form);
    await session.editDetails();
    expect(log).not.toContain("id_validator_keys_save");
    expect(log).toContain("id_validator_keys_release");
    expect(log).toContain("id_draft_release");
  });

  test("the passphrase is checked twice with the same rules before any key is made", async () => {
    for (const [passphrase, again, text] of [["short", "short", /at least 8 bytes/], ["correct horse battery", "correct horse batterY", /not the same/]] as const) {
      const { session, log } = open();
      await session.prepareRegistration({ ...form, passphrase, again });
      expect(session.view.error).toMatch(text);
      expect(log).not.toContain("id_validator_keys_new");
    }
  });

  test("a preview that names other keys, another name or another sender is refused unsigned", async () => {
    for (const operation of [{ name: "other", consensusKeyId: CONSENSUS_ID, nodeKeyId: NODE_ID_KEY }, { name: "alder", consensusKeyId: "e".repeat(64), nodeKeyId: NODE_ID_KEY }]) {
      const { session, log } = open({ operation });
      await session.prepareRegistration(form);
      expect(session.view.stage).toBe("details");
      expect(session.view.error).toContain("Nothing was signed");
      expect(log).not.toContain("id_validator_keys_save");
      expect(log).not.toContain("id_draft_sign");
    }
  });

  test("a fee that is not the floor, or one below the surcharge, is not shown", async () => {
    const { session, log } = open({ fee: 1000n });
    await session.prepareRegistration(form);
    expect(session.view.stage).toBe("details");
    expect(session.view.error).toContain("250 ROOT surcharge");
    expect(log).not.toContain("id_draft_sign");
  });

  test("not enough ROOT is refused at the review with the amounts, before any file or signature", async () => {
    const { session, log } = open({}, { balance: async () => 100n * ROOT });
    await session.prepareRegistration(form);
    expect(session.view.stage).toBe("details");
    expect(session.view.error).toMatch(/needs 250\.00003125 ROOT .* holds 100 ROOT/);
    expect(log).not.toContain("id_validator_keys_save");
  });

  test("the nonce comes from the draft built after the keys are made, in the same call", async () => {
    const { session, command } = open();
    await session.prepareRegistration(form);
    const names = command.mock.calls.map(call => call[0]);
    expect(names.indexOf("id_validator_keys_new")).toBeLessThan(names.indexOf("id_draft_validator_register_files"));
    expect(command).toHaveBeenCalledWith("id_draft_validator_register_files", { link: 3, key: 2, keys: 5, name: "alder" });
  });

  test("an account that holds a name registers without a new one", async () => {
    const { session, command } = open({ operation: { name: null, consensusKeyId: CONSENSUS_ID, nodeKeyId: NODE_ID_KEY } });
    await session.prepareRegistration({ ...form, name: null, heldName: "alder" });
    expect(command).toHaveBeenCalledWith("id_validator_keys_new", expect.objectContaining({ label: "alder" }));
    expect(command).toHaveBeenCalledWith("id_draft_validator_register_files", { link: 3, key: 2, keys: 5, name: null });
    expect(session.view.stage).toBe("review");
  });

  test("an invalid name is refused before any key is made", async () => {
    const { session, log } = open();
    await session.prepareRegistration({ ...form, name: "Bad Name" });
    expect(session.view.error).toMatch(/lowercase letters/);
    expect(log).not.toContain("id_validator_keys_new");
  });

  test("a node's refusal for an active vote ends the try with the vote named, and the files stay for the next review", async () => {
    let sends = 0;
    const { session, log } = open({ overrides: { id_signed_submit: () => { sends += 1; throw notSent("has_active_vote"); } } });
    await session.prepareRegistration(form);
    await session.confirm(JSON.stringify(["alder", "alder"]));
    expect(sends).toBe(1);
    expect(session.view.refusal).toBe("has_active_vote");
    expect(session.view.error).toContain("Withdraw the vote first");
    expect(session.view.kept).toBe(false);
    expect(session.view.stage).toBe("details");
    expect(log).toContain("id_signed_release");
    // The saved files are kept for the next review: the same keys are drafted again, no new keys.
    expect(session.view.files).not.toBeNull();
    await session.prepareRegistration({ ...form, passphrase: "", again: "" });
    expect(log.filter(name => name === "id_validator_keys_new")).toHaveLength(1);
    expect(session.view.stage).toBe("review");
  });

  test.each([
    ["name_taken", /already taken/], ["already_validator", /already a validator/], ["bad_name", /not a valid name/],
  ])("the node's refusal %s is worded and nothing is kept for resend", async (refusal, text) => {
    const { session } = open({ overrides: { id_signed_submit: () => { throw notSent(refusal); } } });
    await session.prepareRegistration(form);
    await session.confirm(JSON.stringify(["alder", "alder"]));
    expect(session.view.error).toMatch(text);
    expect(session.view.kept).toBe(false);
  });

  test("after the send the keys are released at once, not when the page closes", async () => {
    const { session, log } = open();
    await session.prepareRegistration(form);
    await session.confirm(JSON.stringify(["alder", "alder"]));
    expect(session.view.stage).toBe("sent");
    expect(log.filter(name => name === "id_validator_keys_release")).toHaveLength(1);
    expect(log.indexOf("id_validator_keys_release")).toBeGreaterThan(log.indexOf("id_signed_submit"));
    // Closing afterwards does not release them twice, and the files stay named.
    await session.close();
    expect(log.filter(name => name === "id_validator_keys_release")).toHaveLength(1);
    expect(session.view.files).toMatchObject({ consensusFile: FILES.consensusFile });
  });

  test("keys are not released while the registration is not yet in the network's hands", async () => {
    const { session, log } = open({ overrides: { id_signed_submit: () => { throw new PqError("Timeout", "The node did not answer.") } } });
    await session.prepareRegistration(form);
    await session.confirm(JSON.stringify(["alder", "alder"]));
    expect(session.view.kept).toBe(true);
    expect(log).not.toContain("id_validator_keys_release");
  });

  test("the node's already-in-pool answer also releases the keys", async () => {
    const { session, log } = open({ overrides: { id_signed_submit: () => { throw notSent("already_in_pool"); } } });
    await session.prepareRegistration(form);
    await session.confirm(JSON.stringify(["alder", "alder"]));
    expect(session.view.stage).toBe("sent");
    expect(log).toContain("id_validator_keys_release");
  });

  test("two sent registrations hold nothing, so a third can be made without closing the others", async () => {
    // The plugin holds two key pairs at most; the fake counts what is held.
    let held = 0;
    const overrides = {
      id_validator_keys_new: () => { if (held >= 2) throw new PqError("TooManyKeys", "too many validator key pairs are held"); held += 1; return { keys: 5 + held, consensusKeyId: CONSENSUS_ID, nodeKeyId: NODE_ID_KEY, nodeId: "c".repeat(64), ...FILES }; },
      id_validator_keys_release: () => { held -= 1; },
    };
    for (let round = 0; round < 3; round += 1) {
      const { session } = open({ overrides });
      await session.prepareRegistration(form);
      await session.confirm(JSON.stringify(["alder", "alder"]));
      expect(session.view.stage).toBe("sent");
    }
    expect(held).toBe(0);
  });

  test("the network id of the sent transaction is the chain's own, lower case", async () => {
    const { session } = open({ network: "testnet" });
    expect(session.view.network).toBeNull();
    await session.prepareRegistration(form);
    await session.confirm(JSON.stringify(["alder", "alder"]));
    expect(session.view.network).toBe("testnet");
  });

  test("a stale number on a first transaction (the node says the key is in use) is worded for the registration, and the same files register on the next review", async () => {
    let sends = 0;
    const { session, log } = open({ overrides: { id_signed_submit: () => { sends += 1; if (sends === 1) throw notSent("key_in_use"); return { id: "x", broadcast: true }; } } });
    await session.prepareRegistration(form);
    await session.confirm(JSON.stringify(["alder", "alder"]));
    expect(session.view.refusal).toBe("key_in_use");
    expect(session.view.error).toContain("registration");
    expect(session.view.error).toContain("another transaction from this account was sent meanwhile");
    expect(session.view.error).not.toMatch(/to make new keys/);
    expect(session.view.stage).toBe("details");
    expect(log).not.toContain("id_validator_keys_release");
    await session.prepareRegistration({ ...form, passphrase: "", again: "" });
    await session.confirm(JSON.stringify(["alder", "alder"]));
    expect(session.view.stage).toBe("sent");
    expect(log.filter(name => name === "id_validator_keys_new")).toHaveLength(1);
    expect(log.filter(name => name === "id_validator_keys_save")).toHaveLength(1);
  });

  test("a stale number on an account that has sent before says registration, not transfer", async () => {
    const { session } = open({ overrides: { id_signed_submit: () => { throw notSent("bad_nonce"); } } });
    await session.prepareRegistration(form);
    await session.confirm(JSON.stringify(["alder", "alder"]));
    expect(session.view.error).toContain("Review the registration again");
    expect(session.view.error).not.toMatch(/transfer/);
  });

  test("key files left from an earlier refused registration are named with their path and what to do", async () => {
    const file = `${FILES.folder}/alder-node.key`;
    const { session } = open({ overrides: { id_validator_keys_new: () => { throw new PqError("KeyFileExists", "a key file of this name is already there; nothing was overwritten", { file }); } } });
    await session.prepareRegistration(form);
    expect(session.view.error).toContain(file);
    expect(session.view.error).toContain(`mv ${file} ${file}.old`);
    expect(session.view.error).toContain("choose another validator name");
  });

  test("a key file that appears between the review and the confirmation ends the sentence before the next one", async () => {
    const file = `${FILES.folder}/alder-consensus.key`;
    const { session, log } = open({ overrides: { id_validator_keys_save: () => { throw new PqError("KeyFileExists", "a key file of this name is already there; nothing was overwritten", { file }); } } });
    await session.prepareRegistration(form);
    await session.confirm(JSON.stringify(["alder", "alder"]));
    expect(session.view.error).toContain(file);
    expect(session.view.error).toMatch(/belongs to that validator\. Nothing was signed or sent\.$/);
    expect(log).not.toContain("id_draft_sign");
  });

  test("a message without a full stop gets one before Nothing was signed or sent", async () => {
    const { session } = open({ overrides: { id_validator_keys_save: () => { throw new PqError("KeyFileCheck", "the key file did not open again"); } } });
    await session.prepareRegistration(form);
    await session.confirm(JSON.stringify(["alder", "alder"]));
    expect(session.view.error).toBe("the key file did not open again. Nothing was signed or sent.");
  });

  test("a change of the details after the review signs nothing", async () => {
    const { session, log } = open();
    await session.prepareRegistration(form);
    await session.confirm(JSON.stringify(["maple", "maple"]));
    expect(session.view.error).toContain("details changed");
    expect(log).not.toContain("id_validator_keys_save");
    expect(log).not.toContain("id_draft_sign");
  });

  test("a locked wallet cannot prepare", async () => {
    const { session, log } = open({}, { keyHandle: async () => undefined });
    await session.prepareRegistration(form);
    expect(session.view.error).toMatch(/locked/);
    expect(log).not.toContain("id_validator_keys_new");
  });

  test("closing the session wipes the held keys and the link", async () => {
    const { session, log } = open();
    await session.prepareRegistration(form);
    await session.close();
    expect(log).toContain("id_validator_keys_release");
    expect(log).toContain("id_link_close");
  });
});

describe("resignation", () => {
  test.each(["temporary", "permanent", "revoke"] as const)("%s is reviewed with its fee and the balance after, and sent", async kind => {
    const { session, log } = open();
    await session.prepareResignation(kind);
    expect(session.view.stage).toBe("review");
    expect(session.view.review?.operation).toBe(kind);
    if (kind !== "revoke") expect(session.view.review?.rows[0]?.note).toContain("keeps forging until another validator replaces it");
    expect(session.view.review?.fee).toBe("0");
    expect(session.view.review?.balanceAfter).toBe("1000");
    expect(log).not.toContain("id_draft_sign");
    await session.confirm(kind);
    expect(session.view.stage).toBe("sent");
    expect(log).not.toContain("id_validator_keys_new");
    expect(log).not.toContain("id_validator_keys_save");
  });

  test("a preview that does another resignation than the one asked for is refused unsigned", async () => {
    const { session, log } = open({ operation: { kind: "permanent" } });
    await session.prepareResignation("temporary");
    expect(session.view.stage).toBe("details");
    expect(session.view.error).toContain("another resignation");
    expect(log).not.toContain("id_draft_sign");
  });

  test("a stale number names the resignation, not a transfer", async () => {
    const { session } = open({ overrides: { id_signed_submit: () => { throw notSent("bad_nonce"); } } });
    await session.prepareResignation("temporary");
    await session.confirm("temporary");
    expect(session.view.error).toContain("Review the resignation again");
    expect(session.view.error).not.toMatch(/transfer/);
  });

  test("a refused revoke explains how to restore the missing attestation", async () => {
    const { session } = open({ overrides: { id_signed_submit: () => { throw notSent("validator_offline"); } } });
    await session.prepareResignation("revoke");
    await session.confirm("revoke");
    expect(session.view.error).toBe("The relay has not received your validator’s attestation. Run the forger and try again later. Nothing was sent.");
    expect(session.view.kept).toBe(false);
    await session.prepareResignation("revoke");
    expect(session.view.stage).toBe("review");
  });

  test("the node's refusals are worded", async () => {
    const { session } = open({ overrides: { id_signed_submit: () => { throw notSent("revoke_too_early"); } } });
    await session.prepareResignation("revoke");
    await session.confirm("revoke");
    expect(session.view.error).toMatch(/106 blocks/);
  });
});

test("the fee floor above the balance for a resignation is refused", async () => {
  const { session } = open({ fee: 5n * ROOT }, { balance: async () => 1n * ROOT });
  await session.prepareResignation("temporary");
  expect(session.view.error).toMatch(/needs 5 ROOT/);
});

describe("the watch of the sent transaction", () => {
  afterEach(() => { vi.useRealTimers(); });

  test("it runs for 30 minutes, says it stopped, and starts again on request", async () => {
    vi.useFakeTimers();
    let found: { id: string; height: number; finalized: boolean | null }[] = [];
    const history = vi.fn(async () => ({ entries: found, total: found.length, nextOffset: null }));
    const { session } = open({}, { reader: { history } });
    await session.prepareRegistration(form);
    await session.confirm(JSON.stringify(["alder", "alder"]));
    expect(session.view.stage).toBe("sent");
    const id = (session.view.sent as { id: string }).id;
    found = [{ id, height: 9, finalized: false }];
    await vi.advanceTimersByTimeAsync(14.4 * 60_000 + 10_000);
    expect(session.view.txState).toEqual({ kind: "included", height: 9 });
    expect(session.view.watchStopped).toBe(false);
    await vi.advanceTimersByTimeAsync(16 * 60_000);
    expect(session.view.watchStopped).toBe(true);
    const reads = history.mock.calls.length;
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(history.mock.calls.length).toBe(reads);
    found = [{ id, height: 9, finalized: true }];
    session.checkAgain();
    expect(session.view.watchStopped).toBe(false);
    await vi.advanceTimersByTimeAsync(0);
    expect(session.view.txState).toEqual({ kind: "final", height: 9 });
    await vi.advanceTimersByTimeAsync(30 * 60_000);
    expect(history.mock.calls.length).toBe(reads + 1);
    await session.close();
  });
});

describe("an earlier send that got no answer", () => {
  afterEach(() => { forgetUnresolved(); forgetReminders(); });
  const EARLIER = "ee".repeat(32);
  const unanswered = () => { throw new PqError("Timeout", "The node did not answer."); };

  test("a send that got no answer is kept for the wallet, so a new session starts with the warning", async () => {
    const { session } = open({ overrides: { id_signed_submit: unanswered } });
    await session.prepareRegistration(form);
    await session.confirm(JSON.stringify(["alder", "alder"]));
    expect(session.view.unknown).toBe(true);
    expect(unresolvedSend(FUNDED_ADDRESS, pin)).toBeDefined();
    expect(open().session.view.unknown).toBe(true);
  });

  test("an admitted validator action preserves the earlier reminder and the new one", async () => {
    const profile = testReminders([EARLIER]);
    const reminders = profile.open();
    const { session, log } = open({}, { reminders });
    await reminders.open();
    expect(reminders.view.phase).toBe("unchecked");
    await session.prepareResignation("temporary");
    expect(log).toEqual([]);
    expect(reminders.acknowledge("temporary")).toBe(true);
    await session.prepareResignation("temporary");
    await session.confirm("temporary");
    expect(session.view.stage).toBe("sent");
    expect(profile.ids()).toEqual([EARLIER, transactionId]);
    expect(log.filter(item => item === "id_signed_submit")).toHaveLength(1);
  });

  test("registration rechecks an earlier ID after key file creation and before signing", async () => {
    const profile = testReminders([EARLIER]);
    const reminders = profile.open();
    const { session, log } = open({}, { reminders });
    await reminders.checkAgain();
    reminders.acknowledge(JSON.stringify(["alder", "alder"]));
    await session.prepareRegistration(form);
    profile.check.mockResolvedValueOnce([{ id: EARLIER, kind: "pending" }]);
    await session.confirm(JSON.stringify(["alder", "alder"]));
    expect(log).toContain("id_validator_keys_save");
    expect(session.savedFiles).toBeTruthy();
    expect(session.view.stage).toBe("details");
    expect(log).not.toContain("id_draft_sign");
    expect(log).not.toContain("id_signed_submit");
    expect(profile.ids()).toEqual([EARLIER]);
  });

  test.each(["registration", "resignation", "waiting", "unavailable", "replaced", "closed"] as const)(
    "a previous submission is checked before a validator operation (%s)", async mode => {
      const newer = "1".repeat(64);
      const keyHandle = vi.fn(async () => 2);
      const history = vi.fn(async () => {
        if (mode === "unavailable") throw new Error("Private read details");
        if (mode === "replaced") holdUnresolved(FUNDED_ADDRESS, newer, pin);
        const entries = mode === "waiting" ? [] : [{ id: EARLIER, height: 2, finalized: true }];
        return { entries, total: entries.length, nextOffset: null };
      });
      holdUnresolved(FUNDED_ADDRESS, EARLIER, pin);
      const { session, log } = open({}, { reader: { history }, keyHandle });
      const result = mode === "registration" ? session.prepareRegistration(form) : session.prepareResignation("temporary");
      if (mode === "closed") await session.close();
      await result;
      expect(history).toHaveBeenCalledTimes(1);
      expect(keyHandle).toHaveBeenCalledTimes(mode === "waiting" ? 1 : 0);
      if (mode !== "waiting") expect(log).toEqual([]);
      expect(session.view.stage).toBe(mode === "waiting" ? "review" : "details");
      expect(session.view.error).not.toContain("Private read details");
      if (mode === "registration" || mode === "resignation") {
        expect(unresolvedSend(FUNDED_ADDRESS, pin)).toBeUndefined();
        expect(session.view.error).toContain("This transaction is already in a block.");
        expect(session.view.unknown).toBe(false);
      } else {
        expect(unresolvedSend(FUNDED_ADDRESS, pin)).toBe(mode === "replaced" ? newer : EARLIER);
        expect(session.view.unknown).toBe(true);
      }
      await session.close();
    },
  );

  test("a wallet without an earlier send starts without the warning", () => {
    expect(open().session.view.unknown).toBe(false);
  });

  test("a later try that the node refuses outright does not replace the tracked send, and the sentence stays", async () => {
    holdUnresolved(FUNDED_ADDRESS, EARLIER, pin);
    const { session } = open({ overrides: { id_signed_submit: () => { throw notSent("bad_nonce"); } } });
    await session.prepareResignation("temporary");
    await session.confirm("temporary");
    expect(unresolvedSend(FUNDED_ADDRESS, pin)).toBe(EARLIER);
    expect(session.view.unknown).toBe(true);
    expect(session.view.error).toContain(MAY_HAVE_BEEN_RECEIVED);
    expect(session.view.error).not.toContain("Nothing was sent");
  });

  test("an offline revoke does not erase uncertainty about an earlier send", async () => {
    holdUnresolved(FUNDED_ADDRESS, EARLIER, pin);
    const { session } = open({ overrides: { id_signed_submit: () => { throw notSent("validator_offline"); } } });
    await session.prepareResignation("revoke");
    await session.confirm("revoke");
    expect(unresolvedSend(FUNDED_ADDRESS, pin)).toBe(EARLIER);
    expect(session.view.error).toContain("Run the forger");
    expect(session.view.error).toContain(MAY_HAVE_BEEN_RECEIVED);
    expect(session.view.error).not.toContain("Nothing was sent");
  });

  test("a try with no earlier send that is refused outright leaves nothing tracked", async () => {
    const { session } = open({ overrides: { id_signed_submit: () => { throw notSent("bad_nonce"); } } });
    await session.prepareResignation("temporary");
    await session.confirm("temporary");
    expect(unresolvedSend(FUNDED_ADDRESS, pin)).toBeUndefined();
    expect(session.view.unknown).toBe(false);
  });

  test("a later timeout keeps both submissions across reopening", async () => {
    const profile = testReminders([EARLIER]);
    const reminders = profile.open();
    const { session } = open({ overrides: { id_signed_submit: unanswered } }, { reminders });
    await reminders.checkAgain();
    reminders.acknowledge("temporary");
    await session.prepareResignation("temporary");
    await session.confirm("temporary");
    expect(session.view.kept).toBe(true);
    expect(profile.ids()).toEqual([EARLIER, transactionId]);
    await session.close();
    forgetReminders();
    const next = profile.open();
    await next.checkAgain();
    expect(next.view.rows.map(row => row.id)).toEqual([transactionId, EARLIER]);
  });

  test("a kept transaction that is refused with an answer leaves the earlier unanswered send tracked", async () => {
    holdUnresolved(FUNDED_ADDRESS, EARLIER, pin);
    const { session } = open({ overrides: { id_signed_submit: () => { throw new PqError("Internal", "the node said no"); } } });
    await session.prepareResignation("temporary");
    await session.confirm("temporary");
    expect(session.view.kept).toBe(true);
    expect(session.view.unknown).toBe(true);
    expect(unresolvedSend(FUNDED_ADDRESS, pin)).toBe(EARLIER);
    expect(session.view.error).toContain(MAY_HAVE_BEEN_RECEIVED);
  });
});

import { describe, expect, test } from "vitest";
import { PqError } from "./shared/wallet-ops/errors";
import { ValidatorSession, type ValidatorDeps } from "./validatorSession";
import { CONSENSUS_ID, FILES, FUNDED_ADDRESS, NODE_ID_KEY, ROOT, notSent, pin, validatorPlatform } from "./test/validatorPlatform";

const form = { name: "alder", heldName: null, passphrase: "correct horse battery", again: "correct horse battery" };

function open(platformOptions: Parameters<typeof validatorPlatform>[0] = {}, deps: Partial<ValidatorDeps> = {}) {
  const made = validatorPlatform(platformOptions);
  const session = new ValidatorSession({
    platform: made.platform, profileId: "profile", wallet: { address: FUNDED_ADDRESS }, keyHandle: () => 2, pin,
    balance: async () => 1_000n * ROOT, reader: null, ...deps,
  });
  return { ...made, session };
}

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
    expect(order("id_validator_keys_save")).toBeGreaterThan(order("id_draft_validator_register"));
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
    expect(names.indexOf("id_validator_keys_new")).toBeLessThan(names.indexOf("id_draft_validator_register"));
    expect(command).toHaveBeenCalledWith("id_draft_validator_register", { link: 3, key: 2, keys: 5, name: "alder" });
  });

  test("an account that holds a name registers without a new one", async () => {
    const { session, command } = open({ operation: { name: null, consensusKeyId: CONSENSUS_ID, nodeKeyId: NODE_ID_KEY } });
    await session.prepareRegistration({ ...form, name: null, heldName: "alder" });
    expect(command).toHaveBeenCalledWith("id_validator_keys_new", expect.objectContaining({ label: "alder" }));
    expect(command).toHaveBeenCalledWith("id_draft_validator_register", { link: 3, key: 2, keys: 5, name: null });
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

  test("a change of the details after the review signs nothing", async () => {
    const { session, log } = open();
    await session.prepareRegistration(form);
    await session.confirm(JSON.stringify(["maple", "maple"]));
    expect(session.view.error).toContain("details changed");
    expect(log).not.toContain("id_validator_keys_save");
    expect(log).not.toContain("id_draft_sign");
  });

  test("a locked wallet cannot prepare", async () => {
    const { session, log } = open({}, { keyHandle: () => undefined });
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
    expect(session.view.review?.fee).toBe("0");
    expect(session.view.review?.balanceAfter).toBe("1000");
    expect(log).not.toContain("id_draft_sign");
    await session.confirm(kind);
    expect(session.view.stage).toBe("sent");
    expect(log).not.toContain("id_validator_keys_new");
    expect(log).not.toContain("id_validator_keys_save");
  });

  test("a preview that does another resignation than the one asked for is refused unsigned", async () => {
    const { session, log } = open({ operation: { resign: "permanent" } });
    await session.prepareResignation("temporary");
    expect(session.view.stage).toBe("details");
    expect(session.view.error).toContain("another resignation");
    expect(log).not.toContain("id_draft_sign");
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

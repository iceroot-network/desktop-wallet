import { afterEach, expect, test, vi } from "vitest";
import { canVote, openHeartwood } from "./heartwoodNetwork";
import { FUNDED_ADDRESS, INDEXER_BASE, RECORDED, RELAY_BASE, replay } from "./test/heartwoodReplay";
import { MISSING_SIGNERS } from "./accountSigner";
import { lockAll } from "./keys";
import { identityChecked, readWallets } from "./lifecycle";
import { PqError } from "./shared/wallet-ops/errors";
import { validatorPlatform } from "./test/validatorPlatform";
import { walletOperations } from "./walletOperations";

const setting = {
  kind: "custom" as const, relay: RELAY_BASE, indexer: INDEXER_BASE,
  chainId: String(RECORDED.configuration.chain_id), nethash: RECORDED.configuration.genesis_hash,
};
const wallet = { id: "wallet", name: "Wallet", kind: "watch" as const, address: FUNDED_ADDRESS, createdAt: "" };

test("the adapter loads asset balances and identity on the saved connection", async () => {
  const { post, calls } = replay({
    "/account/balance": { balances: [...RECORDED.balance.balances, { value: "123", currency: { symbol: "GOLD", decimals: 2, metadata: { asset_id: "a".repeat(64) } } }] },
    "/account/details": { address: wallet.address, name: "frost", mempool_nonce: "3", vote: [{ validator: "frost", basis_points: 10_000 }] },
  });
  const { net } = await openHeartwood(setting, post);
  const operations = walletOperations(net, setting, "profile", wallet);
  const [assets, identity] = await Promise.all([operations.assetBalances(), operations.identity()]);
  expect(assets).toEqual([{ id: "a".repeat(64), symbol: "GOLD", decimals: 2, balance: 123n }]);
  expect(identity).toEqual({ name: "frost", validator: false, nonce: 3n, vote: [{ validator: "frost", basisPoints: 10_000 }] });
  expect(calls.filter(call => call.route === "/network/configuration")).toHaveLength(2);
  for (const call of calls.filter(call => call.route.startsWith("/account/"))) {
    expect(call).toMatchObject({ base: RELAY_BASE, body: { network_identifier: { network: "devnet" }, account_identifier: { address: wallet.address } } });
  }
});

function votingRelay(details: unknown) {
  return replay({
    "/network/configuration": {
      ...RECORDED.configuration,
      milestone: { ...RECORDED.configuration.milestone, vote: { minEntries: 2, maxEntries: 3, maxBasisPointsPerValidator: 5000 } },
    },
    "/validator/list": { validators: [], next_offset: null },
    "/account/details": details,
  });
}

test.each([
  { scenario: "ordinary named account", ever: false, validator: null, allowed: true },
  { scenario: "active", ever: true, validator: { status: "active" }, allowed: false },
  { scenario: "temporary", ever: true, validator: { status: "resigned_temporary" }, allowed: false },
  { scenario: "permanent", ever: true, validator: { status: "resigned_permanent" }, allowed: true },
  { scenario: "missing record", ever: true, validator: null, allowed: false },
  { scenario: "missing status", ever: true, validator: {}, allowed: false },
  { scenario: "missing history", ever: undefined, validator: { status: "resigned_permanent" }, allowed: false },
  { scenario: "conflicting name", ever: true, validator: { status: "resigned_permanent", name: "another" }, allowed: false },
  { scenario: "unknown status", ever: true, validator: { status: "unknown" }, allowed: false },
  { scenario: "conflicting history", ever: false, validator: { status: "resigned_permanent" }, allowed: false },
])("wallet shortcuts and voting agree for $scenario without losing validator history", async ({ ever, validator, allowed }) => {
  const { post, calls } = votingRelay({
    ...RECORDED.details, name: "alder", ever_validator: ever, validator,
    vote: [{ validator: "birch", basis_points: 5000 }, { validator: "cedar", basis_points: 5000 }],
  });
  const { net } = await openHeartwood(setting, post);
  const operations = walletOperations(net, setting, "profile", wallet);
  const info = await net.accounts.get(wallet.address);
  expect(canVote(info)).toBe(allowed);
  if (ever) expect(info.validatorName).toBe(validator?.name ?? "alder");
  expect((await operations.identity()).validator).toBe(ever === true);
  const before = calls.length;
  const options = await operations.votingOptions();
  expect(options.identity.canVote).toBe(allowed);
  expect(options.identity.vote).toEqual(info.vote);
  expect(calls.slice(before).filter(call => call.route === "/account/details")).toHaveLength(1);
});

test("all wallet reads reject a broken vote and recover when a matching account omits the field", async () => {
  const details = { address: wallet.address, mempool_nonce: "2", ever_validator: false };
  let response: unknown = details;
  const { post, calls } = votingRelay(() => response);
  const { net } = await openHeartwood(setting, post);
  const ops = walletOperations(net, setting, "profile", wallet);
  const left = { validator: "birch", basis_points: 5000 };
  const right = { validator: "cedar", basis_points: 5000 };
  for (const vote of [
    null, "broken", [left, null], [left], [left, left], [left, right, { validator: "fir", basis_points: 0 }],
    [left, { ...right, basis_points: 5001 }], [left, { ...right, basis_points: 4999.5 }],
    [left, { ...right, validator: "invalid name" }], [left, { ...right, name: "fir" }],
    [left, { ...right, basisPoints: 1 }], [left, { ...right, validator: null, name: "cedar" }],
  ]) {
    response = { ...details, vote };
    expect((await net.accounts.get(wallet.address)).vote).toEqual([]);
    await expect(ops.votingOptions()).rejects.toMatchObject({ code: "bad-answer" });
    await expect(ops.identity()).rejects.toMatchObject({ code: "bad-answer" });
    await expect(ops.read(reader => reader.accountIdentity(wallet.address))).rejects.toMatchObject({ code: "bad-answer" });
  }
  for (const fields of [{}, { vote: [] }, { vote: [left, { name: "cedar", basisPoints: 5000 }] },
    { vote: [left, { ...right, name: right.validator, basisPoints: right.basis_points }] }]) {
    response = { ...details, ...fields };
    const expected = fields.vote?.length ? [{ validator: "birch", basisPoints: 5000 }, { validator: "cedar", basisPoints: 5000 }] : [];
    const before = calls.length;
    expect((await net.accounts.get(wallet.address)).vote).toEqual(expected);
    expect((await ops.identity()).vote).toEqual(expected);
    expect((await ops.votingOptions()).identity).toEqual({ vote: expected, canVote: true });
    expect(calls.slice(before).filter(call => call.route === "/account/details")).toHaveLength(3);
  }
});

test("voting rejects a mismatched account or malformed vote and reads fresh data on retry", async () => {
  const details = {
    ...RECORDED.details, ever_validator: true, validator: { name: "alder", status: "resigned_permanent" },
  };
  let response: unknown = { ...details, address: "other-account" };
  const { post } = votingRelay(() => response);
  const { net } = await openHeartwood(setting, post);
  const operations = walletOperations(net, setting, "profile", wallet);
  await expect(operations.votingOptions()).rejects.toMatchObject({ code: "bad-answer", details: { what: "address" } });
  response = { ...details, vote: [{ validator: "birch", basis_points: 10001 }] };
  await expect(operations.votingOptions()).rejects.toMatchObject({ code: "bad-answer", details: { what: "vote[]" } });
  response = details;
  expect((await operations.votingOptions()).identity.canVote).toBe(true);
});

test("the adapter blocks operations without a pin or with another chain", async () => {
  const { post, calls } = replay();
  const { net } = await openHeartwood(setting, post);
  await expect(walletOperations(net, { ...setting, nethash: undefined }, "profile", wallet).assetBalances()).rejects.toThrow(/Confirm the network/);
  await expect(walletOperations(net, { ...setting, nethash: "b".repeat(64) }, "profile", wallet).identity()).rejects.toThrow(/confirmed chain/);
  expect(calls.some(call => call.route.startsWith("/account/"))).toBe(false);
});

test("a tracked wallet cannot unlock or prepare a draft", async () => {
  const { net } = await openHeartwood(setting, replay().post);
  const operations = walletOperations(net, setting, "profile", wallet);
  await expect(operations.unlock(() => true)).rejects.toThrow(/tracked wallet cannot sign/);
  const session = operations.session(() => {});
  expect(session.reminders).toBeUndefined();
  expect(operations.reminders()).toBeUndefined();
  await session.prepareOperation({ kind: "burn", amount: "1", memo: "" });
  expect(session.view.error).toMatch(/wallet is locked/i);
  await session.close();
});

test("new holder nonces require the exact address and a verified network on every read", async () => {
  const claimant = RECORDED.validators.validators[0]!.address;
  expect(claimant).not.toBe(wallet.address);
  const details = { ...RECORDED.details, address: claimant, nonce: "0", mempool_nonce: "0", authentication: { state: "none" } };
  const { post, calls } = replay({ "/account/details": () => details });
  const { net } = await openHeartwood(setting, post);
  const account = walletOperations(net, setting, "profile", wallet);
  const requests = () => calls.filter(call => call.route === "/account/details");
  await expect(account.accountNonces("partial")).rejects.toThrow();
  const uncertain = walletOperations(net, { ...setting, nethash: undefined }, "profile", wallet);
  await expect(uncertain.accountNonces(claimant)).rejects.toThrow();
  expect(requests()).toHaveLength(0);
  const height = details.block_identifier.index;
  await expect(account.accountNonces(claimant)).resolves.toEqual({ nonce: 0n, mempoolNonce: 0n, height });
  details.mempool_nonce = "1";
  await expect(account.accountNonces(claimant)).resolves.toEqual({ nonce: 0n, mempoolNonce: 1n, height });
  details.address = wallet.address;
  await expect(account.accountNonces(claimant)).rejects.toThrow();
  details.address = claimant;
  details.mempool_nonce = "unknown";
  await expect(account.accountNonces(claimant)).rejects.toThrow();
  expect(requests()).toHaveLength(4);
  for (const call of requests()) {
    expect(call.base).toBe(RELAY_BASE);
    expect(call.body["account_identifier"]).toEqual({ address: claimant });
  }
});

test("a payment name always reads its current holder on the pinned relay", async () => {
  const first = FUNDED_ADDRESS;
  const second = RECORDED.validators.validators[0]!.address;
  let holder = first;
  const { post, calls } = replay({ "/name": () => ({ name: { name: "genesisbr", holder } }) });
  const { net } = await openHeartwood(setting, post);
  const operations = walletOperations(net, setting, "profile", wallet);
  expect(await operations.resolveName("GenesisBR")).toBe(first);
  holder = second;
  expect(await operations.resolveName("genesisbr")).toBe(second);
  const request = { base: RELAY_BASE, route: "/name", body: { network_identifier: { blockchain: "iceroot", network: "devnet" }, name: "genesisbr" } };
  expect(calls.filter(call => call.route === "/name")).toEqual([request, request]);
});

test("invalid names and unconfirmed connections cannot send lookup requests", async () => {
  const { post, calls } = replay();
  const { net } = await openHeartwood(setting, post);
  const operations = walletOperations(net, setting, "profile", wallet);
  for (const name of ["", "a".repeat(21), "a1", "Kelvin", "alice\n"]) {
    await expect(operations.resolveName(name)).rejects.toMatchObject({ code: "bad-answer" });
  }
  await expect(walletOperations(net, { ...setting, nethash: undefined }, "profile", wallet).resolveName("alice")).rejects.toThrow(/Confirm/);
  await expect(walletOperations(net, { ...setting, chainId: "1" }, "profile", wallet).resolveName("alice")).rejects.toThrow(/confirmed chain/);
  expect(calls.some(call => call.route === "/name")).toBe(false);
});

const native = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("./profileVault", async original => {
  const session = { profileId: "profile", generation: "1" };
  return { ...await original<typeof import("./profileVault")>(), currentVaultSession: () => session };
});
vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => true, invoke: native.invoke }));
afterEach(() => { lockAll(); native.invoke.mockReset(); });

const passphrase = "v".repeat(8);
const registration = { name: "alder", heldName: null, passphrase, again: passphrase };

async function validatorAccount(state = "key_and_second", missing = false) {
  const made = validatorPlatform({ genesisHash: setting.nethash });
  native.invoke.mockImplementation(async (command: string, args: Record<string, unknown>) => {
    const name = command.replace("plugin:iceroot|", "");
    if (name === "transaction_reminders") {
      const request = args.request as { kind: string; scope: unknown };
      if (request.kind !== "list") throw new Error("Unexpected save");
      return { profileId: args.profileId, session: args.session, result: { kind: "listed", scope: request.scope, revision: "0", ids: [] } };
    }
    if (name === "vault_unlock_wallet") return { key: 2, address: wallet.address, publicKey: "cd".repeat(8) };
    if (name === "id_account_signer") {
      if (missing) throw { code: "BuildRefused", details: { problem: "missing-signers" } };
      return { key: 42, address: wallet.address, members: [0, 1], state };
    }
    return made.command(name, args);
  });
  const authentication = state === "none" ? { state } : { state, key_id: "a".repeat(64), second_key_id: "b".repeat(64) };
  const { post } = replay({ "/account/details": { ...RECORDED.details, authentication } });
  const { net } = await openHeartwood(setting, post);
  const operations = walletOperations(net, setting, "profile", { ...wallet, kind: "phrase" });
  await operations.unlock(() => true);
  return { ...made, session: operations.validatorSession(() => {}) };
}

test.each(["register", "temporary", "permanent", "revoke"] as const)("validator %s uses the account signer when a second key is set", async kind => {
  const { session, command } = await validatorAccount();
  if (kind === "register") await session.prepareRegistration(registration);
  else await session.prepareResignation(kind);
  expect(native.invoke).toHaveBeenCalledWith("transaction_reminders", expect.objectContaining({
    profileId: "profile", session: "1", request: expect.objectContaining({ kind: "list" }),
  }));
  expect(command).toHaveBeenCalledWith(kind === "register" ? "id_draft_validator_register_files" : "id_draft_validator_resign", expect.objectContaining({ key: 42 }));
  expect(session.view.stage).toBe("review");
  await session.close();
});

test("a payment without an answer can be repeated once the network is confirmed again", async () => {
  const { post } = replay();
  const unanswered = new PqError("Timeout", "No answer");
  let down = false;
  const { net } = await openHeartwood(setting, async (...request) => { if (down) throw unanswered; return post(...request); });
  const reminders = walletOperations(net, setting, "profile", { ...wallet, kind: "phrase" }).reminders()!;
  let ids: string[] = [];
  let revision = 0;
  native.invoke.mockImplementation(async (_command: string, args: Record<string, unknown>) => {
    const { kind, scope, transactionId } = args.request as { kind: string; scope: unknown; transactionId: string };
    const reply = (result: object) => ({ profileId: args.profileId, session: args.session, result: { scope, revision: String(revision), ...result } });
    if (kind === "list") return reply({ kind: "listed", ids });
    const existed = ids.includes(transactionId);
    revision += 1;
    ids = [...new Set([...ids, transactionId])];
    return reply({ kind: "recorded", transactionId, existed });
  });
  const id = "ab".repeat(32);
  await reminders.open();
  expect(await reminders.review("form")).toBe(true);
  await expect(reminders.sign("form", id, async () => {
    await reminders.submit(id, async () => {
      down = true;
      await expect(readWallets(net, [])).rejects.toThrow();
      throw unanswered;
    });
  })).rejects.toBe(unanswered);
  expect(identityChecked(net)).toBe(false);

  const again = vi.fn(async () => ({ id }));
  await expect(reminders.retry(id, again)).rejects.toThrow("Check the connection and try again");
  expect(again).not.toHaveBeenCalled();
  down = false;
  await readWallets(net, []);
  expect(await reminders.retry(id, again)).toBe(true);
  expect(again).toHaveBeenCalledTimes(1);
  expect(ids).toEqual([id]);
});

test("validator registration uses the original key when none is on record", async () => {
  const { session, command } = await validatorAccount("none");
  await session.prepareRegistration(registration);
  expect(command).toHaveBeenCalledWith("id_draft_validator_register_files", expect.objectContaining({ key: 2 }));
  await session.close();
});

test("missing account keys stop registration before making or saving validator keys", async () => {
  const { session, log } = await validatorAccount("key_and_second", true);
  await session.prepareRegistration(registration);
  expect(session.view.error).toContain(MISSING_SIGNERS);
  expect(log).not.toContain("id_validator_keys_new");
  expect(log).not.toContain("id_validator_keys_save");
  expect(log).not.toContain("id_draft_sign");
  await session.close();
});

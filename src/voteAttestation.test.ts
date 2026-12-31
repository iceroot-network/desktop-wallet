import { expect, test } from "vitest";
import { ChainError, HeartwoodReader } from "./shared/wallet-ops/heartwood";
import { errorText } from "./network";
import { RECORDED, RELAY_BASE, replay, type Call } from "./test/heartwoodReplay";
import { readVotingValidators } from "./validatorReads";
import { refusedVote, voteBlocked } from "./voteAttestation";

const roster = [
  { name: "alder", address: RECORDED.validators.validators[0].address },
  { name: "birch", address: RECORDED.validators.validators[1].address },
];
const names = ["alder", "birch"];

test("a named refusal or a selected address picks that validator, even if the directory now looks healthy", () => {
  for (const identity of ["birch", roster[1].address]) {
    expect(refusedVote(identity, names, roster)).toEqual({
      flagged: ["birch"],
      message: "birch has not confirmed it is online (no recent attestation), so the network does not accept votes for it right now. Remove it from your vote or try later.",
    });
  }
  expect(refusedVote(roster[1].address, names, []).message).toContain(roster[1].address);
});

test("a code-only refusal considers only signed entries, never guesses between candidates and ignores untrusted text", () => {
  const missing = [...roster, { name: "cedar", address: "third" }].map(item => ({ ...item, noAttestation: true }));
  expect(refusedVote(undefined, ["birch", "alder"], missing).flagged).toEqual(["birch", "alder"]);
  expect(refusedVote(undefined, ["birch"], roster).flagged).toEqual(["birch"]);
  expect(refusedVote(undefined, names, [roster[0], missing[1], missing[2]]).flagged).toEqual(["birch"]);
  for (const value of [undefined, "cedar", "alder\nanother", "tice1bad", {}]) {
    const result = refusedVote(value, names, roster);
    expect(result.flagged).toEqual([]);
    expect(result.message).toContain("did not identify which one");
  }
});

test("only active seats and entrants need a recent attestation, including after pagination", async () => {
  const row = (name: string, seated: boolean, round?: number) => ({
    name, address: name, status: "active", ranking: { round: 12, seated },
    attestation: round == null ? undefined : { round, software_version: "1.0" },
  });
  const { post, calls } = replay({
    "/validator/list": ({ body }: Call) => body.offset === 0 ? {
      validators: [row("alder", true), row("birch", true, 12), row("cedar", true, 11)], next_offset: 3,
    } : {
      validators: [
        { ...row("elm", false), attestation: null }, row("ash", false, 10), row("fir", true),
        { ...row("oak", true), status: "resigned_temporary" },
      ],
    },
    "/finality/validator": ({ body }: Call) => {
      const { address } = body.validator_identifier as { address: string };
      return { enforced: true, eligible: true, seated: ["alder", "ash"].includes(address),
        pending_change: address === "elm" ? { role: "entering" } : null };
    },
  });
  const reader = new HeartwoodReader({ relay: RELAY_BASE, indexer: null }, post);
  const validators = await readVotingValidators(reader);
  expect(validators.map(item => item.name)).toEqual(["alder", "birch", "cedar", "elm", "ash", "fir"]);
  expect(validators.filter(item => item.noAttestation).map(item => item.name)).toEqual(["alder", "elm", "ash"]);
  expect(calls.filter(call => call.route === "/validator/list")[1].body).toMatchObject({ status: ["active"], offset: 3 });
  expect(calls.filter(call => call.route === "/finality/validator")).toHaveLength(4);
});

test.each([{ enforced: false }, new Error("Unavailable")])("ranking is the fallback when seat data is unavailable", async seat => {
  const { post } = replay({
    "/validator/list": { validators: roster.map((item, index) => ({
      ...item, status: "active", ranking: { round: 12, seated: index === 0 }, attestation: null,
    })) },
    "/finality/validator": seat,
  });
  const validators = await readVotingValidators(new HeartwoodReader({ relay: RELAY_BASE, indexer: null }, post));
  expect(validators.map(item => item.noAttestation)).toEqual([true, false]);
});

const attested = (name: string) => ({ name, address: name, status: "active", ranking: { round: 12, seated: false }, attestation: { round: 12, software_version: "1.0" } });
const nameAt = (index: number) => [1000, 100, 10, 1].map(unit => "abcdefghij"[Math.floor(index / unit) % 10]).join("");
const readerFor = (post: ReturnType<typeof replay>["post"]) => new HeartwoodReader({ relay: RELAY_BASE, indexer: null }, post);
test("the relay vote verdict overrides the displayed attestation and skips seat lookups", async () => {
  const { post, calls } = replay({
    "/validator/list": { validators: [
      { ...attested("alder"), ranking: { round: 12, seated: true }, attestation: null, vote_offline: false },
      { ...attested("birch"), vote_offline: true },
    ] },
  });
  const candidates = await readVotingValidators(readerFor(post));
  expect(candidates.map(item => item.voteOffline)).toEqual([false, true]);
  expect(candidates.map(voteBlocked)).toEqual([false, true]);
  expect(calls.filter(call => call.route === "/validator/list")).toHaveLength(1);
  expect(calls.some(call => call.route === "/finality/validator")).toBe(false);
  expect(refusedVote(undefined, names, candidates).flagged).toEqual(["birch"]);
});

test("only validators without a boolean verdict use the seat fallback across pages", async () => {
  const { post, calls } = replay({
    "/validator/list": ({ body }: Call) => body.offset === 0 ? {
      validators: [{ ...attested("alder"), attestation: null, vote_offline: false }], next_offset: 1,
    } : { validators: [
      { ...attested("birch"), attestation: null },
      { ...attested("cedar"), attestation: null, vote_offline: "false" },
      { ...attested("elm"), attestation: null, vote_offline: true },
    ] },
    "/finality/validator": { enforced: true, eligible: true, seated: true },
  });
  const candidates = await readVotingValidators(readerFor(post));
  expect(candidates.map(voteBlocked)).toEqual([false, true, true, true]);
  expect(calls.filter(call => call.route === "/finality/validator").map(call => call.body.validator_identifier))
    .toEqual([{ address: "birch" }, { address: "cedar" }]);
});

const stopped = async (post: ReturnType<typeof replay>["post"]) => {
  const error = await readVotingValidators(readerFor(post)).then(() => null, reason => reason);
  expect(error).toBeInstanceOf(ChainError);
  expect(errorText(error, "Could not read the voting rules and validators.")).toContain("validator list does not end");
};

test("a relay that keeps pointing on from an empty page is refused after one repeat, not read forever", async () => {
  const { post, calls } = replay({ "/validator/list": ({ body }: Call) => ({ validators: [], next_offset: (body.offset as number) + 1 }) });
  await stopped(post);
  expect(calls.filter(call => call.route === "/validator/list")).toHaveLength(1);
});

test("a page that adds no new name but points on ends the read with the message", async () => {
  const { post, calls } = replay({ "/validator/list": ({ body }: Call) => ({ validators: [attested("alder")], next_offset: (body.offset as number) + 1 }) });
  await stopped(post);
  expect(calls.filter(call => call.route === "/validator/list")).toHaveLength(2);
});

test("a cursor that does not move forward is refused", async () => {
  const { post } = replay({ "/validator/list": { validators: [attested("alder")], next_offset: 0 } });
  await stopped(post);
});

test("a page longer than the asked limit is refused", async () => {
  const { post } = replay({ "/validator/list": { validators: Array.from({ length: 101 }, (_, index) => attested(nameAt(index))) } });
  await stopped(post);
});

test("a relay with endless distinct names stops at the cap with a bounded number of requests", async () => {
  const { post, calls } = replay({ "/validator/list": ({ body }: Call) => {
    const offset = body.offset as number;
    return { validators: Array.from({ length: 100 }, (_, index) => attested(nameAt(offset + index))), next_offset: offset + 100 };
  } });
  await stopped(post);
  expect(calls.filter(call => call.route === "/validator/list").length).toBeLessThanOrEqual(21);
});

test("a repeated name keeps its first entry and a long honest list is read to its end", async () => {
  const { post, calls } = replay({ "/validator/list": ({ body }: Call) => {
    const offset = body.offset as number;
    const page = Array.from({ length: 100 }, (_, index) => attested(nameAt(offset + index)));
    return offset >= 1000
      ? { validators: [{ ...attested(nameAt(0)), address: "other" }, ...page.slice(0, 49)] }
      : { validators: page, next_offset: offset + 100 };
  } });
  const validators = await readVotingValidators(readerFor(post));
  expect(validators).toHaveLength(1049);
  expect(validators.filter(item => item.address === "other")).toHaveLength(0);
  expect(calls.filter(call => call.route === "/validator/list")).toHaveLength(11);
});

test.each([
  { changes: 0, reads: 1 },
  { changes: 1, reads: 2 },
])("a list whose ranks change between the pages of $changes reads is whole after $reads", async ({ changes, reads }) => {
  const ranked = Array.from({ length: 101 }, (_, index) => attested(nameAt(index)));
  const moved = [...ranked.slice(0, 99), ranked[100], ranked[99]];
  let started = 0;
  const { post, calls } = replay({ "/validator/list": ({ body }: Call) => {
    const offset = body.offset as number;
    if (offset === 0) started += 1;
    const page = (offset > 0 && started <= changes ? moved : ranked).slice(offset, offset + 100);
    return { validators: page, total_count: 101, next_offset: offset === 0 ? 100 : null };
  } });
  const validators = await readVotingValidators(readerFor(post));
  expect(validators.map(item => item.name)).toEqual(ranked.map(item => item.name));
  expect(calls.filter(call => call.route === "/validator/list")).toHaveLength(2 * reads);
});

test("a list that stays shorter than the relay's own count is refused after a second read", async () => {
  const { post, calls } = replay({ "/validator/list": { validators: [attested("alder"), attested("birch")], total_count: 3, next_offset: null } });
  await stopped(post);
  expect(calls.filter(call => call.route === "/validator/list")).toHaveLength(2);
});

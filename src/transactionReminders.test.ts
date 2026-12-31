import { afterEach, expect, test, vi } from "vitest";
import { PqError } from "./shared/wallet-ops/errors";
import type { EarlierStatus } from "./reminderHistory";
import type { ReminderSnapshot, ReminderStore } from "./reminderStore";
import { forgetReminders, TransactionReminders } from "./transactionReminders";

const a = "01".repeat(32);
const b = "02".repeat(32);
const identity = { profileId: "first", sender: "sender", chainId: "7", genesisHash: "cd".repeat(32) };
const form = "review";
const timeout = new PqError("Timeout", "Unanswered");
const refused = new PqError("NotSent", "Refused", { refusal: "insufficient_balance" });
const admitted = new PqError("NotSent", "Already admitted", { refusal: "already_in_pool" });
const missing = (id: string): EarlierStatus => ({ id, kind: "missing" });
const included = (id: string): EarlierStatus => ({ id, kind: "included", height: 10, finalized: false });

afterEach(() => forgetReminders());

function fixture(initial: string[] = []) {
  const state = { active: true, ids: initial, version: 0 };
  const snapshot = (): ReminderSnapshot => ({ ids: [...state.ids], revision: String(state.version) });
  function compare(before: ReminderSnapshot) {
    if (!state.active || before.revision !== String(state.version)) throw new Error("Stale");
    state.version++;
  }
  const store = {
    current: () => state.active,
    list: vi.fn(async () => snapshot()),
    record: vi.fn(async (before: ReminderSnapshot, id: string) => {
      compare(before);
      const existed = state.ids.includes(id);
      if (!existed) state.ids.push(id);
      return { snapshot: snapshot(), existed };
    }),
    resolve: vi.fn(async (before: ReminderSnapshot, id: string) => {
      compare(before);
      state.ids = state.ids.filter(value => value !== id);
      return snapshot();
    }),
  } satisfies ReminderStore;
  const check = vi.fn(async (ids: readonly string[], _older: boolean, _current: () => boolean) => ids.map(missing));
  const late = vi.fn();
  const open = (owner = identity) => new TransactionReminders(owner, store, check, undefined, late);
  return { state, store, check, open, gate: open(), late };
}

async function send(gate: TransactionReminders, id: string, network: () => Promise<{ id: string }>) {
  let sent = false;
  const signed = await gate.sign(form, id, async () => { sent = await gate.submit(id, network); });
  return { signed, sent };
}

test.each(["refused", "unknown code", "admitted", "timeout", "unclassified", "locked", "reset", "still open", "retry"] as const)(
  "late submission notice distinguishes %s", async scenario => {
    const { gate, store, state, late } = fixture();
    const error = scenario === "admitted" ? admitted : scenario === "timeout" ? timeout
      : scenario === "unclassified" ? new PqError("NotSent", "Unknown")
      : new PqError("NotSent", "Sample reply", { refusal: scenario === "unknown code" ? "unlisted_reason" : "htlc_expired" });
    expect(await gate.review(form)).toBe(true);
    const reply = vi.fn(async () => {
      if (scenario !== "still open") gate.invalidate();
      if (scenario === "locked") state.active = false;
      if (scenario === "reset") forgetReminders();
      throw error;
    });
    if (scenario === "retry") {
      await expect(send(gate, a, async () => { throw timeout; })).rejects.toBe(timeout);
      await expect(gate.retry(a, reply)).rejects.toBe(error);
    } else await expect(send(gate, a, reply)).rejects.toBe(error);
    if (scenario === "refused" || scenario === "unknown code") {
      expect(late).toHaveBeenCalledTimes(1);
      expect(late).toHaveBeenCalledWith(scenario === "refused" ? "This hash lock has expired, so it can no longer be claimed." : "");
    } else expect(late).not.toHaveBeenCalled();
    expect(reply).toHaveBeenCalledTimes(1);
    if (scenario !== "still open") expect(store.resolve).not.toHaveBeenCalled();
  },
);

test("a late submission notice can arrive while the original form is updating the reminder", async () => {
  const { gate, store, late } = fixture();
  const resolve = store.resolve.getMockImplementation()!;
  store.resolve.mockImplementationOnce(async (snapshot, id) => {
    gate.invalidate();
    return resolve(snapshot, id);
  });
  expect(await gate.review(form)).toBe(true);
  await expect(send(gate, a, async () => { throw refused; })).rejects.toBe(refused);
  expect(store.resolve).toHaveBeenCalledTimes(1);
  expect(late).toHaveBeenCalledTimes(1);
  expect(late).toHaveBeenCalledWith("");
});

test("nothing can reach submission while the profile update is outstanding", async () => {
  const { gate, store, state, check } = fixture();
  const network = vi.fn(async () => ({ id: a }));
  expect(await gate.review(form)).toBe(true);
  let finish!: () => void;
  const record = store.record.getMockImplementation()!;
  store.record.mockImplementationOnce((before, id) => new Promise(resolve => {
    finish = () => resolve(record(before, id));
  }));
  const task = send(gate, a, network);
  await vi.waitFor(() => expect(store.record).toHaveBeenCalledOnce());
  expect(network).not.toHaveBeenCalled();
  finish();
  expect(await task).toEqual({ signed: true, sent: true });
  expect(network).toHaveBeenCalledOnce();
  expect(state.ids).toEqual([a]);
  expect(check).not.toHaveBeenCalled();
});

test("a failed or mismatching save prevents transmission and preserves earlier records", async () => {
  const { gate, store, state } = fixture([a]);
  const network = vi.fn(async () => ({ id: b }));
  for (const fail of [true, false]) {
    await gate.checkAgain();
    expect(gate.acknowledge(form)).toBe(true);
    expect(await gate.review(form)).toBe(true);
    if (fail) store.record.mockRejectedValueOnce(new Error("Unavailable"));
    else store.record.mockResolvedValueOnce({ snapshot: { revision: "1", ids: [a] }, existed: false });
    expect(await send(gate, b, network)).toEqual({ signed: true, sent: false });
    expect(gate.view.phase).toBe("write-error");
    expect(state.ids).toEqual([a]);
  }
  expect(network).not.toHaveBeenCalled();
});

test("a request that never started leaves the record of another profile's earlier request", async () => {
  const { gate } = fixture();
  const { state, store, check } = fixture();
  await gate.review(form);
  await expect(send(gate, a, async () => { throw timeout; })).rejects.toBe(timeout);
  // The same wallet in a second profile repeats the payment. The connection check fails while its record is saved.
  let connected = true;
  const second = new TransactionReminders({ ...identity, profileId: "second" }, { ...store, open: () => state.active, current: () => state.active && connected }, check);
  await second.checkAgain();
  expect(second.acknowledge(form)).toBe(true);
  expect(await second.review(form)).toBe(true);
  const save = store.record.getMockImplementation()!;
  store.record.mockImplementationOnce(async (before, id) => { connected = false; return save(before, id); });
  const network = vi.fn(async () => ({ id: a }));
  expect(await send(second, a, network)).toEqual({ signed: true, sent: false });
  expect(network).not.toHaveBeenCalled();
  expect(state.ids).toEqual([a]);
});

test.each(["new", "earlier"])("a connection check that fails during the save leaves only a reminder of an earlier request (%s)", async record => {
  const { gate, store, state } = fixture(record === "earlier" ? [a, b] : [b]);
  let connected = true;
  Object.assign(store, { open: () => state.active, current: () => state.active && connected });
  const network = vi.fn(async () => ({ id: a }));
  await gate.checkAgain();
  expect(gate.acknowledge(form)).toBe(true);
  expect(await gate.review(form)).toBe(true);
  const save = store.record.getMockImplementation()!;
  store.record.mockImplementationOnce(async (before, id) => { connected = false; return save(before, id); });
  expect(await send(gate, a, network)).toEqual({ signed: true, sent: false });
  expect(network).not.toHaveBeenCalled();
  expect(state.ids).toEqual(record === "earlier" ? [a, b] : [b]);
});

test("the signed ID must match and a lock during the write never sends from a replacement session", async () => {
  const { gate, store, state } = fixture();
  const network = vi.fn(async () => ({ id: a }));
  await gate.review(form);
  await gate.sign(form, a, async () => { expect(await gate.submit(b, network)).toBe(false); });
  expect(store.record).not.toHaveBeenCalled();
  await gate.review(form);
  const record = store.record.getMockImplementation()!;
  store.record.mockImplementationOnce(async (before, id) => {
    const saved = await record(before, id);
    state.active = false;
    return saved;
  });
  expect((await send(gate, a, network)).sent).toBe(false);
  expect(network).not.toHaveBeenCalled();
  expect(state.ids).toEqual([a]);
});

test.each(["timeout", "admission", "already in pool"])("A, a refused retry and B with %s retain both IDs until B enters a block", async outcome => {
  const { gate, store, check, state, open } = fixture();
  await gate.review(form);
  await expect(send(gate, a, async () => { throw timeout; })).rejects.toBe(timeout);
  await expect(gate.retry(a, async () => { throw refused; })).rejects.toBe(refused);
  expect(state.ids).toEqual([a]);
  expect(store.resolve).not.toHaveBeenCalled();
  expect(await gate.review(form)).toBe(false);
  expect(gate.acknowledge(form)).toBe(true);
  expect(await gate.review(form)).toBe(true);
  const next = send(gate, b, async () => {
    if (outcome === "timeout") throw timeout;
    if (outcome === "already in pool") throw admitted;
    return { id: b };
  });
  if (outcome === "admission") expect((await next).sent).toBe(true);
  else await expect(next).rejects.toBe(outcome === "timeout" ? timeout : admitted);
  expect(state.ids).toEqual([a, b]);
  forgetReminders();
  const again = open();
  await again.open();
  expect(again.view.phase).toBe("unchecked");
  check.mockResolvedValueOnce([missing(a), included(b)]);
  expect(await again.review(form)).toBe(false);
  expect(again.view.rows).toMatchObject([{ kind: "missing" }, { kind: "included", height: 10 }]);
  expect(again.view.canContinue).toBe(false);
  expect(state.ids).toEqual([a]);
});

test("only a fresh and definite refusal may unwind its own new record", async () => {
  const { gate, state, store } = fixture([a]);
  await gate.checkAgain();
  gate.acknowledge(form);
  await gate.review(form);
  await expect(send(gate, b, async () => { throw refused; })).rejects.toBe(refused);
  expect(state.ids).toEqual([a]);
  expect(store.resolve).toHaveBeenCalledWith(expect.anything(), b);
  await gate.checkAgain();
  gate.acknowledge(form);
  await gate.review(form);
  store.resolve.mockRejectedValueOnce(new Error("Disk"));
  await expect(send(gate, b, async () => { throw refused; })).rejects.toBe(refused);
  expect(gate.view.phase).toBe("update-error");
  expect(state.ids).toEqual([a, b]);
});

test("an out-of-order refusal cannot remove another update or a re-recorded ID", async () => {
  const { gate, state, store } = fixture();
  await gate.review(form);
  await expect(send(gate, a, async () => {
    state.version++;
    state.ids = [b, a];
    throw refused;
  })).rejects.toBe(refused);
  expect(store.resolve).toHaveBeenCalledOnce();
  expect(state.ids).toEqual([b, a]);
  expect(gate.view.phase).toBe("update-error");
});

test("a mismatched success is uncertain and a late result cannot retire a different ID", async () => {
  const { gate, state, check } = fixture();
  await gate.review(form);
  await expect(send(gate, a, async () => ({ id: b }))).rejects.toMatchObject({ code: "BadResponse" });
  check.mockResolvedValueOnce([included(b)]);
  await gate.included(a);
  expect(state.ids).toEqual([a]);
  check.mockResolvedValueOnce([included(a)]);
  await gate.included(a);
  expect(state.ids).toEqual([]);
});

test("only a completed search can allow one review of the same details", async () => {
  const { gate, check, store } = fixture([a, b]);
  await gate.open();
  expect(check).not.toHaveBeenCalled();
  for (const kind of ["failed", "pending", "incomplete"] as const) {
    check.mockResolvedValueOnce([missing(a), { id: b, kind }]);
    await gate.checkAgain();
    expect(gate.view.canContinue).toBe(false);
    expect(gate.acknowledge(form)).toBe(false);
  }
  await gate.checkAgain(true);
  expect(check).toHaveBeenLastCalledWith([a, b], true, expect.any(Function));
  expect(gate.acknowledge(form)).toBe(true);
  expect(await gate.review("edited")).toBe(false);
  expect(await gate.review(form)).toBe(false);
  gate.acknowledge(form);
  expect(await gate.review(form)).toBe(true);
  const signing = vi.fn();
  check.mockResolvedValueOnce([missing(a), { id: b, kind: "pending" }]);
  expect(await gate.sign(form, b, signing)).toBe(false);
  expect(signing).not.toHaveBeenCalled();
  expect(store.record).not.toHaveBeenCalled();
});

test("edits, reordered results and new records invalidate earlier permission", async () => {
  const { gate, check, state } = fixture([a]);
  gate.formChanged(form);
  await gate.checkAgain();
  gate.acknowledge(form);
  gate.formChanged("edit");
  gate.formChanged(form);
  expect(await gate.review(form)).toBe(false);
  gate.acknowledge(form);
  expect(await gate.review(form)).toBe(true);
  state.ids.push(b);
  state.version++;
  const signing = vi.fn();
  expect(await gate.sign(form, b, signing)).toBe(false);
  check.mockResolvedValueOnce([missing(b), missing(a)]);
  await gate.checkAgain();
  expect(gate.view.phase).toBe("read-error");
  expect(signing).not.toHaveBeenCalled();
});

test("an active submission protects every path for the same sender, but not another network", async () => {
  const { gate, open } = fixture();
  const other = open();
  const different = fixture().open({ ...identity, genesisHash: "ab".repeat(32) });
  await other.review(form);
  await gate.review(form);
  const signing = vi.fn();
  await gate.sign(form, a, async () => {
    expect(await other.sign(form, b, signing)).toBe(false);
    expect(await other.review(form)).toBe(false);
    expect(other.view.phase).toBe("busy");
    expect(await different.review(form)).toBe(true);
  });
  expect(signing).not.toHaveBeenCalled();
});

test("a second profile has only a temporary warning and cannot update the first profile", async () => {
  const first = fixture([a]);
  const second = fixture();
  await first.gate.open();
  const owner = { ...identity, profileId: "second" };
  const other = second.open(owner);
  await other.open();
  expect(other.view.phase).toBe("unchecked");
  await other.checkAgain();
  expect(other.view.rows).toEqual([{ kind: "missing", id: null }]);
  second.check.mockResolvedValueOnce([included(a)]);
  await other.checkAgain();
  expect(first.store.resolve).not.toHaveBeenCalled();
  expect(second.store.resolve).not.toHaveBeenCalled();
  expect(first.state.ids).toEqual([a]);
  await first.gate.open();
  forgetReminders();
  await expect(second.open(owner).review(form)).resolves.toBe(true);
  expect(await first.open().review(form)).toBe(false);
});

test("a read error or lost session is never an empty record set", async () => {
  const { gate, store, check, state } = fixture([a]);
  store.list.mockRejectedValueOnce(new Error("Disk"));
  expect(await gate.review(form)).toBe(false);
  expect(gate.view.phase).toBe("read-error");
  check.mockImplementationOnce(async () => {
    state.active = false;
    return [included(a)];
  });
  await gate.checkAgain();
  expect(gate.view.canContinue).toBe(false);
  expect(store.resolve).not.toHaveBeenCalled();
});

test("the same details entered again during a check need another acknowledgement", async () => {
  const { gate, check } = fixture([a]);
  gate.formChanged(form);
  await gate.checkAgain();
  gate.acknowledge(form);
  const edit = async () => {
    gate.formChanged("edit");
    gate.formChanged(form);
    return [missing(a)];
  };
  check.mockImplementationOnce(edit);
  expect(await gate.review(form)).toBe(false);
  gate.acknowledge(form);
  expect(await gate.review(form)).toBe(true);
  const sign = vi.fn();
  check.mockImplementationOnce(edit);
  expect(await gate.sign(form, b, sign)).toBe(false);
  expect(sign).not.toHaveBeenCalled();
});

test("an unclassified reply keeps the entry and a later block disarms the retry", async () => {
  const { gate, state, check } = fixture();
  await gate.review(form);
  const response = new PqError("NotSent", "Unclassified");
  await expect(send(gate, a, async () => { throw response; })).rejects.toBe(response);
  expect(state.ids).toEqual([a]);
  check.mockResolvedValueOnce([included(a)]);
  await gate.checkAgain();
  expect(state.ids).toEqual([]);
  const network = vi.fn();
  expect(await gate.retry(a, network)).toBe(false);
  expect(network).not.toHaveBeenCalled();
});

test("a late list or refusal cannot undo a newer submission or update a locked profile", async () => {
  const { gate, state, open, store } = fixture();
  const other = open();
  let finish!: () => void;
  store.list.mockImplementationOnce(() => new Promise(resolve => {
    finish = () => resolve({ ids: [], revision: "0" });
  }));
  const loading = other.open();
  await gate.review(form);
  await expect(send(gate, a, async () => {
    gate.invalidate();
    throw refused;
  })).rejects.toBe(refused);
  finish();
  await loading;
  expect(other.view.phase).toBe("read-error");
  expect(other.unresolved).toBe(true);
  expect(state.ids).toEqual([a]);
  expect(store.resolve).not.toHaveBeenCalled();
});

test("a completed result is kept distinct from an unsuccessful cleanup", async () => {
  const { gate, state, store, check } = fixture();
  await gate.review(form);
  expect((await send(gate, a, async () => ({ id: a }))).sent).toBe(true);
  check.mockResolvedValueOnce([included(a)]);
  store.resolve.mockRejectedValueOnce(new Error("Disk"));
  await gate.included(a);
  expect(gate.view.phase).toBe("update-error");
  expect(state.ids).toEqual([a]);
});

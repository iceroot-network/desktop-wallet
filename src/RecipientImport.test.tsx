// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import type { Network } from "./chainTypes";
import { RecipientSession, useImportLookup, useRecipientNames } from "./recipientNames";
import { RecipientImport } from "./RecipientImport";
import { lockAll } from "./keys";
import type { TransferEntry } from "./pqSend";

afterEach(() => { cleanup(); vi.useRealTimers(); });

function setup(rows: TransferEntry[] = [], resolve: (name: string) => Promise<string | null> = async () => "sample-two") {
  const add = vi.fn();
  const check = (text: string) => text.startsWith("sample-") ? null : "Wrong network.";
  render(<RecipientImport rows={rows} limit={3} decimals={2} check={check} resolve={resolve} onAdd={add} />);
  const trigger = screen.getByRole("button", { name: "Import recipients" });
  fireEvent.click(trigger);
  const paste = (value: string) => fireEvent.change(screen.getByLabelText("Paste recipients"), { target: { value } });
  const submit = () => fireEvent.click(screen.getByRole("button", { name: "Add recipients" }));
  return { add, trigger, paste, submit };
}

function nameRows(count: number) {
  return Array.from({ length: count }, (_, index) => ({
    recipient: "entry" + String.fromCharCode(97 + Math.floor(index / 26), 97 + index % 26),
    amount: "1",
  }));
}

function useNamesForTest(entries: TransferEntry[], resolve: (name: string) => Promise<string | null>) {
  return {
    checkImport: useImportLookup(resolve, () => null),
    form: useRecipientNames(entries, resolve),
  };
}

async function completeLookups<T>(start: () => Promise<T>) {
  let result!: T;
  await act(async () => {
    const task = start();
    await vi.runAllTimersAsync();
    result = await task;
  });
  return result;
}

test.each([100, 256])("a list of %i names shares a rolling allowance from import through final verification", async count => {
  vi.useFakeTimers();
  const rows = nameRows(count);
  const names = rows.map(row => row.recipient);
  const times: number[] = [];
  let changed = false;
  const resolve = async (name: string) => {
    times.push(performance.now());
    return changed && name === names[0] ? "sample-new" : "sample-" + name;
  };
  const network = {} as Network;
  const view = renderHook((entries: TransferEntry[]) => useNamesForTest(entries, resolve), {
    initialProps: [] as TransferEntry[],
    wrapper: ({ children }) => <RecipientSession network={network} profile="example">{children}</RecipientSession>,
  });
  const active = () => true;
  const checked = await completeLookups(() => view.result.current.checkImport(names, active));
  expect(checked).toHaveLength(count);
  view.rerender(rows);
  await act(async () => { await vi.runAllTimersAsync(); });
  expect(view.result.current.form.ready).toBe(true);
  const payments = await completeLookups(() => view.result.current.form.prepare(active));
  expect(payments).toHaveLength(count);
  changed = true;
  expect(await completeLookups(() => view.result.current.form.verify(active))).toBe(false);
  expect(view.result.current.form.blocked).toBe(true);
  expect(times).toHaveLength(count * 4);
  expect(times.slice(180).every((time, i) => time - times[i] >= 60_000)).toBe(true);
});

test("concurrent imports share four slots across resolvers and the same network", async () => {
  vi.useFakeTimers();
  let running = 0;
  let peak = 0;
  const resolve = async (name: string) => {
    peak = Math.max(peak, ++running);
    await new Promise(done => setTimeout(done, 5));
    running--;
    return "sample-" + name;
  };
  const network = {} as Network;
  const { result } = renderHook(() => ({
    first: useImportLookup(resolve, () => null),
    second: useImportLookup(name => resolve(name), () => null),
  }), { wrapper: ({ children }) => <RecipientSession network={network} profile="example">{children}</RecipientSession> });
  const names = nameRows(20).map(row => row.recipient);
  const answers = await completeLookups(() => Promise.all([
    result.current.first(names, () => true), result.current.second(names, () => true),
  ]));
  expect(answers.every(answer => answer?.length === names.length && answer.every(row => !row.problem))).toBe(true);
  expect(peak).toBe(4);
});

test.each(["lock", "cancel"])("a large import stops queued name reads on %s", async action => {
  vi.useFakeTimers();
  const resolve = vi.fn(async (name: string) => "sample-" + name);
  const add = vi.fn();
  const rows = nameRows(256);
  render(<RecipientImport rows={[]} limit={256} decimals={2} check={() => null} resolve={resolve} onAdd={add} />);
  fireEvent.click(screen.getByRole("button", { name: "Import recipients" }));
  fireEvent.change(screen.getByLabelText("Paste recipients"), {
    target: { value: rows.map(row => row.recipient + ",1").join("\n") },
  });
  fireEvent.click(screen.getByRole("button", { name: "Add recipients" }));
  await act(async () => { await vi.advanceTimersByTimeAsync(50); });
  const started = resolve.mock.calls.length;
  expect(started).toBeGreaterThan(0);
  expect(started).toBeLessThan(rows.length);
  expect(screen.getByText("Checking registered names. Large lists can take several minutes. Keep this page open.")).toBeTruthy();
  if (action === "lock") await act(async () => { await lockAll(); });
  else fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  await act(async () => { await vi.runAllTimersAsync(); });
  expect(resolve).toHaveBeenCalledTimes(started);
  expect(add).not.toHaveBeenCalled();
  expect(screen.queryByRole("dialog")).toBeNull();
});

test.each(["review", "confirmation"] as const)("editing one recipient keeps completed lookups only until %s", async phase => {
  vi.useFakeTimers();
  const rows = nameRows(120);
  let changed = false;
  const starts: number[] = [];
  const resolve = vi.fn(async (name: string) => {
    starts.push(performance.now());
    return changed && name === rows[0].recipient ? "new-holder" : "sample-" + name;
  });
  const view = renderHook((items: TransferEntry[]) => useRecipientNames(items, resolve), { initialProps: rows });
  await act(async () => { await vi.advanceTimersByTimeAsync(35_000); });
  const before = resolve.mock.calls.length;
  expect(before).toBeGreaterThan(100);
  expect(before).toBeLessThan(rows.length);
  const edited = [...rows.slice(0, -1), { recipient: "revised", amount: "2" }];
  view.rerender(edited);
  await act(async () => { await vi.runAllTimersAsync(); });
  expect(resolve).toHaveBeenCalledTimes(rows.length);
  expect(view.result.current.payments).toEqual(edited.map(row => ({
    recipient: "sample-" + row.recipient, amount: row.amount,
  })));
  changed = phase === "review";
  const reviewed = await completeLookups(() => view.result.current.prepare(() => true));
  expect(reviewed?.[0].recipient).toBe(changed ? "new-holder" : "sample-" + rows[0].recipient);
  expect(resolve).toHaveBeenCalledTimes(rows.length * 2);
  if (!changed) {
    changed = true;
    expect(await completeLookups(() => view.result.current.verify(() => true))).toBe(false);
    expect(resolve).toHaveBeenCalledTimes(rows.length * 3);
  }
  expect(view.result.current.blocked).toBe(true);
  expect(view.result.current.warning).toBeTruthy();
  expect(starts.slice(180).every((time, i) => time - starts[i] >= 60_000)).toBe(true);
});

test("a new resolver cannot use completed answers from a pending list", async () => {
  vi.useFakeTimers();
  const rows = nameRows(40);
  const first = vi.fn(async (name: string) => "before-" + name);
  const second = vi.fn(async (name: string) => "after-" + name);
  const view = renderHook((resolve: typeof first) => useRecipientNames(rows, resolve), { initialProps: first });
  await act(async () => { await vi.advanceTimersByTimeAsync(500); });
  expect(first.mock.calls.length).toBeGreaterThan(0);
  view.rerender(second);
  await act(async () => { await vi.runAllTimersAsync(); });
  expect(second).toHaveBeenCalledTimes(rows.length);
  expect(view.result.current.payments.every(row => row.recipient.startsWith("after-"))).toBe(true);
});

test("editing a large list cancels queued name reads without carrying forward an old answer", async () => {
  vi.useFakeTimers();
  const resolve = vi.fn(async (name: string) => "sample-" + name);
  const view = renderHook((rows: TransferEntry[]) => useRecipientNames(rows, resolve), { initialProps: nameRows(256) });
  await act(async () => { await vi.advanceTimersByTimeAsync(350); });
  const started = resolve.mock.calls.length;
  expect(started).toBeGreaterThan(0);
  expect(started).toBeLessThan(256);
  view.rerender([{ recipient: "changed", amount: "1" }]);
  await act(async () => { await vi.runAllTimersAsync(); });
  expect(resolve).toHaveBeenCalledTimes(started + 1);
  expect(view.result.current.payments).toEqual([{ recipient: "sample-changed", amount: "1" }]);
});

test.each(["review", "confirmation"])("a failed name read during %s stops queued work instead of using earlier answers", async phase => {
  vi.useFakeTimers();
  const rows = nameRows(100);
  let failing = false;
  let reads = 0;
  const resolve = async (name: string) => {
    if (failing && ++reads === 5) throw new Error("unavailable");
    return "sample-" + name;
  };
  const view = renderHook(() => useRecipientNames(rows, resolve));
  await act(async () => { await vi.runAllTimersAsync(); });
  expect(view.result.current.ready).toBe(true);
  const active = () => true;
  if (phase === "confirmation") {
    expect(await completeLookups(() => view.result.current.prepare(active))).toHaveLength(rows.length);
  }
  failing = true;
  if (phase === "review") expect(await completeLookups(() => view.result.current.prepare(active))).toBeNull();
  else expect(await completeLookups(() => view.result.current.verify(active))).toBe(false);
  expect(reads).toBe(5);
  expect(view.result.current.ready).toBe(false);
  expect(view.result.current.blocked).toBe(true);
});

test("the dialog explains both formats on opening without prefilling any amounts", () => {
  setup();
  expect(screen.getByRole("heading", { name: "Example formats" })).toBeTruthy();
  expect(screen.getByRole("heading", { level: 4, name: "With amounts" })).toBeTruthy();
  expect(screen.getByRole("heading", { level: 4, name: "Addresses only" })).toBeTruthy();
  const area = screen.getByLabelText<HTMLTextAreaElement>("Paste recipients");
  const guide = document.getElementById(area.getAttribute("aria-describedby")!)!;
  expect(guide.textContent).toContain("wallet address 1, amount 1");
  expect(guide.textContent).toContain("wallet address 2, amount 2");
  expect(guide.textContent).toContain("Same amount for everyone");
  expect(area.value).toBe("");
  expect(screen.queryByLabelText("Amount per recipient")).toBeNull();
});

test("the guide says how many recipients fit, and \"more\" only when the form already has one", () => {
  setup([{ recipient: "", amount: "" }]);
  expect(screen.getByRole("dialog").textContent).toContain("Add up to 3 recipients. Use one address");
  cleanup();
  setup([{ recipient: "sample-one", amount: "4" }]);
  expect(screen.getByRole("dialog").textContent).toContain("Add up to 2 more. Use one address");
});

test.each([
  ["a failed name read", async () => { throw new Error("unavailable"); }, "Could not check the existing recipients. Please try again."],
  ["an unregistered name", async () => null, "Check the existing recipients before importing."],
])("%s in the form is worded as what it is", async (_, resolve, message) => {
  const { add, paste, submit } = setup([{ recipient: "orchard", amount: "4" }], resolve);
  paste("sample-two,1");
  submit();
  expect((await screen.findByRole("alert")).textContent).toBe(message);
  expect(add).not.toHaveBeenCalled();
});

test("invalid rows leave the entire form untouched and a correction adds just the new recipients", async () => {
  const manual = { recipient: "sample-one", amount: "4" };
  const { add, trigger, paste, submit } = setup([manual]);
  paste("address,amount\nsample-one,3\nforeign-two,1");
  submit();
  expect((await screen.findByRole("alert")).textContent).toContain("Line 2: Duplicate recipient.");
  expect(screen.getByRole("alert").textContent).toContain("Line 3: Wrong network.");
  expect(add).not.toHaveBeenCalled();
  paste("sample-two,1\nsample-three,2\nsample-four,4");
  submit();
  expect(screen.getByRole("alert").textContent).toContain("Line 3: Too many recipients. The list has 3 rows. You can add 2 more recipients here. Split the list into smaller groups.");
  expect(add).not.toHaveBeenCalled();
  paste("orchard,1E-06");
  submit();
  expect(screen.getByRole("alert").textContent).toContain("Line 1: Enter the amount as a decimal number, for example 0.01 instead of 1E-02.");
  expect(add).not.toHaveBeenCalled();
  paste("orchard,1\nsample-three,2");
  submit();
  await waitFor(() => expect(add).toHaveBeenCalledTimes(1));
  expect(add).toHaveBeenCalledWith([{ recipient: "orchard", amount: "1" }, { recipient: "sample-three", amount: "2" }]);
  expect(manual).toEqual({ recipient: "sample-one", amount: "4" });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(trigger);
});

test.each(["recipient", "header"])("an ambiguous first name waits for the user to choose %s", async choice => {
  const resolve = vi.fn(async (name: string) => "sample-" + name);
  const { add, paste, submit } = setup([], resolve);
  paste("\naddress\norchard");
  fireEvent.click(screen.getByLabelText("Same amount for everyone"));
  fireEvent.change(screen.getByLabelText("Amount per recipient"), { target: { value: "3" } });

  const question = screen.getByRole("group", { name: "Is the first row a recipient or a header?" });
  expect(question.querySelector("input:checked")).toBeNull();
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Add recipients" }).disabled).toBe(true);
  submit();
  expect(resolve).not.toHaveBeenCalled();
  expect(add).not.toHaveBeenCalled();

  const include = choice === "recipient";
  fireEvent.click(screen.getByRole("radio", { name: include ? "Use as recipient" : "Skip as header" }));
  submit();
  await waitFor(() => expect(add).toHaveBeenCalledTimes(1));
  const names = include ? ["address", "orchard"] : ["orchard"];
  expect(resolve.mock.calls.map(([name]) => name)).toEqual(names);
  expect(add).toHaveBeenCalledWith(names.map(recipient => ({ recipient, amount: "3" })));
});

test("an ambiguous first name must be confirmed again for a changed list, mode or file", async () => {
  const { add, paste, submit } = setup();
  const shared = screen.getByLabelText("Same amount for everyone");
  fireEvent.click(shared);
  fireEvent.change(screen.getByLabelText("Amount per recipient"), { target: { value: "2" } });
  paste("address\nsample-one");
  const skip = () => screen.getByRole<HTMLInputElement>("radio", { name: "Skip as header" });
  fireEvent.click(skip());
  paste("recipient\nsample-one");
  expect(skip().checked).toBe(false);
  fireEvent.click(skip());
  fireEvent.click(shared);
  expect(screen.queryByRole("radio")).toBeNull();
  fireEvent.click(shared);
  expect(skip().checked).toBe(false);
  fireEvent.click(skip());

  const bytes = new TextEncoder().encode('\n"Recipient"\r\nsample-one');
  const file = { name: "sample.csv", size: bytes.byteLength, arrayBuffer: async () => bytes.buffer };
  fireEvent.change(document.querySelector('input[type="file"]')!, { target: { files: [file] } });
  const restored = await screen.findByRole<HTMLInputElement>("radio", { name: "Skip as header" });
  expect(restored.checked).toBe(false);
  submit();
  expect(add).not.toHaveBeenCalled();
  fireEvent.click(restored);
  submit();
  await waitFor(() => expect(add).toHaveBeenCalledWith([{ recipient: "sample-one", amount: "2" }]));
});

test("an ambiguous first name still uses normal destination checks and physical line numbers", async () => {
  const { add, paste, submit } = setup();
  fireEvent.click(screen.getByLabelText("Same amount for everyone"));
  fireEvent.change(screen.getByLabelText("Amount per recipient"), { target: { value: "2" } });
  paste("recipient\n\nsample-two");
  fireEvent.click(screen.getByRole("radio", { name: "Use as recipient" }));
  submit();
  expect((await screen.findByRole("alert")).textContent).toContain("Line 3: Duplicate recipient.");
  expect(add).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("radio", { name: "Skip as header" }));
  expect(screen.queryByRole("alert")).toBeNull();
  submit();
  await waitFor(() => expect(add).toHaveBeenCalledWith([{ recipient: "sample-two", amount: "2" }]));
});

test("registered names are compared by destination and checked once per distinct name", async () => {
  const resolve = vi.fn(async () => "sample-two");
  const { add, paste, submit } = setup([], resolve);
  paste("Orchard\nORCHARD\nmarket");
  fireEvent.click(screen.getByLabelText("Same amount for everyone"));
  fireEvent.change(screen.getByLabelText("Amount per recipient"), { target: { value: "2" } });
  submit();
  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toContain("Line 2: Duplicate recipient.");
  expect(alert.textContent).toContain("Line 3: Duplicate recipient.");
  expect(resolve).toHaveBeenCalledTimes(2);
  expect(add).not.toHaveBeenCalled();
});

test("a lookup failure or missing name can be retried without losing the paste", async () => {
  const resolve = vi.fn(async (): Promise<string | null> => "sample-two").mockRejectedValueOnce(new Error()).mockResolvedValueOnce(null);
  const { add, paste, submit } = setup([], resolve);
  paste("sample-one,1\norchard,2");
  submit();
  expect((await screen.findByRole("alert")).textContent).toContain("Line 2: Could not check orchard.");
  submit();
  expect((await screen.findByRole("alert")).textContent).toContain("Line 2: No registered name found for orchard.");
  expect(add).not.toHaveBeenCalled();
  submit();
  await waitFor(() => expect(add).toHaveBeenCalledTimes(1));
});

test("file selection rejects invalid type, size and encoding, then accepts a corrected file", async () => {
  const { add, submit } = setup();
  const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
  expect(input.accept).toBe(".csv,.txt");
  const pick = (name: string, content: Uint8Array) => {
    const file = { name, size: content.byteLength, arrayBuffer: async () => content.buffer };
    fireEvent.change(input, { target: { files: [file] } });
  };
  pick("sample.xls", new Uint8Array());
  expect(screen.getByRole("alert").textContent).toContain("CSV or TXT");
  pick("sample.txt", new Uint8Array(128 * 1024 + 1));
  expect(screen.getByRole("alert").textContent).toContain("128 KB");
  pick("sample.csv", new Uint8Array([255]));
  expect((await screen.findByRole("alert")).textContent).toContain("UTF-8");
  expect(add).not.toHaveBeenCalled();
  pick("sample.csv", new TextEncoder().encode("sample-one,1\nsample-two,2"));
  await screen.findByDisplayValue(/sample-one,1/);
  submit();
  await waitFor(() => expect(add).toHaveBeenCalledWith([{ recipient: "sample-one", amount: "1" }, { recipient: "sample-two", amount: "2" }]));
});

test.each(["lock", "cancel"])("%s ignores pending results and discards the import", async mode => {
  let finish!: (address: string) => void;
  const pending = new Promise<string>(done => { finish = done; });
  const { add, paste, submit } = setup([], () => pending);
  paste("orchard,2");
  submit();
  if (mode === "lock") act(() => lockAll());
  else fireEvent.keyDown(document, { key: "Escape" });
  await act(async () => { finish("sample-one"); await pending; });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(add).not.toHaveBeenCalled();
});

test("a rejected paste keeps the prior text but cannot add it as the new list", async () => {
  const resolve = vi.fn(async () => "sample-three");
  const { add, paste, submit } = setup([], resolve);
  const area = screen.getByLabelText<HTMLTextAreaElement>("Paste recipients");
  const action = screen.getByRole<HTMLButtonElement>("button", { name: "Add recipients" });
  paste("orchard,1");
  area.setSelectionRange(0, area.value.length);
  const clipboardData = { getData: () => "x".repeat(128 * 1024 + 1) };
  expect(fireEvent.paste(area, { clipboardData })).toBe(false);
  expect(area.value).toBe("orchard,1");
  expect(screen.getByRole("alert").textContent).toContain("128 KB");
  expect(area.getAttribute("aria-invalid")).toBe("true");
  expect(action.disabled).toBe(true);
  // If a later handler cancels the new paste, the old list must remain blocked.
  expect(fireEvent.paste(area, { clipboardData: { getData: () => "sample-two,2" } })).toBe(true);
  expect(action.disabled).toBe(true);
  expect(fireEvent.paste(area, { clipboardData: { getData: () => "orchard,1" } })).toBe(true);
  expect(action.disabled).toBe(false);
  expect(fireEvent.paste(area, { clipboardData })).toBe(false);
  fireEvent.click(screen.getByLabelText("Same amount for everyone"));
  fireEvent.change(screen.getByLabelText("Amount per recipient"), { target: { value: "4" } });
  expect(screen.getByRole("alert").textContent).toContain("128 KB");
  expect(action.disabled).toBe(true);
  submit();
  expect(resolve).not.toHaveBeenCalled();
  expect(add).not.toHaveBeenCalled();
  paste("sample-two");
  expect(screen.queryByRole("alert")).toBeNull();
  submit();
  await waitFor(() => expect(add).toHaveBeenCalledWith([{ recipient: "sample-two", amount: "4" }]));
});

test("the paste limit counts the UTF-8 result of replacing a selection", async () => {
  const { add, paste, submit } = setup();
  const area = screen.getByLabelText<HTMLTextAreaElement>("Paste recipients");
  const prefix = "sample-one,1";
  paste(prefix + "xx");
  area.setSelectionRange(prefix.length, area.value.length);
  const room = 128 * 1024 - prefix.length;
  const over = " ".repeat(room - 1) + "\u00a0";
  expect(fireEvent.paste(area, { clipboardData: { getData: () => over } })).toBe(false);
  expect(screen.getByRole("alert").textContent).toContain("128 KB");
  const exact = " ".repeat(room - 3) + "\u00a0\r\n";
  expect(fireEvent.paste(area, { clipboardData: { getData: () => exact } })).toBe(true);
  paste(prefix + exact.replace("\r\n", "\n"));
  expect(screen.queryByRole("alert")).toBeNull();
  submit();
  await waitFor(() => expect(add).toHaveBeenCalledWith([{ recipient: "sample-one", amount: "1" }]));
});

test("oversized text is rejected on edit before lookup and a file can replace it", async () => {
  const { add, paste, submit } = setup();
  const area = screen.getByLabelText<HTMLTextAreaElement>("Paste recipients");
  paste("x".repeat(128 * 1024 - 1) + "\u00a0");
  expect(screen.getByRole("alert").textContent).toContain("128 KB");
  expect(area.value).toBe("");
  submit();
  expect(add).not.toHaveBeenCalled();
  const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
  const bytes = new TextEncoder().encode("sample-two,2");
  const file = { name: "sample.txt", size: bytes.byteLength, arrayBuffer: async () => bytes.buffer };
  fireEvent.change(input, { target: { files: [file] } });
  await screen.findByDisplayValue("sample-two,2");
  expect(screen.queryByRole("alert")).toBeNull();
  submit();
  await waitFor(() => expect(add).toHaveBeenCalledWith([{ recipient: "sample-two", amount: "2" }]));
});

// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { TransactionReminderNotice, useReminderProtection, ReminderRetention } from "./TransactionReminderNotice";
import type { EarlierStatus } from "./reminderHistory";
import { forgetReminders, TransactionReminders } from "./transactionReminders";

const a = "01".repeat(32);
const b = "02".repeat(32);
const previous = "An earlier transaction may still go through. Check Activity before continuing.";
const risk = "I checked Activity and understand that sending again could repeat a payment or action.";
const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });
const check = () => fireEvent.click(button("Check again"));

afterEach(() => {
  cleanup();
  forgetReminders();
});

function fixture(ids = [a]) {
  const saved = { revision: "0", ids };
  const store = {
    current: () => true,
    list: vi.fn(async () => saved),
    record: vi.fn(async () => { throw new Error("Not saved"); }),
    resolve: vi.fn(async () => ({ revision: "1", ids: [] })),
  };
  const lookup = vi.fn(async (values: readonly string[]): Promise<EarlierStatus[]> => values.map(id => ({ id, kind: "missing" })));
  const gate = new TransactionReminders({ profileId: "selected", sender: "sender", chainId: "1", genesisHash: "ab".repeat(32) }, store, lookup);
  const activity = vi.fn();
  const review = vi.fn();
  const submit = vi.fn();

  function Page({ form = "first", hidden = false, ready = true, stage = "details", theme = "dark" }: {
    form?: string; hidden?: boolean; ready?: boolean; stage?: "details" | "review" | "retry" | "sent"; theme?: string;
  }) {
    const blocked = useReminderProtection(gate, form);
    return <form data-theme={theme} onSubmit={event => { event.preventDefault(); submit(); }}>
      <TransactionReminderNotice gate={gate} stage={stage} form={form} privateMode={hidden} ready={ready}
        onReview={review} onActivity={activity} />
      <button type="submit" disabled={blocked}>Review transaction</button>
    </form>;
  }
  return { gate, store, lookup, activity, review, submit, Page };
}

test.each(["light", "dark"])("in the %s theme an explicit acknowledgement allows only one new review", async theme => {
  const { Page, lookup, activity, review, submit, store, gate } = fixture();
  const { rerender } = render(<Page theme={theme} />);
  await screen.findByText(previous);
  expect(button("Review transaction").disabled).toBe(true);
  expect(lookup).not.toHaveBeenCalled();
  fireEvent.click(button("Activity"));
  expect(activity).toHaveBeenCalledOnce();
  check();
  const box = await screen.findByRole<HTMLInputElement>("checkbox", { name: risk });
  expect(document.activeElement?.classList.contains("transaction-notice")).toBe(true);
  expect(box.checked).toBe(false);
  expect(button("Review new transaction").disabled).toBe(true);
  expect(screen.getByText(a)).toBeTruthy();
  fireEvent.click(box);
  expect(review).not.toHaveBeenCalled();
  rerender(<Page theme={theme} form="edit" />);
  rerender(<Page theme={theme} />);
  expect(box.checked).toBe(false);
  fireEvent.click(box);
  fireEvent.click(button("Review new transaction"));
  expect(box.checked).toBe(false);
  expect(review).toHaveBeenCalledOnce();
  expect(submit).not.toHaveBeenCalled();
  expect(store.record).not.toHaveBeenCalled();
  await act(async () => { expect(await gate.review("resolved")).toBe(true); });
  rerender(<Page theme={theme} stage="review" />);
  expect(screen.getByText(previous)).toBeTruthy();
  expect(screen.getByText(/Older wallet versions/)).toBeTruthy();
  expect(screen.queryByRole("checkbox")).toBeNull();
});

test("all statuses precede the acknowledgement and privacy mode keeps IDs out of the markup", async () => {
  const { Page, lookup, review, submit } = fixture([a, b]);
  const { container, rerender } = render(<Page hidden />);
  await screen.findByText(previous);
  lookup.mockResolvedValueOnce([{ id: a, kind: "missing" }, { id: b, kind: "pending" }]);
  check();
  await screen.findByText(/waiting for a block/);
  expect(screen.queryByRole("checkbox")).toBeNull();
  expect(container.innerHTML).not.toContain(a);
  expect(container.innerHTML).not.toContain(b);
  check();
  const box = await screen.findByRole("checkbox", { name: /I checked each earlier transaction/ });
  expect(screen.getAllByRole("listitem")).toHaveLength(2);
  expect(screen.getAllByText(previous)).toHaveLength(2);
  expect(container.innerHTML).not.toContain(a);
  rerender(<Page ready={false} />);
  expect(screen.getByText(b)).toBeTruthy();
  fireEvent.click(box);
  expect(button("Review new transaction").disabled).toBe(true);
  expect(review).not.toHaveBeenCalled();
  expect(submit).not.toHaveBeenCalled();
});

test("a delayed, failed or partial result cannot start a draft and older history takes a separate click", async () => {
  const { Page, lookup, review, submit } = fixture();
  let finish!: (rows: EarlierStatus[]) => void;
  lookup.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  render(<Page />);
  await screen.findByText(previous);
  check();
  await waitFor(() => expect(lookup).toHaveBeenCalledOnce());
  expect(screen.getByRole("status").textContent).toContain("Checking earlier transactions…");
  expect(screen.queryByRole("checkbox")).toBeNull();
  await act(async () => finish([{ id: a, kind: "failed" }]));
  expect(screen.getByText(/Could not verify/)).toBeTruthy();
  expect(screen.queryByRole("checkbox")).toBeNull();
  lookup.mockResolvedValueOnce([{ id: a, kind: "incomplete" }]);
  check();
  await screen.findByText(/The check is incomplete/);
  expect(screen.queryByRole("checkbox")).toBeNull();
  expect(lookup).toHaveBeenCalledTimes(2);
  lookup.mockResolvedValueOnce([{ id: a, kind: "included", height: 33, finalized: false }]);
  fireEvent.click(button("Check older transactions"));
  await screen.findByText("An earlier transaction is in block 33. No new transaction was sent.");
  expect(lookup).toHaveBeenLastCalledWith([a], true, expect.any(Function));
  expect(button("Review transaction").disabled).toBe(false);
  expect(screen.queryByRole("checkbox")).toBeNull();
  expect(review).not.toHaveBeenCalled();
  expect(submit).not.toHaveBeenCalled();
});

test("failure to save before submission is distinct from failure to update after submission", async () => {
  const { Page, gate, store, lookup } = fixture([]);
  const send = vi.fn();
  const { rerender } = render(<Page />);
  await waitFor(() => expect(button("Review transaction").disabled).toBe(false));
  await act(async () => { await gate.review("first"); });
  rerender(<Page stage="review" />);
  expect(screen.getByText(/Older wallet versions/)).toBeTruthy();
  await act(async () => {
    await gate.sign("first", a, async () => { await gate.submit(a, send); });
  });
  rerender(<Page />);
  expect(screen.getByRole("alert").textContent).toContain("This attempt was not sent.");
  expect(send).not.toHaveBeenCalled();
  store.list.mockResolvedValue({ revision: "1", ids: [a] });
  lookup.mockResolvedValueOnce([{ id: a, kind: "included", height: 3, finalized: true }]);
  store.resolve.mockRejectedValueOnce(new Error("Disk"));
  rerender(<Page stage="sent" />);
  await act(async () => { await gate.included(a); });
  expect(screen.getByRole("alert").textContent).toContain("The saved status could not be updated.");
  expect(screen.queryByText(/not sent/)).toBeNull();
});

test("the retention notice appears only for a removal affecting a reminder", () => {
  const { rerender } = render(<ReminderRetention affected={false} />);
  expect(screen.queryByRole("status")).toBeNull();
  rerender(<ReminderRetention affected />);
  expect(screen.getByRole("status").textContent).toContain("Deleting a wallet does not cancel a transaction.");
  expect(screen.getByRole("status").textContent).toContain("Checks stop until you import the wallet into this profile again.");
});

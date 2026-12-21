// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { NetworkStatusPanel } from "./NetworkStatusPanel";
import { heartwoodOf, openHeartwood } from "./heartwoodNetwork";
import { INDEXER_BASE, RELAY_BASE, replay } from "./test/heartwoodReplay";

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

async function connected() {
  const { net } = await openHeartwood({ relay: RELAY_BASE, indexer: INDEXER_BASE }, replay().post);
  return net;
}
const fact = (label: string) => within(screen.getByRole("region", { name: "Network status" })).getByText(label).nextElementSibling!.textContent;

test("when the latest blocks cannot be read, the relay height and the indexer state read at the same time still show", async () => {
  const net = await connected();
  const reader = heartwoodOf(net)!.reader;
  const relay = await reader.status();
  vi.spyOn(reader, "status").mockResolvedValue({ ...relay, height: relay.height + 40 });
  vi.spyOn(reader, "blocks").mockRejectedValue(new Error("The node did not answer."));
  render(<NetworkStatusPanel net={net} height={BigInt(relay.height) + 40n} />);
  await screen.findByRole("alert");
  expect(screen.getByRole("alert").textContent).toContain("The node did not answer.");
  expect(fact("Height")).toBe((relay.height + 40).toLocaleString("en"));
  expect(fact("Indexer")).toMatch(/at block/);
});

test("when the indexer cannot be read, the newest blocks read at the same time still show, and the failure is named", async () => {
  const net = await connected();
  const reader = heartwoodOf(net)!.reader;
  vi.spyOn(reader, "indexerStatus").mockRejectedValue(new Error("The indexer did not answer."));
  render(<NetworkStatusPanel net={net} height={1n} />);
  await screen.findByRole("alert");
  expect(screen.getByRole("alert").textContent).toContain("The indexer did not answer.");
  expect(fact("Indexer")).toBe("Could not be read");
  await waitFor(() => expect(document.querySelectorAll(".block-list li").length).toBeGreaterThan(0));
});

test("a section that failed after it had been read keeps its last data, marked as the last read, and recovers with the next block", async () => {
  const net = await connected();
  const reader = heartwoodOf(net)!.reader;
  const view = render(<NetworkStatusPanel net={net} height={1n} />);
  await waitFor(() => expect(document.querySelectorAll(".block-list li").length).toBeGreaterThan(0));
  const listed = document.querySelectorAll(".block-list li").length;
  vi.spyOn(reader, "indexerStatus").mockRejectedValueOnce(new Error("The indexer did not answer."));
  view.rerender(<NetworkStatusPanel net={net} height={2n} />);
  await screen.findByRole("alert");
  expect(fact("Indexer")).toMatch(/^Last read: .*at block/);
  expect(document.querySelectorAll(".block-list li")).toHaveLength(listed);
  view.rerender(<NetworkStatusPanel net={net} height={3n} />);
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  expect(fact("Indexer")).not.toMatch(/Last read/);
});

test("an invalid block date leaves the block and its neighbors visible", async () => {
  const net = await connected();
  const reader = heartwoodOf(net)!.reader;
  const page = await reader.blocks(0, 8);
  const first = page.blocks[0]!;
  const valid = { ...first, timestampMs: 1_700_000_000_000 };
  const invalid = { ...first, hash: "ab".repeat(32), height: first.height + 1, timestampMs: Number.MAX_SAFE_INTEGER };
  vi.spyOn(reader, "blocks").mockResolvedValue({ ...page, blocks: [invalid, valid] });
  render(<NetworkStatusPanel net={net} height={1n} />);
  await screen.findByText(`Block ${invalid.height.toLocaleString("en")}`);
  const blocks = document.querySelectorAll(".block-list li");
  expect(blocks).toHaveLength(2);
  expect(blocks[0]!.querySelector("time")).toBeNull();
  expect(blocks[1]!.querySelector("time")?.dateTime).toBe(new Date(valid.timestampMs).toISOString());
});

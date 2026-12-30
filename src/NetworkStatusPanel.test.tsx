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

test("the prior network snapshot remains together until the next block list settles", async () => {
  const net = await connected();
  const reader = heartwoodOf(net)!.reader;
  const status = await reader.status();
  const index = await reader.indexerStatus();
  const page = await reader.blocks(0, 8);
  const blocks = page.blocks.map(row => ({ ...row, finalized: null }));
  const relay = vi.spyOn(reader, "status").mockResolvedValue({ ...status, finalizedHeight: status.height - 1 });
  const seen = vi.spyOn(reader, "indexerStatus").mockResolvedValue(index);
  const list = vi.spyOn(reader, "blocks").mockResolvedValue({ ...page, blocks });
  const view = render(<NetworkStatusPanel net={net} height={1n} />);
  const rows = () => [...document.querySelectorAll(".block-list li")].map(row => row.textContent);
  await waitFor(() => expect(rows()[0]).toContain("not final yet"));
  const prior = rows();
  const cutoff = fact("Finality");
  let finish!: () => void;
  list.mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve({ ...page, blocks: blocks.slice(1) }); }));
  relay.mockResolvedValueOnce({ ...status, finalizedHeight: status.height });
  seen.mockResolvedValueOnce({ ...index, indexedHeight: status.height - 1 });
  view.rerender(<NetworkStatusPanel net={net} height={2n} />);
  await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
  expect(rows()).toEqual(prior);
  expect(fact("Finality")).toBe(cutoff);
  expect(screen.getByRole("status").textContent).toBe("Updating…");
  finish();
  await waitFor(() => expect(screen.queryByRole("status")).toBeNull());
  expect(rows()).toHaveLength(blocks.length - 1);
  expect(rows().every(row => row?.includes("Finality unavailable"))).toBe(true);
});

test.each(["relay", "blocks", "indexer", "ahead", "network", "height", "repeat", "behind"] as const)(
  "a failed or inconsistent read cannot label the latest blocks from an earlier cutoff (%s)", async mode => {
    const net = await connected();
    const reader = heartwoodOf(net)!.reader;
    const status = await reader.status();
    const relay = { ...status, finalizedHeight: status.height - 1 };
    const page = await reader.blocks(0, 8);
    const blocks = page.blocks.map(row => ({ ...row, finalized: null }));
    const relayRead = vi.spyOn(reader, "status").mockResolvedValue(relay);
    const listRead = vi.spyOn(reader, "blocks").mockResolvedValue({ ...page, blocks });
    const view = render(<NetworkStatusPanel net={net} height={1n} />);
    const first = () => document.querySelector(".block-list li")?.textContent;
    await waitFor(() => expect(first()).toContain("not final yet"));
    if (mode === "relay") relayRead.mockRejectedValueOnce(new Error("Relay unavailable"));
    if (mode === "blocks") listRead.mockRejectedValueOnce(new Error("Blocks unavailable"));
    if (mode === "indexer") vi.spyOn(reader, "indexerStatus").mockRejectedValueOnce(new Error("Indexer unavailable"));
    if (mode === "ahead") relayRead.mockResolvedValueOnce({ ...relay, finalizedHeight: status.height + 1 });
    if (mode === "network") relayRead.mockResolvedValueOnce({ ...relay, chainId: relay.chainId + 1 });
    if (mode === "height") listRead.mockResolvedValueOnce({ ...page, blocks: [{ ...blocks[0]!, height: status.height + 1 }] });
    if (mode === "repeat") listRead.mockResolvedValueOnce({ ...page, blocks: [blocks[0]!, { ...blocks[1]!, height: status.height }] });
    if (mode === "behind") listRead.mockResolvedValueOnce({ ...page, blocks: blocks.slice(1) });
    view.rerender(<NetworkStatusPanel net={net} height={2n} />);
    await waitFor(() => expect(listRead).toHaveBeenCalledTimes(2));
    if (mode === "relay" || mode === "blocks" || mode === "indexer") await screen.findByRole("alert");
    if (mode === "network" || mode === "ahead") await waitFor(() => expect(fact("Finality")).toBe("Finality unavailable"));
    if (mode === "height" || mode === "repeat" || mode === "behind") {
      await waitFor(() => expect(document.querySelectorAll(".block-list li")).toHaveLength(mode === "height" ? 1 : 2));
    }
    expect(first()).toContain("Finality unavailable");
    view.rerender(<NetworkStatusPanel net={net} height={3n} />);
    await waitFor(() => expect(first()).toContain("not final yet"));
  },
);

test("a different connection cannot display the last block page while it loads", async () => {
  const old = await connected();
  const next = await connected();
  const view = render(<NetworkStatusPanel net={old} height={1n} />);
  await waitFor(() => expect(document.querySelectorAll(".block-list li")).toHaveLength(3));
  vi.spyOn(heartwoodOf(next)!.reader, "blocks").mockRejectedValue(new Error("New page unavailable"));
  view.rerender(<NetworkStatusPanel net={next} height={1n} />);
  expect(document.querySelector(".block-list")).toBeNull();
  await screen.findByRole("alert");
  expect(document.querySelector(".block-list")).toBeNull();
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

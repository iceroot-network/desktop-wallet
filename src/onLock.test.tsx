// @vitest-environment jsdom
import { afterEach, expect, test } from "vitest";
import { cleanup, renderHook } from "@testing-library/react";
import { askedOnLock, subscribeOnLock, useOnLock, type OnLock } from "./onLock";

afterEach(cleanup);

test("a flow asks the lock while it is mounted, and a step that ends after it unmounted asks nothing", () => {
  const { result, rerender, unmount } = renderHook(({ onLock }: { onLock: OnLock | null }) => useOnLock(onLock), { initialProps: { onLock: "close" } });
  expect(askedOnLock("close")).toBe(true);
  result.current("keep");
  expect(askedOnLock("keep")).toBe(true);
  expect(askedOnLock("close")).toBe(false);
  rerender({ onLock: null });
  expect(askedOnLock("keep")).toBe(false);

  rerender({ onLock: "close" });
  unmount();
  expect(askedOnLock("close")).toBe(false);
  // A submission answered after the flow closed, as its last step runs.
  result.current("close");
  result.current("keep");
  expect(askedOnLock("close")).toBe(false);
  expect(askedOnLock("keep")).toBe(false);
});

test("a listener hears each change of what a flow asks, and nothing once it stopped", () => {
  const heard: boolean[] = [];
  const stop = subscribeOnLock(() => heard.push(askedOnLock("keep")));
  const { result, unmount } = renderHook(() => useOnLock("close"));
  result.current("keep");
  // Asking again what is already asked is no change.
  result.current("keep");
  unmount();
  expect(heard).toEqual([false, true, false]);
  stop();
  renderHook(() => useOnLock("keep"));
  expect(heard).toHaveLength(3);
});

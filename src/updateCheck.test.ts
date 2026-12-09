import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { checkForUpdate, isNewerVersion, openDownloadsPage } from "./updateCheck";

const native = vi.hoisted(() => ({ inApp: true, invoke: vi.fn(async (_command: string, _args?: unknown): Promise<unknown> => null) }));
vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => native.inApp, invoke: native.invoke }));

beforeEach(() => {
  native.inApp = true;
  native.invoke.mockReset();
  native.invoke.mockResolvedValue(null);
});
afterEach(() => { vi.clearAllMocks(); });

test("isNewerVersion compares strict major.minor.patch versions and rejects prereleases or malformed strings", () => {
  expect(isNewerVersion("v0.1.2", "0.1.1")).toBe(true);
  expect(isNewerVersion("0.2.0", "0.1.9")).toBe(true);
  expect(isNewerVersion("1.0.0", "0.9.9")).toBe(true);
  expect(isNewerVersion("v0.1.1", "0.1.1")).toBe(false);
  expect(isNewerVersion("v0.1.0", "0.1.1")).toBe(false);
  expect(isNewerVersion("v0.2.0-rc.1", "0.1.1")).toBe(false);
  expect(isNewerVersion("0.1.2-beta", "0.1.1")).toBe(false);
  expect(isNewerVersion("latest", "0.1.1")).toBe(false);
  expect(isNewerVersion("0.1.2", "invalid")).toBe(false);
});

test("checkForUpdate is a no-op outside Tauri", async () => {
  native.inApp = false;
  expect(await checkForUpdate("0.1.1")).toEqual({ state: "unavailable" });
  expect(native.invoke).not.toHaveBeenCalled();
});

test("checkForUpdate returns available, current, or unavailable cleanly", async () => {
  native.invoke.mockResolvedValueOnce("v0.1.2");
  expect(await checkForUpdate("0.1.1")).toEqual({ state: "available", version: "0.1.2" });
  expect(native.invoke).toHaveBeenCalledWith("check_latest_release");

  native.invoke.mockResolvedValueOnce("v0.1.1");
  expect(await checkForUpdate("0.1.1")).toEqual({ state: "current" });

  native.invoke.mockResolvedValueOnce(null);
  expect(await checkForUpdate("0.1.1")).toEqual({ state: "unavailable" });

  native.invoke.mockResolvedValueOnce("latest");
  expect(await checkForUpdate("0.1.1")).toEqual({ state: "unavailable" });

  native.invoke.mockRejectedValueOnce(new Error("offline"));
  expect(await checkForUpdate("0.1.1")).toEqual({ state: "unavailable" });
});

test("isNewerVersion orders two-digit and three-digit patch numbers by number, not by text", () => {
  expect(isNewerVersion("v0.1.10", "0.1.9")).toBe(true);
  expect(isNewerVersion("v0.1.11", "0.1.10")).toBe(true);
  expect(isNewerVersion("v0.2.0", "0.1.11")).toBe(true);
  expect(isNewerVersion("v0.1.9", "0.1.10")).toBe(false);
  expect(isNewerVersion("v0.1.10", "0.1.10")).toBe(false);
  expect(isNewerVersion("v0.1.100", "0.1.99")).toBe(true);
});

test("checkForUpdate offers 0.1.10 and 0.1.11 after 0.1.9", async () => {
  native.invoke.mockResolvedValueOnce("v0.1.10");
  expect(await checkForUpdate("0.1.9")).toEqual({ state: "available", version: "0.1.10" });
  native.invoke.mockResolvedValueOnce("v0.1.11");
  expect(await checkForUpdate("0.1.10")).toEqual({ state: "available", version: "0.1.11" });
  native.invoke.mockResolvedValueOnce("v0.1.11");
  expect(await checkForUpdate("0.1.11")).toEqual({ state: "current" });
});

test("a rejected check (rate limit, missing release, server error, oversize answer) is never current", async () => {
  for (const reason of ["Could not check for updates: status 403", "Could not check for updates: status 404", "Could not check for updates: status 503", "Could not read the release answer."]) {
    native.invoke.mockRejectedValueOnce(reason);
    const status = await checkForUpdate("0.1.9");
    expect(status).toEqual({ state: "unavailable" });
    expect(status.state).not.toBe("current");
  }
});

test("openDownloadsPage delegates to open_public_page with downloads", async () => {
  native.invoke.mockResolvedValueOnce(undefined);
  expect(await openDownloadsPage()).toEqual({ opened: true });
  expect(native.invoke).toHaveBeenCalledWith("open_public_page", { page: "downloads" });
});

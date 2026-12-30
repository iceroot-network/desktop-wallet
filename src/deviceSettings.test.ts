// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { DEVICE_SETTINGS, clearDeviceSettings, readSetting, writeSetting, type DeviceSetting } from "./deviceSettings";

const SETTINGS = Object.keys(DEVICE_SETTINGS) as DeviceSetting[];
/** The browser preview's profiles, kept in the same storage by storage.ts. */
const PROFILES_KEY = "iceroot.wallet.preview.state.v1";

afterEach(() => { vi.restoreAllMocks(); window.localStorage.clear(); });

test("every device preference has a key of its own under the wallet's prefix, and none is the profiles' key", () => {
  const keys = Object.values(DEVICE_SETTINGS);
  expect(SETTINGS).toEqual(["sidebarLabels", "devMode", "lockMinutes", "lockOnSleep", "calendar", "contactLayout", "walletLayout"]);
  expect(new Set(keys).size).toBe(keys.length);
  for (const key of keys) {
    expect(key.startsWith("iceroot.wallet.preview.")).toBe(true);
    expect(key).not.toBe(PROFILES_KEY);
  }
});

test("each preference is read and written under its own key", () => {
  for (const setting of SETTINGS) {
    expect(readSetting(setting)).toBeNull();
    writeSetting(setting, `value of ${setting}`);
    expect(window.localStorage.getItem(DEVICE_SETTINGS[setting])).toBe(`value of ${setting}`);
    expect(readSetting(setting)).toBe(`value of ${setting}`);
  }
  expect(window.localStorage.length).toBe(SETTINGS.length);
});

test("a store that cannot be reached throws, so each caller keeps the value it falls back to", () => {
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new DOMException("The operation is insecure.", "SecurityError"); });
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new DOMException("The quota has been exceeded.", "QuotaExceededError"); });
  for (const setting of SETTINGS) {
    expect(() => readSetting(setting)).toThrow("insecure");
    expect(() => writeSetting(setting, "1")).toThrow("quota");
  }
});

test("clearing removes each listed key, one at a time, and never the whole storage: the profiles and other keys stay", () => {
  for (const setting of SETTINGS) writeSetting(setting, "stored");
  window.localStorage.setItem(PROFILES_KEY, '{"version":2}');
  window.localStorage.setItem("another.key", "kept");
  const remove = vi.spyOn(Storage.prototype, "removeItem");
  const clear = vi.spyOn(Storage.prototype, "clear");
  expect(clearDeviceSettings()).toEqual([]);
  expect(remove.mock.calls).toEqual(Object.values(DEVICE_SETTINGS).map(key => [key]));
  expect(clear).not.toHaveBeenCalled();
  for (const setting of SETTINGS) expect(readSetting(setting)).toBeNull();
  expect(window.localStorage.getItem(PROFILES_KEY)).toBe('{"version":2}');
  expect(window.localStorage.getItem("another.key")).toBe("kept");
});

test("a confirmed reset masks refused preferences and retries only the ones still awaiting removal", () => {
  writeSetting("devMode", "1");
  writeSetting("lockMinutes", "session");
  const removeItem = Storage.prototype.removeItem;
  const blocked = vi.spyOn(Storage.prototype, "removeItem").mockImplementation(function (this: Storage, key: string) {
    if (key === DEVICE_SETTINGS.devMode || key === DEVICE_SETTINGS.lockMinutes) throw new Error("Unavailable");
    removeItem.call(this, key);
  });
  expect(clearDeviceSettings("reset").sort()).toEqual(["devMode", "lockMinutes"]);
  expect(readSetting("devMode")).toBeNull();
  expect(readSetting("lockMinutes")).toBeNull();
  writeSetting("lockMinutes", "15");
  blocked.mockRestore();
  const retry = vi.spyOn(Storage.prototype, "removeItem");
  expect(clearDeviceSettings("retry")).toEqual([]);
  expect(retry.mock.calls).toEqual([[DEVICE_SETTINGS.devMode]]);
  expect(readSetting("lockMinutes")).toBe("15");
  expect(window.localStorage.getItem(DEVICE_SETTINGS.devMode)).toBeNull();
});

test("a preference whose removal throws is returned, and every other one is still removed", () => {
  for (const setting of SETTINGS) writeSetting(setting, "stored");
  const removeItem = Storage.prototype.removeItem;
  vi.spyOn(Storage.prototype, "removeItem").mockImplementation(function (this: Storage, key: string) {
    if (key === DEVICE_SETTINGS.devMode) throw new DOMException("The operation is insecure.", "SecurityError");
    removeItem.call(this, key);
  });
  expect(clearDeviceSettings()).toEqual(["devMode"]);
  for (const setting of SETTINGS) expect(readSetting(setting)).toBe(setting === "devMode" ? "stored" : null);
});

// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { DEVICE_SETTINGS, readSetting, writeSetting, type DeviceSetting } from "./deviceSettings";

const SETTINGS = Object.keys(DEVICE_SETTINGS) as DeviceSetting[];
/** The browser preview's profiles, kept in the same storage by storage.ts. */
const PROFILES_KEY = "iceroot.wallet.preview.state.v1";

afterEach(() => { window.localStorage.clear(); vi.restoreAllMocks(); });

test("every device preference has a key of its own under the wallet's prefix, and none is the profiles' key", () => {
  const keys = Object.values(DEVICE_SETTINGS);
  expect(SETTINGS).toEqual(["sidebarLabels", "devMode", "lockMinutes", "walletReminder"]);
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

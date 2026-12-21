// This device's preferences: the settings kept in this webview's localStorage rather than in a
// profile's metadata, because they apply before any profile opens or to every profile. Every one is
// listed in DEVICE_SETTINGS, and only this module reads, writes or removes them, so Clear settings
// removes exactly these keys (`clearDeviceSettings`). In the browser preview the same storage holds
// the profiles (storage.ts), which nothing here touches.
//
// Reads and writes throw as localStorage does; each caller keeps the value it falls back to.

/** Every device preference by name, with its storage key. */
export const DEVICE_SETTINGS = {
  sidebarLabels: "iceroot.wallet.preview.sidebar-labels",
  devMode: "iceroot.wallet.preview.dev-mode",
  lockMinutes: "iceroot.wallet.preview.lock-minutes",
  lockOnSleep: "iceroot.wallet.preview.lock-on-sleep",
  calendar: "iceroot.wallet.preview.calendar",
  contactLayout: "iceroot.wallet.preview.contact-layout",
  walletLayout: "iceroot.wallet.preview.wallet-layout",
} as const;

export type DeviceSetting = keyof typeof DEVICE_SETTINGS;

/** The stored text of `setting`, or null when none is stored. Throws when storage cannot be read. */
export function readSetting(setting: DeviceSetting): string | null {
  return window.localStorage.getItem(DEVICE_SETTINGS[setting]);
}

/** Stores `value` for `setting`. Throws when this device does not store it. */
export function writeSetting(setting: DeviceSetting, value: string): void {
  window.localStorage.setItem(DEVICE_SETTINGS[setting], value);
}

/**
 * Removes every device preference, one key at a time, and returns the ones this device did not
 * remove. Never clears the whole storage, which in the browser preview holds the profiles.
 */
export function clearDeviceSettings(): DeviceSetting[] {
  // The object's own keys are exactly DeviceSetting: it is a literal kept as it is (`as const`).
  const settings = Object.keys(DEVICE_SETTINGS) as DeviceSetting[];
  return settings.filter(setting => {
    try { window.localStorage.removeItem(DEVICE_SETTINGS[setting]); return false; }
    catch { return true; }
  });
}

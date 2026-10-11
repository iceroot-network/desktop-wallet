// This device's preferences: the settings kept in this webview's localStorage rather than in a
// profile's metadata, because they apply before any profile opens or to every profile. Every one is
// listed in DEVICE_SETTINGS, and only this module reads or writes them, so the keys this device
// keeps are known in one place. In the browser preview the same storage holds the profiles
// (storage.ts), which nothing here touches.
//
// Reads and writes throw as localStorage does; each caller keeps the value it falls back to.

/** Every device preference by name, with its storage key. */
export const DEVICE_SETTINGS = {
  sidebarLabels: "iceroot.wallet.preview.sidebar-labels",
  devMode: "iceroot.wallet.preview.dev-mode",
  lockMinutes: "iceroot.wallet.preview.lock-minutes",
  walletReminder: "iceroot.wallet.preview.wallet-reminder",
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

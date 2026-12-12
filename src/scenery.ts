/** Only these presets have assets. Profile values are never used as arbitrary file paths. */
export const backgroundOptions = [
  { id: "alpine", label: "Alpine" },
  { id: "daybreak", label: "Daybreak" },
  { id: "borealis", label: "Borealis" },
  { id: "cedar", label: "Cedar" },
  { id: "fjord", label: "Fjord" },
  { id: "ember", label: "Ember" },
  { id: "tide", label: "Tide" },
  { id: "larch", label: "Larch" },
  { id: "plain", label: "Plain" },
] as const;
export type BackgroundId = typeof backgroundOptions[number]["id"];

// Existing vaults can still name line-art presets. Resolve those locally, without rewriting a vault.
const legacy = new Map<string, BackgroundId>([
  ["roots", "alpine"], ["glacier", "fjord"], ["contours", "cedar"],
  ["stars", "borealis"], ["crystal", "fjord"], ["aurora", "borealis"],
  ["icefall", "alpine"], ["frost", "alpine"], ["tides", "tide"],
  ["orbit", "borealis"], ["halo", "daybreak"],
]);

export function validBackgroundId(value: unknown): value is string {
  return typeof value === "string" && (legacy.has(value) || backgroundOptions.some(option => option.id === value));
}

export function resolveBackground(id?: string | null) {
  const resolved = id && (legacy.get(id) ?? id);
  return backgroundOptions.find(option => option.id === resolved) ?? backgroundOptions[0];
}

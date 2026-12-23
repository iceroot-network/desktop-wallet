import { PRESET_ENDPOINTS, networkChoices } from "./networks";

/** `a`, `a and b`, `a, b and c`. */
function joined(names: readonly string[]): string {
  return names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/** `a`, `a or b`, `a, b or c`. */
function joinedOr(names: readonly string[]): string {
  return names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} or ${names[names.length - 1]}`;
}

/**
 * The picker's lead, built from the choices the picker lists (`networkChoices`): the networks that
 * can be chosen, then those that will be when they launch. A network going live needs no edit here.
 */
export function pickerLead(choices = networkChoices(PRESET_ENDPOINTS)): string {
  const presets = choices.filter(choice => choice.id !== "custom");
  const available = presets.filter(choice => choice.available).map(choice => choice.name);
  const waiting = presets.filter(choice => !choice.available).map(choice => choice.name);
  const custom = choices.some(choice => choice.id === "custom");
  let first: string;
  if (!custom && choices.some(choice => choice.id === "testnet" && choice.available)) {
    first = "Testnet is selected by default and recommended for most users. Devnet is for developers. Select “Check connection” to continue.";
  } else if (!custom) {
    first = available.length ? "Choose " + joinedOr(available) + "." : "";
  } else {
    first = available.length === 0 ? "Enter the address of a node." : available.length === 1 ? "Choose " + available[0] + " or enter a custom node address." : "Choose " + joinedOr(available) + ", or enter a custom node address.";
  }
  return waiting.length === 0 ? first : `${first} ${joined(waiting)} will be selectable when ${waiting.length === 1 ? "it launches" : "they launch"}.`.trim();
}

/** The networks the picker lists that are not live yet, as a sentence ("Mainnet is not live yet."), or an empty text when all are. */
export function notLiveNote(choices = networkChoices(PRESET_ENDPOINTS)): string {
  const names = choices.filter(choice => choice.id !== "custom" && !choice.available).map(choice => choice.name);
  return names.length === 0 ? "" : `${joined(names)} ${names.length === 1 ? "is" : "are"} not live yet.`;
}

/** The network named inside a sentence: "devnet", "testnet", "mainnet", and "network" for a custom one. */
export function networkNoun(label: string): string {
  return label === "Custom network" ? "network" : label.toLowerCase();
}

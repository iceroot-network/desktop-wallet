import { expect, test } from "vitest";
import { networkNoun, notLiveNote, pickerLead } from "./networkText";
import { networkChoices } from "./networks";
import type { PresetEndpoints } from "./shared/wallet-ops/networks";

const entry = { relay: "https://api.example.org/api", indexer: "https://api.example.org/indexer/api" };
const endpoints = (testnet: boolean): PresetEndpoints => ({ mainnet: null, testnet: testnet ? entry : null, devnet: entry });

test("the picker's lead names what can be chosen and what is still to launch, from the choices", () => {
  expect(pickerLead(networkChoices(endpoints(false)))).toBe("Choose Devnet or enter a custom node address. Mainnet and Testnet will be selectable when they launch.");
  // Testnet goes live: the text follows the choices, with no edit.
  expect(pickerLead(networkChoices(endpoints(true)))).toBe("Choose Testnet or Devnet, or enter a custom node address. Mainnet will be selectable when it launches.");
});

test("the note on networks not live yet follows the choices", () => {
  expect(notLiveNote(networkChoices(endpoints(false)))).toBe("Mainnet and Testnet are not live yet.");
  expect(notLiveNote(networkChoices(endpoints(true)))).toBe("Mainnet is not live yet.");
  expect(notLiveNote([{ id: "devnet", name: "Devnet", detail: "", available: true }])).toBe("");
});

test("a network is named inside a sentence by its label, a custom one as the network", () => {
  expect(networkNoun("Devnet")).toBe("devnet");
  expect(networkNoun("Testnet")).toBe("testnet");
  expect(networkNoun("Custom network")).toBe("network");
});

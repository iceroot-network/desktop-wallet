// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { HeadingNetworkButton, networkLabel } from "./NetworkMenu";
import { devnetNetwork } from "./networks";

afterEach(cleanup);

const custom = { kind: "custom", relay: "http://127.0.0.1:27669/api" } as const;

test("the network is labelled by its configured name once connected, else by the kind of the setting", () => {
  expect(networkLabel(custom, "devnet")).toBe("Devnet");
  expect(networkLabel(custom)).toBe("Custom network");
  expect(networkLabel({ kind: "testnet", relay: "https://api-testnet.iceroot.com/api" })).toBe("Testnet");
  // No profile open: no network is named, and none is guessed.
  expect(networkLabel(null)).toBe("Network");
});

test("the Devnet preset is stored as a custom network and still reads Devnet before the node answers", () => {
  const preset = devnetNetwork();
  expect(preset).not.toBeNull();
  expect(preset!.kind).toBe("custom");
  expect(networkLabel(preset)).toBe("Devnet");
  // A hand-typed node of another address stays a custom network.
  expect(networkLabel({ kind: "custom", relay: "https://node.example.org:7669/api" })).toBe("Custom network");
});

test("the heading's network menu marks the connected network, shows mainnet as unavailable, testnet as selectable and offers Custom", () => {
  const choose = vi.fn();
  render(<HeadingNetworkButton devMode current={custom} name="devnet" onChoose={choose} />);
  const toggle = screen.getByRole("button", { name: "Devnet, choose network" });
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(toggle);
  expect(toggle.getAttribute("aria-expanded")).toBe("true");

  expect(screen.getByRole("button", { name: /Devnet\s*Connected network/ }).getAttribute("aria-pressed")).toBe("true");
  expect(screen.getByRole<HTMLButtonElement>("button", { name: /Mainnet\s*Not live yet/ }).disabled).toBe(true);
  expect(screen.getByRole<HTMLButtonElement>("button", { name: /Testnet\s*Public test network/ }).disabled).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: /Custom/ }));
  expect(choose).toHaveBeenCalledWith("custom");
  fireEvent.click(toggle);
  fireEvent.click(screen.getByRole("button", { name: /Devnet.*Development network/ }));
  expect(choose).toHaveBeenLastCalledWith("devnet");
  expect(screen.queryByRole("group", { name: "Networks" })).toBeNull();
});

test("a connected custom profile stays identified without offering custom entry in standard mode", () => {
  render(<HeadingNetworkButton current={custom} onChoose={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: "Custom network, choose network" }));
  expect(screen.getByRole("button", { name: /Custom network.*Connected network/ }).getAttribute("aria-pressed")).toBe("true");
  expect(screen.queryByRole("button", { name: /Enter the address of a node/ })).toBeNull();
  expect(screen.getByRole("button", { name: /Public test network/ })).toBeTruthy();
});

test("Escape closes the network menu", () => {
  render(<HeadingNetworkButton current={custom} onChoose={() => {}} />);
  fireEvent.click(screen.getByRole("button", { name: "Custom network, choose network" }));
  fireEvent.keyDown(document, { key: "Escape" });
  expect(screen.queryByRole("group", { name: "Networks" })).toBeNull();
});

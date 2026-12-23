// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { testnetNetwork } from "./networks";
import { Onboarding } from "./ProfileScreens";

// A first start with no connection: the picker's reads all fail as a node that cannot be reached.
beforeEach(() => {
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

test("with no connection a new profile can still be created with a password, with the network kept unpinned", async () => {
  const onFinish = vi.fn(async (_name: string, _network: unknown, _avatar: string, _background: string, _motion: boolean, _password: string) => {});
  render(<Onboarding theme="dark" onFinish={onFinish} onBack={() => {}} />);
  fireEvent.change(screen.getByLabelText("Profile name"), { target: { value: "Savings" } });
  fireEvent.click(screen.getByRole("button", { name: /^Continue$/ }));
  fireEvent.click(await screen.findByRole("button", { name: /^Continue$/ }));
  await screen.findByRole("heading", { name: "Select network." });
  expect(screen.getByRole("radio", { name: /^Testnet/ }).getAttribute("aria-checked")).toBe("true");
  expect(screen.queryByRole("radio", { name: /^Custom/ })).toBeNull();
  expect(screen.queryByText(/enter a custom node address/i)).toBeNull();
  expect(screen.getByText(/Testnet is selected by default and recommended for most users/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Check connection" }));
  expect((await screen.findByRole("alert")).textContent).toBe("The wallet could not reach the node. Try again in a moment.");
  fireEvent.click(screen.getByRole("button", { name: "Continue without a connection" }));
  await screen.findByRole("heading", { name: "Protect your profile." });
  expect(screen.getByText(/The node was not reached, so the network is kept as chosen/)).toBeTruthy();
  fireEvent.change(screen.getByLabelText(/^Profile password/), { target: { value: "offline profile passphrase" } });
  fireEvent.change(screen.getByLabelText(/^Confirm profile password/), { target: { value: "offline profile passphrase" } });
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(screen.getByRole("button", { name: /Create profile/ }));
  await vi.waitFor(() => expect(onFinish).toHaveBeenCalledTimes(1));
  // No chain id and no genesis hash: the wallet pins them on its first contact with the node.
  expect(onFinish.mock.calls[0]![1]).toEqual(testnetNetwork());
  expect(onFinish.mock.calls[0]![5]).toBe("offline profile passphrase");
});

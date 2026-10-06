// @vitest-environment jsdom
import { afterEach, expect, test } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { HeadingNetworkButton } from "./NetworkMenu";

afterEach(cleanup);

test("the heading's network menu marks the devnet and offers no network the wallet cannot open", () => {
  render(<HeadingNetworkButton current="devnet" />);
  const toggle = screen.getByRole("button", { name: "IceRoot Devnet, choose network" });
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(toggle);
  expect(toggle.getAttribute("aria-expanded")).toBe("true");

  const devnet = screen.getByRole<HTMLButtonElement>("button", { name: /IceRoot Devnet\s*Development network/ });
  expect(devnet.getAttribute("aria-pressed")).toBe("true");
  expect(devnet.disabled).toBe(false);
  for (const name of [/IceRoot Testnet/, /IceRoot Mainnet/]) expect(screen.getByRole<HTMLButtonElement>("button", { name }).disabled).toBe(true);

  fireEvent.keyDown(document, { key: "Escape" });
  expect(screen.queryByRole("group", { name: "Networks" })).toBeNull();
});

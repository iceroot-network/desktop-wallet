// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { AvatarPicker, avatarOptions } from "./Avatar";
import { BackgroundPicker, WalletBackdrop, backgroundOptions } from "./Background";
import { validAvatarId, validBackgroundId } from "./storage";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

test("all avatars and every new backdrop can be selected with distinct, valid identifiers", () => {
  const onChange = vi.fn();
  render(<AvatarPicker value="avatar-01" onChange={onChange} />);
  expect(screen.getAllByRole("radio")).toHaveLength(24);
  expect(avatarOptions.every(avatar => validAvatarId(avatar.id))).toBe(true);
  cleanup();
  render(<BackgroundPicker value="plain" onChange={onChange} />);
  const ids = backgroundOptions.map(option => option.id);
  expect(new Set(ids).size).toBe(9);
  expect(ids.every(validBackgroundId)).toBe(true);
  for (const option of backgroundOptions.filter(item => item.id !== "plain")) {
    fireEvent.click(screen.getByRole("radio", { name: option.label }));
    expect(onChange).toHaveBeenLastCalledWith(option.id);
  }
});

test("retired backgrounds open with a corresponding landscape without modifying saved choices", () => {
  const onChange = vi.fn();
  const { container } = render(<><BackgroundPicker value="glacier" onChange={onChange} /><WalletBackdrop backgroundId="glacier" /></>);
  expect(screen.queryByRole("radio", { name: "Glacier" })).toBeNull();
  expect(screen.getByRole<HTMLInputElement>("radio", { name: "Fjord" }).checked).toBe(true);
  expect(container.querySelector(".wallet-backdrop-fjord .scenic-panorama")).toBeTruthy();
  expect(onChange).not.toHaveBeenCalled();
  for (const id of ["roots", "glacier", "contours", "stars", "crystal", "aurora", "icefall", "frost", "tides", "orbit", "halo"]) {
    expect(validBackgroundId(id)).toBe(true);
  }
  expect(validBackgroundId("../../wallpaper")).toBe(false);
});

test("landscape motion obeys the operating system and changing back to Plain removes the scenery", () => {
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  const { container, rerender } = render(<WalletBackdrop backgroundId="daybreak" motion />);
  expect(container.querySelector(".wallet-backdrop-daybreak .scenic-panorama")).toBeTruthy();
  expect(container.querySelector(".wallet-backdrop")?.getAttribute("data-motion")).toBe("false");
  rerender(<WalletBackdrop backgroundId="plain" motion />);
  expect(container.querySelector(".scenic-panorama")).toBeNull();
  expect(container.querySelector(".wallet-backdrop-plain")).toBeTruthy();
});

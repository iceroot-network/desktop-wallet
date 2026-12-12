// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { AvatarPicker, avatarOptions } from "./Avatar";
import { BackgroundPicker, WalletBackdrop, backgroundOptions } from "./Background";
import { validAvatarId, validBackgroundId } from "./storage";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

test("each profile choice uses a valid, distinct identifier and keeps the existing artwork", () => {
  const onChange = vi.fn();
  render(<AvatarPicker value="avatar-01" onChange={onChange} />);
  expect(screen.getAllByRole("radio")).toHaveLength(24);
  expect(avatarOptions.every(avatar => validAvatarId(avatar.id))).toBe(true);
  cleanup();
  render(<BackgroundPicker value="glacier" onChange={onChange} />);
  expect(screen.getByRole<HTMLInputElement>("radio", { name: "Glacier" }).checked).toBe(true);
  const ids = backgroundOptions.map(option => option.id);
  expect(new Set(ids).size).toBe(14);
  expect(ids.every(validBackgroundId)).toBe(true);
  for (const id of ["Alpine", "Daybreak", "Plain"]) {
    fireEvent.click(screen.getByRole("radio", { name: id }));
    expect(onChange).toHaveBeenLastCalledWith(id.toLowerCase());
  }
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

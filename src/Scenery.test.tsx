// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { AvatarPicker, avatarOptions } from "./Avatar";
import { BackgroundPicker, WalletBackdrop, backgroundOptions } from "./Background";
import { AppearanceFlow } from "./AppearanceFlow";
import { EditableIcon } from "./WalletIcon";
import { PqError } from "./pqKeys";
import { resolveBackground } from "./scenery";
import vaultFixture from "./test/fixtures/upgrade-0.1.10/vault-payload.json";
import { parseUserProfile, validAvatarId, validBackgroundId } from "./storage";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

test.each(["appearance", "wallet"] as const)("saving %s distinguishes a storage refusal from an unknown error and allows a retry", async page => {
  const onSave = vi.fn().mockRejectedValueOnce(new PqError("IoError", "private location"))
    .mockRejectedValueOnce({ code: "IoError", message: "untrusted detail" }).mockResolvedValue(undefined);
  const appearance = page === "appearance";
  if (appearance) {
    render(<AppearanceFlow name="Example" avatarId="avatar-07" backgroundId="roots" backgroundMotion
      onSave={onSave} onPreview={vi.fn()} onExit={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Choose background" }));
    fireEvent.click(screen.getByRole("radio", { name: "Fjord" }));
  } else {
    render(<EditableIcon name="Example" onSave={onSave} />);
    fireEvent.click(screen.getByRole("button", { name: "Edit wallet icon, Example" }));
    fireEvent.click(screen.getByRole("button", { name: "Mountain" }));
  }
  const save = screen.getByRole("button", { name: appearance ? "Save appearance" : "Save" });
  fireEvent.click(save);
  expect((await screen.findByRole("alert")).textContent).toBe("Could not save this change on this device. Check available disk space and file permissions, then try again.");
  fireEvent.click(save);
  const fallback = appearance ? "Could not save your appearance. Please try again." : "Couldn’t save your choice. Please try again.";
  expect((await screen.findByText(fallback)).textContent).toBe(fallback);
  expect(screen.queryByText(/private location|untrusted detail/)).toBeNull();
  fireEvent.click(save);
  if (appearance) await screen.findByText("Made yours.");
  else await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(onSave).toHaveBeenCalledTimes(3);
});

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
  const scenes = {
    roots: "alpine", glacier: "fjord", contours: "cedar", stars: "borealis", crystal: "fjord", plain: "plain",
    aurora: "borealis", icefall: "alpine", frost: "alpine", tides: "tide", orbit: "borealis", halo: "daybreak",
  };
  for (const [id, scene] of Object.entries(scenes)) {
    expect(validBackgroundId(id)).toBe(true);
    expect(parseUserProfile({ ...vaultFixture.profile, backgroundId: id }).backgroundId).toBe(id);
    expect(resolveBackground(id).id).toBe(scene);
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

test("a stored Roots background displays Alpine without changing the setting", () => {
  const { container } = render(<WalletBackdrop backgroundId="roots" />);
  expect(container.querySelector(".wallet-backdrop-alpine")).toBeTruthy();
});

test.each([
  { change: "none", expected: undefined },
  { change: "avatar", expected: [null, "roots", true] },
  { change: "scene", expected: ["avatar-07", "fjord", true] },
  { change: "return", expected: undefined },
])("appearance preserves Roots unless a different scene is chosen ($change)", async ({ change, expected }) => {
  const onSave = vi.fn(async () => {});
  render(<AppearanceFlow name="North Shore Savings" avatarId="avatar-07" backgroundId="roots" backgroundMotion
    onSave={onSave} onPreview={vi.fn()} onExit={vi.fn()} />);
  if (change === "avatar") fireEvent.click(screen.getByRole("button", { name: "Use initials" }));
  fireEvent.click(screen.getByRole("button", { name: "Choose background" }));
  if (change === "scene" || change === "return") fireEvent.click(screen.getByRole("radio", { name: "Fjord" }));
  if (change === "return") fireEvent.click(screen.getByRole("radio", { name: "Alpine" }));
  fireEvent.click(screen.getByRole("button", { name: "Save appearance" }));
  await screen.findByText("Made yours.");
  expect(onSave.mock.calls).toEqual(expected ? [expected] : []);
});

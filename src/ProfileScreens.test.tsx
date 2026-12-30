// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Onboarding, ProfileChooser } from "./ProfileScreens";
import type { ProfileSummary } from "./storage";

beforeEach(() => { vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function summary(overrides: Partial<ProfileSummary> = {}): ProfileSummary {
  return {
    id: "profile",
    name: "Savings",
    avatarId: "avatar-01",
    backgroundId: "roots",
    backgroundMotion: false,
    createdAt: "2026-01-01",
    networkLabel: "Devnet",
    requiresMigration: false,
    ...overrides,
  };
}

test.each(["Pine  Hill", "Pine\u00a0Hill"])("profile spacing stays exact on removal for %s", async name => {
  const record = summary({ id: "chosen", name });
  const other = summary({ id: "other", name: "Pine Hill" });
  const onRemove = vi.fn();
  const { container } = render(<ProfileChooser theme="light" profiles={[record, other]} error={null}
    onSelect={vi.fn()} onCreate={vi.fn()} onRename={vi.fn()} onRemove={onRemove} />);
  const choices = container.querySelectorAll<HTMLButtonElement>('[title="Remove profile"]');
  fireEvent.click(choices[0]);
  fireEvent.click(screen.getByRole("button", { name: "Forgot password? Remove from device" }));
  const input = screen.getByRole("textbox");
  const exact = input.closest("label")!.querySelector("bdi");
  expect(exact?.textContent).toBe(name);
  expect(getComputedStyle(exact!).whiteSpace).toBe("break-spaces");
  const remove = screen.getByRole<HTMLButtonElement>("button", { name: "Remove profile" });
  fireEvent.change(input, { target: { value: other.name } });
  expect(remove.disabled).toBe(true);
  expect(input.getAttribute("aria-invalid")).toBe("true");
  const hint = screen.getByText("Enter the profile name exactly as shown, including spaces.");
  expect(input.getAttribute("aria-describedby")).toBe(hint.id);
  fireEvent.submit(input.closest("form")!);
  expect(onRemove).not.toHaveBeenCalled();
  fireEvent.change(input, { target: { value: name } });
  expect(remove.disabled).toBe(false);
  expect(input.hasAttribute("aria-invalid")).toBe(false);
  fireEvent.click(remove);
  await vi.waitFor(() => expect(onRemove).toHaveBeenCalledWith(record.id, { forceConfirmName: name }));
});

test.each([
  ["Pine\u00a0Hill", "Pine Hill"],
  ["Cafe\u0301", "Café"],
  ["Hill\u200btop", "Hilltop"],
] as const)("visually ambiguous names require the exact selected profile (%#)", async (name, other) => {
  const record = summary({ id: "chosen", name });
  const onRemove = vi.fn();
  const { container } = render(<ProfileChooser theme="light" profiles={[record]} error={null}
    onSelect={vi.fn()} onCreate={vi.fn()} onRename={vi.fn()} onRemove={onRemove} />);
  fireEvent.click(container.querySelector<HTMLButtonElement>('[title="Remove profile"]')!);
  fireEvent.click(screen.getByRole("button", { name: "Forgot password? Remove from device" }));
  const field = screen.getByRole<HTMLInputElement>("textbox");
  const remove = screen.getByRole<HTMLButtonElement>("button", { name: "Remove profile" });
  fireEvent.change(field, { target: { value: other } });
  fireEvent.submit(field.form!);
  expect(remove.disabled).toBe(true);
  expect(onRemove).not.toHaveBeenCalled();
  const guidance = screen.getByText("Select the exact name, then copy and paste it into the field.");
  expect(document.getElementById(field.getAttribute("aria-describedby")!)?.contains(guidance)).toBe(true);
  const displayed = field.closest("label")!.querySelector("bdi")?.textContent;
  expect(displayed).toBe(name);
  fireEvent.change(field, { target: { value: displayed } });
  expect(remove.disabled).toBe(false);
  fireEvent.click(remove);
  await vi.waitFor(() => expect(onRemove).toHaveBeenCalledWith("chosen", { forceConfirmName: name }));
});

test("removal guidance for an ambiguous name stays private until revealed", () => {
  const name = "Oak\u200bgrove";
  const record = summary({ name, hideName: true, requiresMigration: true });
  const onRemove = vi.fn();
  const view = (item: ProfileSummary) => <ProfileChooser theme="light" profiles={[item]} error={null}
    onSelect={vi.fn()} onCreate={vi.fn()} onRename={vi.fn()} onRemove={onRemove} />;
  const { container, rerender } = render(view(record));
  fireEvent.click(screen.getByRole("button", { name: "Remove Hidden profile" }));
  const concealed = () => {
    expect(container.textContent).not.toContain(name);
    for (const element of container.querySelectorAll("*")) {
      for (const attribute of element.attributes) expect(attribute.value).not.toContain(name);
    }
    expect(screen.queryByText("Select the exact name, then copy and paste it into the field.")).toBeNull();
  };
  concealed();
  fireEvent.click(screen.getByRole("button", { name: "Show name" }));
  expect(screen.getByText("Select the exact name, then copy and paste it into the field.")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Hide name" }));
  concealed();
  fireEvent.click(screen.getByRole("button", { name: "Show name" }));
  expect(screen.getByRole<HTMLInputElement>("textbox").value).toBe("");
  rerender(view({ ...record, id: "different" }));
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(onRemove).not.toHaveBeenCalled();
});

test.each([true, false])("hiding the name clears the entered removal confirmation (upgrade %s)", async requiresMigration => {
  const profile = summary({ name: "Birch  Trail", hideName: true, requiresMigration });
  const onRemove = vi.fn();
  render(<ProfileChooser theme="light" profiles={[profile]} error={null}
    onSelect={vi.fn()} onCreate={vi.fn()} onRename={vi.fn()} onRemove={onRemove} />);
  const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
  click("Remove Hidden profile");
  if (!requiresMigration) click("Forgot password? Remove from device");
  const field = screen.getByRole<HTMLInputElement>("textbox");
  const remove = screen.getByRole<HTMLButtonElement>("button", { name: "Remove profile" });
  const type = (value: string) => fireEvent.change(field, { target: { value } });
  for (const name of [profile.name, "Birch"]) {
    click("Show name");
    type(name);
    expect(remove.disabled).toBe(name !== profile.name);
    click("Hide name");
    expect(field.value).toBe("");
    expect(remove.disabled).toBe(true);
    fireEvent.submit(field.form!);
    expect(onRemove).not.toHaveBeenCalled();
  }
  type("Birch Trail");
  expect(remove.disabled).toBe(true);
  type(profile.name);
  expect(remove.disabled).toBe(false);
  fireEvent.click(remove);
  await vi.waitFor(() => expect(onRemove).toHaveBeenCalledTimes(1));
  expect(onRemove).toHaveBeenCalledWith(profile.id, { forceConfirmName: profile.name });
});

test("profile spacing stays private until explicitly revealed and a new choice clears confirmation", () => {
  const record = summary({ name: "Hidden  Grove", hideName: true, requiresMigration: true });
  const onRemove = vi.fn();
  const view = (item: ProfileSummary) => <ProfileChooser theme="light" profiles={[item]} error={null}
    onSelect={vi.fn()} onCreate={vi.fn()} onRename={vi.fn()} onRemove={onRemove} />;
  const { container, rerender } = render(view(record));
  fireEvent.click(screen.getByRole("button", { name: "Remove Hidden profile" }));
  expect(container.innerHTML.includes(record.name)).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "Show name" }));
  const input = screen.getByRole("textbox");
  expect(input.closest("label")!.querySelector("bdi")?.textContent).toBe(record.name);
  fireEvent.click(screen.getByRole("button", { name: "Hide name" }));
  expect(container.innerHTML.includes(record.name)).toBe(false);
  fireEvent.change(input, { target: { value: record.name } });
  rerender(view({ ...record, id: "different" }));
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(onRemove).not.toHaveBeenCalled();
});

test("numbered profile choices preserve hidden labels and the actual removal name", async () => {
  const first = summary({ id: "first", name: "Studio" });
  const hidden = summary({ id: "hidden", name: "Private sample", hideName: true });
  const third = summary({ id: "third", name: "Studio" });
  const onRemove = vi.fn();
  const { container } = render(<ProfileChooser theme="light" profiles={[first, hidden, third]} error={null}
    onSelect={vi.fn()} onCreate={vi.fn()} onRename={vi.fn()} onRemove={onRemove} />);
  expect(container.innerHTML).not.toContain(hidden.name);
  expect(screen.getByText("Hidden profile")).toBeTruthy();
  expect(screen.getByText("Studio · Profile 1")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Remove Studio · Profile 3" }));
  expect(screen.getByRole("heading", { name: "Remove Studio · Profile 3?" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Forgot password? Remove from device" }));
  const field = screen.getByLabelText("Type Studio to confirm removal");
  expect(container.innerHTML).not.toContain(hidden.name);
  const submit = screen.getByRole<HTMLButtonElement>("button", { name: "Remove profile" });
  fireEvent.change(field, { target: { value: "Studio · Profile 3" } });
  expect(submit.disabled).toBe(true);
  fireEvent.change(field, { target: { value: "Studio" } });
  fireEvent.click(submit);
  await vi.waitFor(() => expect(onRemove).toHaveBeenCalledWith(third.id, { forceConfirmName: "Studio" }));
});

test("numbered profile choices clear stale confirmation and leave the rename value unchanged", () => {
  const first = summary({ id: "first" });
  const second = summary({ id: "second" });
  const onRemove = vi.fn();
  const view = (profiles: ProfileSummary[]) => <ProfileChooser theme="dark" profiles={profiles} error={null}
    onSelect={vi.fn()} onCreate={vi.fn()} onRename={vi.fn()} onRemove={onRemove} />;
  const app = render(view([first, second]));
  fireEvent.click(screen.getByRole("button", { name: "Remove Savings · Profile 2" }));
  fireEvent.change(screen.getByLabelText("Profile password"), { target: { value: "sample" } });
  app.rerender(view([second, first]));
  expect(screen.queryByLabelText("Profile password")).toBeNull();
  expect(onRemove).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Rename Savings · Profile 1" }));
  expect(screen.getByLabelText<HTMLInputElement>("Profile name").value).toBe("Savings");
});

test("a storage error takes priority over an interrupted profile setup", () => {
  const dismiss = vi.fn();
  render(<ProfileChooser theme="light" profiles={[summary()]} error="Storage unavailable"
    setupNotice={{ text: "Setup stopped", dismiss }} onSelect={vi.fn()} onCreate={vi.fn()} onRename={vi.fn()} onRemove={vi.fn()} />);
  expect(screen.getByRole("alert").textContent).toBe("Storage unavailable");
  expect(screen.queryByText("Setup stopped")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Rename Savings" }));
  expect(dismiss).toHaveBeenCalledTimes(1);
});

test.each(["new", "rename"])("local names replace controls in a %s profile", mode => {
  if (mode === "new") render(<Onboarding theme="dark" onBack={vi.fn()} onFinish={vi.fn()} />);
  else {
    render(<ProfileChooser theme="dark" profiles={[summary()]} onRename={vi.fn()} onRemove={vi.fn()}
      onSelect={vi.fn()} onCreate={vi.fn()} error={null} />);
    fireEvent.click(screen.getByRole("button", { name: "Rename Savings" }));
  }
  const field = screen.getByLabelText<HTMLInputElement>("Profile name");
  fireEvent.change(field, { target: { value: "Main\taccount\u007fA" } });
  expect(field.value).toBe("Main account A");
});

test("hidden profile tiles use distinct neutral labels for the profile, avatar and management controls", () => {
  const first = summary({ name: "Zelda Quinn", hideName: true, avatarId: null });
  const visible = summary({ id: "visible", name: "Savings", hideName: false });
  const second = summary({ id: "other", name: "River Xavier", hideName: true });
  const onSelect = vi.fn();
  const { container } = render(<ProfileChooser theme="light" profiles={[first, visible, second]} error={null}
    onSelect={onSelect} onCreate={vi.fn()} onRename={vi.fn()} onRemove={vi.fn()} />);
  for (const name of [first.name, second.name]) expect(container.innerHTML).not.toContain(name);
  expect(container.textContent).not.toMatch(/ZQ|RX/);
  expect(screen.queryByRole("img", { name: /initials/ })).toBeNull();
  expect(screen.getByRole("button", { name: "Rename Hidden profile 1" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Remove Hidden profile 2" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Rename Savings" })).toBeTruthy();
  fireEvent.click(screen.getByText("Hidden profile 2"));
  expect(onSelect).toHaveBeenCalledWith(second);
  fireEvent.click(screen.getByRole("button", { name: "Rename Hidden profile 1" }));
  const field = screen.getByLabelText<HTMLInputElement>("Profile name");
  expect(field.value).toBe("");
  expect(container.innerHTML).not.toContain(first.name);
  fireEvent.change(field, { target: { value: "New name" } });
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  expect(screen.getByText("Current name").nextElementSibling?.textContent).toBe("Hidden profile 1");
  expect(container.innerHTML).not.toContain(first.name);
});

test("a hidden label cannot replace the actual name in an explicit removal confirmation", async () => {
  const profile = summary({ hideName: true });
  const onRemove = vi.fn();
  const { container } = render(<ProfileChooser theme="dark" profiles={[profile]} error={null} onSelect={vi.fn()} onCreate={vi.fn()} onRename={vi.fn()} onRemove={onRemove} />);
  fireEvent.click(screen.getByRole("button", { name: "Remove Hidden profile" }));
  expect(screen.getByRole("heading", { name: "Remove Hidden profile?" })).toBeTruthy();
  expect(container.innerHTML).not.toContain(profile.name);
  fireEvent.click(screen.getByRole("button", { name: "Forgot password? Remove from device" }));
  const field = screen.getByLabelText("Type the profile name to confirm removal");
  expect(container.innerHTML).not.toContain(profile.name);
  fireEvent.click(screen.getByRole("button", { name: "Show name" }));
  expect(screen.getByLabelText("Type Savings to confirm removal")).toBe(field);
  fireEvent.click(screen.getByRole("button", { name: "Hide name" }));
  expect(container.innerHTML).not.toContain(profile.name);
  const submit = screen.getByRole<HTMLButtonElement>("button", { name: "Remove profile" });
  fireEvent.change(field, { target: { value: "Hidden profile" } });
  expect(submit.disabled).toBe(true);
  fireEvent.change(field, { target: { value: profile.name } });
  fireEvent.click(submit);
  await vi.waitFor(() => expect(onRemove).toHaveBeenCalledWith(profile.id, { forceConfirmName: profile.name }));
});

test("locked profile tiles show only non-sensitive metadata and require password or exact name fallback to remove", async () => {
  const onRemove = vi.fn(async () => {});
  render(<ProfileChooser theme="dark" profiles={[summary()]} error={null} onSelect={() => {}} onCreate={() => {}} onRename={async () => {}} onRemove={onRemove} />);
  expect(screen.getByText("Savings")).toBeTruthy();
  expect(screen.getByText("Devnet")).toBeTruthy();
  expect(screen.queryByText(/wallet/)).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "Remove Savings" }));
  expect(screen.getByRole("heading", { name: "Remove Savings?" })).toBeTruthy();
  expect(screen.getByText(/encrypted profile vault, its saved data, and any stored wallet keystores/)).toBeTruthy();
  expect(screen.getByText(/only be recoverable using their written recovery phrases/)).toBeTruthy();

  // Password removal path
  fireEvent.change(screen.getByLabelText("Profile password"), { target: { value: "profile-pass-123" } });
  fireEvent.click(screen.getByRole("button", { name: "Remove profile" }));
  await vi.waitFor(() => expect(onRemove).toHaveBeenCalledWith("profile", { password: "profile-pass-123" }));
});

test("removing a locked profile supports Forgot password exact-name confirmation fallback", async () => {
  const onRemove = vi.fn(async () => {});
  render(<ProfileChooser theme="dark" profiles={[summary()]} error={null} onSelect={() => {}} onCreate={() => {}} onRename={async () => {}} onRemove={onRemove} />);
  fireEvent.click(screen.getByRole("button", { name: "Remove Savings" }));
  fireEvent.click(screen.getByRole("button", { name: "Forgot password? Remove from device" }));
  const confirm = screen.getByLabelText("Type Savings to confirm removal");
  const submit = screen.getByRole<HTMLButtonElement>("button", { name: "Remove profile" });
  expect(submit.disabled).toBe(true);
  fireEvent.change(confirm, { target: { value: "Savings" } });
  expect(submit.disabled).toBe(false);
  fireEvent.click(submit);
  await vi.waitFor(() => expect(onRemove).toHaveBeenCalledWith("profile", { forceConfirmName: "Savings" }));
});

test("a legacy profile shows an Upgrade needed badge and removes via exact profile name", async () => {
  const onRemove = vi.fn(async () => {});
  render(<ProfileChooser theme="dark" profiles={[summary({ requiresMigration: true })]} error={null} onSelect={() => {}} onCreate={() => {}} onRename={async () => {}} onRemove={onRemove} />);
  expect(screen.getByText("Upgrade needed")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Rename Savings" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Remove Savings" }));
  expect(screen.queryByLabelText("Profile password")).toBeNull();
  fireEvent.change(screen.getByLabelText("Type Savings to confirm removal"), { target: { value: "Savings" } });
  fireEvent.click(screen.getByRole("button", { name: "Remove profile" }));
  await vi.waitFor(() => expect(onRemove).toHaveBeenCalledWith("profile", { forceConfirmName: "Savings" }));
});

test("the first-run fine print describes profile vault encryption and key lifecycle", () => {
  render(<ProfileChooser theme="dark" profiles={[]} error={null} onSelect={() => {}} onCreate={() => {}} onRename={async () => {}} onRemove={async () => {}} />);
  expect(screen.queryByText(/in memory for this session only/)).toBeNull();
  expect(screen.getByText(/Your profile metadata and wallet recovery phrases stay on this device, encrypted under your profile password\./)).toBeTruthy();
  expect(screen.getByText(/Keys open in memory when needed and are released when the profile locks\./)).toBeTruthy();
});

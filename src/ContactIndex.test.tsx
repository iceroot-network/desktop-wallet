// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { Contacts } from "./ContactIndex";
import { clearDeviceSettings, readSetting, writeSetting } from "./deviceSettings";
import { addressFor } from "./test/addresses";

afterEach(() => { cleanup(); vi.restoreAllMocks(); clearDeviceSettings(); });

const aria = { name: "Contacts layout" };
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const friend = { id: "a", name: "Aria", address: addressFor("aria"), note: "Team" };
const contacts = [friend, { id: "b", name: "Oliver", address: addressFor("oliver"), note: "" }];
const handlers = () => ({ theme: "dark", onSaveIcon: vi.fn(), onAdd: vi.fn(), onCopy: vi.fn(), onEdit: vi.fn(), onDelete: vi.fn() });

test.each([true, false])("repeated contact labels keep their positions after filtering (privacy %s)", privateMode => {
  const actions = handlers();
  const second = { ...contacts[1]!, name: friend.name, note: "Second entry" };
  const third = { ...friend, id: "third", name: "Aria · Contact 2", address: addressFor("third") };
  const items = [friend, second, third];
  render(<Contacts contacts={items} privateMode={privateMode} {...actions} />);
  expect(screen.getByText("Aria · Contact 1")).toBeTruthy();
  expect(screen.getByText("Aria · Contact 2")).toBeTruthy();
  expect(screen.getByText("Aria · Contact 2 · Contact 3")).toBeTruthy();
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "Second entry" } });
  click("List view");
  const entry = screen.getByRole("article");
  expect(within(entry).getByText("Aria · Contact 2")).toBeTruthy();
  if (privateMode) expect(entry.outerHTML).not.toContain(second.address);
  click("Edit Aria · Contact 2");
  expect(actions.onEdit).toHaveBeenCalledWith(second);
  click("Copy Aria · Contact 2 address reference");
  expect(actions.onCopy).toHaveBeenCalledWith(second.address, expect.any(String));
  click("Remove Aria · Contact 2");
  expect(actions.onDelete).toHaveBeenCalledWith(second);
  expect(second.name).toBe("Aria");
});

test("private address filters follow visibility while names and notes remain searchable", () => {
  const actions = handlers();
  const page = (hidden: boolean) => <Contacts contacts={contacts} privateMode={hidden} {...actions} />;
  const { rerender } = render(page(false));
  const search = (value: string) => fireEvent.change(screen.getByRole("searchbox"), { target: { value } });
  search(friend.address.slice(-12));
  expect(screen.getByText(friend.name)).toBeTruthy();
  rerender(page(true));
  expect(screen.queryByText(friend.name)).toBeNull();
  for (const word of [friend.name, friend.note]) {
    search(word);
    const card = screen.getByText(friend.name).closest("article")!;
    expect(card.outerHTML.includes(friend.address)).toBe(false);
  }
  search(friend.address);
  expect(screen.queryByText(friend.name)).toBeNull();
  rerender(page(false));
  expect(screen.getByText(friend.name)).toBeTruthy();
});

test("the contact icon editor saves only the selected contact id and supports reverting to initials", async () => {
  const actions = handlers();
  const entry = { ...friend, icon: "avatar-04" };
  render(<Contacts contacts={[entry, ...contacts.slice(1)]} privateMode {...actions} />);
  click("Edit contact icon, Aria");
  const picker = within(screen.getByRole("dialog", { name: "Contact icon" }));
  expect(picker.getByRole("button", { name: "Kira", pressed: true })).toBeTruthy();
  click("Icons");
  expect(picker.getByRole("group", { name: "Choose an icon" }).querySelectorAll("button")).toHaveLength(24);
  click("Mountain");
  click("Cancel");
  expect(actions.onSaveIcon).not.toHaveBeenCalled();
  click("List view");
  click("Edit contact icon, Aria");
  expect(screen.getByRole("button", { name: "Kira", pressed: true })).toBeTruthy();
  click("Use initials");
  click("Save");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(actions.onSaveIcon).toHaveBeenCalledWith(friend.id, undefined);
  expect(actions.onEdit).not.toHaveBeenCalled();
  expect(screen.queryByText(friend.address)).toBeNull();
});

test("switching to the list keeps search, full addresses, notes and all contact controls", () => {
  const actions = handlers();
  render(<Contacts contacts={contacts} privateMode={false} {...actions} />);
  expect(screen.getByRole("button", { name: "Grid view", pressed: true })).toBeTruthy();
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "TEAM" } });
  click("List view");
  expect(screen.getByRole("button", { name: "List view", pressed: true })).toBeTruthy();
  expect(screen.getAllByRole("article")).toHaveLength(1);
  expect(screen.getByText(friend.address).closest(".contact-list")).toBeTruthy();
  expect(screen.getByText(friend.note)).toBeTruthy();
  click("Copy Aria address reference");
  click("Edit Aria");
  click("Remove Aria");
  expect(actions.onCopy).toHaveBeenCalledWith(friend.address, "Address reference copied");
  expect(actions.onEdit).toHaveBeenCalledWith(friend);
  expect(actions.onDelete).toHaveBeenCalledWith(friend);
  expect(readSetting("contactLayout")).toBe("list");
});

test("the device remembers list view and a switch back to grid keeps the address hidden", () => {
  const view = () => render(<Contacts contacts={contacts} privateMode {...handlers()} />);
  const first = view();
  click("List view");
  first.unmount();
  view();
  expect(screen.getByRole("button", { name: "List view", pressed: true })).toBeTruthy();
  expect(screen.queryByText(friend.address)).toBeNull();
  click("Grid view");
  expect(screen.queryByText(friend.address)).toBeNull();
  expect(screen.getAllByTitle("Hidden in privacy mode")).toHaveLength(2);
  expect(readSetting("contactLayout")).toBe("grid");
});

test("unavailable storage never prevents a layout change", () => {
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("Unavailable"); });
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("Unavailable"); });
  render(<Contacts contacts={contacts} privateMode={false} {...handlers()} />);
  expect(screen.getByRole("button", { name: "Grid view", pressed: true })).toBeTruthy();
  click("List view");
  expect(screen.getByRole("button", { name: "List view", pressed: true })).toBeTruthy();
});

test("the empty address book still offers to add a contact, with no unnecessary view controls", () => {
  const actions = handlers();
  writeSetting("contactLayout", "list");
  render(<Contacts contacts={[]} privateMode={false} {...actions} />);
  expect(screen.queryByRole("group", aria)).toBeNull();
  click("Add your first contact");
  expect(actions.onAdd).toHaveBeenCalledOnce();
});

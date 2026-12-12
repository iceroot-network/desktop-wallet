// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { Contacts } from "./ContactIndex";
import { clearDeviceSettings, readSetting, writeSetting } from "./deviceSettings";
import { addressFor } from "./test/addresses";

afterEach(() => { cleanup(); vi.restoreAllMocks(); clearDeviceSettings(); });

const aria = { name: "Contacts layout" };
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const friend = { id: "a", name: "Aria", address: addressFor("aria"), note: "Team" };
const contacts = [friend, { id: "b", name: "Oliver", address: addressFor("oliver"), note: "" }];
const handlers = () => ({ onAdd: vi.fn(), onCopy: vi.fn(), onEdit: vi.fn(), onDelete: vi.fn() });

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

// @vitest-environment jsdom
import { expect, test } from "vitest";
import { NAV_FADE_PX, navMore, nextNavItem, scrollItemIntoNav } from "./navScroll";

test("the list says what is hidden above and below, with a pixel of slack", () => {
  expect(navMore({ scrollTop: 0, clientHeight: 300, scrollHeight: 300 })).toEqual({ above: false, below: false });
  expect(navMore({ scrollTop: 0, clientHeight: 300, scrollHeight: 301 })).toEqual({ above: false, below: false });
  expect(navMore({ scrollTop: 0, clientHeight: 300, scrollHeight: 640 })).toEqual({ above: false, below: true });
  expect(navMore({ scrollTop: 120, clientHeight: 300, scrollHeight: 640 })).toEqual({ above: true, below: true });
  expect(navMore({ scrollTop: 339.5, clientHeight: 300, scrollHeight: 640 })).toEqual({ above: true, below: false });
});

function list(box: { top: number; height: number }, row: { top: number; height: number }): { nav: HTMLElement; item: HTMLElement } {
  const nav = document.createElement("nav");
  const item = document.createElement("button");
  const rect = (top: number, height: number) => () => ({ top, bottom: top + height, height, left: 0, right: 0, width: 0, x: 0, y: top, toJSON: () => ({}) }) as DOMRect;
  nav.getBoundingClientRect = rect(box.top, box.height);
  item.getBoundingClientRect = rect(row.top, row.height);
  return { nav, item };
}

test("an item below the list is scrolled to, clear of the bottom fade, and one above clear of the top fade", () => {
  const below = list({ top: 100, height: 300 }, { top: 480, height: 40 });
  scrollItemIntoNav(below.nav, below.item);
  expect(below.nav.scrollTop).toBe(520 - (400 - NAV_FADE_PX));
  const above = list({ top: 100, height: 300 }, { top: 90, height: 40 });
  above.nav.scrollTop = 200;
  scrollItemIntoNav(above.nav, above.item);
  expect(above.nav.scrollTop).toBe(200 + 90 - (100 + NAV_FADE_PX));
});

test("an item already in view, or a list with no layout, does not scroll", () => {
  const inView = list({ top: 100, height: 300 }, { top: 200, height: 40 });
  inView.nav.scrollTop = 50;
  scrollItemIntoNav(inView.nav, inView.item);
  expect(inView.nav.scrollTop).toBe(50);
  const none = list({ top: 0, height: 0 }, { top: 0, height: 0 });
  scrollItemIntoNav(none.nav, none.item);
  expect(none.nav.scrollTop).toBe(0);
});

test("the arrow keys, Home and End pick the item to focus, and stop at the ends", () => {
  const items = ["a", "b", "c"].map(name => { const button = document.createElement("button"); button.id = name; return button; });
  const id = (element: HTMLElement | null) => element?.id ?? null;
  expect(id(nextNavItem(items, items[0]!, "ArrowDown"))).toBe("b");
  expect(id(nextNavItem(items, items[2]!, "ArrowDown"))).toBe("c");
  expect(id(nextNavItem(items, items[1]!, "ArrowUp"))).toBe("a");
  expect(id(nextNavItem(items, items[0]!, "ArrowUp"))).toBe("a");
  expect(id(nextNavItem(items, null, "ArrowDown"))).toBe("a");
  expect(id(nextNavItem(items, items[1]!, "Home"))).toBe("a");
  expect(id(nextNavItem(items, items[1]!, "End"))).toBe("c");
  expect(nextNavItem(items, items[1]!, "Tab")).toBeNull();
  expect(nextNavItem([], null, "ArrowDown")).toBeNull();
});

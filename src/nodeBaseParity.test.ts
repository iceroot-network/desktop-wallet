// The Rust node address check and networks.ts must accept and refuse the same addresses.
// Kept apart from config.test.ts, whose test count the production workflow pins.

import { expect, test } from "vitest";
import { INVALID_NODE_BASES, VALID_NODE_BASES, validNodeBase } from "./networks";
import rustText from "../src-tauri/src/lib.rs?raw";

test("the Rust node address check reads the same addresses as networks.ts", () => {
  // The same fixtures as networks.test.ts; each is also a literal in the Rust test, so the two
  // checks cannot drift apart without one of these tests failing.
  for (const base of [...VALID_NODE_BASES, ...INVALID_NODE_BASES]) {
    expect(rustText, base).toContain(`"${base}"`);
  }
  for (const base of VALID_NODE_BASES) expect(validNodeBase(base), base).toBe(true);
  for (const base of INVALID_NODE_BASES) expect(validNodeBase(base), base).toBe(false);
  expect(rustText).toContain("fn validate_node_base(base: &str) -> bool");
  expect(rustText).toContain("const PROBE_TARGETS: [&str; 5]");
});

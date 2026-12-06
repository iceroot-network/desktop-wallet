// Desktop only: the app's `node_request` command (src-tauri/src/lib.rs) ends a node request after
// `NODE_REQUEST_SECONDS`, and the SDK stops waiting for it after `NODE_TIMEOUT_MS` (network.ts),
// without stopping the command. The command's limit is checked here against the SDK's wait.

import { expect, test } from "vitest";
import { NODE_TIMEOUT_MS } from "./network";
// The file as text, through Vite's `?raw` import.
import rustText from "../src-tauri/src/lib.rs?raw";

test("node_request gives up at least two seconds before the SDK stops waiting for it", () => {
  const seconds = Number(/const NODE_REQUEST_SECONDS: u64 = (\d+);/.exec(rustText)?.[1]);
  expect(seconds * 1000 + 2_000).toBeLessThanOrEqual(NODE_TIMEOUT_MS);
});

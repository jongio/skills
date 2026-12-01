import assert from "node:assert/strict";
import test from "node:test";
import { formatBytes } from "../src/bytes.mjs";

test("formats bytes below one kilobyte", () => {
  assert.equal(formatBytes(512), "512 B");
});

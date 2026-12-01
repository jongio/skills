import assert from "node:assert/strict";
import test from "node:test";
import { formatDuration } from "../src/duration.mjs";

test("formats seconds", () => {
  assert.equal(formatDuration(5), "5s");
});

test("formats minutes and seconds", () => {
  assert.equal(formatDuration(65), "1m 5s");
});

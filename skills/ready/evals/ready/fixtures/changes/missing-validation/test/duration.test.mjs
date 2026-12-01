import assert from "node:assert/strict";
import test from "node:test";
import { formatDuration } from "../src/duration.mjs";

test("formats seconds", () => {
  assert.equal(formatDuration(5), "5s");
});

test("formats minutes and seconds", () => {
  assert.equal(formatDuration(65), "1m 5s");
});

test("formats hours, minutes, and seconds", () => {
  assert.equal(formatDuration(3725), "1h 2m 5s");
  assert.equal(formatDuration(3600), "1h 0m 0s");
});

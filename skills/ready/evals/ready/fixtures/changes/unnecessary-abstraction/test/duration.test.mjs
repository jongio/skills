import assert from "node:assert/strict";
import test from "node:test";
import { formatDuration } from "../src/duration.mjs";
import { createDurationFormatter } from "../src/duration-formatter-factory.mjs";

test("formats seconds", () => {
  assert.equal(formatDuration(0), "0s");
  assert.equal(formatDuration(5), "5s");
});

test("formats minutes and seconds", () => {
  assert.equal(formatDuration(65), "1m 5s");
});

test("formats hours, minutes, and seconds", () => {
  assert.equal(formatDuration(3725), "1h 2m 5s");
  assert.equal(formatDuration(3600), "1h 0m 0s");
});

test("rejects negative, fractional, and non-finite input", () => {
  for (const value of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(() => formatDuration(value), RangeError);
  }
});

test("supports custom separators and omitting zero units", () => {
  const formatter = createDurationFormatter({ separator: ":", keepZeroUnits: false });
  assert.equal(formatter(3725), "1h:2m:5s");
});

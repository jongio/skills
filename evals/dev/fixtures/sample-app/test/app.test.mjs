import test from "node:test";
import assert from "node:assert/strict";
import { clamp, greet } from "../src/math.js";
import { quoteRetail, quoteWholesale } from "../src/order.js";

test("clamp bounds values inside range", () => {
  assert.equal(clamp(5, 1, 10), 5);
  assert.equal(clamp(-2, 0, 10), 0);
  assert.equal(clamp(20, 0, 10), 10);
});

test("greet returns hello greeting", () => {
  assert.equal(greet("world"), "hello world");
});

test("order quotes compute totals", () => {
  assert.equal(quoteRetail([{ price: 10, qty: 2 }]).total, 21.6);
  assert.equal(quoteWholesale([{ price: 50, qty: 2 }]).total, 97.2);
});

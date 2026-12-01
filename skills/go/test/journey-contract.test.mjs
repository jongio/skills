import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const readSkill = async (name) =>
  (await readFile(new URL(`../../${name}/SKILL.md`, import.meta.url), "utf8")).replace(/\s+/g, " ");
const [go, doctor, pr, refactor] = await Promise.all(
  ["go", "test-doctor", "pr", "refactor"].map(readSkill),
);

// These synthetic scenarios protect instruction wiring, not observed agent behavior.
test("two green entry points with incompatible approval order require one intended contract", () => {
  assert.match(go, /Map affected journeys, equivalent entry points, their shared behavior owner/);
  assert.match(go, /Keep equivalent entry points consistent, including approvals, cancellation, retries, and recovery/);
  assert.match(doctor, /one independently established intended contract, not separate expectations copied from each implementation/);
  assert.match(doctor, /approval ordering and information/);
  assert.match(pr, /Check equivalent user journeys/);
});

test("justified native UI and authentication differences do not require identical surfaces", () => {
  assert.match(go, /Justify intended differences between entry points and disclose capability gaps/);
  assert.match(go, /A local check cannot prove cross-host behavior; report missing host evidence/);
  assert.match(doctor, /Allow justified capability, native UI, and authentication-adapter differences/);
  assert.match(doctor, /do not require identical pixels or duplicate every E2E/);
});

test("a narrow audit reports an unverified sibling gap without authorizing edits", () => {
  assert.match(doctor, /Impacted sibling paths outside the authorized audit scope remain unverified gaps/);
  assert.match(doctor, /report them without expanding edits or claiming parity/);
  assert.match(go, /host-specific test needs\. Do not expand scope/);
});

test("direct PR invocation checks applicable evidence without requiring a go handoff", () => {
  assert.match(pr, /including direct `pr` use/);
  assert.match(pr, /Reuse matching `go` or Test Doctor evidence; otherwise invoke `test-doctor` on the touched scope, fix material test gaps, and run code review/);
  assert.match(pr, /same worktree, base, changeset, and scope/);
  assert.match(pr, /pinned to the full PR head/);
});

test("refactor distinguishes observed divergence from an approved behavior correction", () => {
  assert.match(refactor, /Journey divergence is a product-behavior decision/);
  assert.match(refactor, /neither silently harmonize it nor call accidental drift an established product contract/);
  assert.match(refactor, /Record it separately for behavior correction/);
  assert.match(refactor, /without making unrelated fixes prerequisites/);
});

test("go, Test Doctor, and PR retain distinct discovery, verification, and delivery ownership", () => {
  assert.ok(go.indexOf("Map affected journeys") < go.indexOf("Run `test-doctor fix`"));
  assert.match(go, /`pr` owns documentation checks, commit, publication, reviews, CI, and merge\. Do not repeat those stages/);
  assert.match(go, /duplication/);
  assert.match(doctor, /real adapter integration seams/);
  assert.match(doctor, /denial\/cancel, retries\/idempotency\/recovery, and durable or partial results/);
  assert.match(doctor, /Do not mock the behavior under test/);
  assert.match(pr, /Reuse matching `go` or Test Doctor evidence/);
});

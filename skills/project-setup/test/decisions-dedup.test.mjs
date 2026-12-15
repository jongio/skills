import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

import {
  checkDecisionBeforeAsking,
  claimPendingDecision,
  listDecisions,
  migrateProjectDb,
  resolveDecision,
  revokeDecision,
  setConfigEntries,
  supersedeDecision,
  validateAskUserSchema,
} from "../scripts/project-state.mjs";

const T0 = () => "2026-12-15T20:00:00.000Z";
const T1 = () => "2026-12-15T20:00:53.000Z";
const T_FUTURE = () => "2026-12-20T00:00:00.000Z";

function openMigratedDb() {
  const db = new DatabaseSync(":memory:");
  migrateProjectDb(db, { now: T0 });
  return db;
}

test("previously answered in-scope decision is reused without re-asking; expired, revoked, or superseded decisions are not", () => {
  const db = openMigratedDb();
  try {
    setConfigEntries(db, { delivery_mode: "pr" }, { now: T0 });

    // Step 1: project_config hit short-circuits before asking
    const fromCfg = checkDecisionBeforeAsking(
      db,
      { target_repo: "example-org/sample-app", scope_key: "delivery", approval_scope: "project", config_key: "delivery_mode" },
      { now: T0 },
    );
    assert.equal(fromCfg.outcome, "reuse_config");
    assert.equal(fromCfg.value, "pr");

    // Claim and resolve a repo-scoped decision with expiration
    const claimed = claimPendingDecision(
      db,
      {
        id: "D-100",
        queue_item_id: "Q-01",
        target_repo: "example-org/sample-app",
        scope_key: "ui:theme-tokens",
        approval_scope: "repo",
        owner_session_id: "coord-1",
        requesting_session_id: "worker-1",
        question: "Use Primer semantic tokens for badges?",
        expires_at: "2026-12-18T00:00:00.000Z",
      },
      { now: T0 },
    );
    assert.equal(claimed.claimed, true);

    resolveDecision(
      db,
      {
        id: "D-100",
        decision: "Use Primer semantic tokens",
        rationale: "Matches design system ADR-04",
      },
      { now: T0 },
    );

    // Before expiration -> reused without re-asking
    const reused = checkDecisionBeforeAsking(
      db,
      { target_repo: "example-org/sample-app", scope_key: "ui:theme-tokens", approval_scope: "repo" },
      { now: T1 },
    );
    assert.equal(reused.outcome, "reuse_confirmed");
    assert.equal(reused.decision.id, "D-100");
    assert.equal(reused.decision.decision, "Use Primer semantic tokens");

    // After expiration -> must ask again
    const expired = checkDecisionBeforeAsking(
      db,
      { target_repo: "example-org/sample-app", scope_key: "ui:theme-tokens", approval_scope: "repo" },
      { now: T_FUTURE },
    );
    assert.equal(expired.outcome, "ask_required");
    assert.deepEqual(expired.expiredMatches, ["D-100"]);

    // Revoking immediately prevents reuse even before expiration
    revokeDecision(db, { id: "D-100", rationale: "User changed design direction" }, { now: T1 });
    const afterRevoke = checkDecisionBeforeAsking(
      db,
      { target_repo: "example-org/sample-app", scope_key: "ui:theme-tokens", approval_scope: "repo" },
      { now: T1 },
    );
    assert.equal(afterRevoke.outcome, "ask_required");
  } finally {
    db.close();
  }
});

test("concurrent coordinator and child requests 53 seconds apart deduplicate to a single owner with zero duplicate cards", () => {
  const db = openMigratedDb();
  try {
    // Worker opens request first with live request_id
    const workerClaim = claimPendingDecision(
      db,
      {
        id: "D-200",
        queue_item_id: "Q-05",
        target_repo: "example-org/sample-app",
        scope_key: "release:channel",
        approval_scope: "release",
        owner_session_id: "worker-5",
        requesting_session_id: "worker-5",
        request_id: "req-live-5",
        question: "Publish to beta or stable channel?",
      },
      { now: T0 },
    );
    assert.equal(workerClaim.claimed, true);

    // 53 seconds later, coordinator attempts to ask the same question
    const liveSessions = [
      { id: "worker-5", awaiting_input: { request_id: "req-live-5", prompt: "Publish to beta or stable?" } },
    ];
    const coordAttempt = claimPendingDecision(
      db,
      {
        queue_item_id: "Q-05",
        target_repo: "example-org/sample-app",
        scope_key: "release:channel",
        approval_scope: "release",
        owner_session_id: "coord-1",
        requesting_session_id: "coord-1",
        question: "Which release channel should we publish to?",
      },
      { now: T1, sessions: liveSessions },
    );
    assert.equal(coordAttempt.claimed, false);
    assert.equal(coordAttempt.duplicate, true);
    assert.equal(coordAttempt.outcome, "duplicate_pending");
    assert.equal(coordAttempt.owner_session_id, "worker-5");
    assert.equal(coordAttempt.request_id, "req-live-5");
    assert.equal(listDecisions(db, { status: "pending" }).length, 1);

    // Stale or omitted request_id resolution fails closed on request-backed decisions
    assert.throws(
      () => resolveDecision(db, { id: "D-200", decision: "beta" }, { now: T1 }),
      (err) => err.code === "STALE_REQUEST_ID",
    );
    assert.throws(
      () =>
        resolveDecision(
          db,
          { id: "D-200", decision: "beta", expected_request_id: "req-stale-old" },
          { now: T1 },
        ),
      (err) => err.code === "STALE_REQUEST_ID",
    );

    // Matching request_id resolves cleanly
    const resolved = resolveDecision(
      db,
      { id: "D-200", decision: "beta", rationale: "User selected beta", expected_request_id: "req-live-5" },
      { now: T1, sessions: liveSessions },
    );
    assert.equal(resolved.decision.status, "resolved");
  } finally {
    db.close();
  }
});

test("strict constraints and task identity prevent narrow approvals from authorizing broader work", () => {
  const db = openMigratedDb();
  try {
    const claimed = claimPendingDecision(
      db,
      {
        id: "D-STRICT",
        queue_item_id: "Q-01",
        target_repo: "example-org/sample-app",
        scope_key: "deploy:target",
        approval_scope: "task",
        constraints: { env: "staging" },
        question: "Deploy Q-01 to staging?",
      },
      { now: T0 },
    );
    resolveDecision(db, { id: claimed.decision.id, decision: "approved" }, { now: T0 });

    // Broader query with empty constraints must NOT reuse narrow { env: "staging" } approval
    assert.equal(
      checkDecisionBeforeAsking(
        db,
        { queue_item_id: "Q-01", target_repo: "example-org/sample-app", scope_key: "deploy:target", approval_scope: "task" },
        { now: T1 },
      ).outcome,
      "ask_required",
    );
    // Missing queue_item_id on task-scoped query must NOT act as wildcard
    assert.equal(
      checkDecisionBeforeAsking(
        db,
        { target_repo: "example-org/sample-app", scope_key: "deploy:target", approval_scope: "task", constraints: { env: "staging" } },
        { now: T1 },
      ).outcome,
      "ask_required",
    );
    // Exact task + exact constraints reuses cleanly
    assert.equal(
      checkDecisionBeforeAsking(
        db,
        { queue_item_id: "Q-01", target_repo: "example-org/sample-app", scope_key: "deploy:target", approval_scope: "task", constraints: { env: "staging" } },
        { now: T1 },
      ).outcome,
      "reuse_confirmed",
    );
    // Malformed expires_at rejected fail-closed
    assert.throws(
      () =>
        claimPendingDecision(
          db,
          { target_repo: "example-org/sample-app", scope_key: "bad:exp", approval_scope: "repo", question: "Test?", expires_at: "not-a-date" },
          { now: T0 },
        ),
      (err) => err.code === "INVALID_EXPIRES_AT",
    );
  } finally {
    db.close();
  }
});

test("overlapping questions with different approval scopes remain distinct and never silently escalate authorization", () => {
  const db = openMigratedDb();
  try {
    // Task-scoped approval for cleaning up local fixtures
    const taskClaim = claimPendingDecision(
      db,
      {
        id: "D-301",
        queue_item_id: "Q-07",
        target_repo: "example-org/sample-app",
        scope_key: "storage:cache-reset",
        approval_scope: "task",
        question: "Reset local test cache for Q-07?",
      },
      { now: T0 },
    );
    resolveDecision(db, { id: taskClaim.decision.id, decision: "approved", rationale: "Safe local cache reset" }, { now: T0 });

    // Destructive approval on the exact same repo & scope_key MUST NOT reuse task-scoped approval
    const destructiveCheck = checkDecisionBeforeAsking(
      db,
      {
        queue_item_id: "Q-07",
        target_repo: "example-org/sample-app",
        scope_key: "storage:cache-reset",
        approval_scope: "destructive",
      },
      { now: T1 },
    );
    assert.equal(destructiveCheck.outcome, "ask_required");

    // Another repo with same scope_key and repo scope MUST NOT reuse example-org/sample-app approval
    const repoClaim = claimPendingDecision(
      db,
      {
        id: "D-302",
        target_repo: "example-org/sample-app",
        scope_key: "ci:auto-merge",
        approval_scope: "repo",
        question: "Enable auto-merge in sample-app?",
      },
      { now: T0 },
    );
    resolveDecision(db, { id: repoClaim.decision.id, decision: "yes" }, { now: T0 });

    const otherRepo = checkDecisionBeforeAsking(
      db,
      {
        target_repo: "example-org/other-service",
        scope_key: "ci:auto-merge",
        approval_scope: "repo",
      },
      { now: T1 },
    );
    assert.equal(otherRepo.outcome, "ask_required");

    // Superseding a resolved decision retires the old one cleanly
    const superseded = supersedeDecision(
      db,
      { id: "D-302", superseded_by: "D-303", rationale: "Replaced by stricter release gate" },
      { now: T1 },
    );
    assert.equal(superseded.decision.status, "superseded");
    assert.equal(superseded.decision.superseded_by, "D-303");
    assert.equal(
      checkDecisionBeforeAsking(
        db,
        { target_repo: "example-org/sample-app", scope_key: "ci:auto-merge", approval_scope: "repo" },
        { now: T1 },
      ).outcome,
      "ask_required",
    );
  } finally {
    db.close();
  }
});

test("stale pending child request withdrawn from live snapshot is retired on new claim instead of blocking forever", () => {
  const db = openMigratedDb();
  try {
    claimPendingDecision(
      db,
      {
        id: "D-400",
        queue_item_id: "Q-09",
        target_repo: "example-org/sample-app",
        scope_key: "api:versioning",
        approval_scope: "repo",
        owner_session_id: "worker-old",
        requesting_session_id: "worker-old",
        request_id: "req-dead-9",
        question: "Bump API to v2?",
      },
      { now: T0 },
    );

    // Live snapshot shows worker-old is no longer awaiting req-dead-9
    const freshClaim = claimPendingDecision(
      db,
      {
        id: "D-401",
        queue_item_id: "Q-09",
        target_repo: "example-org/sample-app",
        scope_key: "api:versioning",
        approval_scope: "repo",
        owner_session_id: "coord-1",
        requesting_session_id: "coord-1",
        question: "Bump API to v2?",
      },
      { now: T1, sessions: [{ id: "worker-old", awaiting_input: null }] },
    );
    assert.equal(freshClaim.claimed, true);
    assert.equal(freshClaim.decision.id, "D-401");

    const oldRow = db.prepare("SELECT status FROM project_decisions WHERE id = 'D-400'").get();
    assert.equal(oldRow.status, "revoked");
  } finally {
    db.close();
  }
});

test("validateAskUserSchema enforces self-contained field titles, descriptions, no passive defaults, and no secrets", () => {
  const valid = validateAskUserSchema({
    message: "Choose release strategy for example-org/sample-app Q-12.",
    requestedSchema: {
      properties: {
        strategy: {
          type: "string",
          title: "example-org/sample-app (Q-12): Choose schema rollout strategy",
          description: "Blocks Q-12 merge; dual-write preserves rollback safety while cutover breaks older workers.",
          enum: ["Dual-write migration (recommended)", "Direct cutover"],
          default: "Dual-write migration (recommended)",
        },
      },
    },
  });
  assert.equal(valid.valid, true);
  assert.deepEqual(valid.issues, []);

  const invalid = validateAskUserSchema({
    message: "Please answer.",
    requestedSchema: {
      properties: {
        action: {
          type: "string",
          title: "Action",
          description: "Pick one",
          default: "Skip for now",
        },
      },
    },
  });
  assert.equal(invalid.valid, false);
  assert.ok(invalid.issues.some((i) => i.includes("provenance context")));
  assert.ok(invalid.issues.some((i) => i.includes("self-contained")));
  assert.ok(invalid.issues.some((i) => i.includes("passive fallback default")));

  const secretPayload = validateAskUserSchema({
    message: "Use token ghp_1234567890abcdefghij1234567890?",
    requestedSchema: {
      properties: {
        confirm: {
          type: "boolean",
          title: "example-org/sample-app (Q-12): Confirm publish target",
          description: "Blocks release publish for sample-app v2.0.0; confirms staging target.",
        },
      },
    },
  });
  assert.equal(secretPayload.valid, false);
  assert.ok(secretPayload.issues.some((i) => i.includes("secret")));
});

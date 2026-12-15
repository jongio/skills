# Decision Persistence, Question Ownership, and Deduplication

Use the durable `project_decisions` ledger (`scripts/project-state.mjs`) so
confirmed user decisions survive compactions, model changes, and restarts, and
so a coordinator and child never open overlapping questions on the same topic.

## 5-Step Pre-Question Checklist

Before calling `ask_user`, check these five sources in order:

1. **Existing `project_config`:** Reuse confirmed delivery, review, push,
   concurrency, and accepted unverified UI platform settings.
2. **Previously confirmed `project_decisions`:** Run `decision-check` for
   `(target_repo, scope_key, approval_scope)`. Reuse a `resolved` decision
   only when it is not expired, not revoked or superseded, matches the exact
   `approval_scope` and `constraints_json`, and stays inside its original
   scope. Never infer new authorization from prior actions.
3. **Existing `pending` questions:** Check `project_decisions` (`status =
   'pending'`) and live `get_sessions_status` (`awaiting_input`). Reuse an
   open pending request rather than opening a second prompt.
4. **Relevant session history:** Check Project Memory and `session_store_sql`
   for prior non-secret paths or settled design choices.
5. **Repository instructions and docs:** Check `AGENTS.md`, `CLAUDE.md`, ADRs,
   and `repo_standards_digest` in `project_config`; follow clear repo
   standards instead of interrupting the user.

## Single-Owner Model for Pending Questions

- **Coordinator is the authoritative writer:** Session SQLite is per-session,
  so the coordinating Project primary owns all reads/writes to
  `project_decisions` (`decision-claim`, `decision-resolve`). Workers check
  confirmed config/decisions passed in kickoff, Project Memory, and repo docs
  before calling `ask_user`, and never write into a separate child decision
  table.
- Every pending decision has **one owner** (`owner_session_id`) recorded by
  the coordinator via `decision-claim` before prompting or relaying.
- **Child asked first:** When a child is already paused on `awaiting_input`
  with a live `request_id`, claim the decision with that child's `request_id`
  and call `relay_session_input` preserving the exact `request_id` (or answer
  directly via `answer_session_input` if an already-confirmed in-scope
  decision covers it). Never open a parallel coordinator `ask_user` for the
  same `(target_repo, scope_key, approval_scope)`.
- **Coordinator asked first:** When the coordinator already owns a `pending`
  decision for `(target_repo, scope_key, approval_scope)` and a child later
  pauses on the same question, do not relay a second card; wait for the
  coordinator's single prompt to resolve, record `decision-resolve`, then
  answer the waiting child via `answer_session_input`.
- **Approval scope separation:** `approval_scope` (`task`, `repo`, `project`,
  `release`, `destructive`) is part of the decision identity. A `task`-scoped
  or `repo`-scoped decision never satisfies a `release` or `destructive`
  request on the same topic.
- **Stale request rejection:** Verify the child's live `request_id` before
  relaying or resolving (`expected_request_id` guard in `decision-resolve`).
  Mark withdrawn or replaced requests `revoked` or `superseded` so stale
  responses are never applied.
- **Grouping:** After draining all independent autonomous work, group
  genuinely related coordinator-owned decisions into one `ask_user` form with
  distinct self-contained fields.

## Self-Contained `ask_user` Field Rules

Run `validate-ask-user` (or enforce these exact rules) on every form:

- **Title:** Include `<repo | task ID | session>: <specific decision>` in
  every field `title` (never a bare label like `"Action"` or `"Confirm"`).
- **Description:** Explain the decision, what is blocked, and choice impact in
  each field's `description`; never rely on top-level `ask_user.message` being
  visible in pinned UI cards.
- **Defaults:** Never put passive fallback strings (`"Skip"`, `"Defer"`,
  `"Later"`, `"Ignore"`, `"N/A"`, `"Continue anyway"`) as `default` on a
  freeform text field (UI labels `default` as `(Recommended)`).
- **Recommendations:** Recommend an option only when backed by evidence,
  preferring durable root-cause fixes over shortcuts.
- **No suppression:** Reserve questions for real product, design, scope,
  permission, destructive-action, and approval decisions, and never suppress a
  genuine unanswered question, including in `autopilot` mode.

## Confidentiality

Never persist secrets, credentials, access tokens, private keys, or sensitive
release credentials in `project_decisions`, `project_config`, Project Memory,
or workflow instructions (`assertNoSecrets` rejects them fail-closed).

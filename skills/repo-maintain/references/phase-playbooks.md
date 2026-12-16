# Phase Playbooks, Worktree Lifecycle & Failure Isolation

## 1. Phase 0 SHA-Receipt Schema & Invalidation Rules

Store per-repository maintenance receipts outside Git at `~/.copilot/repo-maintain/<owner>__<repo>.json` (or `--state-dir <dir>`):

```json
{
  "repo": "example-org/service-api",
  "defaultBranch": "main",
  "lastMaintainSha": "a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2",
  "healthScore": 94,
  "grade": "A",
  "dimensions": {
    "ci": 20,
    "coverage": 18,
    "deps": 15,
    "secops": 15,
    "docs": 10,
    "skillsEvals": 10,
    "backlog": 6
  },
  "timestamp": "2026-11-09T20:00:00.000Z",
  "phasesRun": ["governance", "deps", "secops", "refactor", "coverage", "docs", "skills", "evals"],
  "prNumber": 142,
  "mergedSha": "f6e5d4c3b2a1f6e5d4c3b2a1f6e5d4c3b2a1f6e5"
}
```

### Fast No-Op Gate vs. Invalidation

Exit early with `fast no-op: HEAD unchanged and healthy` **only** when all five conditions hold:
1. `receipt.lastMaintainSha == <defaultBranch HEAD SHA>`.
2. `0` new Dependabot/GitHub security advisories since `receipt.timestamp`.
3. `0` failing workflow runs on `<defaultBranch>` for `HEAD`.
4. `0` untriaged external issues or PRs updated since `receipt.timestamp`.
5. Neither `--force` nor an explicit `--stages <csv>` override was requested.

If any condition fails (or if `receipt.phasesRun` is missing or omits any required phase), record the invalidation reason and proceed with the maintenance pass. When writing a receipt via `node <skill-dir>/scripts/repo-maintain.mjs write-receipt --repo <owner/repo> --json '<payload>'`, always include `phasesRun` (only phases actually executed or skipped because their target repository surface is absent-never count phases excluded by `--stages`, which must set `partialRun: true`) and `skillsEvalsApplicable` (`false` only when the repository has no `skills/`, `evals/`, `.vally.yaml`, or `*.prompt.md` files); omitting `phasesRun` marks `partialRun: true` so the next full pass will not skip unperformed audits.

## 2. Worktree & Rolling Branch Lifecycle (`repo-maintain/automated`)

- **Never mutate the active checkout:** Resolve the external worktree root from `.github/repo-maintain.json#worktreeRoot` or the host's configured external worktree directory (`<worktree-root>/<repo>/repo-maintain-automated`).
- **Base synchronization & manual-commit guard:** Fetch `origin/<defaultBranch>` and inspect any existing local or remote `repo-maintain/automated` branch (`origin/<defaultBranch>..repo-maintain/automated` and `origin/<defaultBranch>..origin/repo-maintain/automated`) **before** any reset or rebase, regardless of whether a PR is currently open:
  - **Unmerged manual commits present (with or without an open PR):** If any unmerged commit on local or remote `repo-maintain/automated` lacks an automated maintenance prefix (`chore(repo-maintain):`, `chore(deps):`, `fix(repo-maintain):`, `refactor(repo-maintain):`, `test(repo-maintain):`, `docs(repo-maintain):`), do **not** reset or force-overwrite; pause and escalate to `Needs My Attention`.
  - **No unmerged commits (or branch absent) and no open PR:** Create or reset `repo-maintain/automated` to `origin/<defaultBranch>`.
  - **Only automated maintenance commits present:** Rebase onto `origin/<defaultBranch>` and reuse the existing open PR number (or open a new consolidated PR when none is open).

## 3. Phases 1-6 Execution, Skip Gates & Phase-Scoped Rollback

Each phase runs against the isolated worktree, verifies its changes with the repository's native test/lint commands, and creates at most **one** atomic commit when files change:

| Phase | Specialist Skills | Skip Gate | Required Verification | Atomic Commit Message |
| --- | --- | --- | --- | --- |
| **1. Governance, Naming CI Gate & Runtime Parity** | `repo-ready` + `ci-doctor` | Only when excluded by `--stages` | `actionlint` / workflow YAML check + runtime version parity + PR CI naming-gate check | `chore(repo-maintain): align repo governance, workflows, and runtime parity` |
| **2. Dependencies & Companion Syncs** | `deps-doctor` | No dependency manifests or workflows present | Lockfile integrity + full build & test suite + license compatibility check | `chore(deps): apply vetted dependency updates` |
| **3. Security & Stealth Audit** | `secops-doctor` | Only when excluded by `--stages` | Build + security regression tests + Stealth Mode redaction check on public repos | `fix(repo-maintain): harden input validation and configuration defaults` |
| **4. Idiomatic Refactoring & Naming Hygiene** | `refactor` + `naming-audit` | Only Level 3 candidates found (file `[Refactor L3]` issue with rename map instead) | `scripts/repo-maintain.mjs naming-audit` (0 new violations; targeted L1-2 cleared; deferred L3 tracked in `baseline` or `[Refactor L3]`) + full unit/integration test suite | `refactor(repo-maintain): apply verified level 1-2 cleanups` |
| **5. Coverage & Runtime Quality** | `test-doctor` | No executable code/test runner | Coverage runner (`>= coverageThreshold%` on touched files) + optional Playwright console gate | `test(repo-maintain): close branch and diff coverage gaps` |
| **6. Docs, Skills & Evals** | `doc-doctor` + `skill-doctor` + `eval-doctor` | Skip `skill-doctor` if no `skills/`; skip `eval-doctor` if no `evals/` or `.vally.yaml` | Link check + `vally skill lint` + `vally lint --strict` + deterministic skill tests | `docs(repo-maintain): sync documentation, skills, and eval suites` |

### Phase-Scoped Failure Rollback (2-Attempt Cap)

If a phase's verification command fails after at most **2 bounded repair attempts**:
1. Reset **only** that phase's staged and unstaged working-tree changes (`git reset --hard <pre-phase-sha> && git clean -fd`) back to the previous phase's verified commit SHA.
2. Record the failed phase (`failedPhases`), command output summary, and root cause under `Needs My Attention` so an incomplete run is never cached as a clean fast no-op.
3. Continue executing subsequent independent phases so one broken refactor or doc step never blocks vetted security fixes, dependency updates, or coverage additions.

## 4. Dependabot / Renovate Companion Sync Matrix

Inspect open dependency bot PRs during Phase 2:

| Dependency PR Condition | Action |
| --- | --- |
| Fails only on mechanical companion sync (`RequiredAzdVersion` constant, Go toolchain floor in `go.mod`/workflows for `govulncheck`, or lockstep `github/codeql-action/*` 40-char SHA pins) | Apply companion sync commit on the PR branch (or fold into `repo-maintain/automated`), verify local tests + GitHub Actions CI pass (`MERGEABLE`/`CLEAN`), and auto-merge via `pr --merge=auto --no-copilot` (`--match-head-commit`). |
| Introduces a `GPL`/`AGPL`/`SSPL` copyleft transitive license in an `MIT`/`Apache-2.0`/`BSD` repository | Do **not** merge. Block and escalate under `Needs My Attention`. |
| Semver-major upgrade with breaking public API or config changes that cannot be fixed forward mechanically | Do **not** auto-merge. Escalate under `Needs My Attention` with migration impact summary. |
| Release age is younger than `cooldownDays` (`7` days default) and is **not** a CISA KEV active-exploitation patch without an older safe version | Hold / defer until the release age window passes. |

## 5. Naming Hygiene & Terminology Drift Auditing

Declare repository naming rules under `.github/repo-maintain.json#namingHygiene` or standalone `.github/naming-hygiene.json`:

```json
{
  "namingHygiene": {
    "excludePaths": ["docs/archive/**"],
    "bannedTerms": [
      {
        "id": "legacy-term",
        "pattern": "legacy_term",
        "replacement": "canonical_term",
        "wholeWord": true,
        "excludePaths": ["migrations/**"],
        "allowlist": ["legacy_term_migration_note"]
      }
    ],
    "brandGuard": [
      {
        "id": "sample-brand",
        "pattern": "SampleBrand",
        "allowedPaths": ["config/brand/**", "README.md"],
        "replacement": "config.brandName"
      }
    ],
    "parityRules": [
      {
        "id": "client-screens",
        "directories": ["clients/ios/screens", "clients/android/screens"],
        "stripExtensions": true,
        "stripSuffixes": ["View", "Screen"],
        "caseInsensitive": true
      }
    ],
    "baseline": [
      {
        "file": "src/api/routes.ts",
        "ruleId": "old-route",
        "issue": "#42",
        "reason": "Deferred Level 3 contract rename tracked in [Refactor L3]"
      }
    ]
  }
}
```

### Deterministic Audit & Per-PR CI Gate

- Run `node <skill-dir>/scripts/repo-maintain.mjs naming-audit --cwd .` during Phase 4 (and verify `ciGateConfigured` during Phase 1). The scanner respects `.gitignore` via `git ls-files`, skips binary files and symlinks outside the repository root, auto-excludes its own config file to prevent self-matches, rejects unsafe backtracking regexes, scans full text lines up to the 2 MiB file cap, and exits `1` whenever unbaselined violations exist.
- **Per-PR CI enforcement on fresh runners:** Because `<skill-dir>` exists only in the agent environment, recommend wiring a pull-request job step in `.github/workflows/*.yml` (triggered on `pull_request` / `merge_group` without `continue-on-error: true` or `|| true`) that runs either the repository's committed deterministic naming script (declared in `namingHygiene.checkCommand`, e.g., `node scripts/check-naming.mjs`) or a pinned, vendored copy of `repo-maintain.mjs` invoked with `naming-audit --require-config` (failing closed if a PR removes the config file).
- **Deferred Level 3 baseline & Phase 4 verification:** Reviewed, issue-tracked Level 3 findings may be recorded in `namingHygiene.baseline` (`file`, `ruleId`, optional `matched`, `line`, `count` defaulting to `1`, `issue`, `reason`) so CI and Phase 4 block any new drift (including extra occurrences in the same file) without failing on tracked migration debt. When pre-existing Level 3 findings are not yet baselined, verify Phase 4 by confirming all targeted Level 1-2 findings are eliminated with zero new violations so clean Level 1-2 commits are never rolled back by deferred Level 3 items.
- **Compatibility-impact rename classification:**
  - **Level 1-2 (Direct Greenfield Rename):** Strictly internal, non-exported identifiers (local variables, private helpers, internal comments/docs) with zero public API, CLI, environment-variable, HTTP route, serialized wire-format, or schema impact. Rename directly without compatibility shims and verify with tests.
  - **Level 3 (`[Refactor L3]` Tracking Issue):** Cross-module, cross-platform, or externally observable contract renames (public exports, routes, CLI flags, env flags, schemas, bundle IDs). Never make unapproved breaking renames; file or update a deduplicated `[Refactor L3]` / naming-audit tracking issue containing a concrete `old -> new` rename map and affected files.

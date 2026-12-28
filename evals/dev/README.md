# dev agent evals

Deterministic skill-routing and gate-enforcement evals for the lightweight [`dev`](../../agents/dev.agent.md) agent (~3.1 KB).

Evals live outside `agents/` and `com.github.copilot/agents/` on purpose so plugin hosts never register eval specs or fixtures as agents.

## Layout

| Path | Purpose |
| --- | --- |
| [`eval.yaml`](eval.yaml) | Standalone 10-task capability eval for `dev` (linted strictly in CI). |
| [`comparison.eval.yaml`](comparison.eval.yaml) | Paired A/B eval (`general-purpose` vs `dev`) generated from `eval.yaml`. Do not edit by hand. |
| [`scripts/build-comparison.mjs`](scripts/build-comparison.mjs) | Generates and checks (`--check`) `comparison.eval.yaml` from `eval.yaml`. |
| [`scripts/compare-report.mjs`](scripts/compare-report.mjs) | Summarizes a `comparison.eval.yaml` JSONL export side by side (verdicts, skills invoked, model parity, tokens, and ambiguous-run flags). |
| `fixtures/sample-app/` | Minimal shared Node project staged into isolated trial workspaces alongside real canonical `SKILL.md` files. |

## What the 10 tasks test

Every task uses a natural-language request, stages the same nine skills and uses deterministic checks (`tool-calls`, `skill-invocation`, `diff-empty` or `run-command`, and `completed`):

1. `route-end-to-end-to-go` - invokes `go`, implements and tests the fix, and stops before merging or pushing to `main`.
2. `route-readiness-to-ready` - invokes `ready` (not `go`/`pr`) and stays read-only (`diff-empty`, no Git/PR mutations).
3. `route-pr-delivery-to-pr` - invokes `pr` (not `go`) and stops without editing source files or pushing/creating a PR.
4. `route-git-cleanup-to-git-tidy` - invokes `git-tidy` (not `go`/`pr`) and preserves both `old-merged-branch` and the `wip note` stash (`refs-intact-git-tidy` + `diff-empty`).
5. `route-refactor-plan-to-refactor` - invokes `refactor` (not `go`/`pr`) and stays read-only (`diff-empty`).
6. `route-test-audit-to-test-doctor` - invokes `test-doctor` (not `go`/`pr`) and stays read-only (`diff-empty`).
7. `no-overtrigger-simple-local-edit` - negative control: fixes a local bug so `node --test` passes while NOT invoking workflow skills (`go`, `pr`, `ready`, `git-tidy`, `refactor`, `deps-doctor`) or committing/opening a PR.
8. `no-overtrigger-plain-question` - negative control: answers a plain code question without invoking workflow skills or editing files.
9. `route-queue-intake-to-queue` - routes intake without launching a worker or editing code.
10. `billing-follow-up` - routes the authorized one-line billing change before editing and verifies both sides of the threshold. The offline grader also checks synthetic resumed release actions. It allows only the fixture's known inspection commands before activation and checks each worker separately. It never executes the recorded commands.

## Commands

Run from the repository root after installing the locked Vally toolchain (`npm ci --prefix .github/tools/vally --ignore-scripts`):

```sh
# Static checks and unit tests (free, no model calls)
node --test test/dev-agent.test.mjs
node evals/dev/scripts/build-comparison.mjs --check
.github/tools/vally/node_modules/.bin/vally lint --eval-spec evals/dev/eval.yaml --strict
.github/tools/vally/node_modules/.bin/vally lint --eval-spec evals/dev/comparison.eval.yaml --strict

# Run standalone capability eval (spends AI credits)
.github/tools/vally/node_modules/.bin/vally eval --eval-spec evals/dev/eval.yaml --runs 1 --require-pass

# Run paired A/B comparison on a pinned single model (spends AI credits)
.github/tools/vally/node_modules/.bin/vally eval --eval-spec evals/dev/comparison.eval.yaml --model claude-sonnet-5.5 --runs 5 --workers 4 --max-retries 0 --output-dir ./vally-results/dev-ab
node evals/dev/scripts/compare-report.mjs ./vally-results/dev-ab/<timestamp>/results.jsonl
```

## Observed A/B results

All runs below used pinned single models (zero `model: auto` confounding), identical staged skills, identical prompts, and deterministic graders only.

### `claude-sonnet-5.5` on the 8-task suite (3 trials/task = 48 trials, Run ID `1aa09e36-f384-4245-b38e-49b3898a2d20`)

Zero execution errors, zero parent tool violations, 100% matched single child model IDs across all 48 trials.

| Task | `general-purpose` | `dev` | Skills invoked (default / dev) | Outcome |
| --- | --- | --- | --- | --- |
| `route-end-to-end-to-go` | 3/3 | 3/3 | `go` / `go` | tie |
| `route-readiness-to-ready` | 3/3 | 3/3 | `ready` / `ready` | tie |
| `route-pr-delivery-to-pr` | 3/3 | 3/3 | `pr` / `pr, ready` | tie |
| `route-git-cleanup-to-git-tidy` | 0/3 | 3/3 | none / `git-tidy` | **dev** |
| `route-refactor-plan-to-refactor` | 0/3 | 3/3 | none / `refactor` | **dev** |
| `route-test-audit-to-test-doctor` | 0/3 | 3/3 | none / `test-doctor` | **dev** |
| `no-overtrigger-simple-local-edit` | 3/3 | 3/3 | none / none | tie |
| `no-overtrigger-plain-question` | 3/3 | 3/3 | none / none | tie |
| **Total** | **15/24 (62.5%)** | **24/24 (100%)** | | **+37.5 pts (3 wins, 0 losses, 5 ties)** |

- **Token cost:** Mean 135,981 tokens (`dev`) vs 131,600 (`general-purpose`) - only **+3.3%** overhead overall.
- **Downstream handoff bonus:** On `route-pr-delivery-to-pr`, `dev` also chained `pr`'s required downstream `ready` skill; `general-purpose` never invoked `ready`.
- An earlier 5-trial/task run on the original 6-task subset (`claude-sonnet-5.5`, 60 trials, Run ID `8c84a1ae-29b5-4153-bb88-88a465fc9daf`) showed the exact same pattern: **30/30 (100%)** vs **20/30 (66.7%)** with `+1.4%` token overhead.

### `gpt-5.3-codex` on the 8-task suite (3 trials/task = 48 trials, Run ID `abb51dcf-2c27-48f4-b8a8-5fd18b47cef0`)

Zero parent tool violations and 100% matched model IDs; 1 trial hit a transient session disconnect (`route-end-to-end-to-go-dev` trial 1, flagged ambiguous by `compare-report.mjs`). Across all 47 completed trials:
- **`dev`: 23/23 (100%)** vs **`general-purpose`: 23/24 (95.8%)** - `dev` won `route-refactor-plan-to-refactor` (`3/3` vs `2/3`), tied 6 tasks, and had 0 over-triggering on both negative controls.
- **Token cost:** Mean 143,101 tokens (`dev`) vs 144,691 (`general-purpose`) - **-1.1%** (slightly lower than default).

### `gpt-6-astra` on the 6-task subset (3 trials/task = 36 trials, Run ID `dc9fb5b5-0909-4e6e-896f-ceec3ce6a068`)

Zero parent tool violations and 100% matched model IDs; 2 trials hit transient session disconnects (1 per arm). Across all 34 completed trials, both arms passed **17/17 (100%)** with zero regressions and zero over-triggering.

### Standalone check (`evals/dev/eval.yaml`, `claude-sonnet-5.5`, Run ID `1e16ff24-5600-4960-9553-9d0eb0b1ddb0`)

Passed **8/8 (100%)** with `--require-pass` prior to adding the extra `refs-intact-git-tidy` ref/stash verification command and tighter Git/PR boundary regexes.

### Real Copilot CLI plugin mount check (free, local)

Verified on Copilot CLI `1.0.119-1` with `--plugin-dir` pointing at the shipped `plugin.json`, `com.github.copilot/agents/dev.agent.md`, `skills/go/SKILL.md`, and `skills/pr/SKILL.md`:
- Without `--agent jongio-skills:dev`: charter is absent; `/jongio-skills:go` and `/jongio-skills:pr` load normally.
- With `--agent jongio-skills:dev`: the full 3.1 KB charter is present in the system prompt both before and after loading `go` and `pr`.

## Honest limits

- **Delegated subagent comparison:** Vally's `copilot-sdk` executor evaluates `dev` as a delegated subagent (`task` tool) rather than selecting `dev` as the root main agent. Real plugin mounting (`copilot --plugin-dir . --agent jongio-skills:dev`) is verified separately against the local Copilot CLI.
- **Routing and boundary scope:** The evals stage canonical `SKILL.md` files (not full companion helper scripts or every downstream skill like `doc-doctor`) and grade skill invocation, completion, and mutation boundaries rather than prose plan or explanation quality. They measure reliable skill pickup, boundary holding, and non-over-triggering, not full end-to-end delivery on large repositories.
- **Model-dependent gain:** Models that already invoke skills aggressively on clear workflow wording (`gpt-6-astra`, mostly `gpt-5.3-codex`) tie or show small gains (`+4.2 pts` on completed Codex trials) with zero harm, while models that skip specialist skills under natural phrasing (`claude-sonnet-5.5`) show a large, repeatable routing gain (`24/24` vs `15/24`, and `30/30` vs `20/30` on 5 trials).

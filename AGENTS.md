# Agent Guidelines (`jongio/skills`)

`jongio/skills` is a **public** multi-host skills marketplace, Copilot CLI statusline suite, Canvas Kit runtime, and Astro catalog site. Every change in this repository is published publicly.

## Public Repository Confidentiality & Stealth Rules

- **Never reference private repositories:** Do not include private repository names, internal repository slugs, private URLs, internal project identifiers, or personal workstation paths (`C:\Users\...`, `/Users/...`) anywhere in source files, `SKILL.md` instructions, documentation, tests, eval fixtures (`evals/**/fixtures/**`), commit messages, branch names, or pull requests.
- **Use synthetic placeholders in tests and fixtures:** Always use neutral synthetic identifiers such as `example-org/*` and `sample-team/*` in tests, examples, and evaluation scenarios.
- **Enforce Public Repo Stealth Mode on security fixes:** Never include advisory identifiers, severity scores, taxonomy labels, or reproduction strings in commit messages, branch names, PR descriptions, code comments, or test names. Frame fixes neutrally (for example, `fix(validation): tighten path confinement and input bounds`), keep detailed audit notes in untracked private directories outside Git, and verify public text with:
  ```sh
  node skills/repo-maintain/scripts/repo-maintain.mjs stealth-check --visibility=PUBLIC --private-repos=<csv> --text "<text>"
  ```

## Repository Invariants

- **ASCII punctuation:** Do not introduce Unicode en-dash (`U+2013`) or em-dash (`U+2014`) characters in tracked text, manifests, workflows, or generated templates; use ASCII `-`.
- **Snapshot parity:** Keep `skills/create-skill` and `skills/create-skills-repo/templates/repository/skills/create-skill` byte-identical (excluding `node_modules` and `vally-results`). Keep `compose.mjs` byte-identical across all four `extensions/*-statusline/` packages, and re-sync vendored Canvas Kit consumers via `node skills/create-canvas-app/scripts/sync-kit.mjs` whenever `skills/create-canvas-app/kit/` changes.
- **Locked Vally & Evaluation Guards:** Install Vally from `.github/tools/vally` with `npm ci --prefix .github/tools/vally --ignore-scripts`. Every mandatory behavioral grader in `eval.yaml` must have a resolved name starting with `skill-invocation`, `diff-empty`, or `tool-calls` and stay `must_pass` (the Vally 0.22 default; omit deprecated `scoring.weights` and `scoring.threshold`).

## Agents

- **Allowlist:** `agents/` holds only reviewed `*.agent.md` files (`architect.agent.md` and `dev.agent.md`), pinned by an exact list in `test/distribution-manifests.test.mjs`. Keep frontmatter to `name` and `description` only (no `tools`, hooks, `mcpServers`, or `permissionMode`), and keep every agent charter nimble (under the 3,500-char cap in `test/dev-agent.test.mjs` and `test/role-agents.test.mjs`).
- **Copilot v1 distribution:** Edit `agents/<name>.agent.md`, then copy it byte-for-byte to `com.github.copilot/agents/<name>.agent.md`. The aggregate plugin declares the v1 schema so Copilot CLI reads `com.github.copilot/agents/`.
- **Evals live in `evals/`:** Agent eval specs and fixtures live under `evals/` (Vally's default evals directory), outside both agent directories so plugin hosts never register them as agents. Never hand-edit `evals/dev/comparison.eval.yaml`; regenerate it with `node evals/dev/scripts/build-comparison.mjs`.
- **Cost boundary:** CI lints agent eval specs statically only; paid A/B runs are executed manually.

## Evals Before Merge

- **Every changed skill has evals that pass locally:** A change to a skill must keep or add eval cases in `skills/<id>/evals/<id>/eval.yaml` that exercise the changed flow. Run them locally with the locked Vally (see Validation) and merge only when they pass; record the command and result in the PR. CI checks that the eval file exists and passes `vally lint --strict`; it never runs evals on pull requests.

## Validation

- Root manifest, workflow, runtime, and parity suite:
  ```sh
  node --test --test-concurrency=1 test/*.test.mjs
  ```
- Skill and eval spec validation:
  ```sh
  .github/tools/vally/node_modules/.bin/vally lint skills/<skill-id>
  .github/tools/vally/node_modules/.bin/vally lint --eval-spec skills/<skill-id>/evals/<skill-id>/eval.yaml --strict
  .github/tools/vally/node_modules/.bin/vally lint --eval-spec evals/dev/eval.yaml --strict
  ```
- Local skill eval run (required before merge; uses your Copilot allowance):
  ```sh
  cd skills/<skill-id> && ../../.github/tools/vally/node_modules/.bin/vally eval --eval-spec evals/<skill-id>/eval.yaml --skill-dir . --output-dir ./vally-results --max-retries 0
  ```

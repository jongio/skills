# Test Plan: Network Doctor

## Status: COVERED
## Spec: docs/specs/network-doctor/spec.md
## Created: 2026-12-16
## Updated: 2026-12-16

---

## Coverage Strategy

Deterministic unit tests under `skills/network-doctor/test/` validate all three zero-dependency
scripts (`scan-analyzer.mjs`, `iot-guardrails.mjs`, `baseline-store.mjs`), skill frontmatter and
links, ASCII punctuation, and synthetic-only fixture invariants using Node's built-in test runner
with 90% line, branch, and function coverage thresholds. Vally 0.22 lints both the skill package
and the strict capability eval spec. Root manifest, dependency-policy, site, and stealth checks
verify full repository integration.

Commands:

- `node --test skills/network-doctor/test/*.test.mjs`
- `npm run --prefix skills/network-doctor test:coverage`
- `.github/tools/vally/node_modules/.bin/vally lint skills/network-doctor`
- `.github/tools/vally/node_modules/.bin/vally lint --eval-spec skills/network-doctor/evals/network-doctor/eval.yaml --strict`
- `node --test --test-concurrency=1 test/*.test.mjs`
- `node --test site/test/*.test.mjs`
- `node scripts/version-skills.mjs check`
- `node skills/create-skill/scripts/create-skill.mjs check network-doctor`

## Planned Tests

| ID | Behavior to verify | Source | Level | Test file -> name | Status |
| --- | --- | --- | --- | --- | --- |
| T1 | Skill frontmatter, commands, reference/script links, ASCII dashes, and privacy rules | AC-1, AC-2 | unit | `test/skill.test.mjs` | automated |
| T2 | Windows, macOS, Linux, and JSON Wi-Fi scan parsing, overlap/crowding scoring, DFS exclusion, and CLI | AC-3 | unit | `test/scan-analyzer.test.mjs` | automated |
| T3 | Legacy Wi-Fi 3/4 IoT compatibility blocking, safe defaults (6/12 Mbps), isolated SSID unlock, credential blocking, and CLI | AC-4 | unit | `test/iot-guardrails.test.mjs` | automated |
| T4 | Profile slug validation, OS cache paths, credential/MAC/path rejection, atomic persistence, delta classification, and rollback triggers | AC-5 | unit | `test/baseline-store.test.mjs` | automated |
| T5 | Eval fixtures parse cleanly through shipped scripts and contain only synthetic placeholders | AC-6 | unit | `test/skill.test.mjs` | automated |
| T6 | Vally 0.22 skill compliance and strict capability eval spec validation (no YAML aliases, must-pass guards) | AC-6 | integration | `vally lint` | automated |
| T7 | Cross-host manifest parity, aggregate version sync, Dependabot, `.npmrc`, public registry lockfile, and site catalog/thumbnail rules | AC-7 | integration | `test/*.test.mjs`, `site/test/*.test.mjs` | automated |

## Verification Summary

- All unit tests pass with >90% line, branch, and function coverage across `scripts/*.mjs`.
- Vally 0.22 skill lint and strict eval spec lint pass with zero errors.
- Root manifest/policy/compatibility tests and site tests pass cleanly.

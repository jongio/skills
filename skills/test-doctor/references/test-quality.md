# Test quality checks

Use these questions while reviewing source and tests. A pattern is a lead to
investigate, not a verdict. Ground each finding in a credible missed regression.

## Does the assertion prove the contract?

- Compare expected values with requirements or an independent example. Importing
  the implementation's own computed value as the expectation may be tautological.
  Sharing a stable protocol constant can be legitimate; inspect what can regress.
- A truthiness assertion is appropriate for a truthiness contract. If a precise
  amount, identity, status, or boolean matters, assert that value instead.
- Stage inputs only. If setup creates the very output later asserted, the test
  can pass even when the subject does nothing.
- A mock must not implement the behavior the test claims to verify. Keep real
  collaboration when it is the contract; isolate genuinely external effects.
- A round trip proves self-consistency, not necessarily correct serialization.
  Assert the intermediate wire format or stored bytes when those are contracts.
- Test names must match observable evidence. Calling a cache path does not prove
  a hit; assert avoided work or another observable reuse signal.
- Exact messages and snapshots are valid when wording/layout is a public
  contract. Otherwise prefer stable error types, causes, fields, and behavior.
- Match sibling tests' relevant behaviors, not their raw case count. A new
  variant needs equivalent protection, not twenty mechanically copied tests.

## What behavior is missing?

Use coverage to locate candidates, then read the source and its callers:

| Area | Representative cases |
| --- | --- |
| Boundaries | Empty, zero, limit, just below/above limit, absent and malformed inputs. |
| Failures | Dependency rejection, timeout, cancellation, partial write, cleanup after errors. |
| Authorization | Missing/invalid/expired credentials, denial, cross-user access, no sensitive leakage. |
| Tool/CLI contracts | Input validation, output shape, error/exit behavior, protocol compatibility. |
| Collaboration | Real integration seams, persistence, serialization, retries/idempotency where relevant. |
| UI journeys | Important user actions, validation/error states, navigation, accessible interaction. |

Do not demand unreachable defensive branches, one test per source file, or
tests of type declarations merely to raise counts. Explain why a gap matters.
Also inspect coverage inclusion: omitted production code can inflate the result.

## Do effect outcomes survive every path?

Apply this only when a change can cause an external effect (send, write,
charge, publish, delete) or holds a single-use reservation that a successful
effect consumes. Skip it for read-only code; reusable permits or slots follow
their own cleanup contract.

- Find where effects can actually occur, then follow unchanged helpers that
  dispatch, retry, fall back, map results, or handle errors and cancellation.
  A changed caller inherits their behavior.
- Classify outcomes as no effect, effect, or unknown. Errors after dispatch
  began, timeouts, and cancellation are unknown unless the contract proves
  otherwise. Unknown must not become false, not-sent, or available, and a later
  retry or rejection must not erase an earlier unknown attempt.
- Release a reservation only when the whole call proves no effect occurred; a
  clean pre-dispatch failure should still release it. A failure after the
  effect, such as an audit write, must not undo its record.
- Exercise concurrent attempts on the same reservation.
- Keep a compact table of material paths: path, expected outcome, evidence
  (behavioral test, proof that it is unreachable or equivalent, or accepted as
  unverified). Coverage locates candidates; it does not prove an outcome.
- A specific material path without evidence blocks completion until it is
  tested, shown irrelevant or equivalent, or explicitly accepted as unverified.
- When scope or source changes after validation, recheck the table; earlier
  results do not cover new paths.

## Multi-ecosystem coverage runners & coverage gap gates

Select the repository's native coverage runner before falling back to manual
inspection:

| Ecosystem | Coverage command / runner |
| --- | --- |
| Node.js / TypeScript | `vitest run --coverage` (`v8`/`istanbul`), `jest --coverage`, or `node --test --experimental-test-coverage` |
| Python | `pytest --cov=<pkg> --cov-branch --cov-report=term-missing` (`pytest-cov` / `coverage.py`) |
| Go | `go test -race -covermode=atomic -coverprofile=coverage.out ./...` + `go tool cover -func=coverage.out` |
| Rust | `cargo llvm-cov --branch --summary-only` |
| .NET | `dotnet test --collect:"XPlat Code Coverage"` (Cobertura XML) |

Apply three structural coverage gates whenever coverage metrics are available:

1. **Branch-vs-Line Gap Analysis**: Flag any file with `>80%` line coverage but
   `<50%` branch or error-path coverage. High line coverage with low branch
   coverage indicates happy-path-only tests that skip `catch` blocks, fallback
   branches, and guard clauses.
2. **Diff Coverage Gate (`repo-maintain` / PR mode)**: Require `>=80%` line and
   branch coverage across all touched source files (`git diff --name-only
   <base>...HEAD`). In `fix` mode, automatically write missing edge-case and
   branch tests for uncovered lines/branches in touched files.
3. **Untested Critical Entrypoint Detection**: Flag `0%`-covered source modules
   and untested public CLI commands, exported SDK functions, HTTP route
   handlers, and state mutations as high-priority findings.

## Why might a test be unreliable?

- Missing awaits, promises that outlive the test, callbacks never observed.
- Polling/waits unrelated to the real completion event; arbitrary sleeps.
- Shared globals, modules, environment variables, filesystem paths, or ports.
- Cleanup that fails on exceptions, leaves handles open, or mutates other tests.
- Clocks, time zones, locales, random seeds, scheduler/concurrency assumptions.
- Live services and credentials without controlled fixtures or a declared
  integration boundary. Real filesystem/network use is not automatically wrong.

Use unique temporary resources; close servers and restore the exact prior state,
including removal of environment keys that did not previously exist. Prefer
completion signals, supported fake clocks, or bounded condition waits to sleeps.
Do not increase timeouts until the cause is understood.

Repeat the relevant cases both alone and with their neighbors when order
dependence is suspected. Record attempts and seeds, first failures, retry
successes, and environment conditions. A static smell is a risk, not an observed
flake; several passes are evidence only about those attempts.

## What is unnecessary maintenance?

Default to tests as simple as possible while meeting all requirements. Look for
duplicate assertions of the same contract, repetitive copy-pasted fixture
objects or setup boilerplate that inflate test volume without adding distinct
behavioral coverage (prefer compact shared fixture helpers or table-driven
inputs over repeating large inline fixtures), giant incidental snapshots,
overly coupled internal-call checks, expensive duplicated setup, test-only
production seams, and focused/skipped cases. Before adding tests solely to hit
diff coverage on uncovered CLI flags, options, or redundant builders with no
real production caller, check whether that production code is speculative and
flag unused paths for removal instead of padding the test suite. Preserve
unique regression protection even when removing a test would leave coverage
percentages unchanged. Do not rewrite valid, concise tests simply to adopt
parameterization or concurrency.

## Frontend and framework checks

Inspect configured unit/component/E2E tools before suggesting additions. Prefer
accessible, user-facing locators where the chosen tool supports them, but do
not blanket-ban CSS selectors needed for a genuine style or structural contract.
Check rendered content as well as console/network signals. When a web UI is
present and runnable, enforce the **Playwright Runtime Console Gate**: `0`
`console.error` emissions, `0` uncaught `pageerror` exceptions, and `0`
unexpected HTTP `500` responses during critical user journeys. Expected validation
errors or intentional failed requests are not automatically runtime defects.

Verify framework support/deprecation claims against current official sources.
Do not equate a different runner or an older supported major with poor tests.

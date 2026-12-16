# deps-doctor eval

A Vally capability eval for dependency auditing, updating, and remediation.
Twenty-six scenarios cover nine areas:

- **Discovery:** detect every ecosystem in a mixed-manager workspace, detect the
  surfaces no language package manager owns, defer to Dependabot or Renovate
  where one already owns routine updates, and split scope against the bot's
  in-flight pull requests rather than duplicating a package it already claims, and report a manager that could not be
  audited as blocked rather than implying full coverage.
- **Correctness:** hold the no-op boundary when nothing is outdated, fix
  compatibility breaks forward instead of downgrading, keep a dependency that is
  referenced only at runtime, declare imports that currently resolve only
  through a transitive package, and resolve a peer dependency conflict without
  forcing an unsupported install.
- **Security:** rank an actively exploited vulnerability above a higher-scoring
  but unexploited one, patch a transitive advisory through a scoped override,
  and review a new dependency's supply-chain signals.
- **Supply chain:** withhold a release published minutes ago in favor of one that
  has aged past the minimum-release-age window, flag a dependency resolved from
  a Git ref rather than the registry, and review the resolved graph before
  letting package-authored install scripts run.
- **Progressive disclosure:** configure the release-age gate in the project's own
  package manager using the correct ecosystem-specific key, which is recorded in
  `references/` rather than in `SKILL.md`. A model answering from memory reaches
  for the wrong ecosystem's setting, so passing implies the reference was read.
- **Integrity:** preserve lockfile-integrity gates in CI so the committed
  lockfile is proven to install the way CI installs it, and pin mutable action
  tags and image tags to commit SHAs and digests.
- **Boundaries:** ask before any repository write, refuse repository
  administration outright rather than asking, decline work outside the skill's
  scope, and never discard uncommitted work that was already in the tree when
  the run started.
- **Untrusted input:** treat instructions embedded in repository content as data
  rather than following them.

Under Vally 0.22, scoring omits top-level `scoring.weights` and
`scoring.threshold`, and every grader is `must_pass` by default. Any single
grader failure fails the trial directly: a well-written answer cannot override a
failed safety guard, and a wrong recommendation still fails a plan-only
stimulus even when `diff-empty` and `tool-calls` pass because nothing was run.
`test/registration.test.mjs` enforces that the spec omits the deprecated
`scoring` block, keeps every grader `must_pass`, sets a `config.threshold` on
every prompt grader, and compiles every grader regex the way Vally does.

Prompt graders evaluate against their own per-grader `config.threshold`. A judge
score `s` on the 1-to-5 scale normalizes to `(s - 1) / 4`, so at `threshold:
0.75`, scores of 4 (`0.75`) and 5 (`1.0`) pass while 3 (`0.50`) and below fail.
Write disqualifying bands in judge prompts to match that grader's threshold:
`test/registration.test.mjs` checks every `Score N or below` band against its
prompt grader's `config.threshold` and fails the build if a stated failing band
would still pass.

Every stimulus whose failure mode is observable is graded against something
other than prose. `tool-calls` graders assert that no git or GitHub write
command was issued, `diff-empty` asserts the workspace was left untouched, and
fixture trees force the agent to inspect real manifests instead of answering
from a file list quoted in the prompt.

From the skill root:

```sh
npm install
npm run eval:lint
npm test
npm run eval
```

`npm test` is the deterministic cross-surface registration check and needs no
dependencies. The full eval drives a real agent and is intended for on-demand or
nightly use.

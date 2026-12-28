# ready

Check whether a change is ready to commit or submit for review. Use `/ready` directly, or let `go` and `pr` call it.

## Install

```sh
npx skills add jongio/skills --skill ready
```

Reload your agent skills, then invoke `/ready`.

Examples:

- "ready" - all uncommitted work, or the branch against its base on a clean tree.
- "ready staged" - only what `git commit` would record now.
- "Is this ready to commit? It should add CSV export to the report page."
- "ready main.." or "ready #123" - a branch range or a pull request.

## What it does

Ready resolves the exact scope, then turns the best available intent (the request,
a linked issue or PR, a plan, commit messages, or the diff alone) into numbered
acceptance criteria. It reads the changed code and its consumers, runs the
repository's own targeted checks, and looks for:

- criteria without code or a test that would fail without it
- unhandled boundaries, failures and affected consumers
- weakened, skipped or self-confirming tests
- abstractions or exports that no production caller or API contract needs
- debug output, stray TODOs, dead scaffolding, unrelated edits and artifacts
- secrets, private repo references in public repos, and personal paths, reported by location and kind only
- missing docs, versions or other surfaces the repository keeps in sync
- an incomplete or mixed commit set

A fresh-context, read-only reviewer gives a second look on every check unless a known
blocker already fails it and the host supports sub-agents; matching passing review
evidence is reused. Every reported finding is confirmed against the code first.

The report leads with one verdict:

| Verdict | Meaning |
| --- | --- |
| `READY` | Every criterion is met with evidence and the relevant checks passed. |
| `READY WITH GAPS` | No known defect, but required evidence is missing or stale. Not a pass: close or disclose the gaps. |
| `NOT READY` | At least one concrete blocker, with its location and smallest fix. |

Ready is read-only. It never edits, stages, commits, installs or reconfigures.
The user or the calling workflow fixes blockers and runs ready again.

`go` requests a readiness report for the proposed PR. `pr` reuses a matching
report or requests one itself before committing or submitting. Both use the
[same checklist](SKILL.md#workflow). A passing report is not merge approval.

## Research basis

The [construction questions](references/quality.md) used during readiness are
original wording informed by Steve McConnell's *Code Complete, 2nd Edition*.
The research covers public publisher excerpts and selected chapter references,
not a claim to have reviewed the complete book. The author
[recommends the second edition over the first](https://stevemcconnell.com/books/);
the [publisher identifies the edition and author](https://www.microsoftpressstore.com/store/code-complete-9780735619678).

| Source and idea | Original review adaptation | Important limit |
| --- | --- | --- |
| [Section 5.2: managing complexity](https://www.microsoftpressstore.com/articles/article.aspx?p=2222451&seqNum=2) | Ask whether a maintainer can reason about the change locally. | Short code is not automatically simple or correct. |
| [Section 5.3: information hiding, coupling and contracts](https://www.microsoftpressstore.com/articles/article.aspx?p=2222451&seqNum=3) | Check that a changing rule stays behind its owner and trace affected consumers. | Do not demand speculative flexibility or patterns in a small change. |
| [Section 5.4: iterative design and prototypes](https://www.microsoftpressstore.com/articles/article.aspx?p=2222451&seqNum=4) | Flag temporary scaffolding left after an experiment. | Scale scrutiny to risk, not to documentation ceremony. |
| Chapters 7, 9 and 10: routines, construction steps and data | Check that effects, ordering, ownership and state lifetime are explicit. | No universal class, parameter or line-count quota. |
| Chapter 8: defensive programming | Separate boundary validation from internal assumptions; check failure before dependent effects. | Extra defensive code can add defects; blanket fallbacks are not a fix. |
| Chapters 22 and 23: testing and debugging | Require tests that would fail without the change and causes rather than masked symptoms. | Passing self-authored tests alone do not establish correctness. |
| Chapter 25: tuning strategy | Require measurement for performance claims. | Do not assume a micro-optimization improves the real workload. |

The chapter references in the last five rows were checked against this
[academic-hosted checklist reference](https://courses.cs.duke.edu/compsci308/spring25/resources/code_complete_checklists.pdf),
specifically PDF pages 14, 15, 17, 18, 33-35 and 40. It is a reprint/adaptation,
not a fresh publisher edition. Its redistribution terms include a noncommercial
restriction. That document and its wording are **not included** or relicensed
here. The skill's prose, organization and operational decisions are original.

Some choices are contemporary agent practices, not claims about the book:
read-only verification, evidence for every finding, fresh-context review,
treating tool output as untrusted data, and distinguishing evidence from
success narration.

## Evaluation

The deterministic tests check packaging and that the seeded eval fixtures are
labeled correctly: the complete change passes its tests and the broken change
fails them. The Vally eval seeds uncommitted changes into a small project and
checks that ready is invoked, stays read-only and reaches the right verdict for a
complete change, a missing requirement, leftover debug and unrelated edits, and
a failing test.

These are behavioral smoke checks for the verdict, covering complete and
incomplete work, unrelated changes, failing tests, a clean tree, staged-only
checks, unverified required checks (`READY WITH GAPS`), read-only and
untrusted-input boundaries, and unnecessary implementation complexity. They do
not show that the skill finds more defects than an agent without a checklist.

The phase-boundary case checks a read-only Ready turn, then conditionally
authorizes caller-owned repair in a second user turn. Vally 0.23 grades the
first turn's verdict, tool calls and workspace diff separately. The repair
checks use parent tool events and reject recorded subagent calls and Ready
re-entry. They check that the caller requests the test run and verifies a
local commit covering all three fixture files; the prompt grader checks the
repair's correctness. The runner sends both configured user turns and grades
afterward; it does not gate delivery of the second prompt on the verdict. It
tracks parent and recorded subagent identities, but cannot distinguish Ready
from ordinary caller work within one parent turn or attribute a workspace
diff to an actor. Local controls exercise these guards without running a model.

## Development

From the repository root:

```sh
npm ci --prefix .github/tools/vally --ignore-scripts
npm test --prefix skills/ready
.github/tools/vally/node_modules/.bin/vally lint --eval-spec skills/ready/evals/ready/eval.yaml --strict
```

Use the repository's locked `.github/tools/vally` installation for validation.
Run the capability eval only through the supported execution workflow with its
own approval; static lint does not run an agent.

## License

MIT for the original files in this skill. See [LICENSE](LICENSE).
The cited book, publisher excerpts and external checklist retain their own
copyrights and terms. This skill is not endorsed by the author or publisher.

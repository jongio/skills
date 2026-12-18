# Construction questions

The [Simplest Version gate](#simplest-version-gate) is mandatory.
Use the other questions in ready's readiness pass when a change's code quality could
affect whether it is done. Each question should lead to a concrete finding with
evidence or be skipped. They are contextual heuristics: the task's requirements,
existing contracts and the language's conventions decide conflicts. Do not turn
them into quotas for routine length, class counts or comments.

Original wording informed by Steve McConnell's *Code Complete, 2nd Edition*.
See [the research basis](../README.md#research-basis).

## Contract and boundary

- Does the change honor the requested outcome, valid inputs, failure behavior and
  effects that callers rely on? Which consumers did the change touch indirectly?
- Does the changing rule or representation live with its responsible owner, or must
  callers now know hidden internals, initialization order or global state?
- Does the change add a parallel side table, second cross-layer hook or shadow
  reader instead of attaching data directly to the canonical record, causing other
  readers of the same collection to silently see stale or pre-hook state?
- Does it hardcode bare tool, command or route name allowlists owned by other
  modules instead of querying owner constants, helpers, descriptor metadata and
  source/provenance?
- Does a generic lower-layer crate or module couple upward to a single host's tool
  names or argument schemas instead of keeping host logic in the upper layer or
  using a tool-agnostic signal?
- Was an existing workspace crate, safety classifier, parser or standard facility
  available instead of new hand-rolled code? Avoiding an internal workspace
  dependency change is not a virtue when a peer package already provides a
  fail-closed primitive.
- When touching prompts, defaults, control branches or feature-flag-gated paths,
  did you inspect experiment/flag definitions to ensure active `control` arms stay
  untouched mid-window and pending single-purpose experiments stay within their
  documented hypothesis?
- Is new flexibility (plug-in points, options, abstractions) justified by the current
  task, or is it speculative?
- Does every newly added class, helper, or public export have a production
  caller, or are its only callers tests without it being explicitly required as
  part of the public API contract?
- Do new imports in lightweight or shared entrypoints (such as config loaders,
  CLI startup, or lightweight subpath exports) preserve subpath boundaries so
  sharing a constant or helper does not drag heavy transitive dependencies into
  cold paths?
- Was similar-looking code merged into a shared abstraction even though the policies
  can change independently? Was one security or classification rule that must
  change together left duplicated across modules or crates (including as a negated
  or inverted copy)?
- When adding a new enum variant, flag or rendered section, were all consumers,
  inline doc comments and model-facing prompt/schema descriptions updated?

## Baseline proportionality and simplification

Default to code and tests as simple as possible while meeting all requirements:

- How do total production and test sizes compare to comparable sibling scripts,
  workflows, or modules in the repository for the user's stated goal? If the
  change is far larger (for example >2x a comparable sibling), what concrete
  requirement justifies the extra code?
- Are there CLI flag parsers, options, or configuration paths that no real
  workflow or documented caller uses (even when wired through `main()` or
  exercised by tests)?
- Are there multiple formatting, rendering, Markdown, title, or summary
  builders that duplicate logic and can collapse into one canonical builder?
- Are test files bloated with repeated copy-pasted fixture objects or setup
  boilerplate that can be replaced by a compact shared fixture helper or
  table-driven cases without losing any behavioral assertions?
- What can be safely simplified or deleted while keeping every reliability
  guarantee intact? Challenge unnecessary complexity instead of defaulting to
  adding more defensive code.

### Simplest Version gate

Verify and report all three checks before `READY`, even without a `go` handoff:

- List every newly added public export, class, type, and helper next to its
  production caller (or `none` for no additions). Cite a required external API
  contract when the consumer is outside the repo. Recommend deleting test-only
  exports and moving single-consumer/internal helpers out of public entrypoints.
- Name 1-2 simplification or deletion candidates and verify each trim or justify keeping it.
- Answer "Is this PR the simplest version of this fix?" Explain any No with
  the smallest recommended fix. Leave edits to the caller.

## State and failure

- What happens before, during and after a failure, and on a second invocation?
- Is external input validated at the boundary, separately from assertions about
  internal assumptions?
- Does any path turn corrupt data, a failed write or an unavailable resource into an
  empty successful result?
- When the operation promises it, is previously valid state preserved on failure?
- Who owns each piece of mutable data and each acquired resource, and is it released?

## Readability of the change

- Can a maintainer understand each routine's purpose and side effects locally?
- Does any value change meaning partway through a routine? Is temporary state kept
  near its use and are ordering requirements visible?
- Do names describe the domain and make boolean meaning clear? Would a better name or
  simpler structure remove the need for a comment?
- Are complicated conditions simplified, or would a table express the rules better?
- Does a shorter expression hide state, ordering or error behavior?

## Evidence

- Do tests distinguish correct behavior from a plausible wrong implementation,
  including state and effects when output alone could hide a defect?
- For a bug fix, is there a reproducer, and does the fix remove its cause rather than
  mask the symptom?
- Is behavior-preserving restructuring kept apart from the intended behavior change?
- For a performance change, was the real bottleneck measured and the effect verified?

## User-facing UX, visual craft, and surface parity

Skip this section when a change has no user-facing UI, copy, or visual-asset
impact:

- Do affected screens keep navigation, naming, and action placement consistent
  without introducing duplicate entry points, dead controls, or stale codenames?
- Are interactive buttons clearly distinguished from static labels, with
  consistent icons, readable heading-versus-body scale, and zero sibling
  control overlap, viewport clipping, broken text truncation, or
  safe-area/notch collisions across supported themes and viewports?
- Does each declared UI surface have an explicit per-platform rendered
  verification status (`Verified` vs. `Not verified`), recognizing that
  compiling, unit tests, and static token/style linters do not satisfy
  rendered UI verification?
- Were affected rendered screens or generated visual assets actually inspected
  per declared platform, and are all sibling surfaces declared by repository
  instructions updated in sync (while honoring intentional platform-idiomatic
  differences)?


# Construction questions

Use these questions in ready's readiness pass when a change's code quality could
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
- Was an existing function, module or standard facility available instead of new code?
- Is new flexibility (plug-in points, options, abstractions) justified by the current
  task, or is it speculative?
- Was similar-looking code merged into a shared abstraction even though the policies
  can change independently? Was one rule that must change together left duplicated?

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

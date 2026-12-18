import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const skill = await readFile(new URL("../SKILL.md", import.meta.url), "utf8");

test("portable skill frontmatter contains name, description, and version metadata", () => {
  const frontmatter = skill.match(/^---\n([\s\S]*?)\n---/);
  assert.ok(frontmatter);
  const keys = [...frontmatter[1].matchAll(/^([a-z][a-z-]*):/gm)].map((match) => match[1]);
  assert.deepEqual(keys, ["name", "description", "metadata"]);
  assert.match(frontmatter[1], /^name: ready$/m);
  assert.match(frontmatter[1], /^  version: "[^"]+"$/m);
});

test("skill includes workflow, safety, and exit criteria", () => {
  assert.match(skill, /^## Workflow$/m);
  assert.match(skill, /^## Safety$/m);
  assert.match(skill, /^## Exit Criteria$/m);
});

test("design review distinguishes incomplete work from unnecessary complexity", () => {
  assert.match(skill, /smallest complete solution to confirmed requirements/);
  assert.match(skill, /too little with a specific unmet requirement or integration/);
  assert.match(skill, /too much only when you can identify unnecessary behavior or complexity, why requirements do not need it, and its material cost/);
  assert.match(skill, /Style preference or fewer lines alone is not a finding/);
});

test("unverified evidence cannot pass the gate, including tests of a different staged tree", () => {
  assert.match(skill, /working tree is not proof about a different staged tree/);
  assert.match(skill, /READY WITH GAPS/);
  assert.match(skill, /blocks handoff/);
  assert.match(skill, /never use it for a check that could not run/);
});

test("handoff identity has enough metadata to compare a reviewed change with a PR", async () => {
  const manifest = await readFile(new URL("../references/content-manifest.md", import.meta.url), "utf8");
  const pr = (await readFile(new URL("../../pr/SKILL.md", import.meta.url), "utf8")).replace(/\s+/g, " ");
  assert.match(skill, /goal and criteria, worktree, full base and HEAD IDs/);
  assert.match(skill, /Git mode, entry type, and object ID/);
  assert.match(skill, /references\/content-manifest\.md/);
  assert.match(manifest, /100644.*100755/s);
  assert.match(manifest, /120000.*160000/s);
  assert.match(manifest, /read-only\s+`git hash-object --no-filters` \(never `-w`/);
  assert.doesNotMatch(manifest, /`git hash-object` \(never/);
  assert.match(manifest, /link-target text without opening its target/);
  assert.match(manifest, /symlinks as mode `120000` link-target blobs and submodules as mode `160000`\s+gitlinks/i);
  assert.match(manifest, /mode or entry type cannot be confirmed, report a gap and do not reuse/i);
  assert.match(pr, /same worktree, base, changeset, and scope/);
  assert.match(pr, /Reuse `ready` only for the same goal and exact proposed content/);
  assert.match(pr, /manifest against all staged, unstaged, and untracked paths, including Git modes, entry types, and object IDs/);
  assert.match(pr, /A base change invalidates the readiness report/);
});

test("second look runs by default and READY requires it", () => {
  assert.match(skill, /\*\*Second look\.\*\* Unless a known blocker already fails the gate/);
  assert.match(skill, /\*\*READY\*\*: every applicable requirement passed with current evidence, including the second look/);
  assert.match(skill, /unrequested changes to shared behavior that existing callers rely on/);
  assert.match(skill, /Without a reviewer, reread the diff, disclose the fallback and give at most `READY WITH GAPS`/);
  assert.match(skill, /docs-only changes, small \(<50-line\) localized bug fixes, and routine <=200-line single-repo changes/);
});

test("shared review covers scope, contracts and bounded independent review", () => {
  assert.match(skill, /scope.*superseded scaffolding.*dead flags\/helpers/i);
  assert.match(skill, /callers.*flags, options and preconditions.*lifecycle pairs.*fail closed/);
  assert.match(skill, /local `code-review`.*read-only `rubber-duck`.*different model family/);
  assert.match(skill, /forbid reviewer edits and command execution/);
  assert.match(skill, /Reuse an independent review only when it passed and its goal, worktree\/base, exact scope and content manifest match/i);
  assert.match(skill, /reviewer.*only for uncovered or invalidated scope/i);
  assert.match(skill, /Confirm material findings.*without repeating an independent review/);
});

test("catalog describes when matching review evidence is reused", async () => {
  const catalog = await readFile(new URL("../../../site/src/content/skills/ready.md", import.meta.url), "utf8");
  assert.match(catalog, /Reuses passing independent-review evidence only when the goal, worktree\/base, scope, and content manifest match/);
  assert.match(catalog, /requests a fresh-context, read-only review only for uncovered or invalidated scope/);
});

test("safety check screens public or unknown-visibility changes for private repo references", () => {
  assert.match(skill, /In public or unknown-visibility repos \(fail closed\)/);
  assert.match(skill, /private repo references, internal URLs or personal home paths/);
  assert.match(skill, /Flag secrets or private data by location and kind, never value/);
  assert.match(skill, /auth\/tenant isolation, IAP\/webhook\/quota state transitions, stateful actor concurrency, or native FFI boundaries/);
  assert.match(skill, /secops-doctor audit/);
});

test("design checklist, quality guide, and second look cover architecture, reuse, and experiment hygiene", async () => {
  const quality = (await readFile(new URL("../references/quality.md", import.meta.url), "utf8")).replace(/\s+/g, " ");
  assert.match(skill, /parallel side tables or duplicate hooks with divergent readers/);
  assert.match(skill, /upward layer coupling/);
  assert.match(skill, /hardcoded bare-name lists duplicating owner metadata\/provenance/);
  assert.match(skill, /hand-rolled safety or parsing when a workspace primitive exists/);
  assert.match(skill, /active\/pending experiment or flag-arm mutations/);
  assert.match(skill, /inline doc comments, model-facing prompt\/schema descriptions/);
  assert.match(skill, /cumulative production vs\. test diff size for the actual review target/);
  assert.match(skill, /merge-base with the base branch/);
  assert.match(skill, /with no untracked files for `\/ready staged`/);
  assert.match(skill, /cumulative PR reviewability and growth across review rounds/);
  assert.match(skill, /Default to code as simple as possible while meeting all requirements/);
  assert.match(skill, /baseline proportionality against comparable sibling implementations and the user's goal/);
  assert.match(skill, /speculative or uncalled CLI flag parsers \(even when wired through `main\(\)`/);
  assert.match(skill, /redundant formatting, Markdown, or summary builders/);
  assert.match(skill, /flag repetitive copy-pasted test fixtures or setup boilerplate/);
  assert.match(skill, /explicitly call out code or test boilerplate that can be simplified or deleted, balancing edge-case hardening against unnecessary complexity/);
  assert.match(quality, /## Baseline proportionality and simplification/);
  assert.match(quality, /Default to code and tests as simple as possible while meeting all requirements/);
  assert.match(quality, /CLI flag parsers, options, or configuration paths that no real workflow or documented caller uses/);
  assert.match(quality, /formatting, rendering, Markdown, title, or summary builders that duplicate logic/);
  assert.match(quality, /test files bloated with repeated copy-pasted fixture objects or setup boilerplate/);
  assert.match(quality, /What can be safely simplified or deleted while keeping every reliability guarantee intact/);
  assert.match(skill, /newly added classes, helpers, or public exports whose only callers are tests \(unless explicitly required as part of the public API contract\)/);
  assert.match(skill, /Do not reuse a hunk-only bug review for multi-module, safety-boundary, or experiment-gated changes/);
  assert.match(skill, /Whenever a PR adds new source files, new public exports, or a material production diff \(for example >200 net production lines\), require a whole-diff design\/architecture `rubber-duck` pass \(or an equivalent read-only whole-diff design review\) even when local `code-review` ran/);
  assert.match(skill, /a bug-focused `code-review` or hunk-only second look cannot waive whole-PR design review/);
  assert.match(skill, /edits that change new files, public exports, or cross-module structure invalidate that whole-diff review/);
  assert.match(quality, /parallel side table, second cross-layer hook or shadow reader/);
  assert.match(quality, /Avoiding an internal workspace dependency change is not a virtue/);
  assert.match(quality, /active `control` arms stay untouched mid-window/);
  assert.match(quality, /newly added class, helper, or public export have a production caller, or are its only callers tests without it being explicitly required as part of the public API contract/);
  assert.match(quality, /new imports in lightweight or shared entrypoints \(such as config loaders, CLI startup, or lightweight subpath exports\) preserve subpath boundaries so sharing a constant or helper does not drag heavy transitive dependencies into cold paths/);
  assert.match(quality, /negated or inverted copy/);
});

test("ready covers conditional user-facing UX, visual evidence, and surface parity without waiving READY WITH GAPS", async () => {
  const quality = (await readFile(new URL("../references/quality.md", import.meta.url), "utf8")).replace(/\s+/g, " ");
  assert.match(skill, /\| User-facing UX, visual and surface parity \| Mark `N\/A` for non-UI, single-surface changes/);
  assert.match(skill, /delegates a shared sibling surface.*tracked downstream queue item ID/);
  assert.match(skill, /per-platform verification status \(`Verified` vs\. `Not verified` for each declared UI surface\)/);
  assert.match(skill, /sibling control overlap, viewport clipping, broken text truncation, and safe-area\/notch collisions/);
  assert.match(skill, /Compiling, unit tests, and static token\/style linters do not satisfy rendered UI verification/);
  assert.match(skill, /if required visual verification could not run on any declared platform, report `Not verified` \(which gives `READY WITH GAPS`, never `READY`/);
  assert.match(skill, /accepted_unverified_ui_platforms_json/);
  assert.match(skill, /Not verified \(accepted: no local runner\)/);
  assert.match(quality, /## User-facing UX, visual craft, and surface parity/);
  assert.match(quality, /sibling control overlap, viewport clipping, broken text truncation, or safe-area\/notch collisions/);
  assert.match(quality, /compiling, unit tests, and static token\/style linters do not satisfy rendered UI verification/);
  assert.match(quality, /sibling surfaces declared by repository instructions updated in sync/);
});

test("ready verifies Simplest Version independently and leaves fixes to the caller", async () => {
  const row = skill.match(/^\| Simplest Version \|.*$/m)?.[0];
  const quality = await readFile(new URL("../references/quality.md", import.meta.url), "utf8");
  const guide = quality.split("### Simplest Version gate")[1]?.split("\n#")[0].replace(/\s+/g, " ");
  assert.match(row, /Required even without `go`.*verify and report/);
  assert.match(row, /No means `NOT READY`.*missing evidence.*`READY WITH GAPS`/);
  assert.match(guide, /Verify and report all three checks before `READY`/);
  assert.match(guide, /Recommend deleting test-only exports and moving single-consumer\/internal helpers/);
  for (const gate of [row, guide]) {
    assert.match(gate, /every newly added public export, class, type, and helper next to its production caller/);
    assert.match(gate, /test-only exports.*single-consumer\/internal helpers.*public entrypoints/);
    assert.match(gate, /1-2 simplification or deletion candidates.*verify each trim or justify keeping it/);
    assert.match(gate, /Answer "Is this PR the simplest version of this fix\?"/);
  }
});

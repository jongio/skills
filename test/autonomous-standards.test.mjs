import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import {
  GLOBAL_RULES,
  loadCanonicalGlobalRuleBlock,
} from "../scripts/install-plugin.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (relativePath) => readFileSync(path.join(REPO_ROOT, relativePath), "utf8");

test("the plugin ships a concise default-on autonomous standards fallback rule", () => {
  const rule = read("com.github.copilot/rules/autonomous-standards.mdc");
  assert.match(rule, /^---\r?\ndescription: .+\r?\nalwaysApply: true\r?\n---/);
  assert.doesNotMatch(rule, /[\u2013\u2014]/, "rule must use ASCII punctuation");
  assert.doesNotMatch(rule, /[A-Za-z]:\\Users\\|\/Users\/[A-Za-z]/, "rule must not contain workstation paths");
  assert.ok(rule.length <= 4000, `keep fallback rule lightweight (got ${rule.length} chars)`);
  assert.match(rule, /# Autonomous engineering standards/);
  assert.match(rule, /kickoff\.agent:\s*"jongio-skills:dev"/);
  assert.match(rule, /omit `notify_on_idle`/);
  assert.match(rule, /model_routing_json/);
  assert.match(rule, /One worktree child per queued task/);
  assert.match(rule, /merge_policy/);
  assert.doesNotMatch(rule, /always use `ask_user`/);
  assert.match(rule, /`ask_user`:\*\* Only for the decisions above, even in `autopilot`/);
  assert.match(rule, /field\s+`title`\+`description`/);
  assert.match(rule, /stay silent on\s+idle\/archive\/input notices/);
  assert.match(rule, /Verify rendered UI/);
  assert.match(rule, /archive_session/);
  assert.match(rule, /only `idle`, owned code, PR or issue-filing\s+workers with verified delivery or no code/);
  assert.match(rule, /cancelled closed PRs \(matching head, 0 unpushed\)/);
  assert.match(rule, /zero-turn stubs/);
  assert.match(rule, /no open work\/questions\/schedules/);
  assert.match(
    rule,
    /`send_session_message`\s+on completion or real blocker; scheduled children report findings\/QUEUE-ADD\/errors/,
  );
  assert.match(
    rule,
    /`delivery_mode`\/handoff on\s+all kickoffs;\s+queued repo\s+tasks\/audits use writable worktrees \(never\s+chat\/read-only unless explicitly\s+requested\)/,
  );
  assert.doesNotMatch(rule, /read-only-first gate/i);
  assert.match(rule, /never\s+call\s+`relay_session_input` or\s+bubble child\s+`ask_user` to main/);
  assert.match(rule, /One worktree child per queued task that builds,\s+tests,\s+fixes, and merges itself/);
  assert.match(rule, /step in only for real\s+blockers or same-file overlap/);
  assert.doesNotMatch(rule, /ready_to_merge|release-held|merge-tree/);
  assert.match(rule, /Never archive main or coordinators.*Queue's safety\s+checks on completion and wake/);
  assert.match(rule, /never auto-archive\s+research\/review\/doc-analysis\/planning\/audit sessions/);
  assert.match(rule, /keep open;\s+children\s+never report "ready to archive"/);
  assert.doesNotMatch(rule, /dispositioned\/clean audits|archive once\s+dispositioned/i);
});

test("autonomous standards bias toward finishing work while keeping safety boundaries", () => {
  const rule = read("com.github.copilot/rules/autonomous-standards.mdc").replace(/\s+/g, " ");
  assert.match(rule, /Act on your recommendation to finish requested work/);
  assert.match(rule, /Push or merge verified work under confirmed delivery policies without asking again\. Respect holds\. Deploy only within approved scope; production needs exact target and revision approval/);
  assert.match(rule, /Ask for missing approvals, irreversible actions, deletion, spending, messages, new public sharing, credential setup or real ambiguity/);
  assert.match(rule, /try another approach before reporting the block/);
  assert.match(rule, /Never merge with failing required checks or unresolved required reviews/);
  assert.match(rule, /Finish safe, reversible work first, then ask one plain question: lead with the recommended action and its effect, say what continues or waits without approval, keep exact details as context/);
  assert.match(rule, /A wording complaint is not approval/);
  assert.match(rule, /wait for approval of that exact draft; re-approve after any change/);
  assert.match(rule, /Gitignored is not disposable/);
  assert.match(rule, /Never delete through a junction or symlink; honor `README-DO-NOT-DELETE` markers/);
  assert.match(rule, /Never relocate installs with copies or junctions/);
  assert.match(rule, /Never switch to a blocked public registry or bypass a block/);
  assert.match(rule, /never store credentials there/);
  assert.doesNotMatch(rule, /https?:\/\/|[A-Z]:\\/, "keep machine rules generic");
});

test("canonical global rule loader exposes autonomous-standards cleanly", () => {
  const entry = GLOBAL_RULES.find((rule) => rule.id === "autonomous-standards");
  assert.ok(entry, "GLOBAL_RULES must register autonomous-standards");

  const block = loadCanonicalGlobalRuleBlock(REPO_ROOT, "autonomous-standards");
  assert.ok(block.startsWith(`${entry.startMarker}\n# Autonomous engineering standards`));
  assert.ok(block.endsWith(`\n${entry.endMarker}`));
  assert.doesNotMatch(block, /alwaysApply:/);
});

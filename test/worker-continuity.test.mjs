import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), "utf8").replace(/\s+/g, " ");
const queue = read("skills/queue/SKILL.md");
const setup = read("skills/project-setup/SKILL.md");
const standards = read("com.github.copilot/rules/autonomous-standards.mdc");

test("high-risk actions override the small-fix shortcut even without a diff", () => {
  const dev = read("agents/dev.agent.md");
  for (const text of [dev, standards, read("skills/go/SKILL.md")]) {
    assert.match(text, /Reassess.*follow-ups.*relays.*resumes.*per scope, invoke `go` before .*high-risk action.*(?:no diff|without (?:a diff|edits))/i);
  }
  assert.match(dev, /read-only limits.*high-risk action.*even one line.*watcher writes.*Status reads stay direct.*routine single-repo fixes up to 200 lines/);
  assert.match(queue, /decision rules.*every kickoff and resume.*per scope, invoke `go` before high-risk actions even without edits/);
});

test("delivery and archive require verified execution for the current scope and diff", () => {
  const rules = read("skills/queue/references/decisions.md");
  assert.match(rules, /Before accepting delivery or marking done.*tool history.*same worker must activate `go` for the current scope before its first high-risk action/);
  assert.match(rules, /shell command intent.*chained commands.*earlier scope cannot count/);
  assert.match(rules, /no-diff work verify the authorized action, target, revision and observed outcome/);
  assert.match(read("skills/go/SKILL.md"), /without edits, replace diff steps with independent review and preflight.*verify and record the outcome/);
  assert.match(rules, /independent action review and passing preflight.*in place of diff readiness/);
  assert.match(rules, /worker or history is unavailable, use Needs user.*independent audit/);
  assert.match(rules, /never repeat a completed external action.*Reconcile uncertain effects.*post-publication invocation remains late/);
  assert.match(rules, /independent review.*passing `ready` verdict.*current base and exact diff.*reviewer identity/);
  assert.match(rules, /`dev`, green CI, a commit or a PR proves none.*missing, late, stale or failed.*`blocked`.*same worker.*already published/);
  assert.match(rules, /direct routine fixes require the applicable repo checks only/);
  assert.match(rules, /accept late execution only after disclosure.*fresh independent review.*passing readiness after invocation for that exact diff/);
  assert.match(read("skills/queue/references/archive.md"), /workflow evidence.*decisions\.md.*before archiving/);
});

test("contract: worker notices have one delivery path", () => {
  for (const source of [queue, standards]) {
    assert.doesNotMatch(source, /notify_on_idle:\s*"always"/);
    assert.match(source, /omit `notify_on_idle`/i);
    assert.match(source, /one .*completion or real blocker/i);
  }
});

test("contract: explicit Auto tier survives every dispatch", () => {
  assert.match(queue, /every .*spawn.*`model: "auto"`.*`auto_tier` unchanged/i);
  assert.match(queue, /persist .*concrete.*coordinator/i);
  assert.match(setup, /`model_routing_json`.*`auto_tier`/);
});

test("contract: reconcile before FIFO refill across intake paths", () => {
  const priority = read("skills/queue/references/priority.md");
  const triage = read("skills/queue/references/triage.md");
  assert.match(queue, /On intake, done\/blocker, release progress or wake, reconcile.*priority\.md#refill.*rolling window.*priority; oldest eligible wins ties across ordinary and Triage/i);
  assert.match(priority, /Reconcile live owners.*delivery candidate.*immediate successor.*ordinary independent work.*lowest effective priority, then oldest enqueue time/);
  assert.match(priority, /Recount `max_active_workers`.*`max_heavy_workers`.*before each launch or resume.*claim gate.*never ordinary reservation/);
  assert.match(triage, /priority\.md#refill.*equal release group and priority.*queued `enqueued_at`.*Before `claim`.*eligible `decided`.*never resume `claimed`.*one-row claim permits one attempt/);
  assert.match(setup, /enqueued_at TEXT, completed_at TEXT, updated_at TEXT NOT NULL/);
  assert.match(priority, /Preserve the original `enqueued_at`.*set `completed_at` on verified completion and clear it on reopen/);
  assert.match(queue, /`max_active_workers` \(default 4\)/);
  assert.match(queue, /Before each ordinary launch or refill.*`in_progress` with empty owner.*Keep it counted/);
  assert.match(queue, /free commit memory.*bounded retry/i);
});

test("a yield returns capacity to refill even if the requesting build went on hold", () => {
  const priority = read("skills/queue/references/priority.md");
  assert.match(priority, /On `YIELDED`, verify the requested ID, current owner and stopped work.*`queued`, preserving owner, kickoff and enqueue time.*\[refill\]\(#refill\).*recheck holds, eligibility, priority and both limits.*Skip a now-held build/);
  assert.match(priority, /yielded item takes its turn by the same order.*existing `owner_session_id`.*Never start a new worker/);
});

test("contract: wake migration preserves user constraints and unrelated schedules", () => {
  assert.match(queue, /wake.*`queue_version`.*user constraints/i);
  assert.match(queue, /`manager_sweep`.*owner.*ID.*prompt/i);
});

test("coordinator checks use one verified schedule and preserve explicit opt-outs across refills", () => {
  const check = read("skills/queue/references/check.md");
  assert.match(setup, /`coordinator_check`.*`off` \(default\).*`15m` by explicit opt-in, independent of Architect and Triage/);
  assert.match(queue, /references\/check\.md.*setup, intake and after each pass/);
  assert.match(check, /`get_session_automation` before `save_session_automation`.*verified absence.*`every_minutes: 15`/);
  assert.match(check, /`inline: true`.*one slot: never replace another schedule/);
  assert.match(check, /owner, returned ID and exact prompt.*match all three live.*exact `automation_id`/);
  assert.match(check, /auto-stop.*keep `15m`.*explicit opt-out persist `off` first.*without new consent/);
});

test("one check pass leaves active, paused and unapproved work alone", () => {
  const check = read("skills/queue/references/check.md");
  assert.match(check, /overlapping.*queue once.*archive rules.*unintended stalls in place.*both limits/);
  assert.match(check, /only authorized releases.*existing board without opening.*manual pauses.*silent if unchanged/i);
  assert.match(check, /only external or user waits.*clear only the verified check/);
});

test("contract: clean sweep backoff requires consent and preserves fixed choices", () => {
  assert.match(setup, /daily.*default.*hourly.*daily.*weekly/i);
  assert.match(setup, /three consecutive clean.*reset.*fixed/i);
});

for (const [name, text] of [["go", read("skills/go/SKILL.md")], ["dev", read("agents/dev.agent.md")],
  ["standards", standards]]) {
  test(`contract: ${name} routes separate work without losing the original requirement`, () => {
    assert.match(text, /fix safe in-scope work now.*unmet requirements blocked on the original task/i);
    assert.match(text, /dedupe.*owning repo.*issue link.*before archive/i);
    assert.match(text, /Auto-file only with authorized `issue_tracking=auto`/);
    assert.match(text, /read-only.*audit/i);
    assert.match(text, /deferrals/i);
    assert.match(text, /`QUEUE-ADD:.*ID/i);
  });

  test(`contract: ${name} shows each visual in the session and reports gaps`, () => {
    assert.match(text, /Verify rendered UI per platform/);
    assert.match(text, /every created or changed visual \(icons, graphics, screenshots, UI\) inline in this session only/);
    assert.match(text, /`publish_chat_update` images or before\/after comparisons, else native previews\. Report gaps/);
  });

  test(`contract: ${name} continues authorized work after progress`, () => {
    assert.match(text, /progress update.*next safe action.*same turn/i);
    assert.match(text, /read-only.*approval.*external/i);
  });
}

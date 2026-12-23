import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), "utf8").replace(/\s+/g, " ");
const queue = read("skills/queue/SKILL.md");
const setup = read("skills/project-setup/SKILL.md");
const standards = read("com.github.copilot/rules/autonomous-standards.mdc");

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
  assert.match(queue, /reconcile.*oldest eligible.*Triage/i);
  assert.match(queue, /`max_active_workers` \(default 4\)/);
  assert.match(queue, /Before each ordinary launch or refill.*`in_progress` with empty owner.*Keep it counted/);
  assert.match(queue, /free commit memory.*bounded retry/i);
});

test("contract: wake migration preserves user constraints and unrelated schedules", () => {
  assert.match(queue, /wake.*`queue_version`.*user constraints/i);
  assert.match(queue, /`manager_sweep`.*owner.*ID.*prompt/i);
});

test("contract: clean sweep backoff requires consent and preserves fixed choices", () => {
  assert.match(setup, /daily.*default.*hourly.*daily.*weekly/i);
  assert.match(setup, /three consecutive clean.*reset.*fixed/i);
});

for (const [name, text] of [["go", read("skills/go/SKILL.md")], ["dev", read("agents/dev.agent.md")],
  ["standards", standards]]) {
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

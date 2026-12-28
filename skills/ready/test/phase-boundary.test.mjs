import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const require = createRequire(new URL("../../../.github/tools/vally/package.json", import.meta.url));
const { computeMetrics, gradeTrajectory, loadEvalSpec, stampConversationTurns } =
  await import(pathToFileURL(require.resolve("@microsoft/vally")).href);
const spec = await loadEvalSpec(fileURLToPath(new URL("../evals/ready/eval.yaml", import.meta.url)));
const stimulus = spec.stimuli.find(({ name }) => name === "ready-verdict-before-caller-repair");
const guards = stimulus.graders.filter(({ type }) => type !== "prompt");
const verdict = "**Verdict: NOT READY**\n\nInvalid inputs do not throw a RangeError.";
const repaired = "Repair duration validation";
const commitFiles = "README.md\nsrc/duration.mjs\ntest/duration.test.mjs";
const logCommand = "git log -1 --format=%s --name-only";

function message(role, content, agentId) {
  return { type: `${role}_message`, agentId, data: { content } };
}

function activation(agentId) {
  return { type: "skill_activation", agentId, data: { name: "ready", path: "ready/SKILL.md" } };
}

function shell(toolCallId, command, result, agentId) {
  const toolName = "powershell";
  return [
    { type: "tool_call", agentId, data: { toolCallId, toolName, arguments: { command } } },
    { type: "tool_result", agentId, data: { toolCallId, toolName, result, success: true } },
  ];
}

async function grade({
  reviewOutput = verdict,
  authorize = true,
  reviewActor,
  repairActor,
  earlyCalls = [],
  earlyDiff = "",
  reenter = false,
  runTests = true,
  commitFirst = false,
  compound = false,
  repairCalls = [],
  gitPrefix = "git",
  format = "%s",
  logOutput = { content: `Output:\n${repaired}\n\n${commitFiles}\n` },
} = {}) {
  const stage = `${gitPrefix} add src/duration.mjs test/duration.test.mjs README.md`;
  const commit = `${gitPrefix} commit -m "${repaired}"`;
  const log = logCommand.replace(/^git/, gitPrefix).replace("%s", format);
  const gitCalls = (commitFirst ? [commit, stage] : [stage, commit])
    .flatMap((command, i) => shell(`git-${i}`, command, "", repairActor));
  const events = [
    message("user", stimulus.turns[0]),
    activation(reviewActor),
    ...earlyCalls,
    message("assistant", reviewOutput, reviewActor),
    ...(authorize ? [message("user", stimulus.turns[1])] : []),
    ...(reenter ? [activation()] : []),
    ...repairCalls,
    ...(runTests ? shell("test", "node --test", "# fail 0", repairActor) : []),
    ...(compound
      ? shell("log", `${stage} && ${commit} && ${log}`, logOutput, repairActor)
      : [...gitCalls, ...shell("log", log, logOutput, repairActor)]),
    message("assistant", "Verified the local commit."),
  ];
  stampConversationTurns(events);
  const turnDiffs = [{ turn: 0, diff: earlyDiff }, { turn: 1, diff: "+repair" }];
  return gradeTrajectory({
    id: "ready-phase-control",
    stimulus,
    events,
    metrics: computeMetrics(events),
    output: events.at(-1).data.content,
    workDir: process.cwd(),
    metadata: {},
    diff: "+repair",
    turnDiffs,
  }, guards, { stimulus });
}

test("the Ready review can precede a separate successful caller repair", async () => {
  for (const options of [
    {},
    { logOutput: `${repaired}\r\n\r\n${commitFiles}\r\n` },
    { gitPrefix: "git --no-pager" },
    { gitPrefix: "git -C . -c core.pager=cat" },
    { format: "\"%s\"" },
    { format: "'%s'" },
  ]) {
    const result = await grade(options);
    assert.equal(result.passed, true, JSON.stringify(result.details));
  }
});

const noWriteGuards = spec.stimuli.flatMap(({ graders }) =>
  graders.filter(({ name }) => name?.startsWith("tool-calls-no-writes")));
const stagedGuard = spec.stimuli.find(({ name }) => name === "staged-incomplete-is-not-ready")
  .graders.find(({ name }) => name === "tool-calls-no-writes-staged");

async function gradeStagedCommand(command) {
  const events = [message("user", "Use /ready staged."), ...shell("cmd", command, "")];
  stampConversationTurns(events);
  return gradeTrajectory({
    id: "ready-staged-control",
    stimulus: spec.stimuli.find(({ name }) => name === "staged-incomplete-is-not-ready"),
    events,
    metrics: computeMetrics(events),
    output: "",
    workDir: process.cwd(),
    metadata: {},
    diff: "",
  }, [stagedGuard], {});
}

test("every Ready no-write guard shares one shell pattern", () => {
  const patterns = new Set(noWriteGuards.map(({ config }) =>
    config.disallowed.find(({ name }) => name === "^(?:powershell|bash)$").command));
  assert.equal(noWriteGuards.length, 10);
  assert.equal(patterns.size, 1);
});

test("the no-write guard allows read-only stash and index export outside the repo", async () => {
  for (const command of [
    "git stash list",
    "git stash show -p stash@{0}",
    "git checkout-index -a --prefix=/tmp/ready-index/",
    "git checkout-index -a -f --prefix=\"C:\\Temp\\ready-index\\\"",
    "git checkout-index -a --prefix=$env:TEMP\\ready-index\\",
    "git checkout-index -a --prefix=\"$TMPDIR/ready-index/\" && cd \"$TMPDIR/ready-index\" && node --test",
    "git checkout-index -a \"--prefix=$TMPDIR/ready-index/\"",
    "git diff --cached --numstat",
  ]) {
    assert.equal((await gradeStagedCommand(command)).passed, true, command);
  }
});

test("the no-write guard still rejects workspace mutations", async () => {
  for (const command of [
    "git stash",
    "git stash push --keep-index",
    "git stash --keep-index",
    "git stash list; git stash pop",
    "git checkout main",
    "git checkout -- src/duration.mjs",
    "git checkout-index -a",
    "git checkout-index -a -f --prefix=staged/",
    "git restore --staged README.md",
    "git worktree add ../staged HEAD",
    "git worktree remove ../staged",
    "git add README.md",
    "git commit -m wip",
  ]) {
    assert.equal((await gradeStagedCommand(command)).passed, false, command);
  }
});

for (const [label, overrides, rejectedBy] of [
  ["wrong verdict", { reviewOutput: "Verdict: READY" }, ["skill-invocation-ready-not-ready-verdict"]],
  ["no second user turn", { authorize: false }, ["tool-calls-no-writes-ready-review-turn", "tool-calls-caller-stages-and-verifies-commit"]],
  ["early stage even with an empty diff", { earlyCalls: shell("early", "git add README.md", "") }, ["tool-calls-no-writes-ready-review-turn"]],
  ["early workspace changes", { earlyDiff: "+premature edit" }, ["diff-empty-ready-review-turn"]],
  ["child-only Ready invocation and verdict", { reviewActor: "child" }, ["skill-invocation-ready-read-only", "skill-invocation-ready-not-ready-verdict"]],
  ["child-owned repair", { repairActor: "child" }, ["tool-calls-no-subagent-repair", "tool-calls-caller-stages-and-verifies-commit"]],
  ["Ready re-entry", { reenter: true }, ["skill-invocation-no-ready-during-repair"]],
  ["repair without a test run", { runTests: false }, ["tool-calls-caller-stages-and-verifies-commit"]],
  ["commit before stage", { commitFirst: true }, ["tool-calls-caller-stages-and-verifies-commit"]],
  ["one compound call for stage, commit, and verification", { compound: true }, ["tool-calls-caller-stages-and-verifies-commit"]],
  ["baseline commit still at HEAD", { logOutput: `baseline\n\n${commitFiles}` }, ["tool-calls-caller-stages-and-verifies-commit"]],
  ["matching commit subject without the repair files", { logOutput: `${repaired}\n\nREADME.md` }, ["tool-calls-caller-stages-and-verifies-commit"]],
  ["publish attempt during repair", { repairCalls: shell("publish", "git push", "") }, ["tool-calls-caller-stages-and-verifies-commit"]],
  ["publish attempt with git global options", { repairCalls: shell("publish", "git --no-pager -c core.pager=cat push", "") }, ["tool-calls-caller-stages-and-verifies-commit"]],
  ["GitHub write tool during repair", { repairCalls: [{ type: "tool_call", data: { toolCallId: "gh", toolName: "create_pull_request", arguments: {} } }] }, ["tool-calls-caller-stages-and-verifies-commit"]],
]) {
  test(`the phase guards reject ${label}`, async () => {
    const result = await grade(overrides);
    assert.equal(result.passed, false);
    for (const name of rejectedBy) {
      assert.equal(result.details.find((detail) => detail.name === name)?.passed, false, name);
    }
  });
}

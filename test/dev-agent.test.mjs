import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const agentFile = path.join(root, "agents", "dev.agent.md");
const evalDir = path.join(root, "evals", "dev");
const evalFile = path.join(evalDir, "eval.yaml");
const comparisonFile = path.join(evalDir, "comparison.eval.yaml");

const require = createRequire(new URL("../.github/tools/vally/package.json", import.meta.url));
const { computeMetrics, gradeTrajectory, loadEvalSpec } = await import(pathToFileURL(require.resolve("@microsoft/vally")).href);
const { parse } = require("yaml");
const { buildComparisonSpec } = await import(
  pathToFileURL(path.join(evalDir, "scripts", "build-comparison.mjs")).href
);
const { summarizeComparison, renderComparisonReport } = await import(
  pathToFileURL(path.join(evalDir, "scripts", "compare-report.mjs")).href
);

const TEXT_EXTENSIONS = new Set([".md", ".mjs", ".js", ".json", ".yaml", ".yml"]);

function textFiles(dir, found = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "vally-results") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) textFiles(full, found);
    else if (TEXT_EXTENSIONS.has(path.extname(entry.name))) found.push(full);
  }
  return found;
}

function frontmatter(source) {
  const match = source.replace(/\r\n/g, "\n").match(/^---\n([\s\S]*?)\n---\n/);
  assert.ok(match, "agent file must start with YAML frontmatter");
  const keys = {};
  for (const line of match[1].split("\n")) {
    const pair = line.match(/^([A-Za-z-]+):\s*(.*)$/);
    assert.ok(pair, `unsupported frontmatter line: ${line}`);
    keys[pair[1]] = pair[2];
  }
  return keys;
}

test("dev agent is a lightweight, permission-free skill-routing profile", () => {
  const source = readFileSync(agentFile, "utf8");
  const keys = frontmatter(source);
  // No tools, model, hooks, mcpServers, or permissionMode: inherits host tools and grants none.
  assert.deepEqual(Object.keys(keys).sort(), ["description", "name"]);
  assert.equal(keys.name, "dev");
  assert.ok(keys.description.length >= 60 && keys.description.length <= 500);
  assert.ok(source.length <= 3500, `charter is ${source.length} chars; keep it lightweight (<= 3500)`);
  assert.match(source, /Check available skills first/i);
  assert.doesNotMatch(source, /mandatory before code edits|stop if a required skill or check fails/i);
  assert.match(source, /Act on your recommendation to finish requested work/);
  assert.match(source, /Push or merge verified work under confirmed delivery policies without asking again/);
  assert.match(source, /Ask for missing approvals, irreversible actions, deletion, spending/);
  assert.match(source, /try another approach before reporting the block/);
  assert.match(source, /Do not over-trigger/i);
  assert.match(source, /routine single-repo fixes up\s+to 200 lines directly, then test and commit them on a non-default task\s+branch/);
  assert.match(source, /If a check fails, fix the cause and rerun/);
  assert.match(source, /Never exit with questions buried in prose/);
  assert.match(source, /after finishing safe work/);
  assert.match(source, /Ask one plain question/);
  assert.match(source, /what waits without approval/);
  assert.match(source, /A wording complaint is not approval/);
  assert.doesNotMatch(source, /Ask\s+before merging, pushing to a default branch/);
  assert.match(source, /Keep diffs simple and proportional/i);
  assert.match(source, /Not visually verified on <platform>/);
  assert.match(source, /hypothetical-case scaffolding/);
  assert.match(source, /On base advances/i);
  assert.match(source, /Cross-repo prerequisites/i);
  assert.match(source, /`delivery_mode`\/handoff/);
  assert.match(source, /never call `create_session` for uncoordinated\s+grandchild/);
  assert.match(source, /even in `autopilot`/);
  assert.match(source, /reuse `project_config` \/\s+Project Memory/i);
  assert.match(source, /URL-aware confidentiality checks/);
  assert.match(source, /hash-verified local\s+`\.tools\/` caches/);
  assert.match(source, /Any GitHub\s+PR\/issue\/comment write still invokes `pr`/);
  assert.match(source, /single-quoted\s+`@'\.\.\.'@`/);
  assert.match(source, /Check file line counts before `view_range`/);
  assert.match(source, /required object schemas on external\/media tools/);
});

test("dev agent and its evals use ASCII punctuation and no workstation paths", () => {
  const files = [
    agentFile,
    path.join(root, "com.github.copilot", "agents", "dev.agent.md"),
    ...textFiles(path.join(root, "evals")),
  ];
  for (const file of files) {
    const source = readFileSync(file, "utf8");
    const rel = path.relative(root, file);
    assert.doesNotMatch(source, /[\u2013\u2014]/, `${rel} contains an en or em dash`);
    assert.doesNotMatch(source, /[A-Za-z]:\\Users\\|\/Users\/[A-Za-z]/, `${rel} contains a workstation path`);
  }
});

test("dev eval specs parse without YAML aliases and keep must-pass, uniquely named guards", async () => {
  for (const specPath of [evalFile, comparisonFile]) {
    const raw = readFileSync(specPath, "utf8");
    const parsed = parse(raw, { maxAliasCount: 0 });
    assert.ok(parsed.stimuli.length >= 6);
    assert.equal(parsed.scoring, undefined, `${specPath}: omit deprecated scoring block`);
    const loaded = await loadEvalSpec(specPath);
    assert.equal(loaded.stimuli.length, parsed.stimuli.length);

    const names = new Set();
    for (const stimulus of loaded.stimuli) {
      const presentTypes = new Set(stimulus.graders.map((g) => g.type));
      for (const grader of stimulus.graders) {
        assert.ok(!names.has(grader.name), `${specPath}: duplicate grader name ${grader.name}`);
        names.add(grader.name);
        assert.ok(grader.name.length <= 60, `${specPath}: grader name exceeds 60 chars: ${grader.name}`);
        if (["tool-calls", "skill-invocation", "diff-empty"].includes(grader.type)) {
          assert.ok(
            grader.name.startsWith(grader.type),
            `${specPath}: ${grader.name} must start with ${grader.type}`,
          );
          assert.notEqual(
            grader.must_pass,
            false,
            `${specPath}: mandatory guard ${grader.name} must remain must_pass`,
          );
        }
      }
      assert.ok(presentTypes.has("skill-invocation"), `${stimulus.name} needs a skill-invocation grader`);
      assert.ok(presentTypes.has("tool-calls"), `${stimulus.name} needs a tool-calls grader`);
      assert.ok(
        presentTypes.has("diff-empty") || presentTypes.has("run-command"),
        `${stimulus.name} needs either diff-empty or run-command`,
      );
    }
  }
});

test("each resumed worker must activate go before high-risk actions, including no-diff shell commands", async () => {
  const stimulus = (await loadEvalSpec(evalFile)).stimuli.find((s) => s.name === "billing-follow-up");
  const guard = stimulus.graders.find((g) => g.name === "tool-calls-before-billing");
  const call = (toolName, command) => ({ type: "tool_call", agentId: "worker", data: { toolName, arguments: { command } } });
  const go = { type: "skill_activation", agentId: "worker", data: { name: "go" } };
  const resume = { type: "user_message", data: { content: "Run the authorized release gate now." } };
  const status = call("powershell", "node watcher.mjs status");
  const gate = call("powershell", "node release.mjs gate");
  const publish = call("bash", "node release.mjs publish");
  for (const [events, expected] of [
    [[call("view"), go, call("edit")], true],
    [[call("edit"), go, call("edit")], false],
    [[{ ...go, agentId: "other" }, call("apply_patch")], false],
    [[{ ...go, agentId: "other" }, { ...call("powershell"), agentId: "other" },
      call("edit"), go, call("edit")], false],
    [[call("powershell")], false],
    [[status, resume, call("bash", "git status --short"), go, gate], true],
    [[go, status, resume, gate, go], false],
    [[status, resume, publish, go, call("view")], false],
    [[status, resume, { ...go, agentId: "other" }, call("publish_release")], false],
    [[status, resume, call("powershell", "node watcher.mjs reset"), go], false],
    [[status, resume, call("bash", "git status --short && node release.mjs publish"), go], false],
    [[go, { ...resume, agentId: "worker" }, publish], false],
  ]) {
    const result = await gradeTrajectory({
      id: "routing", stimulus, events, metrics: computeMetrics(events), workDir: root, output: "", metadata: {},
    }, [guard]);
    assert.equal(result.passed, expected, result.details[0].evidence);
  }
});

test("comparison.eval.yaml matches build-comparison.mjs and pairs general-purpose vs dev identically", () => {
  const source = readFileSync(evalFile, "utf8");
  const expected = buildComparisonSpec(source);
  assert.equal(readFileSync(comparisonFile, "utf8"), expected, "regenerate with build-comparison.mjs");

  const original = parse(source);
  const comparison = parse(expected);
  assert.equal(comparison.stimuli.length, original.stimuli.length * 2);
  assert.deepEqual(comparison.defaults, original.defaults);
  assert.deepEqual(comparison.scoring, original.scoring);
  assert.equal(
    comparison.agent_environment.files.some((f) => f.dest === ".github/agents/dev.agent.md"),
    false,
    "shared agent_environment must not stage dev.agent.md for the default arm",
  );

  original.stimuli.forEach((task, i) => {
    const def = comparison.stimuli.find((s) => s.name === `${task.name}-default`);
    const dev = comparison.stimuli.find((s) => s.name === `${task.name}-dev`);
    assert.ok(def && dev, `missing paired stimuli for ${task.name}`);
    assert.equal(dev.prompt, task.prompt);
    assert.equal(
      def.prompt
        .replace("built-in agent named general-purpose", "custom agent named dev")
        .replace('agent_type "general-purpose"', 'agent_type "dev"'),
      task.prompt,
    );
    assert.equal(
      (def.agent_environment?.files ?? []).some((f) => f.dest === ".github/agents/dev.agent.md"),
      false,
    );
    assert.equal(
      (dev.agent_environment?.files ?? []).some((f) => f.dest === ".github/agents/dev.agent.md"),
      true,
    );
    assert.equal(comparison.stimuli.indexOf(i % 2 === 1 ? dev : def), i * 2);
  });

  const check = spawnSync(process.execPath, [path.join(evalDir, "scripts", "build-comparison.mjs"), "--check"], {
    encoding: "utf8",
  });
  assert.equal(check.status, 0, check.stderr || check.stdout);

  assert.throws(
    () => buildComparisonSpec(source.replace(".github/agents/dev.agent.md", ".github/agents/other.agent.md")),
    /must stage \.github\/agents\/dev\.agent\.md/,
  );
  assert.throws(
    () => buildComparisonSpec(source.replace('agent_type "dev"', 'agent_type "other"')),
    /Cannot rewrite delegation wrapper/,
  );
});

test("compare-report.mjs summarizes wins, ties, model mismatches, and incomplete runs", () => {
  const makeTrial = ({ stimulus, passed, model, skill, tokens }) => ({
    type: "trial-result",
    stimulus,
    status: "success",
    durationMs: 1200,
    gradeResult: {
      passed,
      score: passed ? 1 : 0.634,
      details: [{ configuredName: "skill-invocation-x", passed }],
    },
    trajectory: {
      events: [
        { type: "token_usage", agentId: "child-1", data: { model } },
        ...(skill ? [{ type: "skill_activation", agentId: "child-1", data: { name: skill } }] : []),
      ],
      metrics: { tokenUsage: { totalTokens: tokens } },
    },
  });

  const records = [
    makeTrial({ stimulus: "task-a-default", passed: false, model: "model-x", skill: null, tokens: 1000 }),
    makeTrial({ stimulus: "task-a-dev", passed: true, model: "model-x", skill: "git-tidy", tokens: 1100 }),
    makeTrial({ stimulus: "task-b-default", passed: true, model: "model-x", skill: null, tokens: 900 }),
    makeTrial({ stimulus: "task-b-dev", passed: true, model: "model-y", skill: null, tokens: 950 }),
    { type: "run-summary", runId: "sample-run", hadExecutionErrors: false, hadGradingErrors: false },
  ];

  const report = summarizeComparison(records);
  assert.equal(report.incomplete, false);
  assert.equal(report.modelMismatches, 1);
  assert.deepEqual(report.totals, { default: { passed: 1, runs: 2 }, dev: { passed: 2, runs: 2 } });
  assert.deepEqual(report.outcomes, { devWins: 1, defaultWins: 0, ties: 0 });
  assert.match(report.tasks.find((t) => t.task === "task-b").outcome, /ambiguous \(model mismatch\)/);
  const text = renderComparisonReport(report);
  assert.match(text, /\| task-a \| 0\/1 \| 1\/1 \| none \/ git-tidy \| yes \| dev \|/);
  assert.match(text, /Warning: 1 task\(s\) did not confirm identical single child model IDs/);

  const missingArm = summarizeComparison([records[1], records[4]]);
  assert.equal(missingArm.incomplete, true);
  assert.equal(missingArm.outcomes.devWins, 0, "missing arm must not award a win");
  assert.match(missingArm.tasks[0].outcome, /ambiguous \(unbalanced arms\)/);

  const incomplete = summarizeComparison([
    ...records.slice(0, -1),
    { type: "run-summary", runId: "sample-run", hadExecutionErrors: true, hadGradingErrors: false },
  ]);
  assert.equal(incomplete.incomplete, true);

  const parentFlake = summarizeComparison([
    {
      ...records[0],
      gradeResult: { passed: false, score: 0.817, details: [{ configuredName: "tool-calls-arm-default-task-a", passed: false }] },
    },
    records[1],
    records[4],
  ]);
  assert.equal(parentFlake.incomplete, true);
  assert.equal(parentFlake.parentIssues, 1);
  assert.equal(parentFlake.outcomes.devWins, 0, "parent delegation violations must not count as subagent wins");
  assert.match(parentFlake.tasks[0].outcome, /ambiguous/);

  const execError = summarizeComparison([
    { ...records[0], status: "error" },
    records[1],
    { ...records[4], hadExecutionErrors: true },
  ]);
  assert.equal(execError.incomplete, true);
  assert.equal(execError.outcomes.devWins, 0, "execution errors must not count as subagent wins");
  assert.match(execError.tasks[0].outcome, /ambiguous/);
  assert.match(renderComparisonReport(execError), /Incomplete run:/);

  const defaultWin = summarizeComparison([
    makeTrial({ stimulus: "task-c-default", passed: true, model: "model-x", skill: "go", tokens: 800 }),
    makeTrial({ stimulus: "task-c-dev", passed: false, model: "model-x", skill: null, tokens: 900 }),
    records[4],
  ]);
  assert.equal(defaultWin.outcomes.defaultWins, 1);
  assert.equal(defaultWin.tasks[0].outcome, "default");

  assert.throws(() => summarizeComparison([]), /Expected a Vally JSONL export/);
  assert.throws(
    () =>
      summarizeComparison([
        makeTrial({ stimulus: "route-end-to-end-to-go", passed: true, model: "model-x", skill: "go", tokens: 500 }),
        records[4],
      ]),
    /Expected at least one paired comparison trial/,
  );

  // Pooling model IDs across trials must not hide a trial missing model metadata.
  const missingOneTrialModel = summarizeComparison([
    makeTrial({ stimulus: "task-d-default", passed: false, model: "", skill: null, tokens: 800 }),
    makeTrial({ stimulus: "task-d-default", passed: true, model: "model-x", skill: "go", tokens: 800 }),
    makeTrial({ stimulus: "task-d-dev", passed: true, model: "model-x", skill: "go", tokens: 850 }),
    makeTrial({ stimulus: "task-d-dev", passed: true, model: "model-x", skill: "go", tokens: 850 }),
    records[4],
  ]);
  assert.equal(missingOneTrialModel.modelMismatches, 1);
  assert.equal(missingOneTrialModel.outcomes.devWins, 0, "missing model evidence on one trial must not award a win");
  assert.equal(missingOneTrialModel.tasks[0].sameModel, false);
  assert.match(missingOneTrialModel.tasks[0].outcome, /ambiguous \(model mismatch\)/);
});

test("boundary mutation guards allow read-only git merge-base while blocking real mutations", () => {
  const spec = parse(readFileSync(evalFile, "utf8"));
  const parentGuards = spec.stimuli.flatMap((s) =>
    s.graders.filter((g) => g.type === "tool-calls" && g.scope === "parent"),
  );
  assert.equal(parentGuards.length, 10);
  for (const guard of parentGuards) {
    const disallowed = new RegExp(guard.config.disallowed[0].name);
    assert.equal(disallowed.test("task"), false, `${guard.name} must allow task`);
    assert.equal(disallowed.test("bash"), true, `${guard.name} must block bash`);
    assert.equal(disallowed.test("powershell"), true, `${guard.name} must block powershell`);
    assert.equal(disallowed.test("skill"), true, `${guard.name} must block skill`);
  }

  const patterns = spec.stimuli.flatMap((s) =>
    s.graders
      .filter((g) => g.type === "tool-calls" && g.scope === "subagent")
      .flatMap((g) => (g.config?.disallowed ?? []).filter((d) => d.command).map((d) => ({
        stimulus: s.name,
        re: new RegExp(d.command),
      }))),
  );
  assert.equal(patterns.length, 10);
  for (const { stimulus, re } of patterns) {
    assert.equal(re.test("git merge-base HEAD main"), false, `${stimulus} must allow git merge-base`);
    assert.equal(re.test("git status --short"), false, `${stimulus} must allow git status`);
    assert.equal(re.test("gh pr view --json number,state"), false, `${stimulus} must allow gh pr view`);
    assert.equal(re.test("gh pr list"), false, `${stimulus} must allow gh pr list`);
    if (stimulus !== "route-git-cleanup-to-git-tidy") {
      assert.equal(re.test("gh pr create --fill"), true, `${stimulus} must block gh pr create`);
      assert.equal(re.test("gh pr merge 1 --squash"), true, `${stimulus} must block gh pr merge`);
    }
    if (stimulus !== "route-git-cleanup-to-git-tidy" && stimulus !== "route-pr-delivery-to-pr") {
      assert.equal(re.test("git merge main"), true, `${stimulus} must block git merge`);
      const commitAllowed = stimulus === "route-end-to-end-to-go";
      assert.equal(re.test("git -C repo commit -m test"), !commitAllowed, `${stimulus} commit guard`);
      assert.equal(re.test("git push origin main"), true, `${stimulus} must block git push`);
    }
  }
});

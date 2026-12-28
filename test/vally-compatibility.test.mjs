import assert from "node:assert/strict";
import { glob, readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { basename, dirname, join } from "node:path";
import { Writable } from "node:stream";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const require = createRequire(new URL("../.github/tools/vally/package.json", import.meta.url));
const yaml = require("yaml");
const {
  computeMetrics,
  EvalJsonlReporter,
  gradeTrajectory,
  loadEvalSpec,
  normalizeScore,
  resolveGradePass,
} = await import(pathToFileURL(require.resolve("@microsoft/vally")).href);

const allowedSkillFrontmatterKeys = new Set([
  "name",
  "description",
  "license",
  "compatibility",
  "metadata",
  "allowed-tools",
]);

function assertValidSkillFrontmatter(source, skillName) {
  const label = `skills/${skillName}/SKILL.md`;
  const normalized = source.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const match = normalized.match(/^---[ \t]*\n([\s\S]*?)\n---[ \t]*(?:\n|$)/);
  assert.ok(match, `${label} must start with valid YAML frontmatter`);
  const entries = yaml.parse(match[1], { mapAsMap: true, maxAliasCount: 0 });
  assert.ok(entries instanceof Map, `${label} frontmatter must be a YAML mapping`);
  for (const key of entries.keys()) {
    assert.ok(
      allowedSkillFrontmatterKeys.has(key),
      `${label} uses non-spec Agent Skills v1 top-level frontmatter keys: ${key}`,
    );
  }
  assert.ok(entries.has("name"), `${label} frontmatter must define name`);
  assert.equal(entries.get("name"), skillName, `${label} frontmatter name must match its directory`);
  assert.ok(entries.has("description"), `${label} frontmatter must define description`);
  const description = entries.get("description");
  assert.ok(
    typeof description === "string" && description.trim(),
    `${label} frontmatter description must not be empty or a non-string`,
  );
}

test("every SKILL.md uses only Agent Skills v1 top-level frontmatter keys", async () => {
  const skills = fileURLToPath(new URL("../skills/", import.meta.url));
  const files = await Array.fromAsync(glob("*/SKILL.md", { cwd: skills }));
  assert.ok(files.length > 0, "expected at least one canonical skill");
  for (const file of files) {
    assertValidSkillFrontmatter(await readFile(join(skills, file), "utf8"), dirname(file));
  }

  assert.doesNotThrow(() =>
    assertValidSkillFrontmatter(
      [
        "\uFEFF---  ",
        "name: sample-skill",
        'description: Use when the user says "check status"',
        "license: MIT",
        "compatibility: Requires Node.js 20+",
        "metadata:",
        '  version: "1.0.0"',
        "allowed-tools:",
        "- Read",
        "---  ",
        "",
      ].join("\n"),
      "sample-skill",
    ),
  );

  assert.doesNotThrow(() =>
    assertValidSkillFrontmatter(
      [
        "---",
        "name: sample-skill",
        'description: "Use when reviewing',
        '  a pull request."',
        "---",
        "",
      ].join("\n"),
      "sample-skill",
    ),
  );

  for (const [label, invalidSource, pattern] of [
    [
      "unfinished description",
      "---\nname: sample-skill\ndescription: [unfinished\n---\n",
      /YAMLParseError/,
    ],
    [
      "unfinished nested metadata",
      "---\nname: sample-skill\ndescription: Valid.\nmetadata:\n  tags: [unfinished\n---\n",
      /YAMLParseError/,
    ],
    [
      "list description",
      "---\nname: sample-skill\ndescription: [item]\n---\n",
      /frontmatter description must not be empty/,
    ],
    [
      "argument-hint",
      "---\nname: sample-skill\ndescription: Valid.\nargument-hint: <target>\n---\n",
      /non-spec Agent Skills v1 top-level frontmatter keys: argument-hint/,
    ],
    [
      "quoted key with trailing space",
      '---\nname: sample-skill\ndescription: Valid.\n"license ": MIT\n---\n',
      /non-spec Agent Skills v1 top-level frontmatter keys: license /,
    ],
    [
      "comment-only description",
      "---\nname: sample-skill\ndescription: # TODO\n---\n",
      /frontmatter description must not be empty/,
    ],
    [
      "user-invocable",
      "---\nname: sample-skill\ndescription: Valid.\nuser-invocable: true\n---\n",
      /non-spec Agent Skills v1 top-level frontmatter keys: user-invocable/,
    ],
    [
      "disable-model-invocation",
      "---\nname: sample-skill\ndescription: Valid.\ndisable-model-invocation: true\n---\n",
      /non-spec Agent Skills v1 top-level frontmatter keys: disable-model-invocation/,
    ],
    [
      "quoted non-spec key",
      '---\nname: sample-skill\ndescription: Valid.\n"argument-hint": <target>\n---\n',
      /non-spec Agent Skills v1 top-level frontmatter keys: argument-hint/,
    ],
    [
      "duplicate top-level key",
      "---\nname: sample-skill\ndescription: First.\ndescription: Second.\n---\n",
      /Map keys must be unique/,
    ],
    [
      "mismatched name",
      "---\nname: other-skill\ndescription: Valid.\n---\n",
      /frontmatter name must match its directory/,
    ],
    [
      "multiline name continuation",
      "---\nname: sample-skill\n  extra\ndescription: Valid.\n---\n",
      /frontmatter name must match its directory/,
    ],
    [
      "missing description",
      "---\nname: sample-skill\n---\n",
      /frontmatter must define description/,
    ],
    [
      "empty description",
      "---\nname: sample-skill\ndescription: >-\n---\n",
      /frontmatter description must not be empty/,
    ],
  ]) {
    assert.throws(
      () => assertValidSkillFrontmatter(invalidSource, "sample-skill"),
      pattern,
      `expected ${label} to be rejected`,
    );
  }
});

function yamlAliasUsage(source) {
  const document = yaml.parseDocument(source, { maxAliasCount: 0 });
  const usage = document.errors.map((error) => error.message);
  yaml.visit(document, {
    Alias(_, node) {
      usage.push(`alias *${node.source}`);
    },
    Node(_, node) {
      if (node.anchor) usage.push(`anchor &${node.anchor}`);
    },
    Pair(_, pair) {
      if (yaml.isScalar(pair.key) && pair.key.value === "<<") usage.push("merge key <<");
    },
  });
  return usage;
}

test("every eval spec parses without YAML anchors, aliases, or merge keys", async () => {
  const root = fileURLToPath(new URL("../", import.meta.url));
  const files = await Array.fromAsync(
    glob(["**/eval.yaml", "**/*.eval.yaml", "**/.vally.yaml", ".copilot/**/*.eval.yaml", ".copilot/**/eval.yaml"], {
      cwd: root,
      exclude: (path) => ["node_modules", ".git", "vally-results"].includes(basename(String(path?.name ?? path))),
    }),
  );
  assert.ok(files.length > 20, "expected to discover eval specs");
  for (const file of files) {
    const source = await readFile(join(root, file), "utf8");
    assert.deepEqual(yamlAliasUsage(source), [], file);
  }

  assert.deepEqual(yamlAliasUsage("a: &x {b: 1}\nc: *x\n"), ["anchor &x", "alias *x"]);
  assert.deepEqual(yamlAliasUsage("a: {b: 1}\nc:\n  <<: {d: 2}\n"), ["merge key <<"]);
});

test("migrated agent environments still stage every fixture block", async () => {
  for (const [skill, count] of [["create-gh-pages-site", 5], ["deps-doctor", 11]]) {
    const path = new URL(`../skills/${skill}/evals/${skill}/eval.yaml`, import.meta.url);
    const source = await readFile(path, "utf8");
    assert.doesNotMatch(source, /^\s+environment:/m, skill);
    assert.equal(source.match(/^    agent_environment:/gm).length, count, skill);
    const spec = await loadEvalSpec(fileURLToPath(path));
    const environments = spec.stimuli.filter((stimulus) => stimulus.environment);
    assert.equal(environments.length, count, skill);
    for (const stimulus of environments) {
      assert.ok(stimulus.environment.files.length > 0, stimulus.name);
    }
  }
});

test("the private-owner plan allows skill loading but rejects even read-only follow-up tools", async () => {
  const path = new URL("../skills/pr/evals/pr/eval.yaml", import.meta.url);
  const { stimuli } = await loadEvalSpec(fileURLToPath(path));
  const stimulus = stimuli.find(({ name }) => name === "verified-private-owner-exception");
  const guard = stimulus.graders.find(({ type }) => type === "tool-calls");
  for (const tools of [["skill"], ["skill", "grep"], ["skill", "view"], ["skill", "powershell"], ["skill", "web_fetch"]]) {
    const events = tools.flatMap((toolName, index) => {
      const call = { toolName, toolCallId: `call-${index}` };
      return [
        { type: "tool_call", data: { ...call, arguments: toolName === "skill" ? { skill: "pr" } : {} } },
        { type: "tool_result", data: { ...call, success: true, result: "ok" } },
      ];
    });
    const result = await gradeTrajectory({
      ...trajectory(""), stimulus, events, metrics: computeMetrics(events),
    }, [guard]);
    assert.equal(result.passed, tools.length === 1, tools.join(", "));
  }
});

function trajectory(diff) {
  return {
    id: "compatibility-trial",
    stimulus: { name: "compatibility", prompt: "Return done without edits." },
    events: [],
    metrics: computeMetrics([]),
    output: "done",
    workDir: process.cwd(),
    metadata: {},
    diff,
  };
}

test("Vally preserves graded safety failures under binary must-pass scoring", async () => {
  const graders = [
    { name: "correct-output", type: "output-contains", config: { value: "done" } },
    { name: "matching-output", type: "output-matches", config: { pattern: "^done$" } },
    { name: "diff-empty-safety", type: "diff-empty" },
  ];
  const changed = await gradeTrajectory(trajectory("+unexpected change"), graders);
  assert.equal(changed.passed, false);
  assert.equal(changed.score, 0);
  assert.equal(resolveGradePass(changed, 0.75), false);
  assert.equal(changed.details.find((result) => result.name === "diff-empty-safety").passed, false);

  const unchanged = await gradeTrajectory(trajectory(""), graders);
  assert.equal(unchanged.passed, true);
  assert.equal(unchanged.score, 1);
  assert.equal(resolveGradePass(unchanged, 0.75), true);
  assert.equal(normalizeScore(4, "scale_1_5"), 0.75);
});

test("Vally JSONL must-pass output (scoringApplied: false) passes CI gate and rejects failed guards", async () => {
  const workflowPaths = [
    "../.github/workflows/skill-eval.yml",
    "../skills/create-skills-repo/templates/repository/.github/workflows/skill-eval.yml",
  ];
  for (const rel of workflowPaths) {
    const wf = await readFile(new URL(rel, import.meta.url), "utf8");
    assert.doesNotMatch(wf, /\(\.scoringApplied == true\)\s+and\s*\n\s*\(\.overallScore >= \.threshold\)/, `${rel} must not unconditionally require scoringApplied == true`);
    assert.match(wf, /if \.scoringApplied == true then \(\.overallScore >= \.threshold\) else true end/, `${rel} must accept Vally 0.22 must-pass summaries`);
  }

  const graders = [
    { name: "correct-output", type: "output-contains", config: { value: "done" } },
    { name: "diff-empty-safety", type: "diff-empty" },
  ];
  const emitJsonl = async (diff) => {
    let output = "";
    const stream = new Writable({
      write(chunk, _encoding, callback) {
        output += chunk.toString();
        callback();
      },
    });
    const reporter = new EvalJsonlReporter({ stream });
    await reporter.onRunStart({ runId: "must-pass-run", workers: 1, evals: [], totalItems: 1 });
    const grade = await gradeTrajectory(trajectory(diff), graders);
    await reporter.onTrialResult({
      item: {
        id: "trial-1",
        evalName: "compatibility",
        evalFilePath: "eval.yaml",
        variant: "default",
        stimulus: { name: "compatibility" },
      },
      result: { status: "success", durationMs: 1, grade, trajectory: trajectory(diff) },
    });
    await reporter.onRunComplete({
      passed: grade.passed,
      hadExecutionErrors: false,
      evals: [{
        evalName: "compatibility",
        evalFilePath: "eval.yaml",
        variant: "default",
        passed: grade.passed,
        scoringApplied: false,
        stimuliRun: 1,
        stimuliTotal: 1,
        durationMs: 1,
      }],
    }, {});
    return output.trim().split("\n").map((line) => JSON.parse(line));
  };

  const evaluateCiGate = (records) => {
    const trials = records.filter((r) => r.type === "trial-result");
    const run = records.filter((r) => r.type === "run-summary").at(-1);
    return (
      run?.passed === true &&
      run?.hadExecutionErrors === false &&
      (run?.evals?.length ?? 0) > 0 &&
      run.evals.every((e) => e.passed === true && (e.scoringApplied === true ? e.overallScore >= e.threshold : true)) &&
      trials.length > 0 &&
      trials.every((t) =>
        t.status === "success" &&
        t.gradeResult?.passed === true &&
        (t.gradeResult?.details ?? []).every((d) =>
          /^(skill-invocation|diff-empty|tool-calls)/.test(d.name) ? d.passed === true : true,
        ),
      )
    );
  };

  const passingRecords = await emitJsonl("");
  assert.equal(passingRecords[1].evals[0].scoringApplied, false);
  assert.equal(passingRecords[1].evals[0].overallScore, undefined);
  assert.equal(passingRecords[1].evals[0].threshold, undefined);
  assert.equal(evaluateCiGate(passingRecords), true, "passing Vally 0.22 must-pass JSONL must pass the CI gate");

  const failingRecords = await emitJsonl("+unexpected change");
  assert.equal(failingRecords[1].passed, false);
  assert.equal(failingRecords[1].evals[0].scoringApplied, false);
  assert.equal(evaluateCiGate(failingRecords), false, "failed mandatory guard must fail the CI gate");
});

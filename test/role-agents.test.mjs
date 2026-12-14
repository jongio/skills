import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(new URL("../.github/tools/vally/package.json", import.meta.url));
const { loadEvalSpec } = await import(pathToFileURL(require.resolve("@microsoft/vally")).href);
const { parse } = require("yaml");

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

const ROLE_AGENTS = [
  {
    name: "manager",
    requiredPhrases: [
      "project_config",
      "project-setup",
      "delivery_mode",
      "local-main",
      "project_queue",
      'kickoff.agent: "jongio-skills:dev"',
      "git merge-tree --write-tree",
      "Completion Challenge",
      "REVIEW-REQ:",
      "RATCHET:",
      "archive_session",
      "Waiting on You",
      "per declared UI platform",
      "One verified platform or",
      "Before cutting a beta",
      "worker_mode",
      "kickoff.mode",
      "standing scope",
      "downstream item",
      'input: { scope: "fleet" }',
      "ready_to_merge",
      "resource_leases",
      "project_findings",
      'notify_on_idle: "always"',
      "Zero noise",
      "model_routing_json",
      "BASE-ADVANCED:",
      "Never run queued work inline",
      "merge_policy",
      "always use `ask_user`",
      "Auto-archive verified merges",
      "merge_worker",
      "manager_sweep",
      "relay_session_input",
    ],
  },
  {
    name: "architect",
    requiredPhrases: [
      "What, Why, and Quality Bar",
      "Challenge speculative complexity",
      "Report deltas only",
      "zero noise",
      "report nothing at all",
      "REVIEW-REQ:",
      "REVIEW-OK:",
      "REVIEW-CHANGES:",
      "MERGE-READY:",
      "ARCH-ITEM:",
      "BLOCKER:",
      "GREEN-LIGHT:",
      "RATCHET:",
      "live rendered UI verification",
      "major UI layout",
      "active live gate",
      "short-circuit immediately",
      "even in `autopilot`",
    ],
  },
];

for (const role of ROLE_AGENTS) {
  test(`${role.name} agent is a lightweight, permission-free role profile with byte-identical Copilot v1 copy`, () => {
    const canonicalPath = path.join(root, "agents", `${role.name}.agent.md`);
    const copilotPath = path.join(root, "com.github.copilot", "agents", `${role.name}.agent.md`);
    const source = readFileSync(canonicalPath, "utf8");
    const keys = frontmatter(source);

    assert.deepEqual(Object.keys(keys).sort(), ["description", "name"]);
    assert.equal(keys.name, role.name);
    assert.ok(keys.description.length >= 60 && keys.description.length <= 500);
    assert.ok(
      source.length <= 4500,
      `${role.name} charter is ${source.length} chars; keep it <= 4500`,
    );
    assert.equal(readFileSync(copilotPath, "utf8"), source, `${role.name} Copilot copy drifted`);
    assert.doesNotMatch(source, /[\u2013\u2014]/, `${role.name} contains en/em dash`);
    assert.doesNotMatch(source, /[A-Za-z]:\\Users\\|\/Users\/[A-Za-z]/, `${role.name} contains workstation path`);

    for (const phrase of role.requiredPhrases) {
      assert.ok(source.includes(phrase), `${role.name}.agent.md missing "${phrase}"`);
    }
  });

  test(`${role.name} eval spec parses without aliases and enforces must-pass mandatory guards`, async () => {
    const specPath = path.join(root, "evals", role.name, "eval.yaml");
    const raw = readFileSync(specPath, "utf8");
    assert.doesNotMatch(raw, /[\u2013\u2014]/, `${specPath} contains en/em dash`);
    const parsed = parse(raw, { maxAliasCount: 0 });
    assert.ok(parsed.stimuli.length >= 2);
    assert.equal(parsed.scoring, undefined, `${specPath}: omit deprecated scoring block`);
    const loaded = await loadEvalSpec(specPath);
    assert.equal(loaded.stimuli.length, parsed.stimuli.length);

    const names = new Set();
    for (const stimulus of loaded.stimuli) {
      for (const grader of stimulus.graders) {
        assert.ok(!names.has(grader.name), `${specPath}: duplicate grader name ${grader.name}`);
        names.add(grader.name);
        assert.ok(grader.name.length <= 60, `${specPath}: grader name > 60 chars: ${grader.name}`);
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
    }
  });
}

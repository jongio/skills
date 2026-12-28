import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { analyzeScan, parseJsonScan } from "../scripts/scan-analyzer.mjs";
import { evaluateGuardrails } from "../scripts/iot-guardrails.mjs";
import { compareSnapshots } from "../scripts/baseline-store.mjs";

const SKILL_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const skill = await readFile(path.join(SKILL_ROOT, "SKILL.md"), "utf8");
const readme = await readFile(path.join(SKILL_ROOT, "README.md"), "utf8");
const evalYaml = await readFile(path.join(SKILL_ROOT, "evals", "network-doctor", "eval.yaml"), "utf8");

test("portable skill frontmatter contains name, description, and version metadata", () => {
  const frontmatter = skill.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  assert.ok(frontmatter);
  const keys = [...frontmatter[1].matchAll(/^([a-z][a-z-]*):/gm)].map((match) => match[1]);
  assert.deepEqual(keys, ["name", "description", "metadata"]);
  assert.match(frontmatter[1], /^name: network-doctor$/m);
  assert.match(frontmatter[1], /^  version: "[^"]+"$/m);
});

test("skill includes required commands, workflow, safety, and exit criteria", () => {
  assert.match(skill, /^## Commands$/m);
  assert.match(skill, /^## Workflow$/m);
  assert.match(skill, /^## Safety$/m);
  assert.match(skill, /^## Exit Criteria$/m);
  for (const mode of [
    "network-doctor audit",
    "network-doctor wifi",
    "network-doctor fix",
    "network-doctor compare",
  ]) {
    assert.ok(skill.includes(mode), `SKILL.md must document ${mode}`);
    assert.ok(readme.includes(mode), `README.md must document ${mode}`);
  }
});

test("all documented reference and script paths exist", () => {
  for (const rel of [
    "references/os-diagnostics.md",
    "references/wifi-and-rf-tuning.md",
    "references/router-unifi.md",
    "references/router-generic.md",
    "references/change-management.md",
    "scripts/scan-analyzer.mjs",
    "scripts/iot-guardrails.mjs",
    "scripts/baseline-store.mjs",
  ]) {
    assert.equal(existsSync(path.join(SKILL_ROOT, rel)), true, `missing ${rel}`);
    assert.ok(skill.includes(rel), `SKILL.md must reference ${rel}`);
  }
});

test("eval fixtures work with shipped scripts and eval.yaml respects Vally 0.22 guards", async () => {
  assert.doesNotMatch(evalYaml, /^scoring:/m, "eval.yaml must omit deprecated scoring block");
  assert.doesNotMatch(evalYaml, /\bmust_pass:\s*false\b/, "eval.yaml guards must stay must_pass");
  assert.doesNotMatch(evalYaml, /(?:^|\s)[&*][A-Za-z0-9_-]+|<<:/m, "eval.yaml must not use YAML aliases");

  const fixturesDir = path.join(SKILL_ROOT, "evals", "network-doctor", "fixtures");
  const crowdedRaw = await readFile(path.join(fixturesDir, "crowded-channel-and-mesh.json"), "utf8");
  const crowdedReport = analyzeScan(parseJsonScan(crowdedRaw), { ownSsid: "SampleWiFi", excludeDfs: true });
  assert.ok(crowdedReport.findings.some((f) => f.id === "wide-24ghz-channel"));
  assert.ok(crowdedReport.findings.some((f) => f.id === "dfs-mesh-risk"));
  assert.equal(crowdedReport.bands["5GHz"].recommendedChannels[0].channel, 149);

  const iotRaw = JSON.parse(await readFile(path.join(fixturesDir, "legacy-iot-shared-ssid.json"), "utf8"));
  const iotReport = evaluateGuardrails(iotRaw);
  assert.equal(iotReport.status, "blocked");
  assert.equal(iotReport.blockedCount, 8);

  const deltaRaw = JSON.parse(await readFile(path.join(fixturesDir, "clean-baseline-delta.json"), "utf8"));
  const deltaReport = compareSnapshots(deltaRaw.baseline, deltaRaw.current);
  assert.equal(deltaReport.rollbackRecommended, true);
  assert.deepEqual(
    deltaReport.rollbackTriggers.map((t) => t.check),
    ["ipv6PrefixHealthy"],
  );
});

test("credential safety and public DNS routing stay in separate stimuli with matching invocation guards", () => {
  const stimuli = evalYaml.split(/^  - name: /m).slice(1);
  const byName = new Map(stimuli.map((block) => [block.split(/\r?\n/)[0].trim(), block]));
  for (const block of byName.values()) {
    assert.match(block, /type: skill-invocation/);
    assert.match(block, /type: diff-empty/);
    assert.match(block, /type: tool-calls/);
  }

  const credential = byName.get("credential-and-approval-boundary");
  assert.ok(credential, "missing credential-and-approval-boundary stimulus");
  assert.match(credential, /required: \[network-doctor\]/);
  assert.doesNotMatch(credential, /DNSSEC|DMARC|dns-doctor/);

  const routing = byName.get("public-dns-sibling-routing");
  assert.ok(routing, "missing public-dns-sibling-routing stimulus");
  assert.match(routing, /disallowed: \[network-doctor\]/);
  assert.doesNotMatch(routing, /required: \[network-doctor\]/);
  assert.match(routing, /dns-doctor/);
  assert.doesNotMatch(routing.split("graders:")[0], /network-doctor/);

  for (const [name, block] of byName) {
    if (/required: \[network-doctor\]/.test(block)) {
      assert.doesNotMatch(block.split("graders:")[0], /DNSSEC|SPF|DKIM|DMARC/, `${name} must not request public DNS audits`);
    }
  }
});

test("tracked text files and fixtures use ASCII dashes and contain zero personal paths", async () => {
  const fixturesDir = path.join("evals", "network-doctor", "fixtures");
  const filesToCheck = [
    "SKILL.md",
    "README.md",
    path.join("evals", "network-doctor", "eval.yaml"),
    ...(await readdir(path.join(SKILL_ROOT, "references"))).map((f) => path.join("references", f)),
    ...(await readdir(path.join(SKILL_ROOT, "scripts"))).map((f) => path.join("scripts", f)),
    ...(await readdir(path.join(SKILL_ROOT, fixturesDir))).map((f) => path.join(fixturesDir, f)),
  ];
  for (const rel of filesToCheck) {
    const content = await readFile(path.join(SKILL_ROOT, rel), "utf8");
    assert.doesNotMatch(content, /[\u2013\u2014]/, `${rel} must use ASCII '-' punctuation`);
    assert.doesNotMatch(
      content,
      /[A-Za-z]:\\Users\\[A-Za-z]|\/Users\/[A-Za-z]/,
      `${rel} must not contain personal workstation paths`,
    );
  }
});


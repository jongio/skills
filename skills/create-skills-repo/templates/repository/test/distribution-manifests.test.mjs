import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (...parts) => readFile(path.join(root, ...parts), "utf8");
const parse = async (...parts) => JSON.parse(await read(...parts));
const escapeRegex = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const allowedSkillFrontmatterKeys = new Set([
  "name",
  "description",
  "license",
  "compatibility",
  "metadata",
  "allowed-tools",
]);

function parseFrontmatterScalar(rawValue, label) {
  const value = rawValue.trim();
  if (value.startsWith('"')) {
    const match = value.match(/^"(?:[^"\\]|\\.)*"/);
    assert.ok(match, `${label} has an unterminated double-quoted YAML scalar`);
    const trailing = value.slice(match[0].length).trim();
    assert.ok(
      trailing === "" || trailing.startsWith("#"),
      `${label} has invalid trailing content after its YAML scalar`,
    );
    return JSON.parse(match[0]).trim();
  }
  if (value.startsWith("'")) {
    const match = value.match(/^'(?:[^']|'')*'/);
    assert.ok(match, `${label} has an unterminated single-quoted YAML scalar`);
    const trailing = value.slice(match[0].length).trim();
    assert.ok(
      trailing === "" || trailing.startsWith("#"),
      `${label} has invalid trailing content after its YAML scalar`,
    );
    return match[0].slice(1, -1).replaceAll("''", "'").trim();
  }
  return value.replace(/(?:^|\s+)#.*$/, "").trim();
}

function assertValidSkillFrontmatter(source, skillName) {
  const label = `skills/${skillName}/SKILL.md`;
  const normalized = source.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const match = normalized.match(/^---[ \t]*\n([\s\S]*?)\n---[ \t]*(?:\n|$)/);
  assert.ok(match, `${label} must start with valid YAML frontmatter`);

  const lines = match[1].split("\n");
  const entries = new Map();
  let currentKey = null;

  for (const line of lines) {
    if (line.trim() === "" || /^#/.test(line)) {
      continue;
    }
    if (/^[ \t]+/.test(line)) {
      assert.ok(
        currentKey !== null,
        `${label} has indented content before any top-level key`,
      );
      entries.get(currentKey).continuations.push(line);
      continue;
    }
    if (/^-(?:\s|$)/.test(line)) {
      assert.ok(
        currentKey !== null,
        `${label} frontmatter must be a YAML mapping`,
      );
      entries.get(currentKey).continuations.push(line);
      continue;
    }
    const keyMatch = line.match(
      /^(?:"([^"]+)"|'([^']+)'|([^\s:#][^:#]*?))\s*:(?:\s(.*)|$)/,
    );
    assert.ok(keyMatch, `${label} has malformed YAML frontmatter line: ${line}`);
    const key = keyMatch[1] ?? keyMatch[2] ?? keyMatch[3].trim();
    assert.equal(
      entries.has(key),
      false,
      `${label} has duplicate top-level frontmatter key: ${key}`,
    );
    entries.set(key, { rawValue: keyMatch[4] ?? "", continuations: [] });
    currentKey = key;
  }

  const unsupportedKeys = [...entries.keys()].filter(
    (key) => !allowedSkillFrontmatterKeys.has(key),
  );
  assert.deepEqual(
    unsupportedKeys,
    [],
    `${label} uses non-spec Agent Skills v1 top-level frontmatter keys: ${unsupportedKeys.join(", ")}`,
  );

  assert.ok(entries.has("name"), `${label} frontmatter must define name`);
  const nameEntry = entries.get("name");
  assert.equal(
    nameEntry.continuations.filter((line) => !line.trim().startsWith("#")).length,
    0,
    `${label} frontmatter name must be a single-line scalar`,
  );
  assert.equal(
    parseFrontmatterScalar(nameEntry.rawValue, `${label} name`),
    skillName,
    `${label} frontmatter name must match its directory`,
  );

  assert.ok(
    entries.has("description"),
    `${label} frontmatter must define description`,
  );
  const descriptionEntry = entries.get("description");
  const descriptionHeader = descriptionEntry.rawValue
    .trim()
    .replace(/(?:^|\s+)#.*$/, "")
    .trim();
  let description;
  if (/^[>|](?:[+-][1-9]?|[1-9][+-]?)?$/.test(descriptionHeader)) {
    description = descriptionEntry.continuations
      .map((line) => line.trim())
      .filter(Boolean)
      .join(" ");
  } else if (descriptionHeader === "") {
    description = descriptionEntry.continuations
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith("#"))
      .join(" ");
  } else {
    const descriptionSource =
      descriptionEntry.continuations.length > 0
        ? [
            descriptionEntry.rawValue.trim(),
            ...descriptionEntry.continuations.map((line) => line.trim()),
          ]
            .filter(Boolean)
            .join(" ")
        : descriptionEntry.rawValue;
    description = parseFrontmatterScalar(
      descriptionSource,
      `${label} description`,
    );
  }
  assert.ok(
    description.length > 0,
    `${label} frontmatter description must not be empty`,
  );
}

test("release versions match all plugin manifests and skill listings", () => {
  const result = spawnSync(process.execPath, [path.join(root, "scripts", "version-skills.mjs"), "check"], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stdout + result.stderr);
});

async function skillNames() {
  return (await readdir(path.join(root, "skills"), { withFileTypes: true }))
    .filter(
      (entry) =>
        entry.isDirectory() &&
        existsSync(path.join(root, "skills", entry.name, "SKILL.md")),
    )
    .map((entry) => entry.name)
    .sort();
}

async function walk(current) {
  const files = [];
  for (const entry of await readdir(current, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === ".git") continue;
    const absolute = path.join(current, entry.name);
    if (entry.isDirectory()) files.push(...await walk(absolute));
    else files.push(absolute);
  }
  return files;
}

function assertRunBlocksUseEnvironment(source) {
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  for (let index = 0; index < lines.length; index += 1) {
    const match = lines[index].match(/^(\s*)(?:-\s+)?run:\s*(.*)$/);
    if (!match) continue;
    let script = match[2];
    if (/^[>|][-+]?$/.test(script)) {
      const indentation = match[1].length;
      for (index += 1; index < lines.length; index += 1) {
        const lineIndentation = lines[index].match(/^\s*/)[0].length;
        if (lines[index].trim() && lineIndentation <= indentation) {
          index -= 1;
          break;
        }
        script += `\n${lines[index]}`;
      }
    }
    assert.doesNotMatch(script, /\$\{\{/);
  }
}

function assertRunnerJobsHaveTimeouts(source) {
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  for (let index = 0; index < lines.length; index += 1) {
    if (!/^    runs-on:\s*\S+/.test(lines[index])) continue;
    let start = index;
    while (start > 0 && !/^  [A-Za-z0-9_-]+:\s*$/.test(lines[start])) start -= 1;
    let end = index + 1;
    while (
      end < lines.length &&
      !/^  [A-Za-z0-9_-]+:\s*$/.test(lines[end]) &&
      !(/^\S/.test(lines[end]) && lines[end].trim())
    ) {
      end += 1;
    }
    assert.match(lines.slice(start, end).join("\n"), /^    timeout-minutes:\s*\d+/m);
  }
}

test("all cross-agent manifests share one identity", async () => {
  const config = await parse("skills-repo.config.json");
  const manifests = await Promise.all([
    parse("plugin.json"),
    parse("marketplace.json"),
    parse(".agents", "plugins", "marketplace.json"),
    parse(".codex-plugin", "plugin.json"),
    parse(".claude-plugin", "plugin.json"),
    parse(".claude-plugin", "marketplace.json"),
    parse(".cursor-plugin", "marketplace.json"),
    parse("gemini-extension.json"),
  ]);
  for (const manifest of manifests) {
    assert.equal(manifest.name, config.package.name);
  }
  assert.equal(
    manifests[0].repository,
    `${config.owner.url}/${config.repository.name}`,
  );
});

test("Copilot marketplace registers every canonical skill", async () => {
  const marketplace = await parse("marketplace.json");
  const aggregate = marketplace.name;
  const registered = marketplace.plugins
    .filter((entry) => entry.name !== aggregate)
    .map((entry) => entry.name)
    .sort();
  assert.deepEqual(registered, await skillNames());
  for (const entry of marketplace.plugins) {
    assert.match(entry.source, /^\.\/(?:skills\/[a-z0-9-]+)?$/);
    const resolved = path.resolve(root, entry.source);
    assert.equal(path.relative(root, resolved).startsWith(".."), false);
  }
});

test("every SKILL.md uses only Agent Skills v1 top-level frontmatter keys", async () => {
  const names = await skillNames();
  assert.ok(names.length > 0, "expected at least one canonical skill");
  for (const name of names) {
    assertValidSkillFrontmatter(await read("skills", name, "SKILL.md"), name);
  }
});

test("Dependabot covers the validation tool and packaged skills", async () => {
  const dependabot = await read(".github", "dependabot.yml");
  const config = await parse("skills-repo.config.json");
  assert.match(dependabot, /directory: \/.github\/tools\/vally/);
  if (config.catalog.enabled) {
    assert.match(dependabot, /directory: \/site/);
  }
  for (const name of await skillNames()) {
    if (existsSync(path.join(root, "skills", name, "package.json"))) {
      assert.match(
        dependabot,
        new RegExp(`^\\s*directory:\\s*["']?/skills/${escapeRegex(name)}/?["']?\\s*(?:#.*)?$`, "m"),
      );
    }
  }
});

test("workflows enforce the security baseline", async () => {
  const files = (await walk(root)).filter((file) =>
    file.replaceAll("\\", "/").includes("/.github/workflows/") &&
    /\.ya?ml$/.test(file)
  );
  assert.ok(files.length > 0);
  for (const file of files) {
    const source = await readFile(file, "utf8");
    assert.doesNotMatch(source, /pull_request_target\s*:/);
    assert.match(source, /^permissions:\s*$/m);
    assertRunnerJobsHaveTimeouts(source);
    for (const match of source.matchAll(/uses:\s*[^@\s]+@([^\s#]+)/g)) {
      assert.match(match[1], /^[a-f0-9]{40}$/);
    }
    if (/actions\/checkout@/.test(source)) {
      assert.match(source, /persist-credentials:\s*false/);
    }
    assertRunBlocksUseEnvironment(source);
    for (const line of source.split(/\r?\n/)) {
      if (/\bnpm (?:ci|install)\b/.test(line)) {
        assert.match(line, /--ignore-scripts/);
      }
    }
  }
});

test("repository text contains no Unicode dash punctuation", async () => {
  for (const relative of [
    "README.md",
    "plugin.json",
    "marketplace.json",
    ".github/workflows/skill-lint.yml",
    ".github/workflows/skill-eval.yml",
  ]) {
    assert.doesNotMatch(await read(...relative.split("/")), /[\u2013\u2014]/);
  }
});

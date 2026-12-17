import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import test, { before } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
import { planVersions } from "../skills/create-skill/scripts/versioning.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (...parts) => readFile(path.join(root, ...parts), "utf8");
const parse = async (...parts) => {
  const relativePath = parts.join("/");
  try {
    return JSON.parse(await read(...parts));
  } catch (error) {
    throw new Error(`Invalid JSON in ${relativePath}: ${error.message}`, {
      cause: error,
    });
  }
};

let rootPlugin;
let copilotMarketplace;
let codexPlugin;
let codexMarketplace;
let claudePlugin;
let claudeMarketplace;
let cursorMarketplace;
let geminiExtension;
let readme;
let lintWorkflow;
let workflows;
let skillNames;

before(async () => {
  [
    rootPlugin,
    copilotMarketplace,
    codexPlugin,
    codexMarketplace,
    claudePlugin,
    claudeMarketplace,
    cursorMarketplace,
    geminiExtension,
    readme,
  ] = await Promise.all([
    parse("plugin.json"),
    parse("marketplace.json"),
    parse(".codex-plugin", "plugin.json"),
    parse(".agents", "plugins", "marketplace.json"),
    parse(".claude-plugin", "plugin.json"),
    parse(".claude-plugin", "marketplace.json"),
    parse(".cursor-plugin", "marketplace.json"),
    parse("gemini-extension.json"),
    read("README.md"),
  ]);

  const workflowNames = (
    await readdir(path.join(root, ".github", "workflows"))
  )
    .filter((name) => /\.ya?ml$/.test(name))
    .sort();
  workflows = Object.fromEntries(
    await Promise.all(
      workflowNames.map(async (name) => [
        name,
        await read(".github", "workflows", name),
      ]),
    ),
  );
  lintWorkflow = workflows["skill-lint.yml"];

  skillNames = (
    await readdir(path.join(root, "skills"), { withFileTypes: true })
  )
    .filter(
      (entry) =>
        entry.isDirectory() &&
        existsSync(path.join(root, "skills", entry.name, "SKILL.md")),
    )
    .map(({ name }) => name)
    .sort();
});

const packageName = "jongio-skills";
const packageVersion = JSON.parse(await read("plugin.json")).version;
const agentPluginSchema =
  "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json";
const description =
  "Jon Gallant's collection of reusable skills for AI coding agents.";

const assertExactKeys = (value, expectedKeys, label) => {
  assert.deepEqual(
    Object.keys(value).sort(),
    [...expectedKeys].sort(),
    `${label} contains unsupported or missing fields`,
  );
};

const allowedSkillFrontmatterKeys = new Set([
  "name",
  "description",
  "license",
  "compatibility",
  "metadata",
  "allowed-tools",
]);

const parseFrontmatterScalar = (rawValue, label) => {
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
};

const assertValidSkillFrontmatter = (source, skillName) => {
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
};

const assertSafeHttpsUrl = (value, label) => {
  const url = new URL(value);
  assert.equal(url.protocol, "https:", `${label} must use HTTPS`);
  assert.equal(url.username, "", `${label} must not contain credentials`);
  assert.equal(url.password, "", `${label} must not contain credentials`);
};

const assertLocalSource = (value, label) => {
  assert.match(
    value,
    /^(?:\.\/|\.[/][^./\\][^/\\]*(?:[/][^./\\][^/\\]*)*[/]?)$/,
    `${label} must be a normalized relative path`,
  );
  const resolved = path.resolve(root, value);
  const relative = path.relative(root, resolved);
  assert.equal(
    relative.startsWith("..") || path.isAbsolute(relative),
    false,
    `${label} must stay within the marketplace root`,
  );
};

const getStepBlocks = (workflow) => {
  const lines = workflow.split(/\r?\n/);
  const starts = lines
    .map((line, index) => (
      /^(\s*)-\s+(?:name|run|uses):/.test(line) ? index : -1
    ))
    .filter((index) => index >= 0);

  return starts.map((start) => {
    const indent = lines[start].match(/^(\s*)/)[1].length;
    let end = start + 1;
    while (end < lines.length) {
      const line = lines[end];
      const candidateIndent = line.match(/^(\s*)/)[1].length;
      if (
        line.trim() !== "" &&
        (
          candidateIndent < indent ||
          (
            candidateIndent === indent &&
            (/^\s*-\s+/.test(line) || line.trimStart().startsWith("#"))
          )
        )
      ) {
        break;
      }
      end += 1;
    }
    return lines.slice(start, end);
  });
};

const getActionSteps = (workflow) =>
  getStepBlocks(workflow).flatMap((lines) => {
    const uses = lines.find((line) => /^\s*(?:-\s+)?uses:/.test(line));
    return uses ? [{ lines, uses }] : [];
  });

const getRunScripts = (workflow) =>
  getStepBlocks(workflow).flatMap((lines) => {
    const runIndex = lines.findIndex((line) =>
      /^\s*(?:-\s+)?run:/.test(line),
    );
    if (runIndex < 0) {
      return [];
    }
    const runLine = lines[runIndex];
    const value = runLine.replace(/^\s*(?:-\s+)?run:\s*/, "");
    if (!/^[|>](?:[+-][1-9]?|[1-9][+-]?)?$/.test(value)) {
      return [value];
    }
    const indent = runLine.match(/^(\s*)/)[1].length + 2;
    return [
      lines
        .slice(runIndex + 1)
        .map((line) => line.slice(indent))
        .join("\n")
        .trimEnd(),
    ];
  });

const getWorkflowPermissions = (workflow) => {
  const lines = workflow.split(/\r?\n/);
  const start = lines.findIndex((line) => line === "permissions:");
  assert.notEqual(start, -1, "workflow must declare root permissions");
  const entries = [];
  for (const line of lines.slice(start + 1)) {
    if (/^\S/.test(line)) {
      break;
    }
    const match = line.match(/^  ([a-z-]+):\s*(\S+)\s*(?:#.*)?$/);
    if (match) {
      entries.push([match[1], match[2]]);
    }
  }
  return entries;
};

const getJobBlocks = (workflow) => {
  const lines = workflow.split(/\r?\n/);
  const jobsIndex = lines.findIndex((line) => line === "jobs:");
  assert.notEqual(jobsIndex, -1, "workflow must declare jobs");
  const starts = lines
    .map((line, index) => {
      const isJob = /^  ["']?[a-zA-Z0-9_-]+["']?:\s*$/.test(line);
      return index > jobsIndex && isJob ? index : -1;
    })
    .filter((index) => index >= 0);
  return Object.fromEntries(starts.map((start, position) => {
    const name = lines[start].match(
      /^  ["']?([a-zA-Z0-9_-]+)["']?:\s*$/,
    )[1];
    const end = starts[position + 1] ?? lines.length;
    return [name, lines.slice(start, end).join("\n")];
  }));
};

const hasWorkflowTrigger = (workflow, trigger) => {
  const escaped = trigger.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const lines = workflow
    .split(/\r?\n/)
    .filter((line) => !line.trimStart().startsWith("#"))
    .join("\n");
  const triggerToken = `["']?${escaped}["']?`;
  return (
    new RegExp(`(?:^|[\\s{,])${triggerToken}\\s*:`, "m").test(lines) ||
    new RegExp(`^on\\s*:\\s*${triggerToken}(?:\\s|$)`, "m").test(lines) ||
    new RegExp(`^on\\s*:\\s*\\[[^\\]]*${triggerToken}`, "m").test(lines)
  );
};

const getWritePermissions = (source) => {
  const withoutComments = source
    .split(/\r?\n/)
    .filter((line) => !line.trimStart().startsWith("#"))
    .map((line) => line.replace(/\s+#.*$/, ""))
    .join("\n");
  return [
    ...withoutComments.matchAll(
      /(?:^|[\s{,])["']?([a-z-]+)["']?\s*:\s*["']?write["']?\b/gm,
    ),
  ].map((match) => match[1]).sort();
};

test("root package uses the portable Agent Plugins manifest", () => {
  assertExactKeys(
    rootPlugin,
    [
      "$schema",
      "name",
      "description",
      "version",
      "author",
      "license",
      "keywords",
      "repository",
    ],
    "plugin.json",
  );
  assertExactKeys(rootPlugin.author, ["name", "url"], "plugin.json author");
  assert.equal(rootPlugin.$schema, agentPluginSchema);
  assert.equal(rootPlugin.name, packageName);
  assert.equal(typeof rootPlugin.description, "string");
  assert.ok(rootPlugin.description.trim().length > 0);
  assert.equal(rootPlugin.version, packageVersion);
  assert.equal(rootPlugin.author.name, "Jon Gallant");
  assert.equal(rootPlugin.repository, "https://github.com/jongio/skills");
  assert.equal(rootPlugin.license, "MIT");
  assert.equal(Array.isArray(rootPlugin.keywords), true);
  for (const keyword of rootPlugin.keywords) {
    assert.equal(typeof keyword, "string");
    assert.ok(keyword.length > 0);
  }
  assert.equal(
    Object.hasOwn(rootPlugin, "skills"),
    false,
    "Agent Plugins discovers the fixed skills/ directory",
  );

  for (const skillName of skillNames) {
    assert.ok(
      rootPlugin.keywords.includes(skillName),
      `plugin.json keywords must include ${skillName}`,
    );
  }
});

test("all distribution versions match their canonical release sources", () => {
  assert.deepEqual(planVersions(root).mutations.map((item) => item.path), []);
});

test("every canonical skill is registered in the Copilot marketplace", async () => {
  assertExactKeys(
    copilotMarketplace,
    ["name", "owner", "metadata", "plugins"],
    "marketplace.json",
  );
  assertExactKeys(
    copilotMarketplace.owner,
    ["name", "url"],
    "marketplace.json owner",
  );
  assertExactKeys(
    copilotMarketplace.metadata,
    ["description"],
    "marketplace.json metadata",
  );
  assert.equal(
    new Set(copilotMarketplace.plugins.map(({ name }) => name)).size,
    copilotMarketplace.plugins.length,
    "Copilot marketplace plugin names must be unique",
  );
  assert.ok(copilotMarketplace.metadata.description.length > 0);
  const individualEntries = copilotMarketplace.plugins.filter(
    ({ name }) => name !== packageName && name !== "statuslines",
  );
  assert.deepEqual(
    individualEntries.map(({ name }) => name).sort(),
    skillNames,
  );

  const statuslinesEntry = copilotMarketplace.plugins.find(
    ({ name }) => name === "statuslines",
  );
  assert.ok(
    statuslinesEntry,
    "Copilot marketplace must expose the standalone statuslines plugin",
  );
  assertExactKeys(
    statuslinesEntry,
    ["name", "source", "description", "version"],
    "statuslines Copilot marketplace entry",
  );
  assert.equal(statuslinesEntry.source, "./extensions");
  assertLocalSource(statuslinesEntry.source, "statuslines Copilot source");
  assert.ok(statuslinesEntry.description.length > 0);
  assert.equal(statuslinesEntry.version, (await parse("extensions", "plugin.json")).version);

  for (const entry of individualEntries) {
    assertExactKeys(
      entry,
      ["name", "source", "description", "version"],
      `${entry.name} Copilot marketplace entry`,
    );
    assert.equal(entry.source, `./skills/${entry.name}`);
    assertLocalSource(entry.source, `${entry.name} Copilot source`);
    assert.ok(entry.description.length > 0);
    const skill = await read("skills", entry.name, "SKILL.md");
    assert.match(
      skill,
      new RegExp(`^name:\\s*${entry.name}\\s*$`, "m"),
      `${entry.name} SKILL.md frontmatter must match its directory`,
    );
  }

  const aggregate = copilotMarketplace.plugins.find(
    ({ name }) => name === packageName,
  );
  assert.ok(aggregate, "Copilot marketplace must expose the aggregate plugin");
  assertExactKeys(
    aggregate,
    ["name", "source", "description", "version"],
    "aggregate Copilot marketplace entry",
  );
  assert.equal(aggregate.source, "./");
  assertLocalSource(aggregate.source, "aggregate Copilot source");
  assert.equal(
    aggregate.description,
    "Install the complete Jon Gallant skills collection as one plugin.",
  );
  assert.equal(aggregate.version, packageVersion);
});

test("every SKILL.md uses only Agent Skills v1 top-level frontmatter keys", async () => {
  assert.ok(skillNames.length > 0, "expected at least one canonical skill");
  for (const name of skillNames) {
    assertValidSkillFrontmatter(await read("skills", name, "SKILL.md"), name);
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
      /duplicate top-level frontmatter key: description/,
    ],
    [
      "mismatched name",
      "---\nname: other-skill\ndescription: Valid.\n---\n",
      /frontmatter name must match its directory/,
    ],
    [
      "multiline name continuation",
      "---\nname: sample-skill\n  extra\ndescription: Valid.\n---\n",
      /frontmatter name must be a single-line scalar/,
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

test("Codex and ChatGPT manifests expose the aggregate skills package", () => {
  assertExactKeys(
    codexPlugin,
    [
      "name",
      "version",
      "description",
      "author",
      "repository",
      "license",
      "skills",
    ],
    "Codex plugin manifest",
  );
  assertExactKeys(codexPlugin.author, ["name", "url"], "Codex plugin author");
  assertExactKeys(
    codexMarketplace,
    ["name", "interface", "plugins"],
    "Codex marketplace",
  );
  assertExactKeys(
    codexMarketplace.interface,
    ["displayName"],
    "Codex marketplace interface",
  );
  assert.equal(codexPlugin.name, packageName);
  assert.equal(codexPlugin.version, packageVersion);
  assert.equal(codexPlugin.skills, "./skills/");
  assert.equal(codexMarketplace.name, packageName);
  assert.equal(codexMarketplace.interface.displayName, "Jon Gallant Skills");
  assert.equal(codexMarketplace.plugins.length, 1);

  const [entry] = codexMarketplace.plugins;
  assertExactKeys(
    entry,
    ["name", "source", "policy", "category"],
    "Codex marketplace entry",
  );
  assertExactKeys(entry.source, ["source", "path"], "Codex plugin source");
  assertExactKeys(
    entry.policy,
    ["installation", "authentication"],
    "Codex plugin policy",
  );
  assert.equal(entry.name, packageName);
  assert.deepEqual(entry.source, { source: "local", path: "./" });
  assertLocalSource(entry.source.path, "Codex plugin source");
  assert.deepEqual(entry.policy, {
    installation: "AVAILABLE",
    authentication: "ON_INSTALL",
  });
  assert.equal(entry.category, "Developer Tools");
});

test("Claude Code marketplace and plugin resolve from the repository root", () => {
  assertExactKeys(
    claudePlugin,
    [
      "name",
      "version",
      "description",
      "author",
      "repository",
      "license",
      "skills",
    ],
    "Claude plugin manifest",
  );
  assertExactKeys(claudePlugin.author, ["name", "url"], "Claude plugin author");
  assertExactKeys(
    claudeMarketplace,
    ["name", "description", "owner", "plugins"],
    "Claude marketplace",
  );
  assertExactKeys(
    claudeMarketplace.owner,
    ["name", "url"],
    "Claude marketplace owner",
  );
  assert.equal(claudePlugin.name, packageName);
  assert.equal(claudePlugin.version, packageVersion);
  assert.equal(claudePlugin.skills, "./skills/");
  assert.equal(claudeMarketplace.name, packageName);
  assert.equal(
    claudeMarketplace.description,
    description,
  );
  assert.equal(claudeMarketplace.owner.name, "Jon Gallant");
  assert.equal(claudeMarketplace.plugins.length, 1);
  assertExactKeys(
    claudeMarketplace.plugins[0],
    ["name", "source", "description", "version"],
    "Claude marketplace entry",
  );
  assert.equal(claudeMarketplace.plugins[0].name, packageName);
  assert.equal(claudeMarketplace.plugins[0].source, "./");
  assert.equal(claudeMarketplace.plugins[0].version, packageVersion);
  assertLocalSource(
    claudeMarketplace.plugins[0].source,
    "Claude marketplace source",
  );
});

test("Cursor marketplace points at the portable root plugin", () => {
  assertExactKeys(
    cursorMarketplace,
    ["name", "owner", "metadata", "plugins"],
    "Cursor marketplace",
  );
  assertExactKeys(cursorMarketplace.owner, ["name"], "Cursor marketplace owner");
  assertExactKeys(
    cursorMarketplace.metadata,
    ["description"],
    "Cursor marketplace metadata",
  );
  assert.equal(cursorMarketplace.name, packageName);
  assert.equal(cursorMarketplace.owner.name, "Jon Gallant");
  assert.equal(
    cursorMarketplace.metadata.description,
    description,
  );
  assert.equal(cursorMarketplace.plugins.length, 1);
  assertExactKeys(
    cursorMarketplace.plugins[0],
    ["name", "source", "description", "version"],
    "Cursor marketplace entry",
  );
  assert.equal(cursorMarketplace.plugins[0].name, packageName);
  assert.equal(cursorMarketplace.plugins[0].source, "./");
  assertLocalSource(
    cursorMarketplace.plugins[0].source,
    "Cursor marketplace source",
  );
  assert.equal(
    cursorMarketplace.plugins[0].description,
    description,
  );
});

test("Gemini extension exposes the canonical skills directory", () => {
  assert.deepEqual(geminiExtension, {
    name: packageName,
    version: packageVersion,
    description,
  });
});

test("all manifest URLs use exact trusted HTTPS origins", () => {
  for (const [label, value, expected] of [
    ["Agent Plugins schema", rootPlugin.$schema, agentPluginSchema],
    ["root author URL", rootPlugin.author.url, "https://github.com/jongio"],
    ["root repository URL", rootPlugin.repository, "https://github.com/jongio/skills"],
    ["Copilot owner URL", copilotMarketplace.owner.url, "https://github.com/jongio"],
    ["Codex author URL", codexPlugin.author.url, "https://github.com/jongio"],
    ["Codex repository URL", codexPlugin.repository, "https://github.com/jongio/skills"],
    ["Claude author URL", claudePlugin.author.url, "https://github.com/jongio"],
    ["Claude repository URL", claudePlugin.repository, "https://github.com/jongio/skills"],
    ["Claude owner URL", claudeMarketplace.owner.url, "https://github.com/jongio"],
  ]) {
    assertSafeHttpsUrl(value, label);
    assert.equal(value, expected, `${label} must use the trusted canonical URL`);
  }
});

test("manifest safety guards reject unsafe values", () => {
  for (const value of [
    "http://example.com",
    "https://user:password@example.com",
  ]) {
    assert.throws(() => assertSafeHttpsUrl(value, "unsafe URL"));
  }

  for (const value of [
    "../outside",
    "./../outside",
    "./skills//outside",
    "./foo\\..\\..\\bar",
    "C:\\outside",
  ]) {
    assert.throws(() => assertLocalSource(value, "unsafe source"));
  }
});

test("repo-ready remains self-contained when installed individually", async (t) => {
  const installRoot = await mkdtemp(path.join(tmpdir(), "repo-ready-install-"));
  t.after(() => rm(installRoot, { recursive: true, force: true }));

  const scriptsRoot = path.join(installRoot, "scripts");
  await cp(
    path.join(root, "skills", "repo-ready", "scripts"),
    scriptsRoot,
    { recursive: true },
  );
  const fixtureRoot = path.join(installRoot, "fixture");
  await mkdir(fixtureRoot);
  await writeFile(path.join(fixtureRoot, "package-lock.json"), "{}");

  for (const script of ["generate.mjs", "scan-repo.mjs"]) {
    await import(pathToFileURL(path.join(scriptsRoot, script)).href);
  }
  const installedModule = await import(
    pathToFileURL(path.join(scriptsRoot, "detect-stack.mjs")).href,
  );
  assert.deepEqual(installedModule.detectStack(fixtureRoot), {
    stacks: ["node"],
    pkgManager: "npm",
    labels: ["Node.js"],
  });
});

test("Copilot v1 ships only the reviewed agents and matches their evaluated charters", async () => {
  const expectedAgents = ["architect.agent.md", "dev.agent.md"];
  for (const dir of ["agents", path.join("com.github.copilot", "agents")]) {
    assert.deepEqual(
      (await readdir(path.join(root, dir))).sort(),
      expectedAgents,
      `${dir}: a new agent requires a review and an explicit allowlist update`,
    );
  }
  for (const file of expectedAgents) {
    assert.deepEqual(
      await readFile(path.join(root, "com.github.copilot", "agents", file)),
      await readFile(path.join(root, "agents", file)),
      `refresh the Copilot v1 copy of ${file} from the canonical charter`,
    );
  }
});

test("portable package cannot gain implicit executable components", async () => {
  for (const implicitPath of [
    "mcp.json",
    ".mcp.json",
    ".lsp.json",
    "settings.json",
    "hooks",
    "commands",
    "workflows",
    "output-styles",
    "themes",
    "monitors",
    "bin",
  ]) {
    assert.equal(
      existsSync(path.join(root, implicitPath)),
      false,
      `${implicitPath} requires an explicit security review before distribution`,
    );
  }

  const extEntries = (
    await readdir(path.join(root, "com.github.copilot", "extensions"), {
      withFileTypes: true,
    })
  )
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  assert.deepEqual(
    extEntries,
    ["daemon-notifications", "diff", "pr-statusline", "session-progress"],
    "only the reviewed statusline, diff, session-progress, and opt-in logging-only notifications may be exposed",
  );
  for (const extName of ["daemon-notifications", "issue-statusline", "pr-statusline", "subagent-statusline", "worktree-statusline"]) {
    const testDir = path.join(root, "extensions", extName, "test");
    const tests = (await readdir(testDir)).filter((name) => name.endsWith(".test.mjs"));
    const { NODE_TEST_CONTEXT: _parentTestContext, ...env } = process.env;
    const result = spawnSync(
      process.execPath,
      ["--test", "--test-concurrency=1", ...tests.map((name) => path.join(testDir, name))],
      { encoding: "utf8", env },
    );
    assert.equal(
      result.status,
      0,
      `${extName} smoke test failed: ${result.stderr || result.stdout}`,
    );
  }
});

test("documentation defines every supported application surface", () => {
  for (const row of [
    "| GitHub Copilot app | Marketplace and individual or complete plugin install |",
    "| GitHub Copilot in Visual Studio Code | Agent Plugins 1.0 and marketplace install |",
    "| GitHub Copilot CLI | Marketplace and direct plugin install |",
    "| Copilot coding agent and code review | Agent Skills in the target repository |",
    "| ChatGPT desktop and Codex CLI | Codex marketplace and skills-only plugin |",
    "| ChatGPT web and mobile | Public directory plugins only |",
    "| Codex IDE extension | Standalone Agent Skills only |",
    "| Claude Code, including its Visual Studio Code and JetBrains integrations | Claude marketplace plugin |",
    "| Cursor | Agent Plugins 1.0 and Cursor marketplace |",
    "| Gemini CLI and its editor companion | Gemini extension |",
    "| Goose Desktop, Windsurf, Cline, Roo Code, and OpenCode | Native Agent Skills |",
  ]) {
    assert.ok(readme.includes(row), `README must contain support row: ${row}`);
  }
});

test("CI runs distribution parity for every manifest change", () => {
  for (const manifestPath of [
    "marketplace.json",
    "plugin.json",
    ".agents/plugins/**",
    ".codex-plugin/**",
    ".claude-plugin/**",
    ".cursor-plugin/**",
    "gemini-extension.json",
    "skills/**/*.yaml",
    "skills/**/*.yml",
    "skills/**/package-lock.json",
    "site/**",
    ".github/tools/vally/**",
    "test/**",
    "mcp.json",
    ".mcp.json",
    ".lsp.json",
    "settings.json",
    "hooks/**",
    "agents/**",
    "evals/**",
    "commands/**",
    "workflows/**",
    "output-styles/**",
    "themes/**",
    "monitors/**",
    "bin/**",
    "com.github.copilot/**",
    ".github/workflows/**",
  ]) {
    assert.ok(
      lintWorkflow.includes(`"${manifestPath}"`),
      `skill-lint.yml must watch ${manifestPath}`,
    );
  }
  assert.ok(
    lintWorkflow.includes(
      "node --test --test-concurrency=1 test/*.test.mjs",
    ),
    "skill-lint.yml must run all distribution tests",
  );
  assert.match(
    lintWorkflow,
    /CHANGED=.*git diff --name-only/,
    "skill-lint.yml must inspect all changed paths",
  );
  assert.match(
    lintWorkflow,
    /\.\*\\\.ya\?ml/,
    "skill-lint.yml must select nested YAML and YML skill files",
  );
  assert.match(lintWorkflow, /\| sort -u \|\| true\)/);
});

test("skill lint shares detection, scopes matrices, and cancels only superseded PR runs", () => {
  const onMatch = lintWorkflow.match(/^on:\n([\s\S]*?)^permissions:/m);
  assert.ok(onMatch, "skill-lint must declare triggers before permissions");
  const onBlock = onMatch[1].replace(/^[ \t]*#.*$/gm, "");
  const prMatch = onBlock.match(/^  pull_request:([^\n]*(?:\n(?:    .*|[ \t]*))*)/m);
  assert.ok(prMatch, "skill-lint must trigger on pull_request");
  assert.doesNotMatch(
    prMatch[1],
    /\bpaths(?:-ignore)?\s*:/,
    "pull_request must not use a paths or paths-ignore filter so required checks never stall on docs-only PRs",
  );
  assert.match(onBlock, /^  push:\n    branches: \[main\]\n    paths:/m);
  assert.match(
    lintWorkflow,
    /^  group: skill-lint-\$\{\{ github\.event_name \}\}-\$\{\{ github\.event\.pull_request\.number \|\| github\.ref \}\}$/m,
  );
  assert.match(
    lintWorkflow,
    /^  cancel-in-progress: \$\{\{ github\.event_name == 'pull_request' \}\}$/m,
  );
  const jobs = getJobBlocks(lintWorkflow);
  for (const output of ["dirs", "dns_doctor", "git_tidy", "create_session_board_canvas"]) {
    assert.ok(jobs.detect.includes(`${output}: \${{ steps.skills.outputs.${output} }}`));
  }
  assert.match(jobs.detect, /fetch-depth: 0/);
  assert.match(jobs.lint, /^    needs: detect$/m);
  assert.match(jobs.lint, /^    if: \$\{\{ !cancelled\(\) \}\}$/m);
  const detectionGate = getStepBlocks(jobs.lint)[0];
  assert.match(detectionGate.join("\n"), /if: needs\.detect\.result != 'success'/);
  assert.match(getRunScripts(detectionGate.join("\n"))[0], /^exit 1$/m);
  assert.equal((jobs.lint.match(/SKILL_DIRS: \$\{\{ needs\.detect\.outputs\.dirs \}\}/g) ?? []).length, 3);
  for (const [job, output] of [["dns-doctor-tests", "dns_doctor"], ["git-tidy-tests", "git_tidy"]]) {
    assert.match(jobs[job], /^    needs: detect$/m);
    assert.ok(jobs[job].includes(`    if: needs.detect.outputs.${output} == 'true'`));
    assert.match(jobs[job], /os: \[ubuntu-latest, windows-latest, macos-latest\]/);
    assert.match(jobs[job], /run: npm run test:coverage/);
  }
  assert.match(jobs["session-board-browser-tests"], /^    needs: detect$/m);
  assert.ok(jobs["session-board-browser-tests"].includes("    if: needs.detect.outputs.create_session_board_canvas == 'true'"));
  assert.match(jobs["session-board-browser-tests"], /run: npm run test:browser/);
  const siteTest = getStepBlocks(jobs.lint).find((lines) => lines.some((line) => line.includes("name: Test catalog site")));
  assert.ok(siteTest, "lint must run site unit tests");
  assert.doesNotMatch(siteTest.join("\n"), /^\s+if:/m, "site-only changes must still run site tests");
  assert.match(siteTest.join("\n"), /npm test --prefix site/);
  const build = getStepBlocks(jobs.lint).find((lines) => lines.some((line) => line.includes("name: Build catalog site")));
  assert.ok(build);
  assert.doesNotMatch(build.join("\n"), /^\s+if:/m, "site-only changes must still build");

  assert.ok(jobs["windows-tests"], "skill lint must include windows-tests");
  assert.match(jobs["windows-tests"], /runs-on: windows-latest/);
  assert.doesNotMatch(jobs["windows-tests"], /^\s+if:/m, "windows-tests must run unconditionally so it can be a required check");
  assert.match(jobs["windows-tests"], /node --test --test-concurrency=1 test\/\*\.test\.mjs/);
  assert.match(jobs["windows-tests"], /npm test --prefix site/);
  assert.match(jobs["windows-tests"], /pwsh -NoProfile -File install\.ps1 -Help/);

  assert.ok(jobs["dependency-review"], "skill lint must include dependency-review");
  assert.match(jobs["dependency-review"], /^\s+if: github\.event_name == 'pull_request'$/m);
  assert.match(jobs["dependency-review"], /uses: actions\/dependency-review-action@[0-9a-f]{40} # v\d+\.\d+\.\d+/);
  assert.match(jobs["dependency-review"], /^\s+fail-on-severity: moderate$/m);
  assert.deepEqual(getWritePermissions(jobs["dependency-review"]), []);
});

const selectionBash = process.platform === "win32"
  ? path.join(process.env.ProgramFiles ?? "C:\\Program Files", "Git", "bin", "bash.exe")
  : "bash";

test("skill CI detection selects lockfiles, site edits, shared changes, and both matrices correctly", {
  skip: process.platform === "win32" && !existsSync(selectionBash) && "requires Git Bash on Windows",
}, async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), "skill-ci-selection-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const all = ["skills/dns-doctor", "skills/git-tidy", "skills/other"];
  for (const skill of all) {
    await mkdir(path.join(directory, skill), { recursive: true });
    await writeFile(path.join(directory, skill, "SKILL.md"), "fixture\n");
  }
  const step = getStepBlocks(lintWorkflow).find((lines) =>
    lines.some((line) => line.includes("- name: Determine skills to lint")),
  );
  assert.ok(step);
  const [script] = getRunScripts(step.join("\n"));
  const outputFile = path.join(directory, "outputs");
  const diffFile = path.join(directory, "changed-paths");
  const run = async (event, changed, failDiff = false) => {
    await writeFile(outputFile, "");
    await writeFile(diffFile, changed.join("\n"));
    const result = spawnSync(selectionBash, ["-euo", "pipefail", "-c", `
      git() {
        [ "$1" = diff ] && [ "$2" = --name-only ] && [ "$3" = "$BASE_SHA" ] && [ "$4" = HEAD ] || return 99
        [ "$FAIL_DIFF" = false ] || return 128
        cat "$DIFF_FILE"
      }
      ${script}
    `], {
      cwd: directory,
      encoding: "utf8",
      timeout: 15_000,
      env: {
        ...process.env,
        EVENT_NAME: event,
        BASE_SHA: "fixture-base",
        DIFF_FILE: diffFile.replaceAll("\\", "/"),
        FAIL_DIFF: String(failDiff),
        GITHUB_OUTPUT: outputFile.replaceAll("\\", "/"),
      },
    });
    assert.ifError(result.error);
    return { ...result, output: await readFile(outputFile, "utf8") };
  };
  const largeSiteChange = Array.from({ length: 3000 }, (_, index) => `site/src/components/fixture-${index}.astro`);
  const cases = [
    ["pull_request", [".github/workflows/skill-lint.yml", ...largeSiteChange], all],
    ["pull_request", ["README.md", ...largeSiteChange], all],
    ["pull_request", ["docs/specs/git-tidy/test-plan.md", ...largeSiteChange], [all[1]]],
    ["pull_request", ["skills/dns-doctor/package-lock.json"], [all[0]]],
    ["pull_request", ["skills/git-tidy/package-lock.json"], [all[1]]],
    ["pull_request", ["skills/other/package-lock.json"], [all[2]]],
    ["pull_request", ["skills/dns-doctor/.npmrc", "skills/dns-doctor/test/cache.test.mjs"], [all[0]]],
    ["pull_request", ["skills/dns-doctor/scripts/cache.mjs", "skills/git-tidy/references/cleanup.md"], all.slice(0, 2)],
    ["pull_request", ["skills/other/evals/other/nested/case.yml"], [all[2]]],
    ["pull_request", ["skills/other/runtime/canvas.mjs"], [all[2]]],
    ["pull_request", ["skills/other/com.github.copilot/extensions/session-progress/extension.mjs"], [all[2]]],
    ["pull_request", ["com.github.copilot/extensions/session-progress/extension.mjs"], ["skills/create-session-board-canvas"]],
    ["pull_request", ["com.github.copilot/extensions/diff/extension.mjs"], ["skills/diff"]],
    ["pull_request", ["skills/create-canvas-app/kit/server.mjs"], ["skills/create-canvas-app", "skills/create-session-board-canvas", "skills/diff"]],
    ["pull_request", ["docs/specs/git-tidy/test-plan.md"], [all[1]]],
    ...["site/src/components/Card.astro", "site/src/styles/global.css", "site/scripts/check-performance.mjs",
      "site/astro.config.mjs", "site/package-lock.json", "docs/unrelated.md", "evals/dev/eval.yaml"]
      .map((file) => ["pull_request", [file], []]),
    ...[".github/tools/vally/package-lock.json", ".github/workflows/skill-lint.yml",
      ".github/dependabot.yml", "test/distribution-manifests.test.mjs", "README.md",
      "marketplace.json", "plugin.json"]
      .map((file) => ["pull_request", [file], all]),
    ["pull_request", [], []],
    ["push", [], all],
    ["workflow_dispatch", [], all],
  ];
  for (const [event, changed, expected] of cases) {
    const result = await run(event, changed);
    const label = `${event}: ${changed.slice(0, 3).join(", ")} (${changed.length} files)`;
    assert.equal(result.status, 0, `${label}\n${result.stderr}`);
    const dirs = result.output.match(/dirs<<EOF\n([\s\S]*?)\nEOF\n/)?.[1].split("\n") ?? [];
    assert.deepEqual(dirs, expected, label);
    assert.match(result.output, new RegExp(`^dns_doctor=${expected.includes(all[0])}$`, "m"), label);
    assert.match(result.output, new RegExp(`^git_tidy=${expected.includes(all[1])}$`, "m"), label);
    assert.match(result.output, new RegExp(`^create_session_board_canvas=${expected.includes("skills/create-session-board-canvas")}$`, "m"), label);
    if (expected.length === 0) assert.match(result.output, /^dirs=$/m, label);
  }
  for (const [changed, failDiff] of [
    [["skills/unsafe;name/package-lock.json"], false],
    [[], true],
  ]) {
    const result = await run("pull_request", changed, failDiff);
    assert.notEqual(result.status, 0, "invalid paths and failed Git discovery must fail closed");
    assert.equal(result.output, "", "failed detection must not emit success outputs");
  }
  assert.doesNotMatch(script, /-printf\b/, "discovery must not require GNU find on macOS");
});

test("every workflow uses least privilege and bounded jobs", () => {
  for (const [workflowName, workflow] of Object.entries(workflows)) {
    assert.deepEqual(
      getWorkflowPermissions(workflow),
      [["contents", "read"]],
      `${workflowName} must grant only contents read at workflow scope`,
    );
    assert.doesNotMatch(
      workflow,
      /^\s*permissions:\s*write-all\s*$/m,
      `${workflowName} must not grant write-all`,
    );
    for (const [jobName, job] of Object.entries(getJobBlocks(workflow))) {
      const timeout = job.match(/^\s{4}timeout-minutes:\s*([0-9]+)\s*$/m);
      assert.ok(timeout, `${workflowName} job ${jobName} must have a timeout`);
      assert.ok(
        Number(timeout[1]) >= 1 && Number(timeout[1]) <= 360,
        `${workflowName} job ${jobName} timeout must be between 1 and 360 minutes`,
      );
    }
  }

  const expectedWrites = {
    "deploy.yml": { deploy: ["id-token", "pages"] },
    "deploy-pages.yml": { deploy: ["id-token", "pages"] },
    "deps-doctor-public.yml": { "deps-doctor": ["copilot-requests"] },
    "doc-doctor-public.yml": { "doc-doctor": ["copilot-requests"] },
    "maintain-public.yml": { maintain: ["copilot-requests"] },
    "needs-release-public.yml": { release: ["copilot-requests"] },
    "pipeline-public.yml": { pipeline: ["copilot-requests"] },
    "refactor-public.yml": { refactor: ["copilot-requests"] },
    "skill-eval.yml": { eval: ["copilot-requests"] },
    "skill-lint.yml": {},
  };
  for (const [workflowName, workflow] of Object.entries(workflows)) {
    for (const [jobName, job] of Object.entries(getJobBlocks(workflow))) {
      assert.deepEqual(
        getWritePermissions(job),
        expectedWrites[workflowName]?.[jobName] ?? [],
        `${workflowName} job ${jobName} has unexpected write permissions`,
      );
    }
  }
});

test("every action occurrence is pinned and every checkout drops credentials", () => {
  for (const [workflowName, workflow] of Object.entries(workflows)) {
    const actionSteps = getActionSteps(workflow);
    const rawUses = workflow.match(/^\s*(?:-\s+)?uses:\s*\S+/gm) ?? [];
    assert.equal(
      actionSteps.length,
      rawUses.length,
      `${workflowName} must inspect every uses occurrence`,
    );
    for (const { lines, uses } of actionSteps) {
      const match = uses.match(
        /^\s*(?:-\s+)?uses:\s*([^@\s#]+)@([0-9a-f]{40})\s+#\s+(v[0-9]+\.[0-9]+\.[0-9]+)\s*$/,
      );
      assert.ok(
        match,
        `${workflowName} action must use a full commit SHA and version comment: ${uses.trim()}`,
      );
      if (match[1] === "actions/checkout") {
        assert.match(
          lines.join("\n"),
          /^\s+persist-credentials:\s*false\s*$/m,
          `${workflowName} checkout must disable persisted credentials`,
        );
      }
    }
  }
});

test("every npm clean install suppresses lifecycle scripts", () => {
  let installs = 0;
  for (const [workflowName, workflow] of Object.entries(workflows)) {
    const rawInstalls = workflow.match(/^\s*(?!#).*\bnpm ci\b.*$/gm) ?? [];
    let inspectedInstalls = 0;
    for (const script of getRunScripts(workflow)) {
      assert.doesNotMatch(
        script,
        /\bnpm (?:i|install)\b/,
        `${workflowName} must use npm ci instead of npm install`,
      );
      for (const line of script.split("\n").filter((value) => /\bnpm ci\b/.test(value))) {
        installs += 1;
        inspectedInstalls += 1;
        assert.match(
          line,
          /\bnpm ci\b.*\s--ignore-scripts(?:\s|$)/,
          `${workflowName} must suppress scripts for every npm ci: ${line.trim()}`,
        );
      }
    }
    assert.equal(
      inspectedInstalls,
      rawInstalls.length,
      `${workflowName} must inspect every npm ci occurrence`,
    );
  }
  assert.ok(installs > 0, "workflow npm ci checks must inspect at least one command");
});

test("run blocks never interpolate GitHub expressions directly", () => {
  for (const [workflowName, workflow] of Object.entries(workflows)) {
    const scripts = getRunScripts(workflow);
    const rawRuns = workflow.match(
      /^\s*(?:-\s+)?run:\s*(?:[|>](?:[+-][1-9]?|[1-9][+-]?)?|.+)\s*$/gm,
    ) ?? [];
    assert.equal(
      scripts.length,
      rawRuns.length,
      `${workflowName} must inspect every run occurrence`,
    );
    for (const script of scripts) {
      assert.doesNotMatch(
        script,
        /\$\{\{/,
        `${workflowName} must route GitHub expressions through step env`,
      );
    }
  }
});

test("pull request workflows fail closed without elevated credentials", () => {
  for (const [workflowName, workflow] of Object.entries(workflows)) {
    assert.equal(
      hasWorkflowTrigger(workflow, "pull_request_target"),
      false,
      `${workflowName} must not use pull_request_target`,
    );
    if (!hasWorkflowTrigger(workflow, "pull_request")) {
      continue;
    }
    assert.doesNotMatch(
      workflow,
      /\$\{\{\s*secrets\./,
      `${workflowName} must not expose secrets to pull request jobs`,
    );
    assert.doesNotMatch(
      getWritePermissions(workflow).join("\n"),
      /.+/,
      `${workflowName} pull request jobs must not receive write permissions`,
    );
    assert.deepEqual(
      getWorkflowPermissions(workflow),
      [["contents", "read"]],
      `${workflowName} pull request jobs must remain read-only`,
    );
  }
});

test("workflow inspection recognizes alternate secure YAML forms", () => {
  const literal = [
    "jobs:",
    "  test:",
    "    steps:",
    "      - name: Literal",
    "        run: |-",
    "          echo ${{ github.ref }}",
  ].join("\n");
  assert.match(getRunScripts(literal)[0], /\$\{\{/);
  assert.deepEqual(
    getRunScripts([
      literal,
      "      # The next step is not part of the literal.",
      "      - name: Next",
      "        run: echo done",
    ].join("\n")),
    ["echo ${{ github.ref }}", "echo done"],
  );
  assert.match(
    getRunScripts("jobs:\n  test:\n    steps:\n      - run: echo ${{ github.ref }}")[0],
    /\$\{\{/,
  );
  assert.deepEqual(
    Object.keys(getJobBlocks("jobs:\n  'quoted-job':\n    timeout-minutes: 1")),
    ["quoted-job"],
  );
  assert.deepEqual(
    getWritePermissions("permissions: { 'issues': 'write' }"),
    ["issues"],
  );

  for (const trigger of [
    "on: pull_request_target",
    "on: [push, pull_request_target]",
    "on: { pull_request_target: {} }",
    "on:\n  'pull_request_target': {}",
    "on:\n  pull_request_target : {}",
  ]) {
    assert.equal(hasWorkflowTrigger(trigger, "pull_request_target"), true);
  }
  assert.equal(
    hasWorkflowTrigger("on:\n  pull_request: {}", "pull_request"),
    true,
  );
});

test("evals action lints trusted revisions without model access or transcripts", async () => {
  const job = getJobBlocks(workflows["skill-lint.yml"])["evals-action"];
  assert.ok(job, "skill lint must include the evals action job");
  assert.match(
    job,
    /^    if: github\.event_name != 'pull_request' \|\| \(github\.event\.pull_request\.head\.repo\.full_name == github\.repository && github\.event\.pull_request\.head\.repo\.fork == false\)$/m,
  );
  assert.match(job, /^    timeout-minutes: 10$/m);
  assert.match(
    job,
    /^      cancel-in-progress: \$\{\{ github\.event_name == 'pull_request' \}\}$/m,
  );
  assert.deepEqual(getWritePermissions(job), []);
  assert.doesNotMatch(job, /secrets\.|copilot-requests|COPILOT_GITHUB_TOKEN/);

  const actionSteps = getActionSteps(job).filter(({ uses }) =>
    /github\/evals-action@/.test(uses),
  );
  assert.equal(actionSteps.length, 1);
  const step = actionSteps[0].lines.join("\n");
  assert.match(step, /^\s+command: lint$/m);
  assert.match(step, /^\s+github-token: ""$/m);
  assert.match(step, /^\s+working-directory: \.$/m);
  assert.match(step, /^\s+upload-transcripts: "false"$/m);
  assert.match(step, /^\s+artifact-retention-days: "3"$/m);
  assert.match(step, /^\s+VALLY_TELEMETRY_OPTOUT: "1"$/m);
  const version = step.match(/^\s+vally-version: "(\d+\.\d+\.\d+)"$/m)?.[1];
  const locked = await parse(".github", "tools", "vally", "package.json");
  assert.equal(version, locked.devDependencies["@microsoft/vally-cli"]);
  assert.equal(version, locked.devDependencies["@microsoft/vally"]);
});

test("skill eval is trusted, discovered, bounded, and token scoped", () => {
  const workflow = workflows["skill-eval.yml"];
  assert.equal(
    hasWorkflowTrigger(workflow, "pull_request"),
    false,
    "skill eval must remain disabled for pull requests",
  );
  assert.match(workflow, /^  workflow_dispatch:\s*$/m);
  assert.match(workflow, /^  schedule:\s*$/m);
  assert.match(workflow, /^    - cron: "17 3 \* \* \*"$/m);
  assert.match(workflow, /^\s+group:\s*skill-eval\s*$/m);
  assert.match(workflow, /^\s+max-parallel:\s*2\s*$/m);
  assert.doesNotMatch(
    workflow,
    /\{"skill":"skills\//,
    "skill eval must not use a hardcoded matrix",
  );
  assert.match(
    workflow,
    /find skills -mindepth 4 -maxdepth 4 -type f/,
    "skill eval must discover eval specifications",
  );
  assert.match(
    workflow,
    /\^\[a-z0-9\]\+\(-\[a-z0-9\]\+\)\*\$/,
    "skill eval must allow only canonical skill ids",
  );
  assert.match(
    workflow,
    /\[ "\$spec" != "\$expected" \]/,
    "skill eval must require the canonical eval path",
  );
  assert.match(
    workflows["skill-lint.yml"],
    /\^skills\/\[a-z0-9\]\+\(-\[a-z0-9\]\+\)\*\$/,
    "skill lint must allow only canonical dynamic skill directories",
  );
  const versionSteps = getStepBlocks(workflow).filter((lines) =>
    lines.some((line) => line.includes("- name: Report Vally version")),
  );
  assert.equal(versionSteps.length, 1, "skill eval must report its Vally version once");
  assert.deepEqual(
    getRunScripts(versionSteps[0].join("\n")),
    ['"$VALLY_BIN" --version'],
    "the Vally version step must invoke the configured executable",
  );

  const tokenSteps = getStepBlocks(workflow).filter((lines) =>
    lines.some((line) => line.includes("secrets.GITHUB_TOKEN")),
  );
  assert.equal(tokenSteps.length, 1, "only one skill eval step may receive a token");
  const [tokenStep] = tokenSteps;
  const tokenStepSource = tokenStep.join("\n");
  assert.match(tokenStepSource, /- name: Run eval/);
  assert.equal(
    tokenStep.filter((line) => line.includes("secrets.GITHUB_TOKEN")).length,
    2,
    "the eval step must map only the two SDK token variables",
  );
  const envIndex = tokenStep.findIndex((line) => /^\s+env:\s*$/.test(line));
  assert.notEqual(envIndex, -1, "the eval step must declare an env map");
  const envIndent = tokenStep[envIndex].match(/^(\s*)/)[1].length;
  const envEntries = [];
  for (const line of tokenStep.slice(envIndex + 1)) {
    const indent = line.match(/^(\s*)/)[1].length;
    if (line.trim() !== "" && indent <= envIndent) {
      break;
    }
    const match = line.match(/^\s+([A-Z_]+):\s*(.+)\s*$/);
    if (match) {
      envEntries.push([match[1], match[2]]);
    }
  }
  assert.deepEqual(envEntries, [
    ["GITHUB_TOKEN", "${{ secrets.GITHUB_TOKEN }}"],
    ["COPILOT_GITHUB_TOKEN", "${{ secrets.GITHUB_TOKEN }}"],
    ["EVAL_SPEC", "${{ matrix.eval_spec }}"],
    [
      "VALLY_BIN",
      "${{ github.workspace }}/.github/tools/vally/node_modules/.bin/vally",
    ],
    ["EVAL_FILTER", "${{ inputs.filter_tag }}"],
    ["EVAL_VERBOSE", "${{ inputs.verbose && '1' || '' }}"],
  ]);
  const [evalScript] = getRunScripts(tokenStep.join("\n"));
  const commandLines = evalScript.trim().split("\n");
  for (const line of commandLines.slice(0, -1)) {
    assert.match(
      line,
      /\\\s*$/,
      "each continued Vally command line must end with a backslash",
    );
  }
  assert.doesNotMatch(commandLines.at(-1), /\\\s*$/);
  const command = commandLines
    .map((line) => line.replace(/\\\s*$/, "").trim())
    .join(" ");
  assert.equal(
    command,
    '"$VALLY_BIN" eval --eval-spec "$EVAL_SPEC" --skill-dir . --output-dir ./vally-results --runs 5 --workers 2 --max-retries 0 ${EVAL_FILTER:+--tag="$EVAL_FILTER"} ${EVAL_VERBOSE:+--verbose}',
    "the token-bearing step must execute only the Vally eval command",
  );
});

test("filtered eval flags remain literal arguments with unchanged run bounds", {
  skip: process.platform !== "linux" && "the workflow's Bash command runs on Linux",
}, async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), "skill-eval-argv-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const executable = path.join(directory, "vally stub");
  await writeFile(executable,
    "#!/usr/bin/env node\nprocess.stdout.write(JSON.stringify(process.argv.slice(2)));\n",
    { mode: 0o755 },
  );
  const step = getStepBlocks(workflows["skill-eval.yml"]).find((lines) =>
    lines.some((line) => line.includes("- name: Run eval")),
  );
  const [script] = getRunScripts(step.join("\n"));
  const expected = [
    "eval", "--eval-spec", "evals/example/eval.yaml", "--skill-dir", ".",
    "--output-dir", "./vally-results", "--runs", "5", "--workers", "2",
    "--max-retries", "0",
  ];
  for (const [filter, verbose, extra] of [
    ["", "", []],
    ["ci=targeted", "1", ["--tag=ci=targeted", "--verbose"]],
    ["ci=$(echo not-executed)", "", ["--tag=ci=$(echo not-executed)"]],
  ]) {
    const result = spawnSync("bash", ["-euo", "pipefail", "-c", script], {
      cwd: directory,
      encoding: "utf8",
      env: {
        ...process.env,
        VALLY_BIN: executable,
        EVAL_SPEC: "evals/example/eval.yaml",
        EVAL_FILTER: filter,
        EVAL_VERBOSE: verbose,
      },
    });
    assert.equal(result.error, undefined);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), [...expected, ...extra]);
  }
});

test("manual eval investigations reject unbounded verbose output and retain diagnostics", () => {
  const workflow = workflows["skill-eval.yml"];
  assert.match(workflow, /filter_tag:\s*\n/);
  assert.match(workflow, /verbose:\s*\n[\s\S]*default: false/);
  assert.match(workflow, /Verbose investigation requires an explicitly filtered skill selection/);
  assert.match(workflow, /unknown or duplicate selection/);
  const diagnostics = getStepBlocks(workflow).find((lines) =>
    lines.some((line) => line.includes("- name: Report eval diagnostics")),
  ).join("\n");
  assert.match(diagnostics, /if: always\(\)/);
  assert.doesNotMatch(diagnostics, /secrets\.|agentOutput|toolCalls|trajectory/);
  assert.match(diagnostics, /select\(\.passed != true\)/);
  assert.match(workflow, /\(\$run\.hadExecutionErrors == false\)/);
  assert.match(workflow, /then \.passed == true/);
});

test("workflow artifacts are short-lived and exclude sensitive output", () => {
  for (const [workflowName, workflow] of Object.entries(workflows)) {
    for (const { lines, uses } of getActionSteps(workflow)) {
      if (!/actions\/upload-(?:pages-)?artifact@/.test(uses)) {
        continue;
      }
      const step = lines.join("\n");
      const retention = step.match(/^\s+retention-days:\s*([0-9]+)\s*$/m);
      assert.ok(retention, `${workflowName} artifact must set retention-days`);
      assert.ok(
        Number(retention[1]) <= 3,
        `${workflowName} artifact retention must not exceed three days`,
      );
      assert.doesNotMatch(
        step,
        /events\.jsonl|vally-results|transcript|\.env\b|GITHUB_ENV/i,
        `${workflowName} must not upload transcripts or environment-bearing files`,
      );
    }
  }
  assert.doesNotMatch(
    workflows["skill-eval.yml"],
    /actions\/upload-(?:pages-)?artifact@/,
    "skill eval must not upload agent output",
  );
});

test("repository workflows stay portable and do not ship personal fleet schedules to forks", async () => {
  for (const personalWorkflow of [
    "repo-maintain-public.yml",
    "maintain-public.yml",
    "deps-doctor-public.yml",
    "refactor-public.yml",
    "doc-doctor-public.yml",
    "needs-release-public.yml",
    "pipeline-public.yml",
  ]) {
    assert.equal(
      personalWorkflow in workflows,
      false,
      `${personalWorkflow} must not be shipped in the public skills catalog repository where forks would inherit it`,
    );
  }

  const repoMaintainSkill = await read("skills", "repo-maintain", "SKILL.md");
  assert.match(
    repoMaintainSkill,
    /if:\s*github\.event\.repository\.fork == false/,
    "skills/repo-maintain/SKILL.md must document fork protection (github.event.repository.fork == false) for optional CI workflows",
  );
  assert.doesNotMatch(
    repoMaintainSkill,
    /jongio/i,
    "skills/repo-maintain/SKILL.md must remain 100% portable with zero hardcoded personal account names",
  );
});

test("deploy workflow scopes main pushes to site and thumbnail inputs and keeps manual dispatch", () => {
  const workflow = workflows["deploy.yml"];
  assert.ok(workflow, "deploy.yml must exist");
  const onMatch = workflow.match(/^on:\r?\n([\s\S]*?)^permissions:/m);
  assert.ok(onMatch, "deploy.yml must declare triggers before permissions");
  const onBlock = onMatch[1]
    .split(/\r?\n/)
    .filter((line) => line.trim() !== "" && !/^[ \t]*#/.test(line))
    .join("\n");
  assert.equal(
    hasWorkflowTrigger(workflow, "pull_request"),
    false,
    "deploy.yml must not run on pull_request",
  );
  assert.match(onBlock, /^  workflow_dispatch:\s*$/m, "deploy.yml must preserve workflow_dispatch");
  const pushMatch = onBlock.match(/^  push:\n((?:    .*(?:\n|$))+)/m);
  assert.ok(pushMatch, "deploy.yml must trigger on push");
  const pushBlock = pushMatch[1];
  assert.match(pushBlock, /^    branches:\s*\[main\]\s*$/m, "deploy.yml push must target main");
  assert.doesNotMatch(pushBlock, /^    paths-ignore:/m, "deploy.yml must use an explicit paths allowlist");
  const pathsMatch = pushBlock.match(/^    paths:\n((?:      .*(?:\n|$))+)/m);
  assert.ok(pathsMatch, "deploy.yml push must declare a paths filter");
  const pathLines = pathsMatch[1].trimEnd().split("\n");
  for (const line of pathLines) {
    assert.match(line, /^      -\s+/, `unexpected non-item line in deploy.yml push paths: ${line}`);
  }
  const paths = pathLines.map((line) =>
    line.replace(/^\s*-\s*/, "").replace(/^["']|["']$/g, "").trim(),
  );
  assert.deepEqual(
    paths,
    ["site/**", "skills/*/thumbnail.png", ".github/workflows/deploy.yml"],
    "deploy.yml push paths must stay scoped to site, thumbnail, and deploy workflow inputs",
  );
});

import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { discoverThumbnailMappings } from "../../../site/scripts/sync-thumbnails.mjs";

const skillDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const root = path.resolve(skillDir, "..", "..");
const skillId = "eli5";
const vallyPkg = "@microsoft/vally-cli";

const read = (...parts) => readFile(path.join(root, ...parts), "utf8");
const parse = async (...parts) => JSON.parse(await read(...parts));

const [
  readme,
  marketplace,
  plugin,
  siteEntry,
  evalWorkflow,
  lintWorkflow,
  ciToolPackage,
  packageJson,
  lockfile,
  images,
  skillDoc,
  evalSpec,
] = await Promise.all([
    read("README.md"),
    parse("marketplace.json"),
    parse("plugin.json"),
    read("site", "src", "content", "skills", `${skillId}.md`),
    read(".github", "workflows", "skill-eval.yml"),
    read(".github", "workflows", "skill-lint.yml"),
    parse(".github", "tools", "vally", "package.json"),
    parse("skills", skillId, "package.json"),
    parse("skills", skillId, "package-lock.json"),
    read("site", "public", "images", "IMAGES.md"),
    read("skills", skillId, "SKILL.md"),
    read("skills", skillId, "evals", skillId, "eval.yaml"),
  ]);

// Anchored to the catalog table row, not a bare substring, so prose or a code
// fence that happens to mention the path cannot satisfy the check.
assert.match(
  readme,
  new RegExp(`\\|\\s*\\[\`${skillId}\`\\]\\(skills/${skillId}/\\)`),
  "README.md is missing the catalog table row for the skill",
);

assert.match(
  skillDoc,
  new RegExp(`^name:\\s*${skillId}\\s*$`, "m"),
  "SKILL.md frontmatter name must match the skill directory",
);

const marketplaceEntry = marketplace.plugins.find(({ name }) => name === skillId);
assert.ok(marketplaceEntry, "marketplace entry must exist");
assert.equal(
  marketplaceEntry.source,
  `./skills/${skillId}`,
  "marketplace source must point at the skill directory",
);

assert.equal(
  plugin.$schema,
  "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
  "plugin.json must use the portable Agent Plugins schema",
);
assert.ok(
  plugin.keywords.includes(skillId),
  "plugin.json keywords must include the skill id",
);

assert.match(
  siteEntry,
  new RegExp(`repoPath: skills/${skillId}`),
  "site catalog entry must declare the skill repoPath",
);
assert.match(
  siteEntry,
  new RegExp(`--skill ${skillId}`),
  "site catalog entry must document the install command",
);

const thumb = siteEntry.match(/^thumb:\s*(\S+)\s*$/m);
assert.ok(thumb, "site catalog entry must declare a thumb");
const installedThumb = path.join(root, "skills", skillId, "thumbnail.png");
assert.ok(
  existsSync(installedThumb),
  "installable skill is missing its thumbnail.png",
);
const mapping = discoverThumbnailMappings({ repoRoot: root })
  .find(({ entryId }) => entryId === skillId);
assert.ok(mapping, "catalog thumbnail mapping is missing");
assert.equal(mapping.repoPath, `skills/${skillId}`);
assert.equal(mapping.thumb, `images/thumb-${skillId}.png`);
assert.equal(mapping.source, installedThumb);

const installedArt = await readFile(installedThumb);

// House style: every skill thumbnail is a 1024x1024 PNG. Width and height live
// in the IHDR chunk at fixed offsets, so this needs no image library.
assert.equal(
  installedArt.subarray(0, 8).toString("hex"),
  "89504e470d0a1a0a",
  "thumbnail must be a PNG",
);
assert.equal(installedArt.readUInt32BE(16), 1024, "thumbnail width must be 1024");
assert.equal(installedArt.readUInt32BE(20), 1024, "thumbnail height must be 1024");

assert.ok(
  images.includes(path.basename(mapping.thumb)),
  "IMAGES.md must document the skill thumbnail",
);

assert.match(
  evalWorkflow,
  /find\s+skills\b[\s\S]*skills\/\*\/evals\/\*\/eval\.yaml/,
  "skill-eval.yml must discover every canonical eval spec",
);
assert.match(
  evalWorkflow,
  /all=\$\(jq\s+-sc/,
  "skill-eval.yml must build the matrix from discovered eval specs",
);

assert.equal(packageJson.name, skillId, "package.json name must match the skill id");

// Exact pins by design: the lockfile records an installed version, so this
// comparison only holds while package.json pins an exact version.
const vallyPin = packageJson.devDependencies[vallyPkg];
assert.match(vallyPin, /^\d+\.\d+\.\d+$/, `${vallyPkg} must be pinned exactly`);
assert.equal(lockfile.lockfileVersion, 3, "lockfile format changed; revisit the pin parity checks below");
assert.equal(
  lockfile.packages[""].devDependencies[vallyPkg],
  vallyPin,
  "lockfile root devDependency pin drifted from package.json",
);
assert.equal(
  lockfile.packages[`node_modules/${vallyPkg}`].version,
  vallyPin,
  "installed vally version drifted from the declared pin",
);
assert.equal(
  ciToolPackage.devDependencies[vallyPkg],
  vallyPin,
  "locked CI vally version drifted from the skill pin",
);
assert.match(
  lintWorkflow,
  /npm ci --prefix \.github\/tools\/vally --ignore-scripts/,
  "skill-lint.yml must install the locked Vally toolchain without scripts",
);

const normSpec = evalSpec.replace(/\r\n/g, "\n");
const eli5Cases = [...normSpec.matchAll(/^  - name: (.+)$/gm)].map(([, name]) => name);
assert.equal(eli5Cases.length, 10, "eli5 must retain all 10 capability stimuli");
assert.equal((normSpec.match(/^        name: diff-empty-/gm) ?? []).length, eli5Cases.length);
assert.equal((normSpec.match(/^        name: tool-calls-/gm) ?? []).length, eli5Cases.length);
const eli5GraderNames = [...normSpec.matchAll(/^        name: (.+)$/gm)].map(([, name]) => name);
assert.equal(new Set(eli5GraderNames).size, eli5GraderNames.length, "grader names must be unique");
assert.ok(existsSync(path.join(skillDir, "evals", skillId, "fixtures", "http-cache.md")));
assert.doesNotMatch(normSpec, /^scoring:/m, "omit deprecated scoring block under Vally 0.22+");
assert.doesNotMatch(normSpec, /\bmust_pass:\s*false\b/, "all graders must remain must_pass");

console.log("registration parity passed");

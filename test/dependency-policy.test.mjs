import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile, readdir } from "node:fs/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = new URL("../", import.meta.url);
const read = async (path) => (await readFile(new URL(path, root), "utf8")).replace(/\r\n/g, "\n");
const json = async (path) => JSON.parse(await read(path));

async function activeRoots() {
  const skills = await readdir(new URL("skills/", root), { withFileTypes: true });
  return [
    ".github/tools/vally",
    "runtime/github-client",
    "site",
    ...skills.filter((entry) => entry.isDirectory()).map((entry) => `skills/${entry.name}`),
  ];
}

test("active npm roots enforce seven-day release age without permanent exemptions", async () => {
  const dependabot = await read(".github/dependabot.yml");
  const entries = dependabot.split(/^\s{2}- package-ecosystem: /m).slice(1);
  for (const path of await activeRoots()) {
    const config = await read(`${path}/.npmrc`);
    assert.match(config, /^min-release-age=7$/m, path);
    assert.doesNotMatch(config, /min-release-age-exclude/, path);
    const entry = entries.find((block) =>
      block.startsWith("npm\n") && block.includes(`    directory: /${path}\n`),
    );
    assert.ok(entry, `Dependabot must cover ${path}`);
    assert.match(entry, /^    cooldown:\n      default-days: 7$/m, path);
  }
});

test("CI selects skill policy edits and shared Vally changes for lint", async () => {
  const workflow = await read(".github/workflows/skill-lint.yml");
  assert.ok(workflow.includes('"skills/**/.npmrc"'));
  const skillPattern = workflow.match(/grep -E '(\^skills\/[^']+)'/);
  const sharedPattern = workflow.match(/grep -Eq '(\^\(\\\.github\/[^']+)'/);
  assert.ok(skillPattern);
  assert.ok(sharedPattern);
  const selectSkill = new RegExp(skillPattern[1]);
  const selectAll = new RegExp(sharedPattern[1]);
  for (const path of await activeRoots()) {
    if (path.startsWith("skills/")) {
      assert.ok(selectSkill.test(`${path}/.npmrc`), path);
      assert.ok(selectSkill.test(`${path}/package-lock.json`), path);
    }
  }
  assert.ok(selectAll.test(".github/tools/vally/package-lock.json"));
  assert.ok(selectAll.test(".github/tools/vally/.npmrc"));
});

test("active Vally manifests and resolved packages share the exact 0.22.0 pin", async () => {
  for (const path of await activeRoots()) {
    const manifest = await json(`${path}/package.json`);
    const lock = await json(`${path}/package-lock.json`);
    assert.equal(lock.lockfileVersion, 3, path);
    const dependencies = { ...manifest.dependencies, ...manifest.devDependencies };
    for (const name of ["@microsoft/vally-cli", "@microsoft/vally"]) {
      if (!dependencies[name]) continue;
      assert.equal(dependencies[name], "0.22.0", `${path}: ${name}`);
      const locked = { ...lock.packages[""].dependencies, ...lock.packages[""].devDependencies };
      assert.equal(locked[name], dependencies[name], `${path}: lockfile root`);
      assert.equal(lock.packages[`node_modules/${name}`].version, "0.22.0", path);
      assert.equal(manifest.overrides, undefined, `${path}: obsolete overrides removed`);
      assert.equal(lock.packages["node_modules/zod"].version, "4.6.7", `${path}: zod`);
      assert.equal(lock.packages["node_modules/cross-spawn"].version, "7.1.2", `${path}: cross-spawn`);
      assert.equal(lock.packages["node_modules/hono"].version, "4.13.23", `${path}: hono`);
      assert.equal(lock.packages["node_modules/@hono/node-server"].version, "2.1.11", `${path}: @hono/node-server`);
    }
  }
});

test("CI compatibility tests declare their Vally core dependency directly", async () => {
  const manifest = await json(".github/tools/vally/package.json");
  assert.equal(manifest.devDependencies["@microsoft/vally"], "0.22.0");
});

test("site resolves patched transitive packages without obsolete overrides", async () => {
  const manifest = await json("site/package.json");
  const lock = await json("site/package-lock.json");
  assert.equal(manifest.overrides, undefined);
  for (const [name, version] of Object.entries({
    "http-cache-semantics": "4.3.0",
    sharp: "0.35.6",
    undici: "8.14.0",
  })) {
    assert.equal(lock.packages[`node_modules/${name}`].version, version, name);
    assert.equal(manifest.dependencies[name], undefined, `${name} is not a direct dependency`);
  }
});

test("create-skill resolves patched transitive packages without obsolete overrides", async () => {
  for (const dir of [
    "skills/create-skill",
    "skills/create-skills-repo/templates/repository/skills/create-skill",
  ]) {
    const manifest = await json(`${dir}/package.json`);
    const lock = await json(`${dir}/package-lock.json`);
    assert.equal(manifest.overrides, undefined, dir);
    assert.equal(lock.packages["node_modules/@azure/msal-node"].version, "7.2.4", dir);
    assert.equal(lock.packages["node_modules/zod"].version, "4.6.7", dir);
    assert.equal(lock.packages["node_modules/tar"], undefined, `${dir}: unused skills/tar removed`);
  }
});

test("all tracked package-lock.json resolved URLs use the public npm registry", async () => {
  const lockfiles = execFileSync("git", ["ls-files", "-z", "*package-lock.json"], {
    cwd: fileURLToPath(root),
    encoding: "utf8",
  })
    .split("\0")
    .filter(Boolean);

  assert.ok(lockfiles.length > 0, "expected tracked package-lock.json files");
  assert.ok(
    lockfiles.some((file) => file.startsWith("skills/create-skills-repo/templates/")),
    "expected create-skills-repo template lockfiles to be checked",
  );

  for (const file of lockfiles) {
    const lock = await json(file);
    for (const [pkgPath, entry] of Object.entries(lock.packages ?? {})) {
      if (!entry || entry.link === true || entry.resolved === undefined) continue;
      assert.equal(
        typeof entry.resolved,
        "string",
        `${file}: ${pkgPath} resolved must be a string`,
      );
      assert.ok(
        entry.resolved.startsWith("https://registry.npmjs.org/"),
        `${file}: ${pkgPath} resolved URL must start with https://registry.npmjs.org/`,
      );
    }
  }
});

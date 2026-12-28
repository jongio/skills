import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { discoverRepository } from "../scripts/repository.mjs";
import { createSkillManifest } from "../scripts/render.mjs";
import {
  applyPlan,
  buildArtPlan,
  buildCreatePlan,
  buildRegisterPlan,
  buildRegistrationUpdates,
  checkSkill,
  hashPlan,
  upsertThumbnailProvenance,
} from "../scripts/registration.mjs";
import { defaultArtPrompt } from "../scripts/art.mjs";
import { encodeDeterministicPlaceholderPng } from "../scripts/png.mjs";
import { generatePlaceholder } from "../scripts/providers.mjs";
import { createRepositoryFixture } from "./helpers.mjs";

function distinctValidPng(seed = 1) {
  const base = encodeDeterministicPlaceholderPng();
  const data = Buffer.from([0, 0, 14, (196 + seed) & 0xff, 0, 0, 14, (196 + seed) & 0xff, 1]);
  const type = Buffer.from("pHYs", "ascii");
  const table = Array.from({ length: 256 }, (_, value) => {
    let crc = value;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc & 1) === 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
    }
    return crc >>> 0;
  });
  let crc = 0xffffffff;
  for (const byte of Buffer.concat([type, data])) {
    crc = table[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  }
  const chunk = Buffer.alloc(12 + data.length);
  chunk.writeUInt32BE(data.length, 0);
  type.copy(chunk, 4);
  data.copy(chunk, 8);
  chunk.writeUInt32BE((crc ^ 0xffffffff) >>> 0, 8 + data.length);
  return Buffer.concat([base.subarray(0, 33), chunk, base.subarray(33)]);
}

const manifest = createSkillManifest({
  name: "release-notes-helper",
  summary: "Create accurate release notes from repository changes",
  useFor: "release notes, changelog draft",
  doNotUseFor: "publishing releases without approval",
  author: "Example Author",
});

function placeholderArt() {
  return {
    ...generatePlaceholder(),
    prompt: defaultArtPrompt(manifest),
  };
}

test("create plan covers skill files and every discovered registration surface", () => {
  const root = mkdtempSync(join(tmpdir(), "create-skill-plan-"));
  try {
    createRepositoryFixture(root);
    const profile = discoverRepository(root);
    const updates = buildRegistrationUpdates(profile, manifest, placeholderArt());
    assert.ok(updates.has(join(root, "README.md")));
    assert.ok(updates.has(join(root, "marketplace.json")));
    assert.ok(updates.has(join(root, "plugin.json")));
    assert.match(
      updates.get(join(root, ".github", "dependabot.yml")),
      /directory: \/skills\/release-notes-helper\n    cooldown:\n      default-days: 7\n/,
    );
    assert.match(
      updates.get(join(root, "site", "src", "content", "skills", `${manifest.name}.md`)),
      new RegExp(
        `repoPath: skills/${manifest.name}[\\s\\S]*thumb: images/thumb-${manifest.name}\\.png`,
      ),
    );
    assert.equal(
      [...updates.keys()].some((updatePath) =>
        updatePath.includes(join("site", "public", "images"))
      ),
      false,
    );

    const plan = buildCreatePlan(profile, manifest, { art: placeholderArt() });
    assert.ok(plan.mutations.length >= 16);
    assert.equal(plan.hash, hashPlan(plan.mutations));
    assert.equal(hashPlan([...plan.mutations].reverse()), plan.hash);
    const preview = applyPlan(plan, { dryRun: true });
    assert.equal(preview.applied, false);
    assert.ok(preview.changes.some(({ path }) => path === `skills/${manifest.name}/SKILL.md`));
    assert.throws(() => applyPlan(plan), /single-use approval/);
    assert.equal(readFileSync(join(root, "README.md"), "utf8").includes(manifest.name), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("all managed authoring writes honor the generator lock", (t) => {
  const root = mkdtempSync(join(tmpdir(), "create-skill-managed-lock-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  createRepositoryFixture(root, { managed: true });
  const profile = discoverRepository(root);
  const lock = `${root}.create-skills-repo.lock`;
  t.after(() => rmSync(lock, { force: true }));
  const art = placeholderArt();
  const create = buildCreatePlan(profile, manifest, { art });
  writeFileSync(lock, "generator-operation\n");
  assert.throws(() => applyPlan(create, { approval: create.hash }), /Another create-skills-repo operation/);
  assert.equal(existsSync(join(root, "skills", manifest.name)), false);
  rmSync(lock);
  applyPlan(create, { approval: create.hash });
  const readme = readFileSync(join(root, "README.md"), "utf8");
  const state = readFileSync(join(root, ".skills-repo", "state.json"), "utf8");
  for (const plan of [
    buildRegisterPlan(profile, manifest, art),
    buildArtPlan(profile, manifest, art),
  ]) {
    writeFileSync(lock, "generator-operation\n");
    assert.throws(() => applyPlan(plan, { approval: plan.hash }), /Another create-skills-repo operation/);
    assert.equal(readFileSync(lock, "utf8"), "generator-operation\n");
    assert.equal(readFileSync(join(root, "README.md"), "utf8"), readme);
    assert.equal(readFileSync(join(root, ".skills-repo", "state.json"), "utf8"), state);
    rmSync(lock);
  }
});

test("README registration targets the skill table and escapes Markdown separators", () => {
  const root = mkdtempSync(join(tmpdir(), "create-skill-readme-"));
  try {
    createRepositoryFixture(root);
    const readmePath = join(root, "README.md");
    writeFileSync(
      readmePath,
      `${readFileSync(readmePath, "utf8")}\n## Extensions\n\n| Extension | Description |\n| --- | --- |\n| [\`footer\`](extensions/footer/) | A statusline. |\n`,
    );
    const profile = discoverRepository(root);
    const pipeManifest = createSkillManifest({
      name: "table-safe-skill",
      summary: "Generate A | B release notes safely",
      useFor: "release notes that compare two sources",
      doNotUseFor: "publishing releases without approval",
      author: "Example Author",
    });
    const updates = buildRegistrationUpdates(profile, pipeManifest, placeholderArt());
    const readme = updates.get(readmePath);
    assert.ok(readme.indexOf("table-safe-skill") < readme.indexOf("## Extensions"));
    assert.match(
      updates.get(join(root, "README.md")),
      /Generate A \\\| B release notes safely/,
    );
    assert.match(
      updates.get(join(root, "site", "src", "content", "skills", "table-safe-skill.md")),
      /cmd: "npx skills add octocat\/skills --skill table-safe-skill"/,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("Dependabot registration recognizes exact npm coverage regardless of key order", () => {
  const root = mkdtempSync(join(tmpdir(), "create-skill-dependabot-"));
  try {
    createRepositoryFixture(root);
    const dependabot = join(root, ".github", "dependabot.yml");
    writeFileSync(
      dependabot,
      "version: 2\nupdates:\n  - package-ecosystem: npm\n    directory: /skills/foobar\n    schedule:\n      interval: weekly\n",
    );
    const profile = discoverRepository(root);
    const prefixedManifest = createSkillManifest({
      name: "foo",
      summary: "Generate safe release notes from changes",
      useFor: "release notes from repository changes",
      doNotUseFor: "publishing releases without approval",
      author: "Example Author",
    });
    const updates = buildRegistrationUpdates(profile, prefixedManifest, placeholderArt());
    const result = updates.get(dependabot);
    assert.match(result, /^\s*directory: \/skills\/foo\s*$/m);
    assert.match(result, /^\s*directory: \/skills\/foobar\s*$/m);
    const reordered = `  - directories:
      - /site
      - /skills/foo
    schedule:
      interval: weekly
    package-ecosystem: "npm"
`;
    const grouped = `version: 2
updates:
  - package-ecosystem: npm
    directories:
      - /site
      - /skills/*
    schedule:
      interval: weekly
`;
    for (const config of [
      grouped,
      grouped.replace("/skills/*", "/skills/* # all skills"),
      grouped.replace("/site", "/site\n"),
      grouped.replace("/site", "/site\n      # all skills"),
      grouped.replace("\n      - /site\n      - /skills/*", ' ["/site", "/skills/*"]'),
      `version: 2\nupdates:\n${reordered}`,
      `version: 2\nupdates:\n${reordered.replace("\n      - /site\n      - /skills/foo", ' ["/site", "/skills/*"]')}`,
      'version: 2\nupdates:\n  - directory: /skills/foo\n    package-ecosystem: npm\n',
      'version: 2\nupdates:\n  -\n    directory: /skills/foo\n    package-ecosystem: npm\n',
    ]) {
      writeFileSync(dependabot, config);
      assert.equal(buildRegistrationUpdates(profile, prefixedManifest, placeholderArt()).get(dependabot), config);
    }
    for (const config of [
      grouped.replace("npm", "docker"),
      `version: 2\nupdates:\n${reordered.replace('"npm"', "docker")}  - directory: /site\n    package-ecosystem: npm\n`,
      'version: 2\nupdates:\n  - package-ecosystem: docker\n    directory: /skills/foo\n',
    ]) {
      writeFileSync(dependabot, config);
      assert.match(buildRegistrationUpdates(profile, prefixedManifest, placeholderArt()).get(dependabot), /  - package-ecosystem: npm\n    directory: \/skills\/foo\n/);
    }
    writeFileSync(dependabot, "version: 2\nupdates:\n - directory: /skills/foo\n   package-ecosystem: docker\n\nregistries: {}\n");
    const withRegistries = buildRegistrationUpdates(profile, prefixedManifest, placeholderArt()).get(dependabot);
    assert.match(withRegistries, /\n - package-ecosystem: npm\n   directory: \/skills\/foo\n/);
    assert.match(withRegistries, /\n   open-pull-requests-limit: 2\n\nregistries: \{\}\n$/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("approved apply is complete, source-authored, and checkable", () => {
  const root = mkdtempSync(join(tmpdir(), "create-skill-apply-"));
  try {
    createRepositoryFixture(root);
    const profile = discoverRepository(root);
    const plan = buildCreatePlan(profile, manifest, { art: placeholderArt() });
    const result = applyPlan(plan, { approval: plan.hash });
    assert.equal(result.applied, true);
    assert.deepEqual(result.cleanupFailures, []);

    const installed = readFileSync(join(root, "skills", manifest.name, "thumbnail.png"));
    assert.ok(installed.equals(placeholderArt().bytes));
    assert.equal(
      existsSync(join(root, "site", "public", "images", `thumb-${manifest.name}.png`)),
      false,
    );
    assert.match(readFileSync(join(root, "README.md"), "utf8"), /release-notes-helper/);
    assert.match(readFileSync(join(root, "plugin.json"), "utf8"), /release-notes-helper/);
    assert.match(readFileSync(join(root, ".github", "workflows", "skill-eval.yml"), "utf8"), /release-notes-helper/);
    assert.match(readFileSync(join(root, "docs", "thumbnail-prompts.md"), "utf8"), /SHA-256:/);
    assert.doesNotMatch(
      readFileSync(join(root, "site", "src", "content", "skills", `${manifest.name}.md`), "utf8"),
      /OWNER\/REPOSITORY/,
    );
    assert.match(
      readFileSync(join(root, "skills", manifest.name, "README.md"), "utf8"),
      /npx skills add octocat\/skills/,
    );
    const checkedPlaceholder = checkSkill(profile, manifest.name);
    assert.equal(checkedPlaceholder.ok, true);
    assert.deepEqual(checkedPlaceholder.failures, []);
    assert.equal(checkedPlaceholder.placeholder, true);
    assert.equal(checkedPlaceholder.warnings.length, 1);
    assert.match(checkedPlaceholder.warnings[0], /deterministic placeholder/);

    const strictPlaceholder = checkSkill(profile, manifest.name, { requireArt: true });
    assert.equal(strictPlaceholder.ok, false);
    assert.equal(strictPlaceholder.placeholder, true);
    assert.match(strictPlaceholder.failures[0], /deterministic placeholder/);
    const catalogEntry = join(
      root,
      "site",
      "src",
      "content",
      "skills",
      `${manifest.name}.md`,
    );
    const validEntry = readFileSync(catalogEntry, "utf8");
    writeFileSync(
      catalogEntry,
      validEntry.replace(
        `thumb: images/thumb-${manifest.name}.png`,
        "thumb: images/thumb-wrong.png",
      ),
    );
    assert.deepEqual(
      checkSkill(profile, manifest.name).failures,
      [`catalog thumb must be images/thumb-${manifest.name}.png`],
    );
    writeFileSync(catalogEntry, validEntry);

    const artPlan = buildArtPlan(profile, manifest, placeholderArt());
    assert.equal(artPlan.mutations.length, 0);
    assert.equal(applyPlan(artPlan, { approval: artPlan.hash }).changes, 0);

    const realArtPlan = buildArtPlan(profile, manifest, {
      bytes: distinctValidPng(7),
      prompt: "Flat vector release-notes diagnostic console",
      provenance: {
        provider: "copilot-image-generation",
        model: "copilot-image-generation",
        delivery: "Copilot image_generation tool",
      },
    });
    assert.equal(applyPlan(realArtPlan, { approval: realArtPlan.hash }).applied, true);
    const checkedReal = checkSkill(profile, manifest.name, { requireArt: true });
    assert.deepEqual(checkedReal, {
      ok: true,
      failures: [],
      warnings: [],
      placeholder: false,
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("thumbnail provenance adds entries despite shared placeholder SHA-256 and replaces in place without duplicates", () => {
  const root = mkdtempSync(join(tmpdir(), "create-skill-provenance-upsert-"));
  try {
    createRepositoryFixture(root);
    const promptsPath = join(root, "docs", "thumbnail-prompts.md");
    const placeholder = placeholderArt();
    const placeholderDigest = createHash("sha256").update(placeholder.bytes).digest("hex");
    writeFileSync(
      promptsPath,
      [
        "# Skill thumbnail prompts",
        "",
        `## earlier-skill (${placeholderDigest.slice(0, 12)})`,
        "",
        `- SHA-256: ${placeholderDigest}`,
        "",
        "## release-notes-helper-extra (aaaaaaaaaaaa)",
        "",
        "SHA-256: aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        "",
      ].join("\n"),
    );

    const profile = discoverRepository(root);
    const createPlan = buildCreatePlan(profile, manifest, { art: placeholder });
    assert.equal(applyPlan(createPlan, { approval: createPlan.hash }).applied, true);

    const afterCreate = readFileSync(promptsPath, "utf8");
    assert.match(afterCreate, /^## earlier-skill \(/m);
    assert.match(afterCreate, /^## release-notes-helper \(/m);
    assert.match(afterCreate, /^## release-notes-helper-extra \(/m);

    const realBytes = distinctValidPng(9);
    const realDigest = createHash("sha256").update(realBytes).digest("hex");
    const artPlan = buildArtPlan(profile, manifest, {
      bytes: realBytes,
      prompt: "Flat vector release-notes console on white",
      provenance: {
        provider: "copilot-image-generation",
        model: "copilot-image-generation",
        delivery: "Copilot image_generation tool",
      },
    });
    assert.equal(applyPlan(artPlan, { approval: artPlan.hash }).applied, true);

    const afterArt = readFileSync(promptsPath, "utf8");
    const matchingHeadings = afterArt.match(/^## release-notes-helper \(/gm) ?? [];
    assert.equal(matchingHeadings.length, 1);
    assert.ok(afterArt.includes(`## release-notes-helper (${realDigest.slice(0, 12)})`));
    assert.ok(afterArt.includes(`SHA-256: ${realDigest}`));
    assert.match(afterArt, /^## earlier-skill \(/m);
    assert.match(afterArt, /^## release-notes-helper-extra \(/m);

    const deduped = upsertThumbnailProvenance(
      [
        "# Skill thumbnail prompts",
        "",
        "## release-notes-helper (111111111111)",
        "",
        "SHA-256: 1111111111111111111111111111111111111111111111111111111111111111",
        "",
        "## middle-skill (222222222222)",
        "",
        "SHA-256: 2222222222222222222222222222222222222222222222222222222222222222",
        "",
        "## release-notes-helper (333333333333)",
        "",
        "SHA-256: 3333333333333333333333333333333333333333333333333333333333333333",
        "",
      ].join("\n"),
      manifest,
      "Updated prompt",
      { provider: "copilot-image-generation", model: "copilot-image-generation" },
      realDigest,
    );
    assert.equal((deduped.match(/^## release-notes-helper \(/gm) ?? []).length, 1);
    assert.match(deduped, /^## middle-skill \(222222222222\)$/m);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("approved apply rejects files changed after preview", () => {
  const root = mkdtempSync(join(tmpdir(), "create-skill-preimage-"));
  try {
    createRepositoryFixture(root);
    const profile = discoverRepository(root);
    const plan = buildCreatePlan(profile, manifest, { art: placeholderArt() });
    writeFileSync(join(root, "README.md"), "# Concurrent edit\n");
    assert.throws(
      () => applyPlan(plan, { approval: plan.hash }),
      /source changed since preview/,
    );
    assert.equal(existsSync(join(root, "skills", manifest.name)), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("managed registration updates managed state hashes", () => {
  const root = mkdtempSync(join(tmpdir(), "create-skill-state-"));
  try {
    createRepositoryFixture(root, { managed: true });
    const profile = discoverRepository(root);
    const plan = buildCreatePlan(profile, manifest, { art: placeholderArt() });
    applyPlan(plan, { approval: plan.hash });

    const readme = readFileSync(join(root, "README.md"), "utf8").replace(/\r\n?/g, "\n");
    const expected = createHash("sha256").update(readme).digest("hex");
    const state = JSON.parse(
      readFileSync(join(root, ".skills-repo", "state.json"), "utf8"),
    );
    assert.equal(state.files["README.md"].sha256, expected);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("failed apply removes transaction-created directories so retry is possible", () => {
  const root = mkdtempSync(join(tmpdir(), "create-skill-rollback-"));
  try {
    const target = join(root, "skills", "retryable", "SKILL.md");
    const mutations = [
      {
        path: target,
        bytes: Buffer.from("content"),
        expected: null,
        action: "create",
      },
      {
        path: target,
        bytes: Buffer.from("duplicate destination"),
        expected: null,
        action: "create",
      },
    ];
    const plan = { root, mutations, hash: hashPlan(mutations) };
    assert.throws(() => applyPlan(plan, { approval: plan.hash }), /rolled back/);
    assert.equal(existsSync(join(root, "skills", "retryable")), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("failed apply preserves edits made after a file is published", () => {
  const root = mkdtempSync(join(tmpdir(), "create-skill-published-edit-"));
  try {
    const first = join(root, "first.txt");
    const second = join(root, "second.txt");
    writeFileSync(first, "original first");
    writeFileSync(second, "original second");
    const mutations = [
      {
        path: first,
        bytes: Buffer.from("generated first"),
        expected: Buffer.from("original first"),
        action: "update",
      },
      {
        path: second,
        bytes: Buffer.from("generated second"),
        expected: Buffer.from("original second"),
        action: "update",
      },
    ];
    const plan = { root, mutations, hash: hashPlan(mutations) };
    assert.throws(
      () =>
        applyPlan(plan, {
          approval: plan.hash,
          afterWrite: (_item, applied) => {
            if (applied === 1) writeFileSync(first, "editor first");
          },
        }),
      /Rollback preserved external edits/,
    );
    assert.equal(readFileSync(first, "utf8"), "editor first");
    assert.equal(readFileSync(second, "utf8"), "original second");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("approved apply serializes writers with an owner-checked repository lock", () => {
  const root = mkdtempSync(join(tmpdir(), "create-skill-lock-"));
  try {
    const target = join(root, "target.txt");
    writeFileSync(target, "original");
    const mutations = [{
      path: target,
      bytes: Buffer.from("generated"),
      expected: Buffer.from("original"),
      action: "update",
    }];
    const plan = { root, mutations, hash: hashPlan(mutations) };
    assert.throws(
      () =>
        applyPlan(plan, {
          approval: plan.hash,
          afterWrite: () => applyPlan(plan, { approval: plan.hash }),
        }),
      /Another create-skill operation holds/,
    );
    assert.equal(readFileSync(target, "utf8"), "original");
    assert.equal(existsSync(`${root}.create-skill.lock`), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(`${root}.create-skill.lock`, { force: true });
  }
});

test("registration rejects incomplete tooling, secret provenance, and missing skills", () => {
  const root = mkdtempSync(join(tmpdir(), "create-skill-failures-"));
  try {
    createRepositoryFixture(root);
    const profile = discoverRepository(root);
    assert.equal(checkSkill(profile, "missing-skill").ok, false);
    assert.throws(
      () =>
        buildRegistrationUpdates(profile, manifest, {
          ...placeholderArt(),
          provenance: { provider: "custom", apiKey: "secret" },
        }),
      /may contain a secret/,
    );
    assert.throws(
      () =>
        buildRegistrationUpdates(profile, manifest, {
          ...placeholderArt(),
          provenance: { provider: "custom", endpoint: "https://example.com/path?token=x" },
        }),
      /exact origin/,
    );
    const noLock = { ...profile, paths: { ...profile.paths, vallyLock: null } };
    assert.throws(() => buildCreatePlan(noLock, manifest, { art: placeholderArt() }), /locked Vally/);
    assert.throws(() => buildArtPlan(profile, manifest, placeholderArt()), /does not exist/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

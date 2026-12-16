/**
 * scan.test.mjs
 *
 * Tests for the repo scanner module.
 */

import { strict as assert } from 'node:assert';
import { mkdtempSync, writeFileSync, rmSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  FILE_CATALOG,
  checkFile,
  checkLineEndingNormalization,
  scanRepo,
  formatReport,
} from '../scripts/scan-repo.mjs';

let tmpDir;

function setup() {
  tmpDir = mkdtempSync(join(tmpdir(), 'repo-ready-scan-'));
}

function teardown() {
  rmSync(tmpDir, { recursive: true, force: true });
}

function touch(name, content = '') {
  const p = join(tmpDir, name);
  mkdirSync(join(p, '..'), { recursive: true });
  writeFileSync(p, content, 'utf-8');
}

// Test: FILE_CATALOG has required fields on every entry
{
  for (const entry of FILE_CATALOG) {
    assert(entry.id, `entry missing id: ${JSON.stringify(entry)}`);
    assert(entry.path, `entry ${entry.id} missing path`);
    assert(typeof entry.tier === 'number', `entry ${entry.id} missing tier`);
    assert(entry.tierLabel, `entry ${entry.id} missing tierLabel`);
    assert(entry.description, `entry ${entry.id} missing description`);
    assert(entry.audience, `entry ${entry.id} missing audience`);
  }
  console.log(`PASS: FILE_CATALOG has ${FILE_CATALOG.length} entries, all with required fields`);
}

// Test: FILE_CATALOG ids are unique
{
  const ids = FILE_CATALOG.map(e => e.id);
  const unique = new Set(ids);
  assert.strictEqual(ids.length, unique.size, 'FILE_CATALOG has duplicate ids');
  console.log('PASS: FILE_CATALOG ids are unique');
}

// Test: checkFile finds primary path
{
  setup();
  touch('LICENSE', 'MIT License...');
  const entry = FILE_CATALOG.find(e => e.id === 'license');
  const result = checkFile(tmpDir, entry);
  assert(result.exists);
  assert.strictEqual(result.foundPath, 'LICENSE');
  assert(result.content.includes('MIT'));
  teardown();
  console.log('PASS: checkFile finds primary path');
}

// Test: checkFile finds alt path
{
  setup();
  touch('LICENSE.md', 'Apache 2.0...');
  const entry = FILE_CATALOG.find(e => e.id === 'license');
  const result = checkFile(tmpDir, entry);
  assert(result.exists);
  assert.strictEqual(result.foundPath, 'LICENSE.md');
  teardown();
  console.log('PASS: checkFile finds alternate path');
}

// Test: checkFile returns false for missing file
{
  setup();
  const entry = FILE_CATALOG.find(e => e.id === 'license');
  const result = checkFile(tmpDir, entry);
  assert(!result.exists);
  assert.strictEqual(result.foundPath, null);
  assert.strictEqual(result.content, null);
  teardown();
  console.log('PASS: checkFile returns false for missing file');
}

// Test: scanRepo on empty directory reports all missing
{
  setup();
  const results = scanRepo(tmpDir);
  const missing = results.filter(r => r.status === 'missing');
  const present = results.filter(r => r.status === 'present');
  assert(missing.length > 0, 'should have missing files');
  assert.strictEqual(present.length, 0, 'empty dir should have no present files');
  teardown();
  console.log('PASS: scanRepo on empty dir reports all missing');
}

// Test: scanRepo detects present files
{
  setup();
  touch('.gitignore', 'node_modules/');
  touch('LICENSE', 'MIT');
  touch('README.md', '# Hello');
  const results = scanRepo(tmpDir);
  const gitignore = results.find(r => r.id === 'gitignore');
  const license = results.find(r => r.id === 'license');
  const readme = results.find(r => r.id === 'readme');
  assert.strictEqual(gitignore.status, 'present');
  assert.strictEqual(license.status, 'present');
  assert.strictEqual(readme.status, 'present');
  teardown();
  console.log('PASS: scanRepo detects present files');
}

// Test: scanRepo finds files at alt paths
{
  setup();
  touch('.github/CONTRIBUTING.md', '# Contributing');
  const results = scanRepo(tmpDir);
  const contrib = results.find(r => r.id === 'contributing');
  assert.strictEqual(contrib.status, 'present');
  assert.strictEqual(contrib.foundPath, '.github/CONTRIBUTING.md');
  teardown();
  console.log('PASS: scanRepo finds files at alt paths');
}

// Test: scanRepo finds CI workflow at alt path
{
  setup();
  touch('.github/workflows/build.yml', 'name: Build');
  const results = scanRepo(tmpDir);
  const ci = results.find(r => r.id === 'ci-workflow');
  assert.strictEqual(ci.status, 'present');
  assert.strictEqual(ci.foundPath, '.github/workflows/build.yml');
  teardown();
  console.log('PASS: scanRepo finds CI workflow at alt path');
}

// Test: formatReport produces readable output
{
  setup();
  touch('.gitignore');
  touch('README.md', '# Test');
  const results = scanRepo(tmpDir);
  const report = formatReport(results);
  assert(report.includes('Gap Analysis'));
  assert(report.includes('Tier 1'));
  assert(report.includes('\u2705'));
  assert(report.includes('\u274c'));
  assert(report.includes('Summary'));
  teardown();
  console.log('PASS: formatReport produces readable output');
}

// Test: Tier structure is correct (1 through 5)
{
  const tiers = [...new Set(FILE_CATALOG.map(e => e.tier))].sort();
  assert.deepStrictEqual(tiers, [1, 2, 3, 4, 5], 'should have tiers 1-5');
  console.log('PASS: FILE_CATALOG has tiers 1 through 5');
}

// Test: every tier 1 entry has audience 'all'
{
  const tier1 = FILE_CATALOG.filter(e => e.tier === 1);
  for (const entry of tier1) {
    assert.strictEqual(entry.audience, 'all', `tier 1 entry ${entry.id} should have audience 'all'`);
  }
  console.log('PASS: all tier 1 entries have audience "all"');
}

// Test: checkLineEndingNormalization detects missing, incomplete, commented, and normalized .gitattributes
{
  setup();
  const missing = checkLineEndingNormalization(tmpDir);
  assert.strictEqual(missing.status, 'missing');
  assert.strictEqual(missing.hasTextAuto, false);
  assert(missing.recommendation && missing.recommendation.includes('* text=auto'));

  touch('.gitattributes', '# * text=auto\n* -text\n* !text\n* text=false\n*.sh -eol=lf\n*.png binary\n');
  const incomplete = checkLineEndingNormalization(tmpDir);
  assert.strictEqual(incomplete.status, 'incomplete');
  assert.strictEqual(incomplete.hasTextAuto, false);
  assert.strictEqual(incomplete.hasShellLf, false);
  assert(incomplete.recommendation && incomplete.recommendation.includes('* text=auto'));
  const incompleteReport = formatReport(scanRepo(tmpDir));
  assert(incompleteReport.includes('Line-ending normalization (optional):'));

  touch('.gitattributes', '* text=auto\n* -text\n');
  const overridden = checkLineEndingNormalization(tmpDir);
  assert.strictEqual(overridden.status, 'incomplete');
  assert.strictEqual(overridden.hasTextAuto, false);

  touch('.gitattributes', '* -text eol=lf\n');
  const disabledWithEol = checkLineEndingNormalization(tmpDir);
  assert.strictEqual(disabledWithEol.status, 'incomplete');
  assert.strictEqual(disabledWithEol.hasTextAuto, false);
  assert.strictEqual(disabledWithEol.hasShellLf, false);

  touch('.gitattributes', '* text=auto\n');
  const textAutoOnly = checkLineEndingNormalization(tmpDir);
  assert.strictEqual(textAutoOnly.status, 'incomplete');
  assert.strictEqual(textAutoOnly.hasTextAuto, true);
  assert.strictEqual(textAutoOnly.hasShellLf, false);
  assert(textAutoOnly.recommendation && textAutoOnly.recommendation.includes('*.sh text eol=lf'));

  touch('.gitattributes', '* text=auto eol=lf\n');
  const globalLf = checkLineEndingNormalization(tmpDir);
  assert.strictEqual(globalLf.status, 'ok');
  assert.strictEqual(globalLf.hasTextAuto, true);
  assert.strictEqual(globalLf.hasShellLf, true);
  assert.strictEqual(globalLf.recommendation, null);

  touch('.gitattributes', '*.sh text eol=lf\n* text=auto eol=crlf\n');
  const laterGlobalCrlf = checkLineEndingNormalization(tmpDir);
  assert.strictEqual(laterGlobalCrlf.status, 'incomplete');
  assert.strictEqual(laterGlobalCrlf.hasTextAuto, true);
  assert.strictEqual(laterGlobalCrlf.hasShellLf, false);

  touch('.gitattributes', '* text=auto eol=lf\n*.sh !eol\n');
  const resetShellEol = checkLineEndingNormalization(tmpDir);
  assert.strictEqual(resetShellEol.status, 'incomplete');
  assert.strictEqual(resetShellEol.hasTextAuto, true);
  assert.strictEqual(resetShellEol.hasShellLf, false);

  touch('.gitattributes', '* text=auto\n*.sh text eol=lf\n');
  const ok = checkLineEndingNormalization(tmpDir);
  assert.strictEqual(ok.status, 'ok');
  assert.strictEqual(ok.hasTextAuto, true);
  assert.strictEqual(ok.hasShellLf, true);
  assert.strictEqual(ok.recommendation, null);
  const okReport = formatReport(scanRepo(tmpDir));
  assert(!okReport.includes('Line-ending normalization (optional):'));
  teardown();
  console.log('PASS: checkLineEndingNormalization detects missing, incomplete, and normalized .gitattributes');
}

// Test: SKILL.md documents optional .gitattributes line-ending normalization check
{
  const skillMd = readFileSync(new URL('../SKILL.md', import.meta.url), 'utf-8');
  assert(skillMd.includes('Line-Ending Normalization'));
  assert(skillMd.includes('* text=auto'));
  assert(skillMd.includes('CRLF churn'));
  console.log('PASS: SKILL.md documents optional .gitattributes line-ending normalization check');
}

console.log('\nAll scan-repo tests passed.');

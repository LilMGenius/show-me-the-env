import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { skillTwins } from './skill-twins.mjs';

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'skill-twins.mjs');

function skill(dir) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'SKILL.md'), 'x\n');
  return dir;
}

// The home's own records of what is enabled, which decide what counts: codexclaw 0.2.43+codex.1 for Codex, omo for Claude Code.
function fakeHome() {
  const home = mkdtempSync(path.join(os.tmpdir(), 'agenv-twins-'));
  const codexPlugin = path.join(home, '.codex', 'plugins', 'cache', 'mkt', 'codexclaw');
  skill(path.join(codexPlugin, '0.2.9', 'skills', 'dev-visualizer'));
  skill(path.join(codexPlugin, '0.2.43+codex.1', 'skills', 'dev-visualizer'));
  skill(path.join(codexPlugin, '0.2.43+codex.1', 'skills', 'pabcd'));
  const omo = path.join(home, '.claude', 'plugins', 'cache', 'mkt', 'omo', '1.0.0');
  skill(path.join(omo, 'skills', 'git-master'));
  writeFileSync(path.join(home, '.claude', 'plugins', 'installed_plugins.json'), JSON.stringify({ version: 2, plugins: { 'omo@mkt': [{ scope: 'user', installPath: omo, version: '1.0.0' }] } }));
  writeFileSync(path.join(home, '.claude', 'settings.json'), JSON.stringify({ enabledPlugins: { 'omo@mkt': true } }));
  const catalog = [{ pluginId: 'codexclaw@mkt', version: '0.2.43+codex.1', source: { path: path.join(codexPlugin, '0.2.43+codex.1') } }];
  return { home, catalog, current: path.join(codexPlugin, '0.2.43+codex.1', 'skills'), old: path.join(codexPlugin, '0.2.9', 'skills') };
}

test('a clean home with unrelated global skills has no twins', () => {
  const { home, catalog } = fakeHome();
  skill(path.join(home, '.agents', 'skills', 'machinekit'));
  skill(path.join(home, '.codex', 'skills', '.system', 'dev-visualizer'));
  assert.deepEqual(skillTwins(home, catalog), []);
});

test('a global folder named like a plugin skill is a twin in each global root', () => {
  const { home, catalog, current } = fakeHome();
  skill(path.join(home, '.agents', 'skills', 'dev-visualizer'));
  skill(path.join(home, '.claude', 'skills', 'git-master'));
  const found = skillTwins(home, catalog);
  assert.deepEqual(found.map((f) => f.name).sort(), ['dev-visualizer', 'git-master']);
  const dev = found.find((f) => f.name === 'dev-visualizer');
  assert.equal(dev.global, path.join(home, '.agents', 'skills', 'dev-visualizer'));
  assert.equal(dev.plugin, path.join(current, 'dev-visualizer'));
});

test('only the version the host loads counts', () => {
  const { home, catalog } = fakeHome();
  skill(path.join(home, '.agents', 'skills', 'old-only'));
  skill(path.join(home, '.codex', 'plugins', 'cache', 'mkt', 'codexclaw', '0.2.9', 'skills', 'old-only'));
  assert.deepEqual(skillTwins(home, catalog), []);
});

test('a skill one host borrows from the other host\'s plugin is no twin, and neither is one of a plugin nobody enabled', () => {
  const { home, catalog } = fakeHome();
  skill(path.join(home, '.claude', 'skills', 'dev-visualizer'));
  skill(path.join(home, '.agents', 'skills', 'git-master'));
  assert.deepEqual(skillTwins(home, catalog), []);
  skill(path.join(home, '.agents', 'skills', 'dev-visualizer'));
  assert.deepEqual(skillTwins(home, []), [], 'Codex has no plugin enabled');
  assert.throws(() => skillTwins(home, null), /codex plugin list could not be read/, 'an unread list is no clean result');
});

test('a junction into the plugin skill itself is not a twin', () => {
  const { home, catalog, current } = fakeHome();
  mkdirSync(path.join(home, '.agents', 'skills'), { recursive: true });
  symlinkSync(path.join(current, 'dev-visualizer'), path.join(home, '.agents', 'skills', 'dev-visualizer'), 'junction');
  assert.deepEqual(skillTwins(home, catalog), []);
});

test('a junction into some other folder with a plugin skill name is still a twin', () => {
  const { home, catalog } = fakeHome();
  const elsewhere = skill(path.join(home, 'repo', 'dev-visualizer'));
  mkdirSync(path.join(home, '.agents', 'skills'), { recursive: true });
  symlinkSync(elsewhere, path.join(home, '.agents', 'skills', 'dev-visualizer'), 'junction');
  assert.equal(skillTwins(home, catalog).length, 1);
});

test('the CLI exits 1 with one line naming both locations, 0 on a clean home', () => {
  const { home } = fakeHome();
  // Without a Codex cache the command asks no codex, whatever this machine has on PATH.
  rmSync(path.join(home, '.codex'), { recursive: true });
  assert.equal(spawnSync(process.execPath, [SCRIPT, '--home', home], { encoding: 'utf8' }).status, 0);
  skill(path.join(home, '.claude', 'skills', 'git-master'));
  const run = spawnSync(process.execPath, [SCRIPT, '--home', home], { encoding: 'utf8' });
  assert.equal(run.status, 1);
  const lines = run.stdout.split(/\r?\n/).filter((l) => l.includes('git-master'));
  assert.equal(lines.length, 1);
  assert.ok(lines[0].includes(path.join(home, '.claude', 'skills', 'git-master')));
  assert.ok(lines[0].includes(path.join('omo', '1.0.0', 'skills', 'git-master')));
});

// openflirt (2026-11-20): a plugin that files its skills one level deep by area (skills/<area>/<skill>) was read as
// skills named after the areas, so a global junction to the checkout's skill never matched its installed copy.
function areaPlugin(home) {
  const base = path.join(home, '.codex', 'plugins', 'cache', 'mkt', 'areaplug', '0.1.0', 'skills');
  skill(path.join(base, 'intake', 'kakao-reader'));
  return { base, enabled: [{ pluginId: 'areaplug@mkt', version: '0.1.0', source: { path: path.dirname(base) } }] };
}

test('a plugin that files skills by area is read by skill name, so a global copy of one is a twin', () => {
  const { home } = fakeHome();
  const { base, enabled } = areaPlugin(home);
  assert.deepEqual(skillTwins(home, enabled), []);
  const elsewhere = skill(path.join(home, 'repo', 'skills', 'intake', 'kakao-reader'));
  mkdirSync(path.join(home, '.agents', 'skills'), { recursive: true });
  symlinkSync(elsewhere, path.join(home, '.agents', 'skills', 'kakao-reader'), 'junction');
  const found = skillTwins(home, enabled);
  assert.deepEqual(found.map((f) => f.name), ['kakao-reader']);
  assert.equal(found[0].plugin, path.join(base, 'intake', 'kakao-reader'));
});

function trustProject(home, project) {
  mkdirSync(path.join(home, '.codex'), { recursive: true });
  writeFileSync(path.join(home, '.codex', 'config.toml'), '[projects."' + project.replaceAll('\\', '\\\\') + '"]\ntrust_level = "trusted"\n');
}

test('a trusted project whose own skill links duplicate an installed plugin skill is a twin, and a link into the plugin copy is not', () => {
  const { home } = fakeHome();
  const { enabled } = areaPlugin(home);
  const project = path.join(home, 'work', 'app');
  const real = skill(path.join(project, 'skills', 'intake', 'kakao-reader'));
  mkdirSync(path.join(project, '.agents', 'skills'), { recursive: true });
  symlinkSync(real, path.join(project, '.agents', 'skills', 'kakao-reader'), 'junction');
  assert.deepEqual(skillTwins(home, enabled), [], 'a project nobody trusted is not read');
  trustProject(home, project);
  const found = skillTwins(home, enabled);
  assert.equal(found.length, 1);
  assert.equal(found[0].scope, 'project');
  assert.equal(found[0].global, path.join(project, '.agents', 'skills', 'kakao-reader'));
});

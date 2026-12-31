// skillLinks.discover replaces the hand-written skillLinks.sources: a checkout under one of the profile's roots whose origin is a
// GitHub repository of one of its owners, which GitHub reports neither archived nor a fork, and which ships a skill (in its skills/
// folder or in a plugin its marketplace file exports) is linked by the next pass with no line naming it. These tests replay the two
// misses the hand-written list made (a module split out of a checkout, a checkout renamed in place) and the one discovery made when a
// repository's skills sat only in its exported plugin, each skip and alert, a GitHub read that fails, a profile still listing its
// sources, the status the pass writes and its one-line check, and every caller reading the same discovery: agenv load's skillLinks
// list, the runner task, a scope and the skill link task's registration. Every owner, repository and skill is invented, and a fake
// gh on PATH answers each GitHub read.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { addSkill, checkout, discoveryWorld, github, LINKER, RUNNER_SKILLS, setOrigin } from './fixtures/skill-discovery.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const roots = ['{HOME}/Desktop'];

test('the 03:58 miss: a module split out of a checkout is linked by the next pass with no profile line naming it', (t) => {
  const w = discoveryWorld(t);
  const atlas = checkout(w.desktop, 'atlas', { origin: github('ExampleOrg', 'atlas'), skills: ['atlas-make'] });
  const auto = checkout(w.desktop, 'atlas-auto', { origin: github('ExampleOrg', 'atlas-auto'), skills: ['atlas-auto', 'group/play-check'] });
  w.gh({ 'ExampleOrg/atlas': {}, 'ExampleOrg/atlas-auto': {} });
  w.profile({ discover: { roots, owners: ['exampleorg'] } });
  const preview = w.pass();
  assert.equal(preview.status, 1, 'a pass without --apply that finds links to make fails, as verify reads it: ' + preview.stdout + preview.stderr);
  assert.equal(w.status().pending, 6, 'three skills in two agent skill folders');
  assert.deepEqual(w.resolved('atlas-auto'), [null, null], 'a pass without --apply writes no link');
  const r = w.pass(['--apply']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(w.resolved('atlas-auto'), w.targets.map(() => w.real(path.join(auto, 'skills', 'atlas-auto'))));
  assert.deepEqual(w.resolved('play-check'), w.targets.map(() => w.real(path.join(auto, 'skills', 'group', 'play-check'))));
  assert.deepEqual(w.resolved('atlas-make'), w.targets.map(() => w.real(path.join(atlas, 'skills', 'atlas-make'))));
  const status = w.status();
  assert.deepEqual(status.linked.map((l) => [l.repository, path.basename(l.checkout), l.skills]), [['ExampleOrg/atlas', 'atlas', 1], ['ExampleOrg/atlas-auto', 'atlas-auto', 2]]);
  assert.deepEqual(status.alerts, []);
  assert.equal(status.pending, 0);
  assert.ok(Date.now() - Date.parse(status.ranAt) < 60_000, 'the status says when the pass ran');
  const again = w.pass();
  assert.equal(again.status, 0, again.stdout + again.stderr);
  assert.match(again.stdout, /0 repairs/, 'a second pass finds nothing to change');
});

test("the 03:58 miss through agenv load: the skillLinks list's items are the discovered sources, and approving links them", async (t) => {
  const w = discoveryWorld(t);
  checkout(w.desktop, 'atlas', { origin: github('ExampleOrg', 'atlas'), skills: ['atlas-make'] });
  const auto = checkout(w.desktop, 'atlas-auto', { origin: github('ExampleOrg', 'atlas-auto'), skills: ['atlas-auto', 'group/play-check'] });
  w.gh({ 'ExampleOrg/atlas': {}, 'ExampleOrg/atlas-auto': {} });
  const { listAdapter, planLists } = await import('../src/profiles/lists.mjs');
  const profile = { skillLinks: { discover: { roots, owners: ['ExampleOrg'] } } };
  const ctx = { home: w.home, platform: process.platform, applicationRoot: ROOT, env: w.env };
  const { desired } = await planLists({ profile, ctx });
  const links = desired.filter((a) => a.inputs.list === 'skillLinks');
  assert.deepEqual(links.map((a) => a.inputs.item).sort(), [path.join(w.desktop, 'atlas', 'skills'), path.join(w.desktop, 'atlas-auto', 'skills')].sort());
  for (const action of links) {
    const result = await listAdapter({ profile, ctx }).apply({ ...action, resourceKeys: action.writes });
    assert.equal(result.status, 'changed', result.summary);
  }
  assert.deepEqual(w.resolved('play-check'), w.targets.map(() => w.real(path.join(auto, 'skills', 'group', 'play-check'))));
  assert.deepEqual((await planLists({ profile, ctx })).desired.filter((a) => a.inputs.list === 'skillLinks'), [], 'a second plan finds every discovered skill linked');
});

test("the 10:20 miss: a checkout renamed in place is linked by the next pass, and the retired folder's dangling links are pruned", (t) => {
  const w = discoveryWorld(t);
  const old = checkout(w.desktop, 'oldbox', { origin: github('example-person', 'oldbox'), skills: ['box-open', 'box-retired'] });
  w.gh({ 'example-person/oldbox': {}, 'example-person/newbox': {} });
  w.profile({ discover: { roots, owners: ['Example-Person'] } });
  assert.equal(w.pass(['--apply']).status, 0);
  assert.deepEqual(w.resolved('box-retired'), w.targets.map(() => w.real(path.join(old, 'skills', 'box-retired'))));
  // The rename: the folder and its origin move to the new repository name, and one skill is dropped on the way.
  const renamed = path.join(w.desktop, 'newbox');
  renameSync(old, renamed);
  setOrigin(renamed, github('example-person', 'newbox'));
  rmSync(path.join(renamed, 'skills', 'box-retired'), { recursive: true });
  addSkill(renamed, 'box-new');
  const r = w.pass(['--apply']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(w.resolved('box-open'), w.targets.map(() => w.real(path.join(renamed, 'skills', 'box-open'))));
  assert.deepEqual(w.resolved('box-new'), w.targets.map(() => w.real(path.join(renamed, 'skills', 'box-new'))));
  for (const target of w.targets) assert.throws(() => lstatSync(path.join(target, 'box-retired')), /ENOENT/, 'the link into the retired folder is pruned');
  assert.deepEqual(w.status().linked.map((l) => l.repository), ['example-person/newbox']);
});

test('links into a renamed checkout are pruned when the discover root is reached through another name', (t) => {
  const w = discoveryWorld(t);
  const old = checkout(w.desktop, 'oldbox', { origin: github('example-person', 'oldbox'), skills: ['box-gone'] });
  w.gh({ 'example-person/oldbox': {}, 'example-person/newbox': {} });
  w.profile({ discover: { roots, owners: ['example-person'] } });
  const alias = path.join(w.root, 'alias');
  symlinkSync(w.home, alias, 'junction');
  const home = { HOME: alias, USERPROFILE: alias };
  const first = w.pass(['--apply'], home);
  assert.equal(first.status, 0, first.stdout + first.stderr);
  assert.deepEqual(w.resolved('box-gone'), w.targets.map(() => w.real(path.join(old, 'skills', 'box-gone'))));
  const renamed = path.join(w.desktop, 'newbox');
  renameSync(old, renamed);
  setOrigin(renamed, github('example-person', 'newbox'));
  renameSync(path.join(renamed, 'skills', 'box-gone'), path.join(renamed, 'skills', 'box-here'));
  const r = w.pass(['--apply'], home);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  for (const target of w.targets) assert.throws(() => lstatSync(path.join(target, 'box-gone')), /ENOENT/, 'the link into the folder that is gone is pruned');
});

test('explicit repository exclusions remove only junctions pointing to the excluded skills', (t) => {
  const w = discoveryWorld(t);
  const kit = checkout(w.desktop, 'kit', { origin: github('ExampleOrg', 'kit'), skills: ['read', 'write', 'check'] });
  w.gh({ 'ExampleOrg/kit': {} });
  const discover = { roots, owners: ['ExampleOrg'] };
  w.profile({ discover });
  const linked = w.pass(['--apply']);
  assert.equal(linked.status, 0, linked.stdout + linked.stderr);
  const checkoutFile = path.join(kit, 'skills', 'read', 'SKILL.md');
  const written = path.join(w.targets[1], 'write');
  rmSync(written);
  mkdirSync(written);
  writeFileSync(path.join(written, 'SKILL.md'), 'my own local skill');
  const other = path.join(w.home, 'other', 'check');
  mkdirSync(other, { recursive: true });
  writeFileSync(path.join(other, 'SKILL.md'), 'another checkout');
  const redirected = path.join(w.targets[1], 'check');
  rmSync(redirected);
  symlinkSync(other, redirected, 'junction');

  w.profile({ discover, exclude: { kit: 'the native plugin supplies these skills' } });
  const preview = w.pass();
  assert.equal(preview.status, 1, preview.stdout + preview.stderr);
  assert.equal(w.status().pending, 4);
  assert.match(preview.stdout, /would prune .*read/);
  assert.deepEqual(w.resolved('read'), w.targets.map(() => w.real(path.dirname(checkoutFile))));

  const applied = w.pass(['--apply']);
  assert.equal(applied.status, 0, applied.stdout + applied.stderr);
  assert.deepEqual(w.resolved('read'), [null, null]);
  assert.deepEqual(w.resolved('check'), [null, w.real(other)]);
  assert.equal(readFileSync(path.join(written, 'SKILL.md'), 'utf8'), 'my own local skill');
  assert.equal(existsSync(checkoutFile), true);
  assert.equal(w.pass().status, 0);
});

test('each skip, exclusion and alert is reported, and every other skill still links', (t) => {
  const w = discoveryWorld(t);
  const d = w.desktop;
  checkout(d, 'atlas', { origin: github('ExampleOrg', 'atlas'), skills: ['atlas-make', 'shared-name'] });
  checkout(d, 'atlas-fix.local', { origin: github('ExampleOrg', 'atlas'), skills: ['atlas-make'] });
  checkout(d, 'stranger-kit', { origin: github('someone-else', 'stranger-kit'), skills: ['stranger'] });
  checkout(d, 'old-kit', { origin: github('ExampleOrg', 'old-kit'), skills: ['old'] });
  checkout(d, 'fork-kit', { origin: github('ExampleOrg', 'fork-kit'), skills: ['forked'] });
  checkout(d, 'notes', { origin: github('ExampleOrg', 'notes') });
  checkout(d, 'plugin-kit', { origin: github('ExampleOrg', 'plugin-kit'), skills: ['plugged'] });
  checkout(d, 'blank-kit', { origin: github('ExampleOrg', 'blank-kit'), skills: ['blank'] });
  checkout(d, 'twin-a', { origin: github('ExampleOrg', 'twin'), skills: ['twin-skill'] });
  checkout(d, 'twin-b', { origin: github('ExampleOrg', 'twin'), skills: ['twin-skill'] });
  checkout(d, 'kit', { origin: github('example-person', 'kit'), skills: ['kit-skill'] });
  const dev = checkout(d, 'kit-dev', { origin: 'git@github.com:example-person/kit.git', skills: ['kit-skill'] });
  const side = checkout(d, 'side', { origin: github('example-person', 'side'), skills: ['side-skill', 'shared-name'] });
  mkdirSync(path.join(d, 'not-a-checkout', 'skills', 'loose'), { recursive: true });
  writeFileSync(path.join(d, 'not-a-checkout', 'skills', 'loose', 'SKILL.md'), '---\nname: loose\n---\n');
  w.gh({ 'ExampleOrg/atlas': {}, 'ExampleOrg/old-kit': { archived: true }, 'ExampleOrg/fork-kit': { fork: true }, 'ExampleOrg/notes': {}, 'ExampleOrg/plugin-kit': {}, 'ExampleOrg/blank-kit': {}, 'ExampleOrg/twin': {}, 'example-person/kit': {}, 'example-person/side': {} });
  w.profile({ discover: { roots, owners: ['ExampleOrg', 'example-person'], prefer: { kit: 'kit-dev' } }, exclude: { 'plugin-kit': 'its plugin installs from its own marketplace', 'blank-kit': '' } });
  const r = w.pass(['--apply']);
  assert.equal(r.status, 1, 'an alert fails the pass: ' + r.stdout + r.stderr);
  const status = w.status();
  assert.deepEqual(status.linked.map((l) => [l.repository, path.basename(l.checkout), l.skills]), [['ExampleOrg/atlas', 'atlas', 1], ['example-person/kit', 'kit-dev', 1], ['example-person/side', 'side', 1]]);
  const causes = Object.fromEntries(status.skipped.map((s) => [path.basename(s.checkout), s.cause]));
  assert.equal(causes['atlas-fix.local'], 'local worktree');
  assert.equal(causes['stranger-kit'], 'not an owner');
  assert.equal(causes['old-kit'], 'archived');
  assert.equal(causes['fork-kit'], 'fork');
  assert.equal(causes.notes, 'no skills');
  assert.ok(causes.kit, 'the checkout prefer passes over is skipped with its cause');
  assert.equal(causes['not-a-checkout'], undefined, 'a folder that is no git checkout is not a candidate');
  const excluded = Object.fromEntries(status.excluded.map((x) => [x.repository, x.reason]));
  assert.equal(excluded['ExampleOrg/plugin-kit'], 'its plugin installs from its own marketplace');
  assert.match(r.stdout, /its plugin installs from its own marketplace/, 'the pass shows the reason');
  const kinds = status.alerts.map((a) => a.kind).sort();
  assert.deepEqual(kinds, ['ambiguous', 'collision', 'exclude-reason']);
  assert.match(status.alerts.find((a) => a.kind === 'collision').message, /shared-name/);
  assert.match(status.alerts.find((a) => a.kind === 'ambiguous').message, /twin/);
  assert.match(status.alerts.find((a) => a.kind === 'exclude-reason').message, /blank-kit/);
  for (const a of status.alerts) assert.ok(r.stdout.includes(a.message), 'the pass prints the alert: ' + a.message);
  assert.deepEqual(w.resolved('kit-skill'), w.targets.map(() => w.real(path.join(dev, 'skills', 'kit-skill'))), 'prefer chooses kit-dev');
  assert.deepEqual(w.resolved('side-skill'), w.targets.map(() => w.real(path.join(side, 'skills', 'side-skill'))), 'the rest of a colliding source links');
  for (const name of ['shared-name', 'twin-skill', 'stranger', 'old', 'forked', 'plugged', 'blank', 'loose']) assert.deepEqual(w.resolved(name), [null, null], name + ' is not linked');
});

test('a profile names the roots of every machine: the first that holds a repository serves it, and one that is not here is no alert', (t) => {
  const w = discoveryWorld(t);
  const work = path.join(w.home, 'work');
  const fresh = checkout(work, 'atlas', { origin: github('ExampleOrg', 'atlas'), skills: ['atlas-make'] });
  checkout(w.desktop, 'atlas-dev', { origin: github('ExampleOrg', 'atlas'), skills: ['atlas-make'] });
  w.gh({ 'ExampleOrg/atlas': {} });
  const discover = { roots: ['{HOME}/elsewhere', '{HOME}/work', '{HOME}/Desktop'], owners: ['ExampleOrg'], prefer: { atlas: 'atlas-dev' } };
  w.profile({ discover });
  const r = w.pass(['--apply']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(w.resolved('atlas-make'), w.targets.map(() => w.real(path.join(fresh, 'skills', 'atlas-make'))), 'root order decides before prefer, which chooses inside one root');
  assert.equal(w.status().skipped.find((s) => s.checkout === path.join(w.home, 'elsewhere')).cause, 'a discover root that is not on this machine');
  w.profile({ discover: { ...discover, roots: ['{HOME}/elsewhere'] } });
  assert.equal(w.pass().status, 1);
  assert.deepEqual(w.status().alerts.map((a) => a.kind), ['root'], 'no root here at all is an alert');
});

test('{CHECKOUT:<repository>} in a kept program, a git value and the alarm folder is where this machine keeps the repository', async (t) => {
  const w = discoveryWorld(t);
  const board = checkout(path.join(w.home, 'work'), 'board', { origin: github('ExampleOrg', 'board'), skills: ['board-read'] });
  w.gh({ 'ExampleOrg/board': {} });
  const skillLinks = { discover: { roots: ['{HOME}/Desktop', '{HOME}/work'], owners: ['ExampleOrg'] }, alarms: '{CHECKOUT:board}/.state/alarms' };
  const { LISTS } = await import('../src/profiles/lists.mjs');
  const ctx = { home: w.home, platform: 'win32', env: w.env };
  const items = (key, profile) => LISTS.find((l) => l.key === key).items(profile, ctx);
  const script = '{CHECKOUT:board}/watch.mjs';
  const profile = { skillLinks, keepRunning: [{ id: 'watch', start: ['node', script] }], git: { config: { 'board.list': '{CHECKOUT:board}/LIST.md', 'board.plain': '~/LIST.md' } } };
  assert.deepEqual(items('keepRunning', profile)[0].start, ['node', path.win32.join(board, 'watch.mjs')]);
  assert.deepEqual(items('git', profile).map((e) => e.value), [board.replaceAll('\\', '/') + '/LIST.md', '~/LIST.md']);
  const gone = JSON.parse(JSON.stringify(profile).replaceAll('CHECKOUT:board', 'CHECKOUT:lost'));
  assert.match(items('keepRunning', gone)[0].block.reason, /no checkout of lost is under/);
  assert.match(items('git', gone)[0].block.reason, /no checkout of lost is under/);
  w.profile(skillLinks);
  mkdirSync(path.join(board, '.state'));
  const r = w.pass(['--apply']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(JSON.parse(readFileSync(path.join(board, '.state', 'alarms', 'agenv-skill-links.json'), 'utf8')).open, []);
});

test('a GitHub read that fails is an alert: nothing new is linked and the links already there stay', (t) => {
  const w = discoveryWorld(t);
  const atlas = checkout(w.desktop, 'atlas', { origin: github('ExampleOrg', 'atlas'), skills: ['atlas-make', 'atlas-new'] });
  for (const target of w.targets) { mkdirSync(target, { recursive: true }); symlinkSync(path.join(atlas, 'skills', 'atlas-make'), path.join(target, 'atlas-make'), 'junction'); }
  w.gh({ 'ExampleOrg/atlas': {} });
  w.profile({ discover: { roots, owners: ['ExampleOrg'] } });
  const r = w.pass(['--apply'], { FAKE_GH_FAIL: '1' });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  const status = w.status();
  assert.deepEqual(status.linked, []);
  assert.deepEqual(status.alerts.map((a) => a.kind), ['github']);
  assert.match(status.alerts[0].message, /ExampleOrg\/atlas/);
  assert.deepEqual(w.resolved('atlas-new'), [null, null]);
  assert.deepEqual(w.resolved('atlas-make'), w.targets.map(() => w.real(path.join(atlas, 'skills', 'atlas-make'))));
});

test('a profile that still lists skillLinks.sources links exactly those, with no GitHub read', (t) => {
  const w = discoveryWorld(t);
  const listed = checkout(w.desktop, 'listed', { origin: github('ExampleOrg', 'listed'), skills: ['listed-skill'] });
  checkout(w.desktop, 'unlisted', { origin: github('ExampleOrg', 'unlisted'), skills: ['unlisted-skill'] });
  const log = path.join(w.root, 'gh.log');
  w.profile({ sources: ['{HOME}/Desktop/listed/skills'], exclude: {} });
  const r = w.pass(['--apply'], { FAKE_GH_LOG: log });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(w.resolved('listed-skill'), w.targets.map(() => w.real(path.join(listed, 'skills', 'listed-skill'))));
  assert.deepEqual(w.resolved('unlisted-skill'), [null, null]);
  assert.equal(existsSync(log), false, 'a listed profile asks GitHub nothing');
  assert.deepEqual(w.status().linked.map((l) => path.basename(l.checkout)), ['listed']);
});

test('the status check prints one line: 0 when clean, 1 on an alert or a status the task stopped writing, 2 when unreadable', (t) => {
  const w = discoveryWorld(t);
  const check = (status) => {
    const file = path.join(w.root, 'status-' + Math.random().toString(36).slice(2) + '.json');
    if (status !== undefined) writeFileSync(file, typeof status === 'string' ? status : JSON.stringify(status));
    return spawnSync(process.execPath, [LINKER, '--status-check', file], { encoding: 'utf8', windowsHide: true });
  };
  const now = new Date().toISOString();
  const linked = [{ repository: 'ExampleOrg/atlas', checkout: path.join(w.desktop, 'atlas'), skills: 2 }, { repository: 'ExampleOrg/atlas-auto', checkout: path.join(w.desktop, 'atlas-auto'), skills: 1 }];
  const excluded = [{ repository: 'ExampleOrg/plugin-kit', checkouts: [path.join(w.desktop, 'plugin-kit')], reason: 'its plugin installs from its own marketplace' }];
  const clean = check({ ranAt: now, linked, excluded, skipped: [], alerts: [] });
  assert.equal(clean.status, 0, clean.stdout + clean.stderr);
  assert.equal(clean.stdout.trim(), '2 repositories linked (3 skills), 1 excluded');
  const alerts = [{ kind: 'collision', message: 'the skill shared-name is in ExampleOrg/atlas and example-person/side' }, { kind: 'github', message: 'ExampleOrg/notes could not be read' }];
  const alerting = check({ ranAt: now, linked, excluded, skipped: [], alerts });
  assert.equal(alerting.status, 1);
  assert.equal(alerting.stdout.trim().split(/\r?\n/).length, 1);
  assert.match(alerting.stdout, /shared-name/);
  assert.match(alerting.stdout, /2 alerts/);
  const stale = check({ ranAt: new Date(Date.now() - 3 * 3600_000).toISOString(), linked, excluded, skipped: [], alerts: [] });
  assert.equal(stale.status, 1);
  assert.match(stale.stdout, /stopped/);
  assert.equal(check('not json').status, 2);
  assert.equal(check(undefined).status, 2, 'a missing status is unreadable');
  assert.equal(check({ linked: [] }).status, 2, 'a status without its fields is unreadable');
});

test('the profile manifest schema takes skillLinks.discover, keeps sources as the legacy form, and refuses both at once', async () => {
  const { validate } = await import('../src/schema.mjs');
  const discover = { roots, owners: ['ExampleOrg', 'example-person'], prefer: { kit: 'kit-dev' } };
  assert.equal(validate('profile-manifest', { skillLinks: { discover, exclude: { 'plugin-kit': 'its plugin installs from its own marketplace' }, runners: { hosts: ['runner-a'], root: 'C:/runner' } } }).ok, true);
  assert.equal(validate('profile-manifest', { skillLinks: { sources: ['{HOME}/Desktop/listed/skills'], exclude: {} } }).ok, true, 'a profile that lists its sources still loads');
  assert.equal(validate('profile-manifest', { skillLinks: { discover, sources: [] } }).ok, false, 'a profile names discover or sources, not both');
  assert.equal(validate('profile-manifest', { skillLinks: { discover: { roots } } }).ok, false, 'discover names its owners');
  assert.equal(validate('profile-manifest', { skillLinks: { discover: { ...discover, include: ['x'] } } }).ok, false, 'discover takes roots, owners and prefer only');
});

test('the runner task plans the discovered sources, and runners.exclude keeps one off the runners', (t) => {
  const w = discoveryWorld(t);
  checkout(w.desktop, 'atlas', { origin: github('ExampleOrg', 'atlas'), skills: ['atlas-make'] });
  checkout(w.desktop, 'atlas-auto', { origin: github('ExampleOrg', 'atlas-auto'), skills: ['atlas-auto', 'group/play-check'] });
  checkout(w.desktop, 'stranger-kit', { origin: github('someone-else', 'stranger-kit'), skills: ['stranger'] });
  w.gh({ 'ExampleOrg/atlas': {}, 'ExampleOrg/atlas-auto': {} });
  w.profile({ discover: { roots, owners: ['ExampleOrg'] }, runners: { hosts: ['runner-a'], root: 'C:/runner', exclude: [] } });
  const run = (...args) => spawnSync(process.execPath, [RUNNER_SKILLS, '--host', 'runner-a', '--root', 'C:/runner', '--data-root', w.dataRoot, '--dry-run', ...args], { encoding: 'utf8', windowsHide: true, env: w.env });
  const all = run();
  assert.equal(all.status, 0, all.stdout + all.stderr);
  assert.match(all.stdout, /sources atlas@[0-9a-f]{9} 1, atlas-auto@[0-9a-f]{9} 2 \| plugins none/);
  assert.match(all.stdout, /dry run: would sync 3 skills to runner-a/);
  const kept = run('--exclude', 'atlas');
  assert.equal(kept.status, 0, kept.stdout + kept.stderr);
  assert.match(kept.stdout, /sources atlas-auto@[0-9a-f]{9} 2 \| plugins none/);
});

test("a scope's skill set names the folder that serves a discovered repository and resolves without asking GitHub", async (t) => {
  const w = discoveryWorld(t);
  checkout(w.desktop, 'kit', { origin: github('example-person', 'kit'), skills: ['kit-skill'] });
  const dev = checkout(w.desktop, 'kit-dev', { origin: github('example-person', 'kit'), skills: ['kit-skill', 'kit-extra'] });
  const log = path.join(w.root, 'gh.log');
  const { checkScope } = await import('../src/scope.mjs');
  const { planSkills } = await import('../src/skill-copies.mjs');
  const profile = { skillLinks: { discover: { roots, owners: ['example-person'], prefer: { kit: 'kit-dev' } } } };
  const ctx = { home: w.home, platform: process.platform, env: { ...w.env, FAKE_GH_FAIL: '1', FAKE_GH_LOG: log } };
  const scope = { file: 'scopes/image.json', tools: [], skills: { 'kit-dev': ['kit-skill'] }, files: [], lists: {} };
  checkScope(scope, profile, ctx);
  const planned = await planSkills({ scope, profile, ctx });
  assert.deepEqual(planned.map((s) => [s.set, s.name, s.source]), [['kit-dev', 'kit-skill', path.join(dev, 'skills', 'kit-skill')]]);
  assert.throws(() => checkScope({ ...scope, skills: { kit: ['kit-skill'] } }, profile, ctx), /kit/, 'the folder prefer passes over is no skill set');
  assert.equal(existsSync(log), false, 'resolving a scope never calls GitHub');
});

test('a repository whose skills ship only in the plugin its marketplace exports is linked, and a tree no marketplace exports is not', (t) => {
  const w = discoveryWorld(t);
  const flow = checkout(w.desktop, 'flow-kit', { origin: github('ExampleOrg', 'flow-kit'), plugins: [
    { at: 'plugins/flow-kit', skills: ['flow-run', 'code-search'] },
    { at: 'plugins/upstream', skills: ['code-search', 'page-check'], exported: false },
  ] });
  const both = checkout(w.desktop, 'both-kit', { origin: github('ExampleOrg', 'both-kit'), skills: ['both-root'], plugins: [
    { at: '.', market: 'claude' },
    { at: 'plugins/extra', skills: ['both-extra'], skillsField: './bundled/', form: 'local' },
  ] });
  w.gh({ 'ExampleOrg/flow-kit': {}, 'ExampleOrg/both-kit': {} });
  w.profile({ discover: { roots, owners: ['ExampleOrg'] } });
  const r = w.pass(['--apply']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const kit = path.join(flow, 'plugins', 'flow-kit', 'skills');
  assert.deepEqual(w.resolved('flow-run'), w.targets.map(() => w.real(path.join(kit, 'flow-run'))));
  assert.deepEqual(w.resolved('code-search'), w.targets.map(() => w.real(path.join(kit, 'code-search'))), 'the exported plugin serves a name the imported tree also holds, with no collision');
  assert.deepEqual(w.resolved('page-check'), [null, null], 'a tree no marketplace exports ships nothing');
  assert.deepEqual(w.resolved('both-root'), w.targets.map(() => w.real(path.join(both, 'skills', 'both-root'))), 'a plugin at the checkout itself is its skills/ folder, counted once');
  assert.deepEqual(w.resolved('both-extra'), w.targets.map(() => w.real(path.join(both, 'plugins', 'extra', 'bundled', 'both-extra'))), 'the skills folder a plugin manifest names');
  const status = w.status();
  assert.deepEqual(status.linked.map((l) => [l.repository, l.skills, l.sources.map((s) => path.relative(l.checkout, s).replaceAll('\\', '/'))]), [
    ['ExampleOrg/both-kit', 2, ['skills', 'plugins/extra/bundled']],
    ['ExampleOrg/flow-kit', 2, ['plugins/flow-kit/skills']],
  ]);
  assert.deepEqual(status.alerts, []);
  const check = spawnSync(process.execPath, [LINKER, '--status-check', w.statusFile], { encoding: 'utf8', windowsHide: true, env: w.env });
  assert.equal(check.status, 0, check.stdout + check.stderr);
  assert.match(check.stdout, /2 repositories linked \(4 skills\), 0 excluded/);
});

test("a scope's skill set reaches every skill its repository ships, its exported plugin's included", async (t) => {
  const w = discoveryWorld(t);
  const both = checkout(w.desktop, 'both-kit', { origin: github('ExampleOrg', 'both-kit'), skills: ['both-root'], plugins: [{ at: 'plugins/extra', skills: ['both-extra'] }] });
  const flow = checkout(w.desktop, 'flow-kit', { origin: github('ExampleOrg', 'flow-kit'), plugins: [{ at: 'plugins/flow-kit', skills: ['flow-run'] }] });
  const { checkScope } = await import('../src/scope.mjs');
  const { planSkills } = await import('../src/skill-copies.mjs');
  const profile = { skillLinks: { discover: { roots, owners: ['ExampleOrg'] } } };
  const ctx = { home: w.home, platform: process.platform, env: { ...w.env, FAKE_GH_FAIL: '1' } };
  const scope = { file: 'scopes/image.json', tools: [], skills: { 'both-kit': ['both-root', 'both-extra'], 'flow-kit': ['flow-run'] }, files: [], lists: {} };
  checkScope(scope, profile, ctx);
  const planned = await planSkills({ scope, profile, ctx });
  assert.deepEqual(planned.map((s) => [s.set, s.name, s.source ?? s.block?.reason]), [
    ['both-kit', 'both-root', path.join(both, 'skills', 'both-root')],
    ['both-kit', 'both-extra', path.join(both, 'plugins', 'extra', 'skills', 'both-extra')],
    ['flow-kit', 'flow-run', path.join(flow, 'plugins', 'flow-kit', 'skills', 'flow-run')],
  ]);
});

test('the runner task leaves a skill name a --plugin copy supplies to that copy and links the rest of each source', (t) => {
  const w = discoveryWorld(t);
  checkout(w.desktop, 'flow-kit', { origin: github('ExampleOrg', 'flow-kit'), plugins: [{ at: 'plugins/flow-kit', skills: ['flow-run', 'debug-loop'] }] });
  checkout(w.desktop, 'kit', { origin: github('ExampleOrg', 'kit'), skills: ['kit-make', 'code-search'] });
  w.gh({ 'ExampleOrg/flow-kit': {}, 'ExampleOrg/kit': {} });
  const copy = path.join(w.home, '.codex', 'plugins', 'cache', 'example-market', 'helper', '1.0.0', 'skills', 'code-search');
  mkdirSync(copy, { recursive: true });
  writeFileSync(path.join(copy, 'SKILL.md'), '---\nname: code-search\ndescription: an invented skill\n---\n');
  w.profile({ discover: { roots, owners: ['ExampleOrg'] }, runners: { hosts: ['runner-a'], root: 'C:/runner', exclude: [] } });
  const r = spawnSync(process.execPath, [RUNNER_SKILLS, '--host', 'runner-a', '--root', 'C:/runner', '--data-root', w.dataRoot, '--dry-run', '--plugin', 'helper/code-search'], { encoding: 'utf8', windowsHide: true, env: w.env });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /sources flow-kit@[0-9a-f]{9} 2, kit@[0-9a-f]{9} 2 \| plugins helper:code-search@1\.0\.0/);
  assert.match(r.stdout, /left to the plugin copy on every runner, which --plugin supplies: code-search\r?\n/);
  assert.doesNotMatch(r.stdout, /shipped by two sources/);
  assert.match(r.stdout, /dry run: would sync 4 skills to runner-a/);
});

// The repair scripts against a scheduler stub that records what they register, as test/task-guards.test.mjs runs them.
function taskWorld(w) {
  const scripts = path.join(w.root, 'app', 'scripts');
  const app = path.dirname(scripts);
  const installed = path.join(w.root, 'installed');
  mkdirSync(scripts, { recursive: true });
  const product = JSON.parse(readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
  for (const key of ['skillLinks', 'runnerSkills']) for (const field of ['runner', 'log', 'status']) if (product.tasks[key][field]) product.tasks[key][field] = path.join(installed, path.basename(product.tasks[key][field]));
  writeFileSync(path.join(app, 'manifest.json'), JSON.stringify(product));
  const launcher = product.tasks.keepRunning.launcherSource;
  mkdirSync(path.dirname(path.join(app, launcher)), { recursive: true });
  copyFileSync(path.join(ROOT, launcher), path.join(app, launcher));
  for (const name of ['repair-skill-links-task.ps1', 'repair-runner-skills-task.ps1', 'link-skills.mjs', 'skill-sources.mjs', 'runner-roots.mjs', 'runner-skills.mjs', 'runner-plan.mjs', 'runner-deploy.mjs', 'runner-log.mjs', 'skill-link-plan.mjs', 'skill-link-plugins.mjs', 'skill-link-apply.mjs', 'skill-link-status.mjs', 'plugin-skills.mjs', 'runner-sources.mjs', 'checkouts.mjs', 'task-alarms.mjs']) if (existsSync(path.join(ROOT, 'scripts', name))) copyFileSync(path.join(ROOT, 'scripts', name), path.join(scripts, name));
  cpSync(path.join(ROOT, 'src'), path.join(app, 'src'), { recursive: true });
  copyFileSync(path.join(ROOT, 'scripts', 'common.ps1'), path.join(scripts, 'product-common.ps1'));
  writeFileSync(path.join(scripts, 'common.ps1'), String.raw`
. (Join-Path $PSScriptRoot 'product-common.ps1')
function Test-UserEnvWrite($value) { return $true }
function Get-ScheduledTask($TaskName, $TaskPath) {
    $file = Join-Path $script:ApplicationRoot ($TaskName + '.json')
    if (Test-Path -LiteralPath $file) { Get-Content -Raw -LiteralPath $file | ConvertFrom-Json }
}
function New-ScheduledTaskPrincipal($UserId, $LogonType, $RunLevel) { @{ UserId = $UserId } }
function New-ScheduledTaskTrigger {
    param([switch]$AtLogOn, [string]$User, [switch]$Once, [datetime]$At, [timespan]$RepetitionInterval)
    if ($AtLogOn) { return @{ Enabled = $true; CimClass = @{ CimClassName = 'MSFT_TaskLogonTrigger' } } }
    return @{ Enabled = $true; CimClass = @{ CimClassName = 'MSFT_TaskTimeTrigger' }; StartBoundary = $At.ToString('s'); Repetition = @{ Interval = 'PT1H' } }
}
function New-ScheduledTaskSettingsSet {
    param([switch]$Hidden, $MultipleInstances, [switch]$StartWhenAvailable, [switch]$AllowStartIfOnBatteries, [switch]$DontStopIfGoingOnBatteries, [timespan]$ExecutionTimeLimit)
    @{ Hidden = $true; ExecutionTimeLimit = $(if ($ExecutionTimeLimit) { [System.Xml.XmlConvert]::ToString($ExecutionTimeLimit) }) }
}
function New-ScheduledTaskAction($Execute, $Argument) { @{ Execute = $Execute; Arguments = $Argument } }
function Register-ScheduledTask {
    param($TaskName, $TaskPath, $Action, $Principal, $Trigger, $Settings, [switch]$Force)
    @{ State = 'Ready'; Actions = @($Action); Triggers = @($Trigger); Settings = $Settings } | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath (Join-Path $script:ApplicationRoot ($TaskName + '.json'))
}
function Unregister-ScheduledTask {
    param($TaskName, $TaskPath, [switch]$Confirm)
    Remove-Item -LiteralPath (Join-Path $script:ApplicationRoot ($TaskName + '.json'))
}
`);
  const repair = (name, ...args) => spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-File', path.join(scripts, 'repair-' + name + '-task.ps1'), '-DataRoot', w.dataRoot, ...args], { encoding: 'utf8', windowsHide: true, env: w.env });
  const command = (key) => {
    const file = path.join(app, product.tasks[key].taskName + '.json');
    if (!existsSync(file)) return null;
    const args = JSON.parse(readFileSync(file, 'utf8')).Actions[0].Arguments;
    return Buffer.from(args.match(/-EncodedCommand (\S+)$/)[1], 'base64').toString('utf16le');
  };
  return { scripts, installed, product, repair, command };
}

test('with discover, the skill link task runs the profile-mode pass from its data root and names no source', { skip: process.platform !== 'win32' }, (t) => {
  const w = discoveryWorld(t);
  checkout(w.desktop, 'atlas', { origin: github('ExampleOrg', 'atlas'), skills: ['atlas-make'] });
  w.profile({ discover: { roots, owners: ['ExampleOrg'] }, runners: { hosts: ['runner-a'], root: 'C:/runner', exclude: [], plugins: [] } });
  const tw = taskWorld(w);
  const made = tw.repair('skill-links');
  assert.equal(made.status, 0, made.stdout + made.stderr);
  const local = tw.command('skillLinks');
  assert.ok(local, 'the skill link task is registered');
  assert.ok(local.includes("--data-root '" + w.dataRoot + "'"), local);
  assert.ok(local.includes("--status '" + tw.product.tasks.skillLinks.status + "'"), local);
  assert.match(local, /--apply/);
  assert.doesNotMatch(local, /--source/, 'no source is baked into the command line');
  for (const name of ['link-skills.mjs', 'skill-link-plan.mjs', 'skill-link-plugins.mjs', 'skill-link-apply.mjs', 'skill-link-status.mjs', 'skill-sources.mjs', 'runner-roots.mjs', 'plugin-skills.mjs', 'checkouts.mjs', 'task-alarms.mjs']) assert.equal(readFileSync(path.join(tw.installed, name), 'utf8'), readFileSync(path.join(ROOT, 'scripts', name), 'utf8'), name + ' is installed beside the runner');
  const checked = tw.repair('skill-links', '-Check');
  assert.equal(checked.status, 0, checked.stdout + checked.stderr);
  // Started from where the task runs it, so a module the repair left out would show as a failed import.
  const audit = spawnSync(process.execPath, [path.join(tw.installed, 'link-skills.mjs'), '--data-root', w.dataRoot, '--known-folders'], { encoding: 'utf8', windowsHide: true, env: w.env });
  assert.match(audit.stdout, /^skill sources under /, audit.stderr);
  writeFileSync(path.join(tw.installed, 'skill-sources.mjs'), '// edited by hand\n');
  assert.notEqual(tw.repair('skill-links', '-Check').status, 0, 'an installed discovery module that differs fails the check');

  const runners = tw.repair('runner-skills');
  assert.equal(runners.status, 0, runners.stdout + runners.stderr);
  const remote = tw.command('runnerSkills');
  assert.ok(remote.includes("--data-root '" + w.dataRoot + "'"), remote);
  assert.doesNotMatch(remote, /--source|--no-sources/, 'the runner task reads the discovered sources itself');
  assert.equal(readFileSync(path.join(tw.installed, 'skill-sources.mjs'), 'utf8'), readFileSync(path.join(ROOT, 'scripts', 'skill-sources.mjs'), 'utf8'), 'the runner task installs the discovery module too');
  assert.equal(tw.repair('runner-skills', '-Check').status, 0);
  // Started by hand from where the task runs it, so a module the repair left out would show as a failed import.
  const started = spawnSync(process.execPath, [path.join(tw.installed, 'runner-skills.mjs'), '--host', 'local', '--root', 'C:/runner', '--no-sources', '--dry-run'], { encoding: 'utf8', windowsHide: true, env: w.env });
  assert.equal(started.status, 0, started.stdout + started.stderr);
  rmSync(path.join(tw.installed, 'runner-sources.mjs'));
  assert.notEqual(tw.repair('runner-skills', '-Check').status, 0, 'a missing module fails the check');
});

test('the runner task reads mixed-drive roots from the profile with listed sources', { skip: process.platform !== 'win32' }, (t) => {
  const w = discoveryWorld(t);
  w.profile({ sources: [], runners: { hosts: ['lab-a', 'lab-b'], root: { 'lab-a': 'D:/lab-a', 'lab-b': 'C:/lab-b' } } });
  const tw = taskWorld(w);
  const result = tw.repair('runner-skills');
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const command = tw.command('runnerSkills');
  assert.ok(command.includes("--data-root '" + w.dataRoot + "'"), command);
  assert.match(command, /--no-sources/);
  assert.doesNotMatch(command, /--root(?:\s|$)/);
  assert.equal(tw.repair('runner-skills', '-Check').status, 0);
});

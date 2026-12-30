// agenv load --pick and --defer: part of a load now, the rest in a later one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { main } from '../bin/agenv.mjs';
import { load } from '../src/commands/load.mjs';
import { openJournal } from '../src/journal.mjs';
import { selectPlan } from '../src/load-selection.mjs';
import { compilePlan } from '../src/planner.mjs';
import { applyLoad, planLoad } from '../src/profiles/load.mjs';

const put = (root, rel, text) => { mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); writeFileSync(path.join(root, rel), text); };
const usage = (pattern) => (e) => { assert.equal(e.exitCode, 2, e.message); assert.match(e.message, pattern); return true; };

function world(t) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'agenv-load-selection-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const [home, dataRoot, stateRoot] = ['home', 'data', 'state'].map((d) => path.join(root, d));
  mkdirSync(home);
  const files = ['a/one.json', 'a/two.json', 'b/three.json'].map((f) => ({ repo: 'configs/' + f, live: '{HOME}/.' + f }));
  put(dataRoot, 'manifest.json', JSON.stringify({ files }));
  for (const f of files) put(dataRoot, f.repo, f.repo);
  let opened = null;
  const journal = () => (opened ??= openJournal({ stateRoot, home }));
  const m = { home, stateRoot, platform: process.platform, arch: process.arch, env: { PATH: '', HOME: home, USERPROFILE: home }, journal };
  return { home, dataRoot, stateRoot, journal, agenv: (values = {}) => load({ 'data-root': dataRoot, ...values }, m) };
}
const plannedFiles = (out) => out.plan.actions.filter((a) => a.adapterId === 'files').map((a) => a.target).sort();

test('a picked item is applied alone and the next load still offers the rest', async (t) => {
  const w = world(t);
  const pick = ['configs/a/one.json'];
  const preview = await w.agenv({ pick });
  const done = await w.agenv({ pick, approve: preview.plan.digest });
  assert.equal(done.exitCode, 0);
  assert.equal(readFileSync(path.join(w.home, '.a/one.json'), 'utf8'), 'configs/a/one.json');
  assert.equal(existsSync(path.join(w.home, '.b/three.json')), false);
  assert.deepEqual(plannedFiles(await w.agenv()), ['configs/a/two.json', 'configs/b/three.json']);
});

test('the preview names what is not applied yet and repeats the choice in its approval command', async (t) => {
  const w = world(t);
  const out = await w.agenv({ defer: ['configs/a'] });
  assert.deepEqual(plannedFiles(out), ['configs/b/three.json']);
  assert.deepEqual(out.deferred.map((d) => d.target).sort(), ['configs/a/one.json', 'configs/a/two.json']);
  assert.equal(out.lines.filter((l) => l.startsWith('not applied yet: ')).length, 2);
  assert.equal(out.next[out.next.indexOf('--defer') + 1], 'configs/a');
});

test('an approval of the whole plan or of another choice applies nothing', async (t) => {
  const w = world(t);
  const whole = (await w.agenv()).plan.digest;
  const picked = (await w.agenv({ pick: ['configs/a'] })).plan.digest;
  for (const values of [{ pick: ['configs/a'], approve: whole }, { approve: picked }, { defer: ['configs/a'], approve: picked }]) {
    assert.equal((await w.agenv(values)).exitCode, 3);
  }
  assert.equal(existsSync(path.join(w.home, '.a/one.json')), false);
});

test('a name no planned change carries exits 2 and names it', async (t) => {
  const w = world(t);
  await assert.rejects(w.agenv({ pick: ['configs/a/one.jsn'] }), usage(/"configs\/a\/one\.jsn"/));
  await assert.rejects(w.agenv({ defer: ['nothing-here'] }), usage(/"nothing-here"/));
});

test('a choice that leaves nothing to apply exits 2 instead of reporting a restored machine', async (t) => {
  await assert.rejects(world(t).agenv({ pick: ['configs/a'], defer: ['configs/a'] }), usage(/nothing to apply/));
});

test('a command other than load refuses --pick', async () => {
  assert.equal((await main(['doctor', '--pick', 'files'])).exitCode, 2);
});

// An editor, a theme that needs it, and a package that only runs after it.
const desired = [
  { id: 'tool:editor', adapterId: 'editor', operation: 'install', inputs: { version: '1.0.0' }, writes: ['package:editor'] },
  { id: 'theme', adapterId: 'lists', operation: 'configure', inputs: { list: 'extensions.editor', item: 'theme' }, writes: ['config:theme'], after: ['tool:editor'] },
  { id: 'jq', adapterId: 'lists', operation: 'configure', inputs: { list: 'packages', item: 'jq' }, writes: ['config:jq'], soft: ['tool:editor'] },
];
const target = (a) => a.inputs.item ?? a.adapterId;
const choose = (choice) => selectPlan({ ...choice, target, plan: () => ({ ...compilePlan({ profileRevision: null, platform: { os: 'linux', arch: 'x64' }, desired }), files: new Map() }) });
const kept = (r) => r.planned.plan.actions.map((e) => target(e.action)).sort();

test('a picked item brings what it depends on and says so', () => {
  const r = choose({ pick: ['extensions'] });
  assert.deepEqual(kept(r), ['editor', 'theme']);
  assert.deepEqual([...r.neededBy.values()], ['theme']);
});

test('an item that depends on a deferred one is deferred with it, and one that only runs after it is not', () => {
  const r = choose({ defer: ['editor'] });
  assert.deepEqual(kept(r), ['jq']);
  assert.equal(r.deferred.find((d) => d.target === 'theme').waitsFor, 'editor');
});

test('an item of a list that could not be read fails with the reason instead of reading as restored', () => {
  const unread = { id: 'list:packages', adapterId: 'lists', operation: 'configure', inputs: { list: 'packages' }, writes: ['config:list/packages'], block: { status: 'unsupported', code: 'list-unreadable', reason: 'packages (2 listed) cannot be read: the manager is busy' } };
  const plan = () => ({ ...compilePlan({ profileRevision: null, platform: { os: 'linux', arch: 'x64' }, desired: [unread] }), files: new Map() });
  const named = (a) => a.inputs.list + (a.inputs.item ? ' ' + a.inputs.item : '');
  assert.throws(() => selectPlan({ pick: ['packages jq'], plan, target: named }), (e) => e.exitCode === 5 && /cannot be read: the manager is busy/.test(e.message));
});

test('a settings file edited after the preview is kept when its tool is left for a later load', async (t) => {
  const w = world(t);
  const repo = 'configs/gh/config.yml';
  const live = path.join(w.home, '.gh.yml');
  put(w.dataRoot, repo, 'from the profile');
  writeFileSync(live, 'before');
  const toolPlan = [{ id: 'gh', operation: 'install', version: '1.0.0', after: [] }];
  const plan = (leftOut) => planLoad({ dataRoot: w.dataRoot, profile: { files: [{ repo, live: '{HOME}/.gh.yml' }] }, home: w.home, toolPlan, leftOut });
  const { planned } = selectPlan({ defer: ['gh'], plan, target: (a) => a.inputs.repo ?? a.adapterId });
  writeFileSync(live, 'edited after the preview');
  const r = await applyLoad({ planned, approval: planned.digest, stateRoot: w.stateRoot, journal: w.journal() });
  assert.deepEqual(r.results.map((x) => x.status), ['conflict']);
  assert.equal(readFileSync(live, 'utf8'), 'edited after the preview');
});

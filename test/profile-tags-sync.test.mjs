// agenv tags sync, which the profile repository's push runs, tags every commit no tag reaches yet by the
// second it was made, v<YY>.<MMDD>.<HHMMSS> in the profile's snapshotTags.timeZone, and keeps only the newest
// snapshotTags.keep tags of that shape by semver order, locally and on origin.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { main } from '../bin/agenv.mjs';
import { CLOCK, NAME, SEOUL, ZONE, at, world } from './helpers/profile-tags.mjs';

// 01:02:03 UTC on 11 December is still 10 December in the profile's zone, so a name taken in UTC would differ.
test('sync tags a commit made outside save and pushed by plain git, here and on origin, in the profile zone', { timeout: 120_000 }, async (t) => {
  const w = world(t);
  const head = w.commit('chore(ignored): keep the notes', CLOCK / 1000);
  w.push();
  const preview = await w.cli('tags', 'sync');
  assert.equal(preview.exit, 3, preview.note);
  assert.deepEqual(preview.json.preview.create.map((c) => [c.name, c.commit]), [['v25.1130.140000', w.start], [NAME, head]], 'every commit no tag reaches, oldest first');
  assert.deepEqual(w.localTags(), [], 'a preview tags nothing');
  assert.deepEqual(w.remoteTags(), []);
  const done = await w.cli('tags', 'sync', '--approve', preview.json.preview.digest);
  assert.equal(done.exit, 0, done.note);
  assert.deepEqual(w.localTags(), ['v25.1130.140000', NAME]);
  assert.deepEqual(w.remoteTags(), ['v25.1130.140000', NAME]);
  assert.equal(w.git(w.dir, ['rev-parse', NAME + '^{commit}']), head);
  assert.equal(w.git(w.dir, ['--git-dir', w.remote, 'rev-parse', NAME + '^{commit}']), head);
  const again = await main(['tags', 'sync', '--data-root', w.dir], w.env);
  assert.equal(again.exitCode, 0, again.text);
});

test('two commits made in one second get names one second apart, in commit order', { timeout: 120_000 }, async (t) => {
  const w = world(t);
  const first = w.commit('first', CLOCK / 1000);
  const second = w.commit('second', CLOCK / 1000);
  w.push();
  const plan = await w.sync();
  assert.deepEqual(plan.create.map((c) => [c.name, c.commit]), [['v25.1130.140000', w.start], [NAME, first], ['v26.1210.150204', second]]);
  assert.equal(w.git(w.dir, ['--git-dir', w.remote, 'rev-parse', 'v26.1210.150204^{commit}']), second);
});

test('keep 3 with five untagged commits leaves the newest three by semver order, across a new year, and hand tags stay', { timeout: 120_000 }, async (t) => {
  const w = world(t, { snapshotTags: { keep: 3, timeZone: SEOUL } });
  w.seed(['v1', 'v1.2.3']);
  for (const wall of ['2026-12-30T12:00:00', '2026-12-31T09:59:59', '2026-12-31T10:00:00', '2026-12-31T23:59:59']) w.commit(wall, at(wall));
  w.push();
  // Five commits no tag reaches, start among them; the newest three are tagged, oldest first.
  const first = await w.sync();
  assert.deepEqual(first.create.map((c) => c.name), ['v26.1231.95959', 'v26.1231.100000', 'v26.1231.235959']);
  assert.deepEqual(first.delete, []);
  assert.deepEqual(w.remoteTags(), ['v1', 'v1.2.3', 'v26.1231.100000', 'v26.1231.235959', 'v26.1231.95959']);
  // Into the new year. As text v26.1231.95959 (09:59:59) sorts after v26.1231.100000 (10:00:00), so an order by
  // text would delete the newer of the two.
  w.commit('new year', at('2027-01-01T00:00:07'));
  w.push();
  const list = await w.cli('tags');
  assert.deepEqual(list.json.retention.nextSync, ['v26.1231.95959'], 'the listing says what the next sync deletes');
  assert.match((await main(['tags', '--data-root', w.dir], w.env)).text, /the next sync deletes: v26\.1231\.95959/);
  const second = await w.sync();
  assert.deepEqual(second.create.map((c) => c.name), ['v27.101.7']);
  assert.deepEqual(second.delete.map((d) => d.name), ['v26.1231.95959']);
  const kept = ['v1', 'v1.2.3', 'v26.1231.100000', 'v26.1231.235959', 'v27.101.7'];
  assert.deepEqual(w.localTags(), kept);
  assert.deepEqual(w.remoteTags(), kept);
});

test('a squashed history force-pushed gets one tag, and the tags of the old history age out', { timeout: 120_000 }, async (t) => {
  const w = world(t, { snapshotTags: { keep: 3, timeZone: ZONE } });
  w.commit('one', CLOCK / 1000);
  w.commit('two', CLOCK / 1000 + 60);
  w.push();
  await w.sync();
  assert.deepEqual(w.remoteTags(), ['v25.1130.140000', NAME, 'v26.1210.150303']);
  // One root commit replaces the whole history, as a squash does, and is force-pushed over it.
  w.git(w.dir, ['checkout', '-q', '--orphan', 'squashed']);
  const root = w.commit('squashed', CLOCK / 1000 + 3600);
  w.git(w.dir, ['branch', '-q', '-M', 'main']);
  w.git(w.dir, ['push', '-q', '-f', 'origin', 'main']);
  const plan = await w.sync();
  assert.deepEqual(plan.create.map((c) => [c.name, c.commit]), [['v26.1210.160203', root]]);
  assert.deepEqual(plan.delete.map((d) => d.name), ['v25.1130.140000']);
  assert.deepEqual(w.remoteTags(), [NAME, 'v26.1210.150303', 'v26.1210.160203']);
  assert.equal(w.git(w.dir, ['tag', '--points-at', root]), 'v26.1210.160203');
  w.commit('three', CLOCK / 1000 + 7200);
  w.commit('four', CLOCK / 1000 + 7260);
  w.push();
  await w.sync();
  const kept = ['v26.1210.160203', 'v26.1210.170203', 'v26.1210.170303'];
  assert.deepEqual(w.localTags(), kept);
  assert.deepEqual(w.remoteTags(), kept);
});

test('the same commit never gets two tags: a second sync, and a sync after tags create on that commit, add none', { timeout: 120_000 }, async (t) => {
  const w = world(t);
  const head = w.commit('by hand', CLOCK / 1000);
  w.push();
  const create = await w.cli('tags', 'create');
  assert.equal((await w.cli('tags', 'create', '--approve', create.json.preview.digest)).exit, 0);
  assert.deepEqual(w.remoteTags(), [NAME]);
  const after = await w.cli('tags', 'sync');
  assert.equal(after.exit, 0, 'the tag on HEAD reaches every commit, so nothing is left to tag: ' + after.note);
  assert.deepEqual(w.remoteTags(), [NAME]);
  const later = w.commit('later', CLOCK / 1000 + 1);
  w.push();
  await w.sync();
  assert.equal((await w.cli('tags', 'sync')).exit, 0, 'a second sync adds none');
  assert.equal((await w.cli('tags', 'create', '--commit', later)).exit, 0, 'create on a commit sync tagged adds none');
  assert.deepEqual(w.remoteTags(), [NAME, 'v26.1210.150204']);
  assert.equal(w.git(w.dir, ['tag', '--points-at', head]), NAME);
  assert.equal(w.git(w.dir, ['tag', '--points-at', later]), 'v26.1210.150204');
});

test('the sync preview digest changes with its plan, and a stale digest acts on nothing', { timeout: 120_000 }, async (t) => {
  const w = world(t);
  w.commit('one', CLOCK / 1000);
  w.push();
  const before = await w.cli('tags', 'sync');
  w.commit('two', CLOCK / 1000 + 60);
  w.push();
  const after = await w.cli('tags', 'sync');
  assert.equal(after.exit, 3, after.note);
  assert.notEqual(after.json.preview.digest, before.json.preview.digest);
  const stale = await w.cli('tags', 'sync', '--approve', before.json.preview.digest);
  assert.equal(stale.exit, 3, stale.note);
  assert.equal(stale.json.preview.digest, after.json.preview.digest, 'it shows the preview that holds now');
  assert.deepEqual(w.localTags(), []);
  assert.deepEqual(w.remoteTags(), []);
  assert.equal((await w.cli('tags', 'sync', '--approve', after.json.preview.digest)).exit, 0);
  assert.deepEqual(w.remoteTags(), ['v25.1130.140000', NAME, 'v26.1210.150303']);
});

test('a tag push origin refuses exits 5 with git\'s words and tags nothing here', { timeout: 120_000 }, async (t) => {
  const w = world(t);
  w.commit('one', CLOCK / 1000);
  w.push();
  const hooks = path.join(w.home, 'refusing-hooks');
  mkdirSync(hooks);
  writeFileSync(path.join(hooks, 'pre-receive'), '#!/bin/sh\necho "this remote takes no tags" >&2\nexit 1\n', { mode: 0o755 });
  w.git(w.home, ['--git-dir', w.remote, 'config', 'core.hooksPath', hooks]);
  const preview = await w.cli('tags', 'sync');
  const done = await w.cli('tags', 'sync', '--approve', preview.json.preview.digest);
  assert.equal(done.exit, 5, done.note);
  assert.match(done.json.error, /this remote takes no tags/);
  assert.deepEqual(w.localTags(), []);
  assert.deepEqual(w.remoteTags(), []);
});

// The tags saves made before the push tagged: YYYYMMDD-HHMMSS, the second written in the zone the save ran in.
test('sync renames an old YYYYMMDD-HHMMSS tag to the new shape on its commit, deletes the old name here and on origin, and tags the commits after it', { timeout: 120_000 }, async (t) => {
  const w = world(t, { snapshotTags: { timeZone: SEOUL } });
  const saved = w.commit('saved', at('2026-12-11T12:11:57'));
  w.push();
  w.seed(['20261211-121157']);
  const after = [w.commit('chore(ignored): keep the notes', at('2026-12-11T13:00:00')), w.commit('by hand', at('2026-12-11T14:00:00'))];
  w.push();
  const list = await w.cli('tags');
  assert.deepEqual(list.json.old, ['20261211-121157']);
  assert.deepEqual(list.json.sync.rename.map((r) => [r.from, r.to]), [['20261211-121157', 'v26.1211.121157']]);
  assert.match((await main(['tags', '--data-root', w.dir], w.env)).text, /the next sync renames: 20261211-121157 to v26\.1211\.121157/);
  const plan = await w.sync();
  assert.deepEqual(plan.rename.map((r) => [r.from, r.to, r.commit]), [['20261211-121157', 'v26.1211.121157', saved]]);
  assert.deepEqual(plan.create.map((c) => [c.name, c.commit]), [['v26.1211.130000', after[0]], ['v26.1211.140000', after[1]]], 'the old tag reaches the commits before it');
  const now = ['v26.1211.121157', 'v26.1211.130000', 'v26.1211.140000'];
  assert.deepEqual(w.localTags(), now);
  assert.deepEqual(w.remoteTags(), now);
  assert.equal(w.git(w.dir, ['--git-dir', w.remote, 'rev-parse', 'v26.1211.121157^{commit}']), saved);
  assert.equal((await w.cli('tags', 'sync')).exit, 0, 'nothing is left to do');
});

test('only sync touches an old-shape tag: prune counts the new shape alone, and a renamed name beyond the kept number is not made', { timeout: 120_000 }, async (t) => {
  const w = world(t, { snapshotTags: { keep: 1, timeZone: ZONE } });
  w.seed(['20261101-120000']);
  const head = w.commit('by hand', CLOCK / 1000);
  w.push();
  w.seed([NAME], head);
  assert.equal((await w.cli('tags', 'prune')).exit, 0, 'prune deletes no old-shape tag');
  assert.deepEqual(w.remoteTags(), ['20261101-120000', NAME]);
  const plan = await w.sync();
  // Renamed, v26.1101.120000 would be older than the one tag kept, so the old name goes and no new one is made.
  assert.deepEqual(plan.rename, []);
  assert.deepEqual(plan.create, []);
  assert.deepEqual(plan.delete.map((d) => d.name), ['20261101-120000']);
  assert.deepEqual(w.localTags(), [NAME]);
  assert.deepEqual(w.remoteTags(), [NAME]);
});

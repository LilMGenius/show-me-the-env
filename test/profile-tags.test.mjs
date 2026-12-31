// Tag names, agenv tags list, create and prune, and an approved save, which leaves every tag as it found it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { main } from '../bin/agenv.mjs';
import { save } from '../src/commands/save.mjs';
import { dayIn, tagName } from '../src/profile-tags.mjs';
import { publishSnapshot } from '../src/profiles/snapshot.mjs';
import { shortPath } from './helpers/short-path.mjs';
import { CLOCK, NAME, SEOUL, ZONE, at, world } from './helpers/profile-tags.mjs';

// A version as semver writes one: three numbers, none with a leading zero. Ordered by the test's own comparator,
// number by number as semver orders versions, so the names are checked against semver and not against themselves.
const SEMVER = /^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/;
const semverOrder = (a, b) => { const [x, y] = [a, b].map((n) => SEMVER.exec(n).slice(1).map(Number)); return x[0] - y[0] || x[1] - y[1] || x[2] - y[2]; };

async function approvedSave(w) {
  const preview = await save({}, w.m);
  assert.equal(preview.exitCode, 3, preview.lines?.join('\n'));
  const done = await save({ approve: preview.preview.digest }, w.m);
  assert.equal(done.exitCode, 0, done.lines?.join('\n'));
  return done;
}

// The push of the profile repository tags its commits, whoever made them, so a save only commits and pushes: it puts
// no tag on its commit, deletes none however many there are, and lets git date its commit.
test('an approved save commits and pushes, tags nothing and deletes no tag', { timeout: 120_000 }, async (t) => {
  const w = world(t);
  assert.equal((await w.cli('tags')).json.keep, 30, 'a profile that names no keep keeps 30');
  // More tags than that, of both shapes, as earlier runs would have left them.
  const days = Array.from({ length: 31 }, (_, i) => String(i + 1).padStart(2, '0'));
  w.seed([...days.map((d) => '202612' + d + '-120000'), ...days.map((d) => 'v26.12' + d + '.120000')]);
  const before = { here: w.localTags(), there: w.remoteTags() };
  assert.equal(before.there.length, 62);
  // A clock far from now: a save that still chose its commit second would date the commit in 2001.
  w.m.now = () => Date.UTC(2001, 0, 1);
  const started = Math.floor(Date.now() / 1000);
  const done = await approvedSave(w);
  const head = w.git(w.dir, ['rev-parse', 'HEAD']);
  assert.equal(done.pushed?.commit, head);
  assert.equal(w.git(w.dir, ['--git-dir', w.remote, 'rev-parse', 'main']), head, 'the commit reached origin');
  assert.equal(w.git(w.dir, ['tag', '--points-at', head]), '', 'the commit carries no tag');
  assert.deepEqual(w.localTags(), before.here, 'no tag was added or deleted here');
  assert.deepEqual(w.remoteTags(), before.there, 'no tag was added or deleted on origin');
  assert.equal(done.pushed.tag, undefined);
  assert.equal(done.pushed.pruned, undefined);
  assert.ok(!done.lines.some((l) => /\btag/.test(l)), done.lines.join('\n'));
  const made = Number(w.git(w.dir, ['log', '-1', '--format=%ct']));
  assert.ok(made >= started && made <= Math.ceil(Date.now() / 1000), 'committed at ' + made + ', the time git stamped');
  // Nothing changed since: no commit lands and still no tag is made.
  const unchanged = await publishSnapshot(w.dir, w.m, ['configs/example/settings.json']);
  assert.equal(unchanged.commit, head);
  assert.deepEqual(w.localTags(), before.here);
});

test('a tag name is v<YY>.<MMDD>.<HHMMSS> of the commit second in the zone, without leading zeros, and semver order is time order', () => {
  assert.equal(tagName(at('2026-12-11T12:11:57'), SEOUL), 'v26.1211.121157');
  assert.equal(tagName(at('2027-01-05T09:30:00'), SEOUL), 'v27.105.93000');
  assert.equal(tagName(at('2027-01-05T00:00:07'), SEOUL), 'v27.105.7');
  assert.equal(tagName(at('2027-01-05T00:00:00'), SEOUL), 'v27.105.0', 'midnight is patch 0');
  // The zone's date, not UTC's: 2026-12-11 01:02:03 UTC is 2026-12-10 15:02:03 in Honolulu.
  assert.equal(tagName(CLOCK / 1000, ZONE), NAME);
  // Instants in time order across a year, months, days, midnight and the hours where the digit count changes.
  const walls = ['2026-12-31T23:59:59', '2027-01-01T00:00:00', '2027-01-01T00:00:07', '2027-01-01T09:59:59', '2027-01-01T10:00:00', '2027-01-01T23:59:59', '2027-01-05T00:00:07', '2027-01-05T09:30:00', '2027-01-09T12:00:00', '2027-01-10T12:00:00', '2027-01-31T23:59:59', '2027-02-01T00:00:00', '2027-09-30T23:59:59', '2027-10-01T00:00:00'];
  const names = walls.map((w) => tagName(at(w), SEOUL));
  for (const n of names) {
    assert.match(n, SEMVER);
    for (const part of n.slice(1).split('.')) assert.ok(part === '0' || !part.startsWith('0'), n + ' has a leading zero');
  }
  assert.equal(new Set(names).size, names.length);
  assert.deepEqual([...names].reverse().sort(semverOrder), names, 'semver order is time order');
  // Text order is not, which is why tags are never ordered as strings: as text, 30 September sorts after 1 October
  // and 09:30 after 10:00 of one day.
  assert.ok(names.includes('v27.930.235959') && names.includes('v27.1001.0') && 'v27.930.235959' > 'v27.1001.0');
  assert.ok('v27.105.93000' > 'v27.105.100000');
});

test('keep 3 from the profile config: the listing names what retention deletes by semver order, prune asks first, and other tags are never touched', { timeout: 120_000 }, async (t) => {
  const w = world(t, { snapshotTags: { keep: 3, timeZone: ZONE } });
  // Oldest first. Newest by text would keep v27.930.120000, v27.101.0 and v27.1001.93000 instead.
  const ours = ['v26.1231.235959', 'v27.101.0', 'v27.930.120000', 'v27.1001.93000', 'v27.1001.100000'];
  // Hand tags, other shapes, and names of the shape that are not a real date and time (month 13, 30 February,
  // hour 24, minute 60, second 60, month 0) or carry a leading zero.
  const others = ['v1', 'v1.2.3', 'v1.0.0', 'image-20261001', '20261001-12000', '220261001-120000', 'v26.1301.0', 'v26.230.120000', 'v26.1211.240000', 'v26.1211.126000', 'v26.1211.121160', 'v26.11.0', 'v026.1211.121157', 'v26.1211.0121157'];
  w.seed([...ours, ...others]);
  const list = await w.cli('tags');
  assert.equal(list.exit, 0, list.note);
  assert.equal(list.json.keep, 3);
  assert.equal(list.json.timeZone, ZONE);
  assert.deepEqual(list.json.tags.map((x) => x.name), [...ours].reverse(), 'only tags of the shape, newest first by semver order');
  assert.ok(list.json.tags.every((x) => x.local && x.remote && /^[0-9a-f]{40}$/.test(x.commit) && x.date), JSON.stringify(list.json.tags));
  assert.deepEqual(list.json.retention.prune, ['v27.101.0', 'v26.1231.235959'], 'beyond the newest 3 now');
  assert.deepEqual(list.json.retention.nextSync, ['v27.101.0', 'v26.1231.235959'], 'every tag on HEAD, so the next sync tags nothing and deletes what prune deletes');
  assert.deepEqual(list.json.others, [...others].sort());
  const text = await main(['tags', '--data-root', w.dir], w.env);
  assert.match(text.text, /v26\.1231\.235959/);
  assert.doesNotMatch(text.text, /next save/);

  const preview = await w.cli('tags', 'prune');
  assert.equal(preview.exit, 3, preview.note);
  assert.deepEqual(preview.json.preview.delete.map((x) => x.name), ['v27.101.0', 'v26.1231.235959']);
  assert.equal(w.localTags().length, ours.length + others.length, 'a preview deletes nothing');
  assert.equal((await w.cli('tags', 'prune', '--approve', 'f'.repeat(64))).exit, 3, 'another digest is refused');
  const pruned = await w.cli('tags', 'prune', '--approve', preview.json.preview.digest);
  assert.equal(pruned.exit, 0, pruned.note);
  const kept = [...ours.slice(2), ...others].sort();
  assert.deepEqual(w.localTags(), kept);
  assert.deepEqual(w.remoteTags(), kept);
  assert.equal((await w.cli('tags', 'prune')).exit, 0, 'nothing left to prune');
});

test('an invalid keep or time zone exits 2 naming the key, and a save names no tag so the zone does not stop it', { timeout: 120_000 }, async (t) => {
  for (const keep of [0, -1, 2.5, '30', null]) {
    const w = world(t, { snapshotTags: { keep, timeZone: ZONE } });
    const r = await w.cli('tags');
    assert.equal(r.exit, 2, JSON.stringify(keep) + ': ' + r.note);
    assert.match(r.note, /snapshotTags[./]keep/);
    await assert.rejects(save({}, w.m), (e) => e.exitCode === 2 && /snapshotTags[./]keep/.test(e.message), 'the profile schema stops the preview');
  }
  const w = world(t, { snapshotTags: { keep: 30, timeZone: 'Nowhere/Invented' } });
  const r = await w.cli('tags');
  assert.equal(r.exit, 2, r.note);
  assert.match(r.note, /snapshotTags\.timeZone/);
  const preview = await save({}, w.m);
  assert.equal(preview.exitCode, 3, preview.lines?.join('\n'));
  assert.deepEqual(w.localTags(), []);
});

// The day a log file is named by: the UI server and a load file their logs under it, in the profile's zone.
test('a day turns at midnight in the zone it is read in', () => {
  assert.equal(dayIn(Date.parse('2026-11-03T14:59:59Z'), 'Asia/Seoul'), '2026-11-03');
  assert.equal(dayIn(Date.parse('2026-11-03T15:00:00Z'), 'Asia/Seoul'), '2026-11-04');
  assert.equal(dayIn(Date.parse('2026-11-03T07:59:59Z'), 'America/Los_Angeles'), '2026-11-02');
  assert.equal(dayIn(Date.parse('2026-11-03T08:00:00Z'), 'America/Los_Angeles'), '2026-11-03');
});

test('tags create names a chosen commit by the second it was made, takes the next free second, and applies only the digest it showed', { timeout: 120_000 }, async (t) => {
  const w = world(t);
  writeFileSync(path.join(w.dir, 'configs.txt'), 'image base\n');
  w.git(w.dir, ['add', 'configs.txt']);
  const stamp = { GIT_AUTHOR_DATE: '@' + CLOCK / 1000 + ' +0000', GIT_COMMITTER_DATE: '@' + CLOCK / 1000 + ' +0000' };
  w.git(w.dir, ['commit', '-q', '-m', 'image base'], stamp);
  const chosen = w.git(w.dir, ['rev-parse', 'HEAD']);
  w.git(w.dir, ['commit', '-q', '--allow-empty', '-m', 'later'], { GIT_AUTHOR_DATE: '@' + (CLOCK / 1000 + 60) + ' +0000', GIT_COMMITTER_DATE: '@' + (CLOCK / 1000 + 60) + ' +0000' });
  const preview = await w.cli('tags', 'create', '--commit', chosen.slice(0, 12));
  assert.equal(preview.exit, 3, preview.note);
  assert.equal(preview.json.preview.name, NAME);
  assert.equal(preview.json.preview.commit, chosen);
  assert.deepEqual(w.localTags(), [], 'a preview creates nothing');
  assert.equal((await w.cli('tags', 'create', '--commit', chosen, '--approve', '0'.repeat(64))).exit, 3);
  const made = await w.cli('tags', 'create', '--commit', chosen, '--approve', preview.json.preview.digest);
  assert.equal(made.exit, 0, made.note);
  assert.deepEqual(w.localTags(), [NAME]);
  assert.deepEqual(w.remoteTags(), [NAME]);
  assert.equal(w.git(w.dir, ['--git-dir', w.remote, 'rev-parse', NAME + '^{commit}']), chosen);
  assert.equal((await w.cli('tags', 'create', '--commit', chosen)).exit, 0, 'a commit already tagged needs nothing');
  // A different commit made in the same second takes the next free second, so names stay unique and in commit order.
  w.git(w.dir, ['commit', '-q', '--allow-empty', '-m', 'same second'], stamp);
  const next = await w.cli('tags', 'create');
  assert.equal(next.exit, 3, next.note);
  assert.equal(next.json.preview.name, 'v26.1210.150204');
  assert.equal((await w.cli('tags', 'create', '--approve', next.json.preview.digest)).exit, 0);
  assert.deepEqual(w.remoteTags(), [NAME, 'v26.1210.150204']);
  assert.equal((await w.cli('tags', 'bogus')).exit, 2);
});

// The push workflow runs on a UTC machine, so a zone taken from the machine would name every tag in UTC.
test('naming a tag needs snapshotTags.timeZone: create exits 2 naming the key, and list says so', { timeout: 120_000 }, async (t) => {
  const w = world(t, { snapshotTags: { keep: 3 } });
  const create = await w.cli('tags', 'create');
  assert.equal(create.exit, 2, create.note);
  assert.match(create.note, /snapshotTags\.timeZone/);
  assert.deepEqual(w.localTags(), []);
  assert.deepEqual(w.remoteTags(), []);
  const list = await main(['tags', '--data-root', w.dir], w.env);
  assert.equal(list.exitCode, 0, list.text);
  assert.match(list.text, /snapshotTags\.timeZone/);
  w.commit('by hand', CLOCK / 1000);
  w.push();
  const sync = await w.cli('tags', 'sync');
  assert.equal(sync.exit, 2, sync.note);
  assert.match(sync.note, /snapshotTags\.timeZone/);
  assert.deepEqual(w.remoteTags(), []);
});

test('tags lists a profile repository named by its 8.3 path', { timeout: 120_000 }, async (t) => {
  const w = world(t);
  const short = shortPath(w.home);
  if (!short) return t.skip('this volume keeps no 8.3 names');
  const list = await main(['tags', '--data-root', path.join(short, '.agenv')], w.env);
  assert.equal(list.exitCode, 0, list.text);
});

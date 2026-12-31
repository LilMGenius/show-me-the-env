// Profile tags: agenv tags sync, which the profile repository's push runs, tags every commit no tag reaches yet by the
// second it was made, v<YY>.<MMDD>.<HHMMSS> in the profile's snapshotTags.timeZone, and keeps only the newest
// snapshotTags.keep tags of that shape by semver order, locally and on origin; an approved save commits and pushes and
// leaves every tag as it found it. Every repository here is a temporary profile repository with a temporary bare
// remote; no real profile is read or written.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { main } from '../bin/agenv.mjs';
import { save } from '../src/commands/save.mjs';
import { dayIn, tagName } from '../src/profile-tags.mjs';
import { publishSnapshot } from '../src/profiles/snapshot.mjs';
import { shortPath } from './helpers/short-path.mjs';

// 2026-12-11 01:02:03 UTC is 2026-12-10 15:02:03 in Honolulu, a zone ten hours behind UTC with no daylight time,
// so a name taken in UTC or in the machine's own zone would differ from the one the profile's zone gives.
const CLOCK = Date.UTC(2026, 11, 11, 1, 2, 3);
const ZONE = 'Pacific/Honolulu';
const NAME = 'v26.1210.150203';
// A version as semver writes one: three numbers, none with a leading zero. Ordered by the test's own comparator,
// number by number as semver orders versions, so the names are checked against semver and not against themselves.
const SEMVER = /^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/;
const semverOrder = (a, b) => { const [x, y] = [a, b].map((n) => SEMVER.exec(n).slice(1).map(Number)); return x[0] - y[0] || x[1] - y[1] || x[2] - y[2]; };
const SEOUL = 'Asia/Seoul';
const at = (wall) => Date.parse(wall + '+09:00') / 1000;

// A home holding the snapshot repository save commits into (<home>/.agenv) with a bare origin beside it. The
// global git config is the test's own: an invented identity, no signing and no hooks.
function world(t, { snapshotTags = { timeZone: ZONE } } = {}) {
  const home = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'agenv-tags-')));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const env = { ...process.env, HOME: home, USERPROFILE: home, AGENV_STATE_ROOT: path.join(home, 'state'), GIT_CONFIG_GLOBAL: path.join(home, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1' };
  for (const k of ['AGENV_DATA_ROOT', 'GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE']) delete env[k];
  writeFileSync(env.GIT_CONFIG_GLOBAL, '[user]\n\tname = Example Person\n\temail = person@example.invalid\n[commit]\n\tgpgsign = false\n[tag]\n\tgpgSign = false\n[core]\n\thooksPath = no-hooks\n\tautocrlf = false\n[init]\n\tdefaultBranch = main\n');
  const git = (cwd, args, extra = {}) => execFileSync('git', args, { cwd, env: { ...env, ...extra }, encoding: 'utf8' }).trim();
  const remote = path.join(home, 'remote.git');
  const dir = path.join(home, '.agenv');
  git(home, ['init', '-q', '--bare', '-b', 'main', remote]);
  git(home, ['init', '-q', '-b', 'main', dir]);
  git(dir, ['remote', 'add', 'origin', remote]);
  const manifest = (tags) => writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ files: [{ repo: 'configs/example/settings.json', live: '{HOME}/.example/settings.json' }], dirs: [], ...(tags === undefined ? {} : { snapshotTags: tags }) }, null, 2) + '\n');
  manifest(snapshotTags);
  writeFileSync(path.join(dir, '.gitignore'), '*.local*\n');
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-q', '-m', 'start'], { GIT_AUTHOR_DATE: '@1764547200 +0000', GIT_COMMITTER_DATE: '@1764547200 +0000' });
  git(dir, ['push', '-q', '-u', 'origin', 'main']);
  const start = git(dir, ['rev-parse', 'HEAD']);
  mkdirSync(path.join(home, '.example'), { recursive: true });
  const live = (text) => writeFileSync(path.join(home, '.example', 'settings.json'), text);
  live('{"theme":"dark"}\n');
  const m = { home, env, platform: process.platform, arch: process.arch, stateRoot: path.join(home, 'state'), now: () => CLOCK };
  const tagsAt = (args) => git(home, args).split('\n').filter(Boolean).sort();
  const cli = async (...args) => { const r = await main([...args, '--data-root', dir, '--json'], env); let json = null; try { json = JSON.parse(r.text); } catch { /* a usage error prints text */ } return { exit: r.exitCode, text: r.text, note: r.text.slice(0, 300), json }; };
  return {
    home, dir, remote, env, m, git, live, manifest, start, cli,
    localTags: () => tagsAt(['-C', dir, 'tag', '--list']),
    remoteTags: () => tagsAt(['--git-dir', remote, 'tag', '--list']),
    // Tags written straight into both repositories, as earlier saves would have left them.
    seed: (names, commit = 'HEAD') => { for (const n of names) git(dir, ['tag', n, commit]); git(dir, ['push', '-q', 'origin', ...names.map((n) => 'refs/tags/' + n)]); },
    // A commit made outside save, as the hourly ignored-file sync or a person makes one: plain git, dated at seconds.
    commit: (message, seconds) => { git(dir, ['commit', '-q', '--allow-empty', '-m', message], { GIT_AUTHOR_DATE: '@' + seconds + ' +0000', GIT_COMMITTER_DATE: '@' + seconds + ' +0000' }); return git(dir, ['rev-parse', 'HEAD']); },
    push: () => git(dir, ['push', '-q', 'origin', 'main']),
    // What the push workflow does: the preview with its digest, then the same command approving that digest.
    sync: async () => {
      const preview = await cli('tags', 'sync');
      assert.equal(preview.exit, 3, preview.note);
      const done = await cli('tags', 'sync', '--approve', preview.json.preview.digest);
      assert.equal(done.exit, 0, done.note);
      return preview.json.preview;
    },
  };
}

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

// The file a profile repository copies to .github/workflows/: the trigger of agenv tags sync, holding no rule of its own.
test('the shipped workflow can move to a self-hosted runner and leaves no profile checkout on it', () => {
  // A profile repository holds secrets, and a private one whose hosted minutes are blocked runs on a machine of its own
  // (RUNNER_MODE=self-hosted, as repokit's runner.mjs sets it); that machine keeps its work folder between jobs.
  const file = readFileSync(new URL('../templates/tag-commits.yml', import.meta.url), 'utf8');
  assert.match(file, /^ {4}runs-on: \$\{\{ vars\.RUNNER_MODE == 'self-hosted' && fromJSON\('\["self-hosted","Linux"\]'\) \|\| 'ubuntu-latest' \}\}$/m, 'hosted unless the repository sets RUNNER_MODE=self-hosted');
  const steps = file.split(/\n {6}- /).slice(1);
  const last = steps.at(-1);
  assert.match(last, /^name: [^\n]+\n {8}if: always\(\)\n/, 'the last step runs whatever the earlier steps did');
  assert.match(last, /rm -rf "\$GITHUB_WORKSPACE"/, 'it removes the checkout');
  assert.match(last, /sync\.json/, 'and the preview the sync step wrote');
});


test('the shipped workflow runs sync on every push to the default branch, one run after another, and its two commands work as written', { timeout: 120_000 }, async (t) => {
  const file = readFileSync(new URL('../templates/tag-commits.yml', import.meta.url), 'utf8');
  assert.match(file, /^on:\n {2}push:\n {4}branches: \['\*\*'\]\n {2}workflow_dispatch:\n/m, 'every push, and a run by hand');
  assert.match(file, /^ {4}if: github\.ref_name == github\.event\.repository\.default_branch$/m, 'only the default branch, whatever its name');
  assert.match(file, /^permissions:\n {2}contents: write\n/m);
  assert.match(file, /^concurrency:\n {2}group: [a-z-]+\n {2}cancel-in-progress: false\n/m, 'one queue that is never cancelled');
  assert.match(file, /uses: actions\/checkout@[0-9a-f]{40} # v[\d.]+\n {8}with:\n {10}fetch-depth: 0\n/, 'the whole history');
  assert.match(file, /uses: actions\/setup-node@[0-9a-f]{40} # v[\d.]+\n {8}with:\n {10}node-version: 24\n/);
  // Each command, the words after npx -y show-me-the-env@latest up to a redirection, run through agenv itself with
  // the profile checkout for . and the digest the preview printed for the shell variable.
  const commands = [...file.matchAll(/npx -y show-me-the-env@latest ([^>\n]+)/g)].map((m) => m[1].trim().split(/\s+/));
  assert.deepEqual(commands.map((c) => c.join(' ')), ['tags sync --data-root . --json', 'tags sync --data-root . --approve "$digest"']);
  assert.ok(file.includes('.preview.digest'), 'the digest is read where the preview prints it');
  const w = world(t, { snapshotTags: { timeZone: SEOUL } });
  const head = w.commit('chore(ignored): keep the notes', at('2026-12-11T12:11:57'));
  w.push();
  const run = (words, digest) => main(words.map((x) => (x === '.' ? w.dir : x === '"$digest"' ? digest : x)), w.env);
  const preview = await run(commands[0]);
  assert.equal(preview.exitCode, 3, preview.text);
  const digest = JSON.parse(preview.text).preview.digest;
  const done = await run(commands[1], digest);
  assert.equal(done.exitCode, 0, done.text);
  assert.equal(w.git(w.dir, ['--git-dir', w.remote, 'rev-parse', 'v26.1211.121157^{commit}']), head);
  assert.equal((await run(commands[0])).exitCode, 0, 'the next push finds nothing left to do');
});


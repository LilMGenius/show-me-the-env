// Profile tags: an approved save tags the commit it makes in the profile repository with the second it was made
// (YYYYMMDD-HHMMSS in the profile's time zone), pushes the tag beside the commit, and keeps only the newest
// snapshotTags.keep tags of that shape, locally and on origin. Every repository here is a temporary profile
// repository with a temporary bare remote; no real profile is read or written.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { main } from '../bin/agenv.mjs';
import { save } from '../src/commands/save.mjs';
import { dayIn } from '../src/profile-tags.mjs';
import { publishSnapshot } from '../src/snapshot.mjs';

// 2026-12-11 01:02:03 UTC is 2026-12-10 15:02:03 in Honolulu, a zone ten hours behind UTC with no daylight time,
// so a name taken in UTC or in the machine's own zone would differ from the one the profile's zone gives.
const CLOCK = Date.UTC(2026, 11, 11, 1, 2, 3);
const ZONE = 'Pacific/Honolulu';
const NAME = '20261210-150203';
const PATTERN = /^\d{8}-\d{6}$/;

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
  mkdirSync(path.join(home, '.example'), { recursive: true });
  const live = (text) => writeFileSync(path.join(home, '.example', 'settings.json'), text);
  live('{"theme":"dark"}\n');
  const m = { home, env, platform: process.platform, arch: process.arch, stateRoot: path.join(home, 'state'), now: () => CLOCK };
  const tagsAt = (args) => git(home, args).split('\n').filter(Boolean).sort();
  return {
    home, dir, remote, env, m, git, live, manifest,
    localTags: () => tagsAt(['-C', dir, 'tag', '--list']),
    remoteTags: () => tagsAt(['--git-dir', remote, 'tag', '--list']),
    // Tags written straight into both repositories, as earlier saves would have left them.
    seed: (names, commit = 'HEAD') => { for (const n of names) git(dir, ['tag', n, commit]); git(dir, ['push', '-q', 'origin', ...names.map((n) => 'refs/tags/' + n)]); },
    cli: async (...args) => { const r = await main([...args, '--data-root', dir, '--json'], env); let json = null; try { json = JSON.parse(r.text); } catch { /* a usage error prints text */ } return { exit: r.exitCode, text: r.text, note: r.text.slice(0, 300), json }; },
  };
}

async function approvedSave(w) {
  const preview = await save({}, w.m);
  assert.equal(preview.exitCode, 3, preview.lines?.join('\n'));
  const done = await save({ approve: preview.preview.digest }, w.m);
  assert.equal(done.exitCode, 0, done.lines?.join('\n'));
  return done;
}

test('an approved save tags its commit with the second it was made in the profile zone and pushes the tag', { timeout: 120_000 }, async (t) => {
  const w = world(t);
  const done = await approvedSave(w);
  const head = w.git(w.dir, ['rev-parse', 'HEAD']);
  assert.equal(done.pushed?.commit, head);
  assert.equal(done.pushed?.tag, NAME);
  assert.deepEqual(w.localTags(), [NAME]);
  assert.deepEqual(w.remoteTags(), [NAME], 'the tag went where the commit went');
  assert.equal(w.git(w.dir, ['rev-parse', NAME + '^{commit}']), head);
  assert.equal(w.git(w.dir, ['--git-dir', w.remote, 'rev-parse', NAME + '^{commit}']), head);
  assert.equal(w.git(w.dir, ['log', '-1', '--format=%ct']), String(CLOCK / 1000), 'the name is the commit time');
  assert.ok(done.lines.some((l) => l.includes(NAME)), done.lines.join('\n'));
});

test('a second save in the same second is dated and tagged one second later, and a save with no commit makes no tag', { timeout: 120_000 }, async (t) => {
  const w = world(t);
  await approvedSave(w);
  w.live('{"theme":"light"}\n');
  const second = await approvedSave(w);
  assert.equal(second.pushed?.tag, '20261210-150204');
  assert.deepEqual(w.localTags(), [NAME, '20261210-150204']);
  assert.deepEqual(w.remoteTags(), [NAME, '20261210-150204']);
  assert.equal(w.git(w.dir, ['log', '-1', '--format=%ct']), String(CLOCK / 1000 + 1));
  // Nothing changed since the last commit: no commit lands, so no tag is made.
  const unchanged = await publishSnapshot(w.dir, w.m, ['configs/example/settings.json']);
  assert.equal(unchanged.tag ?? null, null);
  assert.deepEqual(w.localTags(), [NAME, '20261210-150204']);
});

test('with the default keep of 30 the 31st tag a save makes leaves 30 and the oldest is gone locally and on the remote', { timeout: 120_000 }, async (t) => {
  const w = world(t);
  assert.equal((await w.cli('tags')).json.keep, 30, 'a profile that names no keep keeps 30');
  const old = Array.from({ length: 30 }, (_, i) => '202611' + String(i + 1).padStart(2, '0') + '-120000');
  w.seed(old);
  assert.equal(w.remoteTags().length, 30);
  const done = await approvedSave(w);
  assert.deepEqual(done.pushed?.pruned, ['20261101-120000']);
  const expected = [...old.slice(1), NAME].sort();
  assert.deepEqual(w.localTags(), expected);
  assert.deepEqual(w.remoteTags(), expected);
});

test('keep 3 from the profile config: the listing names what retention deletes, prune asks first, and other tags are never touched', { timeout: 120_000 }, async (t) => {
  const w = world(t, { snapshotTags: { keep: 3, timeZone: ZONE } });
  const ours = ['20261101-120000', '20261102-120000', '20261103-120000', '20261104-120000'];
  const others = ['v1.0.0', 'image-20261001', '20261001-12000', '220261001-120000'];
  w.seed([...ours, ...others]);
  const list = await w.cli('tags');
  assert.equal(list.exit, 0, list.note);
  assert.equal(list.json.keep, 3);
  assert.equal(list.json.timeZone, ZONE);
  assert.deepEqual(list.json.tags.map((x) => x.name), [...ours].reverse(), 'only tags of the pattern, newest first');
  assert.ok(list.json.tags.every((x) => x.local && x.remote && /^[0-9a-f]{40}$/.test(x.commit) && x.date), JSON.stringify(list.json.tags));
  assert.deepEqual(list.json.retention.prune, ['20261101-120000'], 'beyond the newest 3 now');
  assert.deepEqual(list.json.retention.nextSave, ['20261102-120000', '20261101-120000'], 'what the next save, which adds one tag, deletes');
  const text = await main(['tags', '--data-root', w.dir], w.env);
  assert.match(text.text, /20261101-120000/);

  const preview = await w.cli('tags', 'prune');
  assert.equal(preview.exit, 3, preview.note);
  assert.deepEqual(preview.json.preview.delete.map((x) => x.name), ['20261101-120000']);
  assert.deepEqual(w.localTags().filter((n) => PATTERN.test(n)).length, 4, 'a preview deletes nothing');
  assert.equal((await w.cli('tags', 'prune', '--approve', 'f'.repeat(64))).exit, 3, 'another digest is refused');
  const pruned = await w.cli('tags', 'prune', '--approve', preview.json.preview.digest);
  assert.equal(pruned.exit, 0, pruned.note);
  const kept = ours.slice(1);
  assert.deepEqual(w.localTags().filter((n) => PATTERN.test(n)), kept);
  assert.deepEqual(w.remoteTags().filter((n) => PATTERN.test(n)), kept);
  assert.equal((await w.cli('tags', 'prune')).exit, 0, 'nothing left to prune');

  await approvedSave(w);
  assert.deepEqual(w.localTags().filter((n) => PATTERN.test(n)), ['20261103-120000', '20261104-120000', NAME]);
  assert.deepEqual(w.remoteTags().filter((n) => PATTERN.test(n)), ['20261103-120000', '20261104-120000', NAME]);
  for (const where of [w.localTags(), w.remoteTags()]) for (const o of others) assert.ok(where.includes(o), o + ' was touched');
});

test('an invalid keep or time zone exits 2 naming the key, before anything is written', { timeout: 120_000 }, async (t) => {
  for (const keep of [0, -1, 2.5, '30', null]) {
    const w = world(t, { snapshotTags: { keep, timeZone: ZONE } });
    const r = await w.cli('tags');
    assert.equal(r.exit, 2, JSON.stringify(keep) + ': ' + r.note);
    assert.match(r.note, /snapshotTags[./]keep/);
    await assert.rejects(save({}, w.m), (e) => e.exitCode === 2 && /snapshotTags[./]keep/.test(e.message), 'save stops at the preview');
  }
  const w = world(t, { snapshotTags: { keep: 30, timeZone: 'Nowhere/Invented' } });
  const r = await w.cli('tags');
  assert.equal(r.exit, 2, r.note);
  assert.match(r.note, /snapshotTags\.timeZone/);
  await assert.rejects(save({}, w.m), (e) => e.exitCode === 2 && /snapshotTags\.timeZone/.test(e.message));
  assert.deepEqual(w.localTags(), []);
});

// The day a log file is named by: the UI server and a load file their logs under it, in the profile's zone.
test('a day turns at midnight in the zone it is read in', () => {
  assert.equal(dayIn(Date.parse('2026-11-03T14:59:59Z'), 'Asia/Seoul'), '2026-11-03');
  assert.equal(dayIn(Date.parse('2026-11-03T15:00:00Z'), 'Asia/Seoul'), '2026-11-04');
  assert.equal(dayIn(Date.parse('2026-11-03T07:59:59Z'), 'America/Los_Angeles'), '2026-11-02');
  assert.equal(dayIn(Date.parse('2026-11-03T08:00:00Z'), 'America/Los_Angeles'), '2026-11-03');
});

test('tags create names a chosen commit by the second it was made and applies only the digest it showed', { timeout: 120_000 }, async (t) => {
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
  // A different commit made in the same second cannot take the name another commit holds.
  w.git(w.dir, ['commit', '-q', '--allow-empty', '-m', 'same second'], stamp);
  const clash = await w.cli('tags', 'create');
  assert.equal(clash.exit, 4, clash.note);
  assert.match(clash.note, new RegExp(NAME));
  assert.equal((await w.cli('tags', 'bogus')).exit, 2);
});


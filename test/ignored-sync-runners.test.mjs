// ignored-sync keeps a runner's copy of the profile's ignored files the same as the leader's: it sends only the files
// ignored/manifest.json lists (never secrets/, never a file nothing lists), checks every file on the runner against the manifest,
// and keeps a file the runner changed aside before replacing it.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { SCRIPT, git, head, put, sha, world } from './helpers/ignored-sync.mjs';

test('a sync commits only ignored/, sends the runner its tree alone and checks every file there', { skip: process.platform !== 'win32' }, (t) => {
  const w = world(t);
  const r = w.sync();
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /local PASS 1 file\(s\) match the manifest/);
  assert.equal(readFileSync(path.join(w.runner, 'ignored', 'alpha', 'TODO.local.md'), 'utf8'), w.ledger, 'the runner holds the bytes as written');
  assert.deepEqual(readdirSync(path.join(w.runner, 'ignored')).sort(), ['.git', '.gitattributes', '.gitignore', 'alpha', 'manifest.json']);
  assert.equal(git(w.runner + '/ignored', 'ls-tree', '-r', '--name-only', 'HEAD').split('\n').some((p) => p.startsWith('secrets')), false, 'no secret reaches the runner');
  assert.match(git(w.remote, 'log', '-1', '--format=%s', 'main'), /^chore\(ignored\): /);
  assert.equal(git(w.remote, 'show', 'main:ignored/alpha/TODO.local.md'), w.ledger.trimEnd(), 'the profile remote holds the copy');
  const again = w.sync();
  assert.equal(again.status, 0, again.stdout + again.stderr);
  assert.match(again.stdout, /ignored\/ is committed as it is/);
  assert.match(again.stdout, /mirror: unchanged/);
});

test('a file the runner changed is kept aside, then replaced by the leader copy', { skip: process.platform !== 'win32' }, (t) => {
  const w = world(t);
  assert.equal(w.sync().status, 0);
  put(path.join(w.runner, 'ignored', 'alpha', 'TODO.local.md'), 'a runner edit\n');
  put(path.join(w.runner, 'ignored', 'alpha', 'TODO.new.local.md'), 'a runner file\n');
  const changed = 'one ledger, edited on the leader\r\n';
  put(path.join(w.profile, 'ignored', 'alpha', 'TODO.local.md'), changed);
  put(path.join(w.profile, 'ignored', 'manifest.json'), JSON.stringify({ schemaVersion: 1, files: [{ path: 'alpha/TODO.local.md', class: 'ledger', bytes: Buffer.byteLength(changed), sha256: sha(changed) }] }, null, 2) + '\n');
  const r = w.sync();
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /kept alpha\/TODO\.local\.md, kept alpha\/TODO\.new\.local\.md/);
  const [kept] = readdirSync(path.join(w.runner, 'ignored-kept'));
  assert.equal(readFileSync(path.join(w.runner, 'ignored-kept', kept, 'alpha', 'TODO.local.md'), 'utf8'), 'a runner edit\n');
  assert.equal(readFileSync(path.join(w.runner, 'ignored', 'alpha', 'TODO.local.md'), 'utf8'), changed);
  assert.equal(existsSync(path.join(w.runner, 'ignored', 'alpha', 'TODO.new.local.md')), false);
});

test('a file the manifest does not list stays on disk, out of the profile commit and away from the runner', { skip: process.platform !== 'win32' }, (t) => {
  const w = world(t);
  // One such file an earlier sync committed, and one another tool left in the folder since.
  put(path.join(w.profile, 'ignored', 'beta', 'old-backup.tar'), 'invented backup bytes\n');
  git(w.profile, 'add', 'ignored/beta/old-backup.tar');
  git(w.profile, 'commit', '-q', '--no-verify', '-m', 'an earlier sync');
  git(w.profile, 'push', '-q', 'origin', 'main');
  put(path.join(w.profile, 'ignored', 'alpha', 'backup.tar'), 'more invented backup bytes\n');
  const r = w.sync();
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const kept = ['.gitattributes', '.gitignore', 'alpha/TODO.local.md', 'manifest.json'];
  assert.deepEqual(git(w.remote, 'ls-tree', '-r', '--name-only', 'main').split('\n').filter((p) => p.startsWith('ignored/')).sort(), kept.map((p) => 'ignored/' + p));
  assert.deepEqual(git(w.runner + '/ignored', 'ls-tree', '-r', '--name-only', 'HEAD').split('\n').sort(), kept);
  assert.equal(existsSync(path.join(w.runner, 'ignored', 'alpha', 'backup.tar')), false);
  assert.equal(existsSync(path.join(w.runner, 'ignored', 'beta')), false);
  assert.equal(existsSync(path.join(w.profile, 'ignored', 'alpha', 'backup.tar')) && existsSync(path.join(w.profile, 'ignored', 'beta', 'old-backup.tar')), true, 'the sync deletes no file');
  assert.equal(git(w.profile, 'diff', '--cached', '--name-only'), '', 'nothing is left staged in the profile');
  assert.match(r.stdout, /kept: 2 file\(s\) in ignored\/ that its manifest does not list stay out/);
  assert.match(r.stdout, /local PASS 1 file\(s\) match the manifest/);
});

test('a listed file missing from the profile stops the commit and the send, so the runner keeps its copy', { skip: process.platform !== 'win32' }, (t) => {
  const w = world(t);
  assert.equal(w.sync().status, 0);
  rmSync(path.join(w.profile, 'ignored', 'alpha', 'TODO.local.md'));
  const r = w.sync();
  assert.equal(readFileSync(path.join(w.runner, 'ignored', 'alpha', 'TODO.local.md'), 'utf8'), w.ledger, 'the runner keeps its last good copy');
  assert.equal(git(w.remote, 'show', 'main:ignored/alpha/TODO.local.md'), w.ledger.trimEnd(), 'the profile remote keeps it too');
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /FAIL kept: 1 file\(s\) ignored\/manifest\.json lists are missing, so nothing was committed or sent: alpha\/TODO\.local\.md/);
});

test('a runner that does not answer is away, which fails nothing, and the profile is still committed and pushed', (t) => {
  const w = world(t);
  // .invalid never resolves (RFC 2606), so no machine answers.
  const result = w.profileSync('--host', 'agenv-no-runner.invalid', '--runner-root', 'C:/runner');
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /agenv-no-runner\.invalid AWAY .*nothing was sent there/);
  assert.doesNotMatch(result.stdout, /FAIL/);
  assert.equal(head(w.profile), head(w.remote));
});

test('ignored sync shows independent host roots without connecting to the runners', (t) => {
  const profile = mkdtempSync(path.join(os.tmpdir(), 'agenv-ignored-roots-'));
  t.after(() => rmSync(profile, { recursive: true, force: true }));
  writeFileSync(path.join(profile, 'manifest.json'), JSON.stringify({
    ignoredSync: { runners: { root: 'D:/{HOST}', hosts: ['lab-a', 'lab-b'] } }
  }));
  const r = spawnSync(process.execPath, [SCRIPT, '--data-root', profile, '--no-collect', '--dry-run'], { encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /lab-a:D:\/lab-a, lab-b:D:\/lab-b/);
});

test('ignored sync reads the same per-host roots as skill sync when there is no override', (t) => {
  const profile = mkdtempSync(path.join(os.tmpdir(), 'agenv-ignored-shared-roots-'));
  t.after(() => rmSync(profile, { recursive: true, force: true }));
  const manifest = {
    skillLinks: { runners: { root: { 'lab-a': 'D:/lab-a', 'lab-b': 'C:/lab-b' } } },
    ignoredSync: { runners: { hosts: ['lab-a', 'lab-b'] } }
  };
  function plan() {
    writeFileSync(path.join(profile, 'manifest.json'), JSON.stringify(manifest));
    const r = spawnSync(process.execPath, [SCRIPT, '--data-root', profile, '--no-collect', '--dry-run'], { encoding: 'utf8', windowsHide: true });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    return r.stdout;
  }
  assert.match(plan(), /lab-a:D:\/lab-a, lab-b:C:\/lab-b/);
  manifest.ignoredSync.runners.root = 'E:/{HOST}';
  assert.match(plan(), /lab-a:E:\/lab-a, lab-b:E:\/lab-b/);
});

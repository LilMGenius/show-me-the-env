// ignored-sync keeps a runner's copy of the profile's ignored files the same as the leader's: it commits and sends only the files
// ignored/manifest.json lists (never secrets/, never a file nothing lists), checks every file on the runner against the manifest, and
// keeps a file the runner changed aside before replacing it. The runner here is a folder on this machine (--host local); every value is
// invented.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

const SCRIPT = path.resolve(import.meta.dirname, '../scripts/ignored-sync.mjs');
const sha = (text) => createHash('sha256').update(text).digest('hex');
const git = (cwd, ...args) => {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, 'git ' + args.join(' ') + ': ' + r.stderr);
  return r.stdout.trim();
};
const put = (file, text) => { mkdirSync(path.dirname(file), { recursive: true }); writeFileSync(file, text); };

function world(t) {
  const base = mkdtempSync(path.join(os.tmpdir(), 'agenv-ignored-sync-'));
  t.after(() => rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const remote = path.join(base, 'remote.git');
  git(base, 'init', '-q', '--bare', '-b', 'main', remote);
  const profile = path.join(base, 'profile');
  mkdirSync(profile);
  git(profile, 'init', '-q', '-b', 'main');
  for (const [k, v] of [['user.name', 'Tester'], ['user.email', 'tester@example.invalid'], ['commit.gpgsign', 'false'], ['core.autocrlf', 'false']]) git(profile, 'config', k, v);
  put(path.join(profile, '.gitignore'), '*.local*\n');
  put(path.join(profile, 'manifest.json'), '{}\n');
  put(path.join(profile, 'secrets', 'token.json'), '{"invented":"not a real secret"}\n');
  git(profile, 'add', '.gitignore', 'manifest.json', 'secrets/token.json');
  git(profile, 'commit', '-q', '--no-verify', '-m', 'profile');
  git(profile, 'remote', 'add', 'origin', remote);
  git(profile, 'push', '-q', '-u', 'origin', 'main');
  const ledger = 'one ledger\r\nwith CRLF line ends\r\n';
  put(path.join(profile, 'ignored', '.gitignore'), '!*\n');
  put(path.join(profile, 'ignored', '.gitattributes'), '* -text\n');
  put(path.join(profile, 'ignored', 'alpha', 'TODO.local.md'), ledger);
  put(path.join(profile, 'ignored', 'manifest.json'), JSON.stringify({ schemaVersion: 1, files: [{ path: 'alpha/TODO.local.md', class: 'ledger', bytes: Buffer.byteLength(ledger), sha256: sha(ledger) }] }, null, 2) + '\n');
  const runner = path.join(base, 'runner').replaceAll('\\', '/');
  const sync = () => spawnSync(process.execPath, [SCRIPT, '--data-root', profile, '--no-collect', '--host', 'local', '--runner-root', runner], { encoding: 'utf8', windowsHide: true });
  return { base, profile, remote, runner, ledger, sync };
}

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

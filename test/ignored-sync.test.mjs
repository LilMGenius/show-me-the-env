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
const env = {
  ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key))),
  GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_ALLOW_PROTOCOL: 'file', GIT_TERMINAL_PROMPT: '0',
};
const sha = (text) => createHash('sha256').update(text).digest('hex');
const git = (cwd, ...args) => {
  const r = spawnSync('git', args, { cwd, env, encoding: 'utf8', windowsHide: true });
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
  const profileSync = (...args) => spawnSync(process.execPath, [SCRIPT, '--data-root', profile, '--no-collect', ...args], { env, encoding: 'utf8', windowsHide: true });
  const sync = () => profileSync('--host', 'local', '--runner-root', runner);
  return { base, profile, remote, runner, ledger, sync, profileSync };
}

const head = (dir) => git(dir, 'rev-parse', 'HEAD');

test('fetch failure leaves the profile and staged work intact until the upstream returns', (t) => {
  const w = world(t);
  const before = head(w.profile);
  put(path.join(w.profile, 'draft'), 'staged');
  git(w.profile, 'add', 'draft');
  put(path.join(w.profile, 'draft'), 'unstaged');
  git(w.profile, 'remote', 'set-url', 'origin', path.join(w.base, 'unavailable.git'));
  const failed = w.profileSync();
  assert.equal(failed.status, 1, failed.stdout + failed.stderr);
  assert.equal(head(w.profile), before);
  assert.match(failed.stdout, /FAIL profile: .*fetch/i);
  git(w.profile, 'remote', 'set-url', 'origin', w.remote);
  const retry = w.profileSync();
  assert.equal(retry.status, 0, retry.stdout + retry.stderr);
  assert.equal(head(w.profile), head(w.remote));
  assert.equal(git(w.profile, 'show', ':draft'), 'staged');
  assert.equal(readFileSync(path.join(w.profile, 'draft'), 'utf8'), 'unstaged');
  assert.equal(git(w.remote, 'ls-tree', '--name-only', 'main', 'draft'), '');
});

test('a diverged upstream stops before a new profile commit', (t) => {
  const w = world(t);
  git(w.profile, 'commit', '-q', '--allow-empty', '-m', 'other machine');
  git(w.profile, 'push', '-q', 'origin', 'main');
  const upstream = head(w.remote);
  git(w.profile, 'switch', '-q', '-c', 'local', 'HEAD^');
  git(w.profile, 'branch', '--set-upstream-to', 'origin/main');
  git(w.profile, 'commit', '-q', '--allow-empty', '-m', 'local work');
  const before = head(w.profile);
  const result = w.profileSync();
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.equal(head(w.profile), before);
  assert.equal(head(w.remote), upstream);
  assert.match(result.stdout, /FAIL profile: .*fast-forward/i);
});

test('a rejected push is retried without a new commit, even when the next snapshot differs', (t) => {
  const w = world(t);
  git(w.profile, 'remote', 'rename', 'origin', 'store');
  git(w.profile, 'push', '-q', '-u', 'store', 'HEAD:refs/heads/snapshots');
  const main = head(w.remote);
  git(w.profile, 'remote', 'set-url', '--push', 'store', path.join(w.base, 'unavailable.git'));
  const first = w.profileSync();
  assert.equal(first.status, 1, first.stdout + first.stderr);
  const pending = head(w.profile);
  assert.notEqual(pending, main);
  const file = path.join(w.profile, 'ignored', 'manifest.json');
  const manifest = readFileSync(file, 'utf8');
  put(file, manifest + '\n');
  const blocked = w.profileSync();
  assert.equal(blocked.status, 1, blocked.stdout + blocked.stderr);
  assert.equal(head(w.profile), pending, 'a failed retry must not accumulate another local commit');
  put(file, manifest);
  git(w.profile, 'remote', 'set-url', '--push', 'store', w.remote);
  const retry = w.profileSync();
  assert.equal(retry.status, 0, retry.stdout + retry.stderr);
  assert.equal(head(w.profile), pending);
  assert.equal(git(w.remote, 'rev-parse', 'snapshots'), pending);
  assert.equal(head(w.remote), main, 'the configured upstream is the only destination');
});

test('a private commit in the middle of the ahead range blocks publication even if its change was undone', (t) => {
  const w = world(t);
  const remote = head(w.remote);
  const message = ['-m', 'chore(ignored): keep the ignored files this machine holds', '-m', '- 1 path(s) under ignored/, the files its manifest lists'];
  put(path.join(w.profile, 'draft'), 'private');
  git(w.profile, 'add', 'draft');
  git(w.profile, 'commit', '-q', ...message);
  git(w.profile, 'rm', '-q', 'draft');
  git(w.profile, 'commit', '-q', ...message);
  const before = head(w.profile);
  const result = w.profileSync();
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.equal(head(w.profile), before);
  assert.equal(head(w.remote), remote);
  assert.match(result.stdout, /FAIL profile: .*ahead/i);
});

test('a personal commit inside ignored/ is not retried as a generated snapshot', (t) => {
  const w = world(t);
  const remote = head(w.remote);
  git(w.profile, 'add', 'ignored');
  git(w.profile, 'commit', '-q', '-m', 'my own draft');
  const before = head(w.profile);
  const result = w.profileSync();
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.equal(head(w.profile), before);
  assert.equal(head(w.remote), remote);
  assert.match(result.stdout, /FAIL profile: .*ahead/i);
});

test('a fast-forward takes the incoming manifest before deciding whether another snapshot is needed', (t) => {
  const w = world(t);
  const first = w.profileSync();
  assert.equal(first.status, 0, first.stdout + first.stderr);
  const file = path.join(w.profile, 'ignored', 'manifest.json');
  const incoming = readFileSync(file, 'utf8') + '\n';
  put(file, incoming);
  git(w.profile, 'commit', '-q', '-am', 'incoming manifest');
  git(w.profile, 'push', '-q', 'origin', 'main');
  const remote = head(w.remote);
  git(w.profile, 'switch', '-q', '-c', 'behind', 'HEAD^');
  git(w.profile, 'branch', '--set-upstream-to', 'origin/main');
  const result = w.profileSync();
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(head(w.profile), remote);
  assert.equal(head(w.remote), remote);
  assert.equal(readFileSync(file, 'utf8'), incoming);
});

test('without an upstream the snapshot stays local and an unrelated origin receives nothing', (t) => {
  const w = world(t);
  const remote = head(w.remote);
  git(w.profile, 'branch', '--unset-upstream');
  const saved = w.profileSync();
  assert.equal(saved.status, 0, saved.stdout + saved.stderr);
  assert.notEqual(head(w.profile), remote);
  assert.equal(head(w.remote), remote);
  assert.equal(git(w.profile, 'show', 'HEAD:ignored/alpha/TODO.local.md'), w.ledger.trimEnd());
  assert.match(saved.stdout, /no upstream/i);
  const file = path.join(w.profile, 'ignored', 'manifest.json');
  put(file, readFileSync(file, 'utf8') + '\n');
  const second = w.profileSync();
  assert.equal(second.status, 0, second.stdout + second.stderr);
  const pending = head(w.profile);
  assert.equal(git(w.profile, 'rev-list', '--count', remote + '..HEAD'), '2');
  assert.equal(head(w.remote), remote);
  git(w.profile, 'branch', '--set-upstream-to', 'origin/main');
  const retry = w.profileSync();
  assert.equal(retry.status, 0, retry.stdout + retry.stderr);
  assert.equal(head(w.profile), pending);
  assert.equal(head(w.remote), pending);
});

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

// What the ignored file sync commits and pushes to the profile.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { git, head, put, world } from './helpers/ignored-sync.mjs';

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

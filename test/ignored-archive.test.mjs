import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { randomBytes, createHash } from 'node:crypto';
import { main } from '../bin/agenv.mjs';
import { ignoredCommand } from '../src/commands/ignored.mjs';

function fixture(t) {
  const base = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'archive-'));
  const repo = path.join(base, 'work'), profile = path.join(base, 'profile'), vault = path.join(base, 'external');
  const keys = path.join(base, 'keys');
  const env = { ...process.env, GNUPGHOME: keys, GIT_CONFIG_GLOBAL: path.join(base, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1' };
  for (const key of Object.keys(env)) if (/^GIT_(DIR|WORK_TREE|INDEX_FILE|OBJECT_DIRECTORY|COMMON_DIR)$/.test(key)) delete env[key];
  for (const dir of [repo, profile, vault, keys]) fs.mkdirSync(dir, { mode: 0o700 });
  if (process.platform === 'win32') {
    const gitBin = path.dirname(run(base, 'where.exe', 'git').split(/\r?\n/)[0]);
    const key = Object.keys(env).find(k => k.toUpperCase() === 'PATH');
    env[key] += path.delimiter + path.resolve(gitBin, '../usr/bin');
    if (/[\\/]usr[\\/]bin[\\/]gpg.exe$/i.test(run(base, 'where.exe', 'gpg').split(/\r?\n/)[0])) {
      env.GNUPGHOME = run(base, 'cygpath', '-u', keys);
    }
  }
  t.after(() => {
    spawnSync('gpgconf', ['--kill', 'gpg-agent'], { env, windowsHide: true });
    fs.rmSync(base, { recursive: true, force: true, maxRetries: 5 });
  });
  function run(cwd, tool, ...args) {
    const result = spawnSync(tool, args, { cwd, env, encoding: 'utf8', windowsHide: true, timeout: 60_000 });
    assert.equal(result.status, 0, result.stderr ?? result.error?.message);
    return result.stdout.trim();
  }
  const git = (cwd, ...args) => run(cwd, 'git', ...args);
  for (const folder of [repo, profile]) git(folder, 'init', '-q');
  git(profile, 'remote', 'add', 'origin', 'https://github.com/example/private.git');
  fs.writeFileSync(path.join(profile, 'manifest.json'), '{}');
  fs.writeFileSync(path.join(repo, '.gitignore'), '.env\nrecovered.bin\n');
  const data = Buffer.concat([Buffer.from('AGENV_CANARY_synthetic\0'), randomBytes(2 * 1024 * 1024 + 1)]);
  fs.writeFileSync(path.join(repo, '.env'), data);
  const ctx = { env, platform: process.platform, remoteOf: async () => ({ repository: 'example/private', visibility: 'private' }) };
  const go = (options, context = {}) => ignoredCommand({ archive: 'sample', root: [repo], ...(options.external ? {} : { 'data-root': profile }), ...options }, { ...ctx, ...context });
  return { go, git, run, data, profile, base, vault, repo, env };
}

test('an external archive cannot silently override an explicit private profile', async t => {
  const { go, profile, vault } = fixture(t);
  for (const mode of [{ recipient: 'A'.repeat(40) }, { restore: true, sha: '0'.repeat(64) }]) {
    await assert.rejects(go({ ...mode, file: '.env', external: vault, 'data-root': profile }), /--external.*--data-root/);
  }
  assert.deepEqual(fs.readdirSync(vault), []);
  assert.equal(fs.existsSync(path.join(profile, 'archives')), false);
});

test('the archive refuses unverified, unignored and escaping selections without writing', async t => {
  const { go, profile, git, repo } = fixture(t);
  const options = { file: '.env', recipient: 'A'.repeat(40) };
  await assert.rejects(go(options, { remoteOf: async () => ({ visibility: 'public' }) }), /private/);
  await assert.rejects(go({ ...options, file: '.gitignore' }), /ignored/);
  await assert.rejects(go({ ...options, file: '../profile/manifest.json' }), /path/);
  git(profile, 'remote', 'set-url', '--push', 'origin', 'https://github.com/example/other.git');
  await assert.rejects(go(options), /matching fetch and push/);
  git(profile, 'remote', 'set-url', '--push', 'origin', 'https://github.com/example/private.git');
  git(profile, 'lfs', 'install', '--local');
  fs.truncateSync(path.join(repo, '.env'), 50 * 1024 * 1024);
  assert.equal((await go(options)).preview.lfs, true);
  assert.deepEqual(fs.readdirSync(profile).sort(), ['.git', 'manifest.json']);
});

test('a selected binary secret survives an LFS checkout and a separate external restore', async t => {
  const { go, git, run, data, profile, base, vault, repo, env } = fixture(t);
  run(base, 'gpg', '--batch', '--pinentry-mode', 'loopback', '--passphrase', '', '--quick-generate-key', 'Fixture <fixture@example.invalid>', 'rsa2048', 'encr', '1d');
  const recipient = run(base, 'gpg', '--with-colons', '--list-keys').split(/\r?\n/).find(x => x.startsWith('fpr:')).split(':')[9];
  git(profile, 'lfs', 'install', '--local');
  const sha = createHash('sha256').update(data).digest('hex');
  const save = { file: '.env', recipient, lfs: true };
  const preview = await go(save);
  assert.equal(preview.exitCode, 3);
  assert.equal(fs.existsSync(path.join(profile, 'archives')), false);
  assert.equal((await go({ ...save, approve: 'stale' })).exitCode, 3);
  const saved = await go({ ...save, approve: preview.preview.digest });
  assert.equal(saved.exitCode, 0);
  assert.equal(saved.sha256, sha);
  assert.equal(fs.existsSync(path.join(profile, 'ignored')), false);
  const payload = 'archives/sample.lfs.gpg';
  assert.equal(fs.readFileSync(path.join(profile, payload)).includes(Buffer.from('AGENV_CANARY_')), false);
  git(profile, 'add', 'archives', 'manifest.json');
  git(profile, '-c', 'user.name=Fixture', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'archive');
  assert.match(git(profile, 'show', 'HEAD:' + payload), /^version https:\/\/git-lfs.github.com\/spec\/v1\noid sha256:/);
  const replay = path.join(base, 'replay');
  git(base, 'clone', '--no-checkout', '-q', profile, replay);
  git(replay, 'lfs', 'install', '--local');
  git(replay, 'checkout', '-q', 'HEAD');
  git(replay, 'remote', 'set-url', 'origin', 'https://github.com/example/private.git');
  const recover = { 'data-root': replay, file: 'recovered.bin', restore: true, sha };
  const before = await go(recover);
  assert.equal(before.exitCode, 3);
  assert.equal((await go({ ...recover, approve: before.preview.digest })).exitCode, 0);
  const output = path.join(repo, recover.file);
  assert.deepEqual(fs.readFileSync(output), data);
  await assert.rejects(go(recover), /exist/);
  fs.unlinkSync(output);
  const external = { file: '.env', recipient, external: vault };
  const args = ['ignored', '--archive', 'sample', '--root', repo, '--file', '.env', '--external', vault, '--recipient', recipient, '--json'];
  const plan = await main(args, env);
  assert.equal(plan.exitCode, 3, plan.text);
  const approved = await main([...args, '--approve', JSON.parse(plan.text).preview.digest], env);
  assert.equal(approved.exitCode, 0, approved.text);
  const restore = { file: recover.file, restore: true, sha, external: vault };
  const check = await go(restore);
  await go({ ...restore, approve: check.preview.digest });
  assert.deepEqual(fs.readFileSync(output), data);
  fs.unlinkSync(output);
  const damaged = { ...restore, sha: '0'.repeat(64) };
  const mismatch = await go(damaged);
  await assert.rejects(go({ ...damaged, approve: mismatch.preview.digest }), /hash/);
  assert.equal(fs.existsSync(output), false);
});

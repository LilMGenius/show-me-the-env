// A profile repository with an upstream and a runner, which is a folder on this machine (--host local); every value is invented.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const SCRIPT = path.resolve(import.meta.dirname, '../../scripts/ignored-sync.mjs');
export const env = {
  ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key))),
  GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_ALLOW_PROTOCOL: 'file', GIT_TERMINAL_PROMPT: '0',
};
export const sha = (text) => createHash('sha256').update(text).digest('hex');
export const git = (cwd, ...args) => {
  const r = spawnSync('git', args, { cwd, env, encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, 'git ' + args.join(' ') + ': ' + r.stderr);
  return r.stdout.trim();
};
export const put = (file, text) => { mkdirSync(path.dirname(file), { recursive: true }); writeFileSync(file, text); };

export function world(t) {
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

export const head = (dir) => git(dir, 'rev-parse', 'HEAD');

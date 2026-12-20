import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const app = fileURLToPath(new URL('../', import.meta.url));
const cli = path.join(app, 'bin', 'agenv.mjs');
const verifyScript = path.join(app, 'scripts', 'verify.ps1');

test('live verification follows the named profile before and after load', (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'agenv verify profile '));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, 'home');
  const profile = path.join(root, 'my profile');
  const state = path.join(root, 'state');
  const target = path.join(home, 'example.txt');
  mkdirSync(home);
  mkdirSync(path.join(profile, 'configs'), { recursive: true });
  const manifest = path.join(profile, 'manifest.json');
  const env = { ...process.env, HOME: home, USERPROFILE: home, AGENV_DATA_ROOT: profile, AGENV_STATE_ROOT: state, NO_COLOR: '1' };
  const options = { encoding: 'utf8', env, timeout: 30_000, windowsHide: true };
  const verify = () => spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-File', verifyScript, '-Mode', 'Live', '-DataRoot', profile], options);
  const load = (...args) => spawnSync(process.execPath, [cli, 'load', '--data-root', profile, '--state-root', state, '--json', ...args], options);
  const evidence = (result) => result.error?.message ?? result.stdout + result.stderr;

  writeFileSync(manifest, '{}');
  const empty = verify();
  assert.equal(empty.status, 0, evidence(empty));
  assert.match(empty.stdout, /nothing to load/);
  assert.doesNotMatch(empty.stdout, /on PATH:|Repo layout/);
  assert.equal(existsSync(state), false);

  const source = path.join(profile, 'configs', 'example.txt');
  writeFileSync(manifest, JSON.stringify({ files: [{ repo: 'configs/example.txt', live: '{HOME}/example.txt' }] }));
  const missingSource = verify();
  assert.equal(missingSource.status, 1, evidence(missingSource));
  assert.match(missingSource.stdout, /snapshot: configs\/example\.txt/);

  writeFileSync(source, 'selected by this profile\n');
  const drift = verify();
  assert.equal(drift.status, 3, evidence(drift));
  assert.match(drift.stdout, /example\.txt/);
  assert.equal(existsSync(target), false);
  const preview = load();
  assert.equal(preview.status, 3, evidence(preview));
  const applied = load('--approve', JSON.parse(preview.stdout).plan.digest);
  assert.equal(applied.status, 0, evidence(applied));
  assert.deepEqual(readFileSync(target), readFileSync(source));

  const verified = verify();
  assert.equal(verified.status, 0, evidence(verified));
  assert.match(verified.stdout, /nothing to load/);
});

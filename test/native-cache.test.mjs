import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

test('native cache verification distinguishes a missing member from a failed read', (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'agenv-native-cache-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const entry = path.join(root, 'native-main.mjs');
  copyFileSync(new URL('../packaging/native-main.mjs', import.meta.url), entry);
  const payloadDigest = createHash('sha256').update('test payload').digest('hex');
  const dir = path.join(root, 'cache', payloadDigest.slice(0, 16));
  const member = 'bin/agenv.mjs';
  const source = 'process.stdout.write("synthetic CLI")';
  const sha256 = createHash('sha256').update(source).digest('hex');
  writeFileSync(path.join(root, 'payload.json'), JSON.stringify({ payloadDigest, files: { [member]: { sha256 } } }));
  mkdirSync(path.join(dir, 'bin'), { recursive: true });
  const run = () => spawnSync(process.execPath, [entry], {
    encoding: 'utf8', timeout: 10_000, windowsHide: true,
    env: { ...process.env, AGENV_NATIVE_CACHE: path.dirname(dir) },
  });

  const missing = run();
  assert.equal(missing.status, 5, missing.stderr);
  assert.match(missing.stderr, /bin\/agenv\.mjs.*found no file/);

  const file = path.join(dir, member);
  mkdirSync(file);
  const unreadable = run();
  assert.equal(unreadable.status, 5, unreadable.stderr);
  assert.match(unreadable.stderr, /bin\/agenv\.mjs: EISDIR:/);
  assert.doesNotMatch(unreadable.stderr, /found no file|Delete /);

  rmSync(file, { recursive: true });
  writeFileSync(file, 'not the original bytes');
  const altered = run();
  assert.equal(altered.status, 5, altered.stderr);
  assert.match(altered.stderr, /bin\/agenv\.mjs.*found [a-f0-9]{64}/);
  writeFileSync(file, source);
  const verified = run();
  assert.equal(verified.status, 0, verified.stderr);
  assert.equal(verified.stdout, 'synthetic CLI');
});

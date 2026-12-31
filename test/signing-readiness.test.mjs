import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { whichAll } from '../src/adapters.mjs';
import { signingCapability } from '../src/diagnostics.mjs';
import { run } from '../src/runtime.mjs';
import { tmp } from './helpers/inventory.mjs';

test('signing that is required but cannot sign now is reported before any commit', async (t) => {
  const [git] = await whichAll('git');
  const repo = tmp(t, 'sign');
  const config = path.join(repo, 'gitconfig');
  writeFileSync(config, '');
  const env = { ...process.env, GIT_CONFIG_GLOBAL: config, GIT_CONFIG_NOSYSTEM: '1' };
  await run({ executable: git, args: ['init', '-q', repo], env });
  assert.deepEqual(await signingCapability({ git, gpg: null, env, cwd: repo }), { status: 'not-required' });
  await run({ executable: git, args: ['config', 'commit.gpgsign', 'true'], env, cwd: repo });
  assert.equal((await signingCapability({ git, gpg: null, env, cwd: repo })).status, 'unavailable');
  await run({ executable: git, args: ['config', 'user.signingkey', 'ABCDEF0123456789'], env, cwd: repo });
  const failing = await signingCapability({ git, gpg: process.execPath, env, cwd: repo });
  assert.equal(failing.status, 'unavailable');
  assert.equal(failing.key, 'ABCDEF0123456789');
});

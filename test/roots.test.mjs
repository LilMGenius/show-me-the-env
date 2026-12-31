// Where agenv reads from: the application root, the profile's data root and the tokens a profile's paths carry.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expandTokens } from '../src/portable.mjs';
import { selectDataRoot } from '../src/roots.mjs';
import { RuntimeError } from '../src/runtime.mjs';

const code = (c) => (e) => e instanceof RuntimeError && e.code === c;

function tmp(t, label) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'agenv roots ' + label + ' '));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function profile(t) {
  const dir = tmp(t, 'profile');
  writeFileSync(path.join(dir, 'manifest.json'), '{}');
  return dir;
}

test('the data root comes from the flag, else the variable, else the run stops', (t) => {
  const a = profile(t);
  const b = profile(t);
  assert.equal(selectDataRoot({ flag: a, env: { AGENV_DATA_ROOT: b } }), realpathSync(a));
  assert.equal(selectDataRoot({ env: { AGENV_DATA_ROOT: b } }), realpathSync(b));
  assert.throws(() => selectDataRoot({ env: {} }), code('root-missing'));
  assert.throws(() => selectDataRoot({ env: { AGENV_DATA_ROOT: 'relative' } }), code('root-relative'));
  assert.throws(() => selectDataRoot({ flag: path.join(tmp(t, 'x'), 'absent') }), code('root-absent'));
  assert.throws(() => selectDataRoot({ flag: tmp(t, 'empty') }), code('root-not-profile'));
});

test('portable tokens expand from supplied values only', () => {
  assert.equal(expandTokens('{HOME}/.codex/config.toml', { home: 'D:/home dirs/Some One', windows: true }), 'D:\\home dirs\\Some One\\.codex\\config.toml');
  assert.equal(expandTokens('{CLI_PROXY_API_HOME}/config.yaml', { home: '/h', cliProxyApiHome: '/opt/cpa', windows: false }), '/opt/cpa/config.yaml');
  assert.throws(() => expandTokens('{CLI_PROXY_API_HOME}', { home: '/h', windows: false }), code('token-unresolved'));
});

// Where agenv reads from: the application root, the profile's data root and the tokens a profile's paths carry.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expandTokens } from '../src/portable.mjs';
import { createRuntime, selectDataRoot, uniqueRoots } from '../src/roots.mjs';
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

test('roots are explicit absolute directories', (t) => {
  assert.throws(() => createRuntime({}), code('root-missing'));
  assert.throws(() => createRuntime({ applicationRoot: 'relative/app' }), code('root-relative'));
  assert.throws(() => createRuntime({ applicationRoot: path.join(tmp(t, 'x'), 'absent') }), code('root-absent'));
  assert.throws(() => createRuntime({ applicationRoot: tmp(t, 'app') }).profilePath('manifest.json'), code('root-missing'));
});

test('the working directory and home never change the selected resource, spaces included', (t) => {
  const app = tmp(t, 'app');
  const data = profile(t);
  const rt = createRuntime({ applicationRoot: app, dataRoot: data });
  const before = [rt.resource('schemas/profile.schema.json'), rt.profilePath('configs/codex/config.toml')];
  const cwd = process.cwd();
  const saved = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
  try {
    process.chdir(tmp(t, 'elsewhere'));
    process.env.HOME = process.env.USERPROFILE = tmp(t, 'other home');
    const again = createRuntime({ applicationRoot: app, dataRoot: data });
    assert.deepEqual([again.resource('schemas/profile.schema.json'), again.profilePath('configs/codex/config.toml')], before);
  } finally {
    process.chdir(cwd);
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
  assert.ok(before[0].startsWith(rt.applicationRoot) && before[0].includes(' '));
});

test('a resource path cannot leave its root', (t) => {
  const rt = createRuntime({ applicationRoot: tmp(t, 'app'), dataRoot: profile(t) });
  for (const bad of ['../outside', 'a/../../outside', '/etc/passwd', 'C:/Windows', '', '.']) {
    assert.throws(() => rt.resource(bad), code('path-escape'), bad);
    assert.throws(() => rt.profilePath(bad), code('path-escape'), bad);
  }
});

test('the data root comes from the flag, else the variable, else the run stops', (t) => {
  const a = profile(t);
  const b = profile(t);
  const real = (d) => createRuntime({ applicationRoot: d }).applicationRoot;
  assert.equal(selectDataRoot({ flag: a, env: { AGENV_DATA_ROOT: b } }), real(a));
  assert.equal(selectDataRoot({ env: { AGENV_DATA_ROOT: b } }), real(b));
  assert.throws(() => selectDataRoot({ env: {} }), code('root-missing'));
  assert.throws(() => selectDataRoot({ env: { AGENV_DATA_ROOT: 'relative' } }), code('root-relative'));
  assert.throws(() => selectDataRoot({ flag: tmp(t, 'empty') }), code('root-not-profile'));
});

test('one directory named twice, through a link or another spelling, is kept once', (t) => {
  const a = profile(t);
  const b = profile(t);
  const link = path.join(tmp(t, 'links'), 'alias');
  symlinkSync(a, link, 'junction');
  const real = (d) => createRuntime({ applicationRoot: d }).applicationRoot;
  assert.deepEqual(uniqueRoots([a, link, a + path.sep, b]), [real(a), real(b)]);
});

test('portable tokens expand from supplied values only', () => {
  assert.equal(expandTokens('{HOME}/.codex/config.toml', { home: 'D:/home dirs/Some One', windows: true }), 'D:\\home dirs\\Some One\\.codex\\config.toml');
  assert.equal(expandTokens('{CLI_PROXY_API_HOME}/config.yaml', { home: '/h', cliProxyApiHome: '/opt/cpa', windows: false }), '/opt/cpa/config.yaml');
  assert.throws(() => expandTokens('{CLI_PROXY_API_HOME}', { home: '/h', windows: false }), code('token-unresolved'));
});

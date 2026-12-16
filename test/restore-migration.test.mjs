// Two machines with different local state. Every program and profile lives in the fixture.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { planLists, readLists } from '../src/lists.mjs';

function machine(t) {
  const home = mkdtempSync(path.join(os.tmpdir(), 'agenv-migration-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const env = { HOME: home, USERPROFILE: home, LOCALAPPDATA: home, PATH: '', CODEX_HOME: path.join(home, '.codex') };
  return { home, env, platform: process.platform, arch: process.arch };
}

function put(file, value) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value));
}

function chrome(t, profiles) {
  const ctx = { ...machine(t), platform: 'win32' };
  const root = path.join(ctx.home, 'Google', 'Chrome', 'User Data');
  put(path.join(root, 'Local State'), { profile: { info_cache: profiles } });
  put(path.join(root, 'Default', 'Secure Preferences'), { extensions: { settings: { aaa: { manifest: { name: 'New label' } } } } });
  return ctx;
}

const extensions = { chromeExtensions: { profile: 'Work', list: ['aaa Reader', 'bbb Notes'] } };
test('Chrome load recognizes a renamed extension by id and prefers the named profile', async (t) => {
  const ctx = chrome(t, { Default: { name: 'Work' }, Other: { name: 'Elsewhere', gaia_id: '7' } });
  const { desired } = await planLists({ profile: extensions, ctx });
  assert.deepEqual(desired.map((d) => d.inputs.item), ['bbb Notes']);
});

test('Chrome load can read the only signed-in destination after a rename without redirecting save', async (t) => {
  const ctx = chrome(t, { Default: { name: 'Desk', user_name: 'fixture' }, Other: { name: 'Local' } });
  const { desired, report } = await planLists({ profile: extensions, ctx });
  assert.deepEqual(desired.map((d) => [d.inputs.item, d.block.code]), [['bbb Notes', 'person-step']]);
  assert.match(desired[0].block.reason, /Default/);
  assert.doesNotMatch(JSON.stringify({ desired, report }), /fixture/);
  assert.deepEqual((await readLists({ profile: extensions, ctx })).values, {});
});

test('Chrome never guesses between profiles or saves missing preferences as an empty list', async (t) => {
  for (const profiles of [{ Default: { name: 'Local' } }, { Default: { gaia_id: '1' }, Other: { gaia_id: '2' } },
    { Default: { name: 'Work' }, Other: { name: 'Work' } }, { Other: { name: 'Work' } }]) {
    const ctx = chrome(t, profiles);
    assert.equal((await planLists({ profile: extensions, ctx })).desired[0].block.code, 'list-unreadable');
    assert.deepEqual((await readLists({ profile: extensions, ctx })).values, {});
  }
});

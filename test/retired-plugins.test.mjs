// agenv load removes the plugin hook repair shipped as before it became part of agenv's own plugin
// (CASE-42). The earlier names come from src/hooks/retired.mjs, the one module that spells them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { RETIRED_PLUGINS } from '../src/hooks/retired.mjs';
import { findRetiredPlugins } from '../src/retired-plugins.mjs';
import { run } from '../src/runtime.mjs';
import { machine } from './fixtures/fake-hook-repair.mjs';

const bin = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'agenv.mjs');
const { marketplace, plugin } = RETIRED_PLUGINS[0];
const id = plugin + '@' + marketplace;

function tmp(t, label) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'agenv-retired-' + label + '-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// A machine whose two hosts still hold the earlier plugin, with stand-in host CLIs that log what
// they are asked, and a profile that has nothing to do with it.
function world(t) {
  const home = tmp(t, 'home');
  const dataRoot = tmp(t, 'data');
  writeFileSync(path.join(dataRoot, 'manifest.json'), JSON.stringify({ files: [], dirs: [] }));
  const m = machine(home);
  const caches = ['.claude', '.codex'].map((host) => path.join(home, host, 'plugins', 'cache', marketplace, plugin, '1.18.0'));
  for (const cache of caches) {
    mkdirSync(path.join(cache, 'bin'), { recursive: true });
    writeFileSync(path.join(cache, 'bin', 'cli.mjs'), 'x');
  }
  const env = { ...m.env, HOME: home, USERPROFILE: home, AGENV_STATE_ROOT: path.join(home, 'state') };
  for (const own of ['AGENV_DATA_ROOT', 'CLAUDE_CONFIG_DIR', 'CODEX_HOME']) delete env[own];
  const agenv = async (...args) => {
    const r = await run({ executable: process.execPath, args: [bin, ...args, '--json'], env, timeoutMs: 120_000 });
    return { exit: r.exit, json: JSON.parse(r.stdout.text) };
  };
  return { home, dataRoot, caches, agenv, calls: m.calls, env };
}

test('load plans the earlier plugin of each host for removal, applies it with the host commands, then has nothing to do', async (t) => {
  const w = world(t);
  const plan = await w.agenv('load', '--data-root', w.dataRoot);
  assert.equal(plan.exit, 3, 'the earlier plugin is a planned change');
  assert.deepEqual(plan.json.plan.actions.map((a) => [a.operation, a.target]).sort(), [['uninstall', id], ['uninstall', id]]);
  for (const cache of w.caches) assert.ok(existsSync(cache), 'planning removes nothing');

  const applied = await w.agenv('load', '--data-root', w.dataRoot, '--approve', plan.json.plan.digest);
  assert.equal(applied.exit, 0, JSON.stringify(applied.json));
  for (const cache of w.caches) assert.ok(!existsSync(path.dirname(path.dirname(cache))), 'the cache of ' + marketplace + ' is gone');
  const asked = w.calls().map((c) => c.join(' '));
  assert.ok(asked.includes('claude plugin uninstall ' + id), asked.join('\n'));
  assert.ok(asked.includes('claude plugin marketplace remove ' + marketplace), asked.join('\n'));
  assert.ok(asked.includes('codex plugin remove ' + id), asked.join('\n'));
  assert.ok(asked.includes('codex plugin marketplace remove ' + marketplace), asked.join('\n'));

  const again = await w.agenv('load', '--data-root', w.dataRoot);
  assert.equal(again.exit, 0);
  assert.deepEqual(again.json.plan.actions, []);
});

test('a machine without the earlier plugin, or with only another marketplace, plans nothing', async (t) => {
  const home = tmp(t, 'clean');
  assert.deepEqual(findRetiredPlugins({ home, env: {} }), []);
  mkdirSync(path.join(home, '.claude', 'plugins', 'cache', 'show-me-the-env', 'agenv', '1.0.0'), { recursive: true });
  assert.deepEqual(findRetiredPlugins({ home, env: {} }), [], 'the plugin that carries hook repair now is not the earlier one');
});

test('an install only the host registry still lists is found too', async (t) => {
  const home = tmp(t, 'registry');
  mkdirSync(path.join(home, '.codex'), { recursive: true });
  writeFileSync(path.join(home, '.codex', 'config.toml'), '[plugins."' + id + '"]\nenabled = true\n');
  assert.deepEqual(findRetiredPlugins({ home, env: {} }).map((r) => [r.host, r.id, r.cached]), [['codex', id, false]]);
});

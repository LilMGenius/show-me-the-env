// The WSL package as a pinned tool: a load installs it without a distribution or updates it, each through one elevated
// change, and a pin is the version to reach, since neither command takes one. wsl --version and the elevated change are
// stand-ins (ctx.wslVersion, ctx.windowsHost), so no test starts wsl.exe.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { adapters } from '../adapters/wsl/adapter.mjs';
import { load } from '../src/commands/load.mjs';
import { openJournal } from '../src/journal.mjs';
import { planOperation } from '../src/lifecycle.mjs';

// newest is what either command brings, or null when it leaves WSL as it was.
function machine(t, { version, pin, newest = '3.1.0.0', restart = false, reason = null }) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'agenv-wsl-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const [home, dataRoot, stateRoot] = ['home', 'data', 'state'].map((d) => path.join(root, d));
  mkdirSync(home);
  mkdirSync(dataRoot);
  writeFileSync(path.join(dataRoot, 'manifest.json'), JSON.stringify({ files: [], dirs: [], tools: [{ id: 'wsl', version: pin }] }));
  const changes = [];
  const ctx = {
    wslVersion: async () => (version ? { exit: 0, stdout: { text: 'WSL version: ' + version } } : { exit: 1, stdout: { text: 'Usage: wsl.exe [Argument]' } }),
    windowsHost: { async apply(names) { changes.push(names); version = newest ?? version; return Object.fromEntries(names.map((n) => [n, { reason, restart }])); } },
  };
  let journal = null;
  const m = { home, stateRoot, platform: 'win32', arch: 'x64', env: { PATH: '', HOME: home, USERPROFILE: home }, ctx, journal: () => (journal ??= openJournal({ stateRoot, home })) };
  return { changes, load: (values = {}) => load({ 'data-root': dataRoot, ...values }, m) };
}
const applied = async (m) => m.load({ approve: (await m.load()).plan.digest });

test('a load installs a missing WSL without a distribution and names the restart it needs', async (t) => {
  const m = machine(t, { version: null, pin: '3.0.0.0', restart: true });
  const preview = await m.load();
  assert.deepEqual(preview.plan.actions.map((a) => [a.operation, a.target, a.requires]), [['install', 'wsl 3.0.0.0', 'consent']]);
  assert.deepEqual(m.changes, []);
  const done = await m.load({ approve: preview.plan.digest });
  assert.equal(done.exitCode, 0, done.lines.join('\n'));
  assert.deepEqual(m.changes, [['wsl-install']]);
  assert.deepEqual(done.restartNeeded, ['wsl']);
  assert.equal((await m.load()).status, 'satisfied');
});

test('a load updates a WSL older than the pin and leaves one at or above it', async (t) => {
  const old = machine(t, { version: '2.9.0.0', pin: '2.10.1.0' });
  const done = await applied(old);
  assert.equal(done.exitCode, 0, done.lines.join('\n'));
  assert.deepEqual(old.changes, [['wsl-update']]);
  for (const version of ['2.10.1.0', '2.10.2.0', '3.0.0.0']) assert.equal((await machine(t, { version, pin: '2.10.1.0' }).load()).status, 'satisfied', version);
});

test('a change that leaves WSL missing or below the pin fails with the version and the reason', async (t) => {
  const missing = await applied(machine(t, { version: null, pin: '3.0.0.0', newest: null, reason: 'wsl.exe exited 1. No network' }));
  assert.equal(missing.exitCode, 5);
  assert.match(missing.results[0].summary, /WSL does not answer wsl --version, where the profile pins 3\.0\.0\.0: wsl\.exe exited 1\. No network/);
  const below = await applied(machine(t, { version: '2.0.0.0', pin: '9.0.0.0' }));
  assert.match(below.results[0].summary, /WSL is at 3\.1\.0\.0, where the profile pins 9\.0\.0\.0/);
});

test('agenv never installs a distribution, stops WSL or removes it', () => {
  const [wsl] = adapters;
  const ctx = { platform: 'win32', env: { SystemRoot: 'C:\\Windows' } };
  const args = (operation) => planOperation(wsl, operation, ctx, { version: '3.0.0.0' }).steps.map((s) => s.run.slice(1));
  assert.deepEqual(args('install'), [['--install', '--no-distribution']]);
  assert.deepEqual(args('update'), [['--update']]);
  assert.equal(planOperation(wsl, 'uninstall', ctx).status, 'needs-consent');
  assert.equal(planOperation(wsl, 'service', ctx).status, 'unsupported');
  for (const platform of ['darwin', 'linux']) assert.equal(planOperation(wsl, 'install', { platform }).status, 'unsupported');
});

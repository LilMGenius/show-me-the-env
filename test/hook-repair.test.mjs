import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs, { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRegistry } from '../src/adapters.mjs';
import { load } from '../src/commands/load.mjs';
import { openJournal } from '../src/journal.mjs';
import { builtinRegistry, loadSupport, supportCell } from '../src/inventory.mjs';
import { applyOperation } from '../src/lifecycle-apply.mjs';
import { declarationFor, preflight } from '../src/lifecycle.mjs';
import { planTools } from '../src/tool-plan.mjs';
import { CLI, NOT_WINDOWS, SHIPPED, activation, activationSteps, parseStatus } from '../adapters/hook-repair/adapter.mjs';
import { RETIRED_PLUGINS } from '../src/hooks/retired.mjs';
import { VERSION, machine as fakeMachine } from './fixtures/fake-hook-repair.mjs';

// The plugin hook repair shipped as before it became part of agenv's own plugin.
const EARLIER = RETIRED_PLUGINS[0];
const EARLIER_ID = EARLIER.plugin + '@' + EARLIER.marketplace;

const win = process.platform === 'win32';
function tmp(t, label) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'agenv-wh-' + label + '-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
const machine = (t, extra) => fakeMachine(tmp(t, 'home'), extra);

test('a saved enabled plugin alone plans the watcher without installing plugins or changing the profile', async (t) => {
  const m = machine(t);
  const dataRoot = tmp(t, 'profile');
  const file = path.join(dataRoot, 'manifest.json');
  const profile = JSON.stringify({ files: [], dirs: [], tools: [], codexPlugins: { enabled: ['agenv@show-me-the-env'] } });
  writeFileSync(file, profile);
  const stateRoot = path.join(m.home, 'state');
  let journal;
  const starts = [];
  const cmd = {
    ...m.ctx, platform: 'win32', stateRoot, env: { ...m.env, HOME: m.home, USERPROFILE: m.home },
    journal: () => (journal ??= openJournal({ home: m.home, stateRoot })),
    toolCtx: { hookRepairCli: m.cli, hookWatcher: {
      own: (h) => h === m.home,
      current: () => starts.length === 1,
      install: async (_node, hosts) => { starts.push(hosts); return { exitCode: 0, text: 'watching' }; },
    } },
  };
  const preview = () => load({ 'data-root': dataRoot }, cmd);
  const isolated = await load({ 'data-root': dataRoot }, { ...cmd, env: { ...cmd.env, CODEX_HOME: path.join(m.home, 'sandbox') } });
  assert.deepEqual(isolated.plan.actions, []);
  const otherOS = await load({ 'data-root': dataRoot }, { ...cmd, platform: 'linux' });
  assert.deepEqual(otherOS.plan.actions, []);
  writeFileSync(file, JSON.stringify({ files: [], dirs: [], tools: [], codexPlugins: { enabled: ['example@other'] } }));
  assert.deepEqual((await preview()).plan.actions, []);
  writeFileSync(file, profile);
  const plan = await preview();
  assert.deepEqual(plan.plan.actions.map((a) => [a.adapterId, a.operation]), [['hook-repair', 'configure']]);
  assert.deepEqual(starts, []);
  const done = await load({ 'data-root': dataRoot, approve: plan.plan.digest }, cmd);
  assert.equal(done.exitCode, 0, done.lines.join('\n'));
  assert.deepEqual(starts, [['codex']]);
  assert.deepEqual(m.calls(), []);
  assert.equal(fs.readFileSync(file, 'utf8'), profile);
  assert.deepEqual((await preview()).plan.actions, []);
});

test('an enabled plugin still needs a running watcher and a failed handoff cannot verify', async (t) => {
  const m = machine(t);
  const real = await builtinRegistry();
  const adapter = real.get('hook-repair');
  const inputs = { hosts: ['codex'] };
  const route = declarationFor(adapter, 'configure', 'win32');
  const enabled = { installed: true, activated: { codex: true } };
  const calls = [];
  let healthy = false;
  const ctx = {
    ...m.ctx, platform: 'win32',
    env: { ...m.env, HOME: m.home, USERPROFILE: m.home },
    hookWatcher: {
      own: (home) => home === m.home,
      current: () => healthy,
      install: async (_node, hosts) => { calls.push(hosts); return { exitCode: 0, text: 'started' }; },
    },
  };
  assert.equal(await route.satisfied(enabled, inputs, ctx), false);
  assert.equal(await route.satisfied(enabled, inputs, { ...ctx, home: path.join(m.home, 'other') }), true);
  assert.equal(await route.satisfied(enabled, {}, ctx), true);
  assert.equal(await route.satisfied(enabled, inputs, { ...ctx, env: { ...ctx.env, CODEX_HOME: m.home } }), true);
  fs.mkdirSync(path.join(m.home, '.codex'));
  writeFileSync(path.join(m.home, '.codex', 'config.toml'), '[plugins."agenv@show-me-the-env"]\nenabled = true\n');
  const registry = createRegistry([adapter, real.get('node')]);
  const profile = { tools: [{ id: 'hook-repair', version: VERSION }], settings: { 'hook-repair': inputs } };
  const plan = () => planTools({ registry, profile, inventory: null, ctx });
  assert.deepEqual((await plan()).map((entry) => entry.operation), ['configure']);
  const result = await applyOperation(adapter, 'configure', ctx, inputs, { observation: enabled });
  assert.equal(result.status, 'failed');
  assert.equal(result.code, 'postcondition');
  assert.deepEqual(calls, [['codex']]);
  assert.deepEqual(m.calls(), []);
  const denied = { ...ctx, hookWatcher: { ...ctx.hookWatcher, install: async () => ({
    exitCode: 3, code: 'watch-retirement-pending', text: 'replacement is watching, earlier task still registered',
  }) } };
  const pending = await applyOperation(adapter, 'configure', denied, inputs, { observation: enabled });
  assert.equal(pending.code, 'watch-retirement-pending');
  assert.match(pending.summary, /replacement is watching/);
  healthy = true;
  assert.deepEqual(await plan(), []);
});

test('a profile without hook repair never plans it, and one that selects it installs nothing from npm and activates no host', async (t) => {
  const m = machine(t);
  const real = await builtinRegistry();
  const registry = createRegistry(['hook-repair', 'node', 'git', 'claude-code', 'codex'].map((id) => real.get(id)));
  const ctx = { ...m.ctx, platform: 'win32' };
  const none = await planTools({ registry, profile: { tools: [{ id: 'git', version: '2.47.1' }] }, inventory: null, ctx });
  assert.ok(!none.some((e) => e.id === 'hook-repair'));
  const carried = await planTools({ registry, profile: { tools: [{ id: 'hook-repair', version: VERSION }] }, inventory: null, ctx });
  assert.deepEqual(carried, [], 'the release agenv carries is the one pinned: nothing to install, update or activate');
  const earlier = await planTools({ registry, profile: { tools: [{ id: 'hook-repair', version: '1.14.0' }] }, inventory: null, ctx });
  assert.deepEqual(earlier, [], 'a profile made with an earlier agenv is met by the one that runs');
  const other = await planTools({ registry, profile: { tools: [{ id: 'hook-repair', version: '1.19.0' }] }, inventory: null, ctx });
  assert.deepEqual(other.map((e) => [e.id, e.operation, e.preflight?.blocked?.code]), [['hook-repair', 'update', 'not-applicable']], 'a release newer than this agenv carries is reported, not fetched');
  assert.equal(other[0].preflight.blocked.reason, SHIPPED);
});

test('on macOS and Linux every hook repair operation is unsupported with the project reason', async (t) => {
  const wh = (await builtinRegistry()).get('hook-repair');
  for (const platform of ['darwin', 'linux']) for (const op of ['install', 'update', 'configure', 'repair', 'uninstall']) {
    const pf = await preflight(wh, op, { ...machine(t).ctx, platform }, { version: VERSION }, { installed: false });
    assert.deepEqual([pf.blocked?.status, pf.blocked?.reason], ['unsupported', NOT_WINDOWS], platform + ' ' + op);
  }
});

test('hook repair ships inside agenv: install and update are not applicable on Windows, and detection reads the CLI agenv carries', async (t) => {
  const m = machine(t);
  const wh = (await builtinRegistry()).get('hook-repair');
  for (const op of ['install', 'update']) {
    const pf = await preflight(wh, op, { ...m.ctx, platform: 'win32' }, { version: VERSION }, { installed: false });
    assert.deepEqual([pf.blocked?.code, pf.blocked?.reason], ['not-applicable', SHIPPED], op);
  }
  const seen = await wh.detect({ ...m.ctx, platform: 'win32' });
  assert.deepEqual([seen.installed, seen.executable, seen.route.manager, seen.route.path, seen.route.version, seen.hosts.claude.healthy, seen.hosts.codex.healthy], [true, true, 'agenv', m.cli, VERSION, true, true]);
  const shipped = await wh.detect({ home: m.home, env: {}, platform: 'linux' });
  const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.deepEqual([shipped.installed, shipped.route.path, shipped.route.version], [true, CLI, pkg.version], 'with no stand-in named, detection reads the version of the package hook repair ships in');
  assert.ok(pkg.files.includes('src/') && pkg.files.includes('adapters/'), 'the npm package carries the CLI and the adapter that starts it');
});

test('activation registers the plugin only with the hosts named, from this repository on both hosts, and repair runs the CLI agenv carries', { skip: !win && 'hook repair activates and repairs on Windows only' }, async (t) => {
  assert.deepEqual(activationSteps(['codex']).map((s) => s.run.join(' ')), ['codex plugin marketplace add LilMGenius/show-me-the-env', 'codex plugin add agenv@show-me-the-env']);
  assert.throws(() => activationSteps(['cursor']), /claude and codex only/);
  const m = machine(t);
  const wh = (await builtinRegistry()).get('hook-repair');
  const nobody = await applyOperation(wh, 'configure', m.ctx, { version: VERSION }, { observation: { installed: true } });
  assert.equal(nobody.status, 'satisfied');
  assert.deepEqual(m.calls(), [], 'declined activation registers nothing');
  await applyOperation(wh, 'configure', m.ctx, { version: VERSION, hosts: ['claude'] }, { observation: { installed: true } });
  assert.deepEqual(m.calls().map((c) => c.join(' ')), ['claude plugin marketplace add LilMGenius/show-me-the-env', 'claude plugin install agenv@show-me-the-env']);
  writeFileSync(m.env.FAKE_HOOKS_STATE, 'broken');
  const fixed = await applyOperation(wh, 'repair', m.ctx, {}, { observation: { installed: true } });
  assert.equal(fixed.status, 'changed', fixed.summary);
  assert.ok(m.calls().some((c) => c.join(' ') === 'hooks patch claude codex'));
  assert.deepEqual(fixed.records.map((r) => [r.executable, r.args[0]]), [[process.execPath, m.cli]], 'the CLI agenv carries, under the Node agenv runs on');
  const stuck = machine(t, { FAKE_PATCH_FAILS: '1' });
  writeFileSync(stuck.env.FAKE_HOOKS_STATE, 'broken');
  const still = await applyOperation(wh, 'repair', stuck.ctx, {}, { observation: { installed: true } });
  assert.equal(still.status, 'failed', 'a repair that leaves a host unhealthy is not a success');
});

test('a host counts as activated only by the current plugin, since a load removes one enabled under an earlier name', (t) => {
  const home = tmp(t, 'activation');
  assert.deepEqual(activation({ home, env: {} }), { claude: false, codex: false }, 'no settings: nothing enabled');
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  fs.mkdirSync(path.join(home, '.codex'), { recursive: true });
  writeFileSync(path.join(home, '.claude', 'settings.json'), JSON.stringify({ enabledPlugins: { [EARLIER_ID]: true } }));
  writeFileSync(path.join(home, '.codex', 'config.toml'), '[plugins."agenv@show-me-the-env"]\nenabled = true\n');
  assert.deepEqual(activation({ home, env: {} }), { claude: false, codex: true });
  writeFileSync(path.join(home, '.claude', 'settings.json'), JSON.stringify({ enabledPlugins: { 'agenv@show-me-the-env': false, ['other@' + EARLIER.marketplace]: true } }));
  writeFileSync(path.join(home, '.codex', 'config.toml'), '[plugins."' + EARLIER_ID + '"]\nenabled = false\n');
  assert.deepEqual(activation({ home, env: {} }), { claude: false, codex: false }, 'a disabled entry or another plugin is not this one switched on');
});

test('status is read per host', () => {
  assert.deepEqual(parseStatus('# Claude Code - 5 hook file(s) scanned\n  healthy - every hook\n\n# Codex - 52 hook file(s) scanned\n  2 hook(s) need repair\n'), { claude: { healthy: true }, codex: { healthy: false } });
});

test('every hook repair cell is explicit and agrees with what the adapter declares', async () => {
  const support = loadSupport();
  const wh = (await builtinRegistry()).get('hook-repair');
  for (const os of support.os) for (const arch of support.arch) for (const operation of support.operations) {
    assert.ok(support.cells.some((c) => c.adapter === 'hook-repair' && [os, '*'].includes(c.os) && [arch, '*'].includes(c.arch) && c.operation === operation), [os, arch, operation].join(' '));
    if (operation === 'detect') continue;
    const cell = supportCell(support, { adapter: 'hook-repair', os, arch, operation });
    assert.equal(['unsupported', 'not-applicable'].includes(cell.status), !declarationFor(wh, operation, { windows: 'win32', macos: 'darwin', linux: 'linux' }[os]).supported, [os, operation].join(' '));
  }
});


// A test run inside a Codex session inherits that session's CODEX_HOME; the fake machine's own home must still be the one read.
test('settings a profile gives hook repair become one configure action, and none once applied', { skip: !win && 'hook repair activates on Windows only' }, async (t) => {
  const outer = process.env.CODEX_HOME;
  process.env.CODEX_HOME = tmp(t, 'outer-codex-home');
  try {
    const m = machine(t);
    const real = await builtinRegistry();
    const registry = createRegistry(['hook-repair', 'node'].map((id) => real.get(id)));
    const profile = { tools: [{ id: 'hook-repair', version: VERSION }], settings: { 'hook-repair': { hosts: ['codex'] } } };
    const first = await planTools({ registry, profile, inventory: null, ctx: m.ctx });
    assert.deepEqual(first.map((e) => [e.id, e.operation, e.after]), [['hook-repair', 'configure', []]]);
    const { planLoad } = await import('../src/profiles/load.mjs');
    const planned = planLoad({ dataRoot: m.home, profile: { ...profile, files: [], dirs: [] }, home: m.home, platform: 'win32', toolPlan: first, support: loadSupport() });
    const configure = planned.plan.actions.find((a) => a.action.operation === 'configure');
    assert.deepEqual([configure.dependsOn ?? [], configure.action.inputs], [[], { hosts: ['codex'], version: VERSION }]);
    const wh = real.get('hook-repair');
    const done = await applyOperation(wh, 'configure', m.ctx, { version: VERSION, hosts: ['codex'] }, { observation: { installed: true } });
    assert.equal(done.status, 'changed', done.summary);
    const again = await planTools({ registry, profile, inventory: null, ctx: m.ctx });
    assert.deepEqual(again.map((e) => e.operation), [], 'activated: nothing to plan');
    const noSettings = await planTools({ registry, profile: { tools: profile.tools }, inventory: null, ctx: m.ctx });
    assert.deepEqual(noSettings, [], 'without settings nothing is activated');
  } finally {
    if (outer === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = outer;
  }
});


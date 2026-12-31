// agenv load removes the plugin hook repair shipped as before it became part of agenv's own plugin
// (CASE-42). The earlier names come from src/hooks/retired.mjs, the one module that spells them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { RETIRED_PLUGINS } from '../src/hooks/retired.mjs';
import { CODEX_CONFIG, codexSettings } from '../src/profiles/codex.mjs';
import { findRetiredPlugins } from '../src/retired-plugins.mjs';
import { run } from '../src/runtime.mjs';
import { machine } from './fixtures/fake-hook-repair.mjs';
import { fakeCommand } from './fixtures/fake-manager.mjs';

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

// Claude Code keeping its plugins and marketplaces where the real one does, so what a load leaves is read
// from the host's own files. FAKE_DENY refuses an uninstall the way a locked registry does.
const CLAUDE = String.raw`
const fs = require('fs'), path = require('path');
const [, verb, ...rest] = process.argv.slice(2);
const dir = path.join(process.env.FAKE_HOME, '.claude', 'plugins');
const at = (n) => path.join(dir, n);
const read = (n, none) => { try { return JSON.parse(fs.readFileSync(at(n), 'utf8')); } catch { return none; } };
const write = (n, v) => { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(at(n), JSON.stringify(v)); };
const reg = read('installed_plugins.json', { version: 2, plugins: {} });
const markets = read('known_marketplaces.json', {});
if (verb === 'list') console.log(JSON.stringify(Object.keys(reg.plugins).map((id) => ({ id }))));
else if (verb === 'install') { reg.plugins[rest[0]] = [{ version: '1.0.0' }]; write('installed_plugins.json', reg); }
else if (verb === 'uninstall') { if (process.env.FAKE_DENY) { console.error('registry is locked'); process.exit(1); } delete reg.plugins[rest[0]]; write('installed_plugins.json', reg); }
else if (verb === 'marketplace' && rest[0] === 'list') console.log(JSON.stringify(Object.keys(markets).map((name) => ({ name }))));
else if (verb === 'marketplace' && rest[0] === 'add') { markets[rest[1].split('/').pop()] = {}; write('known_marketplaces.json', markets); }
else if (verb === 'marketplace' && rest[0] === 'remove') { delete markets[rest[1]]; write('known_marketplaces.json', markets); }
`;
const CURRENT = 'agenv@show-me-the-env';
const RENAMED = 'show-me-the-env@show-me-the-env';

// A profile saved while every name the plugin has had was in use, on a home holding the given plugins.
function claudeWorld(t, installed = []) {
  const home = tmp(t, 'claude');
  const dataRoot = tmp(t, 'profile');
  const plugins = path.join(home, '.claude', 'plugins');
  const cache = (pluginId) => path.join(plugins, 'cache', pluginId.split('@')[1], pluginId.split('@')[0], '1.0.0');
  for (const one of installed) { mkdirSync(cache(one), { recursive: true }); writeFileSync(path.join(cache(one), 'plugin.txt'), one); }
  mkdirSync(plugins, { recursive: true });
  writeFileSync(path.join(plugins, 'installed_plugins.json'), JSON.stringify({ version: 2, plugins: Object.fromEntries(installed.map((one) => [one, [{ version: '1.0.0' }]])) }));
  writeFileSync(path.join(plugins, 'known_marketplaces.json'), JSON.stringify(Object.fromEntries(installed.map((one) => [one.split('@')[1], {}]))));
  const market = (name) => ({ source: { source: 'github', repo: 'example/' + name } });
  const settings = { enabledPlugins: { [id]: true, [RENAMED]: true, [CURRENT]: true }, extraKnownMarketplaces: { [marketplace]: market(marketplace), 'show-me-the-env': market('show-me-the-env') }, theme: 'dark' };
  mkdirSync(path.join(dataRoot, 'configs', 'claude'), { recursive: true });
  writeFileSync(path.join(dataRoot, 'configs', 'claude', 'settings.json'), JSON.stringify(settings, null, 2));
  writeFileSync(path.join(dataRoot, 'manifest.json'), JSON.stringify({
    files: [{ repo: 'configs/claude/settings.json', live: '{HOME}/.claude/settings.json' }], dirs: [],
    claudePlugins: { marketplaces: { [marketplace]: 'github:example/' + marketplace, 'show-me-the-env': 'github:example/show-me-the-env' }, enabled: [id, RENAMED, CURRENT] },
  }));
  const m = machine(home);
  fakeCommand(path.join(home, 'tools'), 'claude', CLAUDE);
  const env = { ...m.env, HOME: home, USERPROFILE: home, AGENV_STATE_ROOT: path.join(home, 'state') };
  const agenv = async (args, extra = {}) => {
    const r = await run({ executable: process.execPath, args: [bin, ...args, '--data-root', dataRoot, '--json'], env: { ...env, ...extra }, timeoutMs: 120_000 });
    return { exit: r.exit, json: JSON.parse(r.stdout.text) };
  };
  const load = async (extra) => { const plan = await agenv(['load'], extra); return agenv(['load', '--approve', plan.json.plan.digest], extra); };
  return { home, cache, agenv, load, json: (...at) => JSON.parse(readFileSync(path.join(home, '.claude', ...at), 'utf8')) };
}

test('a profile that still names a retired plugin puts only the current one on a new machine', async (t) => {
  const w = claudeWorld(t);
  const plan = await w.agenv(['load']);
  const rows = Object.fromEntries(plan.json.lists.map((l) => [l.key, l.skipped ?? []]));
  assert.deepEqual(rows['claudePlugins.enabled'].map((s) => s.split(' ')[0]), [id, RENAMED]);
  for (const s of rows['claudePlugins.enabled']) assert.ok(s.includes(CURRENT), 'the reason names the plugin that replaced it: ' + s);
  assert.deepEqual(rows['claudePlugins.marketplaces'].map((s) => s.split(' ')[0]), [marketplace], 'the marketplace the current plugin is in stays');
  const done = await w.load();
  assert.equal(done.exit, 0, JSON.stringify(done.json.results));
  assert.deepEqual(Object.keys(w.json('plugins', 'installed_plugins.json').plugins), [CURRENT]);
  assert.deepEqual(Object.keys(w.json('plugins', 'known_marketplaces.json')), ['show-me-the-env']);
  const { enabledPlugins, extraKnownMarketplaces, theme } = w.json('settings.json');
  assert.deepEqual([Object.keys(enabledPlugins), Object.keys(extraKnownMarketplaces), theme], [[CURRENT], ['show-me-the-env'], 'dark'], 'the restored settings enable no retired plugin');
  assert.deepEqual((await w.agenv(['load'])).json.plan.actions, []);
});

test('a removal the host refuses is a failure that keeps the plugin, and the next load removes it beside the current one', async (t) => {
  const w = claudeWorld(t, [RENAMED, CURRENT]);
  const refused = await w.load({ FAKE_DENY: '1' });
  assert.notEqual(refused.exit, 0, JSON.stringify(refused.json.results));
  const failed = refused.json.results.find((r) => r.operation === 'uninstall');
  assert.equal(failed.status, 'failed');
  assert.match(failed.summary, /registry is locked/);
  assert.ok(existsSync(w.cache(RENAMED)), 'a plugin its host still lists keeps its files');

  const done = await w.load();
  assert.equal(done.exit, 0, JSON.stringify(done.json.results));
  assert.deepEqual(Object.keys(w.json('plugins', 'installed_plugins.json').plugins), [CURRENT]);
  assert.deepEqual([existsSync(w.cache(RENAMED)), existsSync(w.cache(CURRENT))], [false, true]);
  assert.deepEqual(Object.keys(w.json('plugins', 'known_marketplaces.json')), ['show-me-the-env'], 'the marketplace both share stays');
  assert.deepEqual((await w.agenv(['load'])).json.plan.actions, []);
});

test('Codex settings travel without a retired plugin, and its marketplace stays while another plugin uses it', () => {
  const table = (name) => '[' + name + ']\nenabled = true\n\n';
  const keep = table('plugins."' + CURRENT + '"') + table('marketplaces.show-me-the-env');
  const gone = table('plugins."' + id + '"') + table('plugins."' + RENAMED + '"') + table('marketplaces.' + marketplace);
  assert.equal(codexSettings(CODEX_CONFIG, gone + keep), keep);
  const other = table('plugins."other@' + marketplace + '"') + table('marketplaces.' + marketplace);
  assert.equal(codexSettings(CODEX_CONFIG, other + keep), other + keep);
});

test('a copy the hook watcher restored for an open session is not an install to remove', (t) => {
  const home = tmp(t, 'restored');
  const version = path.join(home, '.claude', 'plugins', 'cache', 'show-me-the-env', 'show-me-the-env', '1.18.0');
  mkdirSync(version, { recursive: true });
  assert.deepEqual(findRetiredPlugins({ home, env: {} }).map((r) => r.id), [RENAMED]);
  writeFileSync(path.join(version, '.agenv-restored'), '1.0.0\n');
  assert.deepEqual(findRetiredPlugins({ home, env: {} }), []);
});

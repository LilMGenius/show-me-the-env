// codexPlugins.marketplace: Codex plugins, each <plugin>@<marketplace>, from a marketplace the profile gives an
// address in codexPlugins.marketplaces, against a throwaway home and a fake codex on PATH. Load reads the plugins
// codex reports installed and plans each one missing; its action adds the marketplace from that address when
// Codex has no marketplace of that name, then the plugin, and a second load has nothing to do. A plugin whose
// marketplace has no address in the profile is a step for a person. A scope may name an item, which is how a
// machine that gets no config.toml, and so none of codexPlugins.enabled, gets a plugin. The CodexClaw cases
// verify its published install arguments against the same fake CLI.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { load } from '../src/commands/load.mjs';
import { listAdapter, planLists } from '../src/profiles/lists.mjs';
import { applyLoad, planLoad } from '../src/profiles/load.mjs';
import { openJournal } from '../src/journal.mjs';
import { loadSupport } from '../src/inventory.mjs';
import { checkScope } from '../src/scope.mjs';
import { fakeCommand } from './fixtures/fake-manager.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const MARKET = 'example-market';
const ADDRESS = 'https://example.invalid/example-market.git';
const PLUGIN = 'lsp-kit@' + MARKET;

// codex as it answers: plugin list --json prints the plugins it holds as { installed: [...] }, each with its
// pluginId and installed flag (the shape src/hooks/hosts.mjs reads); plugin marketplace add <source> records the
// marketplace that source serves as a [marketplaces.<name>] table of config.toml; plugin add <plugin>@<marketplace>
// installs a plugin only from a marketplace config.toml names.
const CODEX = String.raw`
const fs = require('fs'); const path = require('path');
const st = JSON.parse(fs.readFileSync(process.env.FAKE_STATE, 'utf8'));
const args = process.argv.slice(2);
st.calls.push(['codex', ...args].join(' '));
const save = () => fs.writeFileSync(process.env.FAKE_STATE, JSON.stringify(st));
const config = path.join(process.env.CODEX_HOME, 'config.toml');
const toml = () => { try { return fs.readFileSync(config, 'utf8'); } catch { return ''; } };
if (args.join(' ') === '--version') process.stdout.write('codex-cli 0.173.0\n');
else if (args.join(' ') === 'plugin list --json') process.stdout.write(JSON.stringify({ installed: st.installed.map((id) => ({ pluginId: id, name: id.split('@')[0], marketplaceName: id.split('@')[1], installed: true, enabled: st.enabled })) }));
else if (args.join(' ') === 'mcp list --json') process.stdout.write(st.mcp);
else if (args.slice(0, 3).join(' ') === 'plugin marketplace add') {
  const name = st.serves[args[3]];
  if (!name) { save(); console.error('Error: invalid marketplace source format'); process.exit(1); }
  fs.mkdirSync(path.dirname(config), { recursive: true });
  fs.appendFileSync(config, '\n[marketplaces.' + name + ']\nsource_type = "git"\nsource = "' + args[3] + '"\n');
  process.stdout.write('Added marketplace ' + name + ' from ' + args[3] + '.\n');
} else if (args.slice(0, 2).join(' ') === 'plugin add') {
  const market = args[2].split('@')[1];
  if (!toml().split(/\r?\n/).includes('[marketplaces.' + market + ']')) { save(); console.error('Error: marketplace ' + market + ' is not configured'); process.exit(1); }
  st.installed.push(args[2]);
}
save();
`;

function machine(t, { installed = [], config = null, enabled = true, mcp = '[]' } = {}) {
  const root = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'agenv-codex-marketplace-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, 'home');
  const codexHome = path.join(home, '.codex');
  mkdirSync(codexHome, { recursive: true });
  if (config !== null) writeFileSync(path.join(codexHome, 'config.toml'), config);
  const bin = path.join(root, 'bin');
  fakeCommand(bin, 'codex', CODEX);
  const stateFile = path.join(root, 'state.json');
  writeFileSync(stateFile, JSON.stringify({ calls: [], installed, enabled, mcp, serves: { [ADDRESS]: MARKET, 'https://github.com/lidge-jun/codexclaw': 'codexclaw' } }));
  const base = Object.fromEntries(Object.entries(process.env).filter(([k]) => k.toUpperCase() !== 'PATH' && !k.startsWith('AGENV_')));
  const env = { ...base, PATH: bin + path.delimiter + path.dirname(process.execPath), FAKE_STATE: stateFile, HOME: home, USERPROFILE: home, CODEX_HOME: codexHome };
  const ctx = { env, platform: process.platform, arch: process.arch, home, applicationRoot: ROOT, userEnv: new Map(), userPath: () => '' };
  const state = () => JSON.parse(readFileSync(stateFile, 'utf8'));
  // What codex was asked to change: every call but the plugin list a read makes and the version a detection asks.
  const changes = () => state().calls.filter((c) => !['codex plugin list --json', 'codex --version', 'codex mcp list --json'].includes(c));
  return { root, home, codexHome, env, ctx, state, changes };
}

const profile = { codexPlugins: { marketplaces: { [MARKET]: ADDRESS }, marketplace: [PLUGIN] } };
const claw = 'codexclaw@codexclaw';
const selected = { codexPlugins: { marketplace: [claw] } };
const ready = JSON.stringify([{ name: 'codexclaw', enabled: true }]);

test('CodexClaw uses the official marketplace once and verifies its MCP registration', async (t) => {
  const m = machine(t, { mcp: ready });
  const run = await apply(m, await planned(m, selected), selected);
  assert.deepEqual(run.results.map((r) => r.status), ['changed']);
  assert.deepEqual((await planned(m, selected)).plan.actions, []);
  assert.deepEqual(m.changes(), ['codex plugin marketplace add https://github.com/lidge-jun/codexclaw', 'codex plugin add ' + claw]);
  assert.equal(m.state().calls.filter((c) => c === 'codex mcp list --json').length, 2);
});

test('disabled or unreadable CodexClaw needs review without reinstalling or approving hooks', async (t) => {
  for (const opts of [{ enabled: false, mcp: ready }, { mcp: '[]' }, { mcp: 'invalid' }]) {
    const m = machine(t, { installed: [claw], ...opts });
    const { desired } = await planLists({ profile: selected, ctx: m.ctx });
    assert.match(desired[0].block.reason, /CodexClaw/);
    assert.deepEqual(m.changes(), []);
  }
});

test('a CodexClaw server the person switched off in Codex is restored as it is', async (t) => {
  const m = machine(t, { installed: [claw], mcp: '[{"name":"codexclaw","enabled":false}]' });
  assert.deepEqual((await planLists({ profile: selected, ctx: m.ctx })).desired, []);
});

test('an install without the CodexClaw MCP entry fails verification', async (t) => {
  const m = machine(t);
  const run = await apply(m, await planned(m, selected), selected);
  assert.deepEqual(run.results.map((r) => r.status), ['failed']);
  assert.match(run.results[0].evidence[0].summary, /MCP/);
});

test('only an explicit CodexClaw scope adds the plugin on a runner, leaving the local model in place', async (t) => {
  const m = machine(t, { config: 'model = "local-model"\n', mcp: ready });
  const dataRoot = path.join(m.root, 'profile');
  for (const folder of ['secrets', 'scopes']) mkdirSync(path.join(dataRoot, folder), { recursive: true });
  writeFileSync(path.join(dataRoot, 'manifest.json'), JSON.stringify({ ...selected, files: [], dirs: [], tools: [] }));
  writeFileSync(path.join(dataRoot, 'secrets/machines.json'), JSON.stringify({ machines: [{ id: 'worker', role: 'runner', host: os.hostname() }] }));
  writeFileSync(path.join(dataRoot, 'scopes/claw.json'), JSON.stringify({ lists: { 'codexPlugins.marketplace': [claw] } }));
  const stateRoot = path.join(m.root, 'state');
  const cmd = { ...m.ctx, stateRoot, installRoot: path.join(m.root, 'tools'), journal: () => openJournal({ stateRoot, home: m.home }) };
  const args = { 'data-root': dataRoot, scope: 'claw' };
  const ordinary = await load({ 'data-root': dataRoot }, cmd);
  assert.equal(ordinary.plan.actions.some((a) => a.target.includes(claw)), false);
  const preview = await load(args, cmd);
  assert.deepEqual(preview.plan.actions.map((a) => a.target), ['codexPlugins.marketplace ' + claw]);
  const applied = await load({ ...args, approve: preview.plan.digest }, cmd);
  assert.equal(applied.exitCode, 0, applied.lines.join('\n'));
  assert.equal((await load(args, cmd)).exitCode, 0);
  assert.match(readFileSync(path.join(m.codexHome, 'config.toml'), 'utf8'), /^model = "local-model"/);
});

async function planned(m, p = profile) {
  return planLoad({ dataRoot: m.root, profile: { files: [], dirs: [] }, home: m.home, support: loadSupport(), lists: (await planLists({ profile: p, ctx: m.ctx })).desired });
}

async function apply(m, plan, p = profile) {
  const stateRoot = path.join(m.root, 'state');
  return applyLoad({ planned: plan, approval: plan.digest, stateRoot, journal: openJournal({ stateRoot, home: m.home }), adapters: { lists: listAdapter({ profile: p, ctx: m.ctx }) } });
}

test('load adds the marketplace from the address the profile gives, then the plugin, and a second load has nothing to do', async (t) => {
  const m = machine(t);
  const first = await planned(m);
  assert.deepEqual(first.plan.actions.map((a) => [a.action.inputs.list, a.action.inputs.item, a.action.inputs.marketplace, a.action.inputs.address]), [['codexPlugins.marketplace', PLUGIN, MARKET, ADDRESS]]);
  const run = await apply(m, first);
  assert.deepEqual(run.results.map((r) => r.status + ' ' + r.evidence[0].summary), ['changed added ' + PLUGIN + ' to codexPlugins.marketplace']);
  assert.deepEqual(m.changes(), ['codex plugin marketplace add ' + ADDRESS, 'codex plugin add ' + PLUGIN]);
  assert.deepEqual((await planned(m)).plan.actions, []);
});

test('a marketplace Codex already has is not added again', async (t) => {
  const m = machine(t, { config: 'model = "fixture"\n\n[marketplaces.' + MARKET + ']\nsource_type = "git"\nsource = "' + ADDRESS + '"\n' });
  const run = await apply(m, await planned(m));
  assert.deepEqual(run.results.map((r) => r.status), ['changed'], JSON.stringify(run.results.map((r) => r.evidence[0].summary)));
  assert.deepEqual(m.changes(), ['codex plugin add ' + PLUGIN]);
});

test('an installed plugin is present and plans nothing', async (t) => {
  const m = machine(t, { installed: [PLUGIN] });
  const lists = await planLists({ profile, ctx: m.ctx });
  assert.deepEqual(lists.desired, []);
  assert.deepEqual(lists.report, [{ key: 'codexPlugins.marketplace', declared: 1, present: 1, missing: 0 }]);
  assert.deepEqual(m.changes(), []);
});

test('a plugin whose marketplace the profile gives no address is a step for a person that says so', async (t) => {
  const m = machine(t);
  const p = { codexPlugins: { marketplaces: { [MARKET]: ADDRESS, 'example-bundled': 'bundled' }, marketplace: ['notes@other-market', 'helper@example-bundled'] } };
  const lists = await planLists({ profile: p, ctx: m.ctx });
  assert.deepEqual(lists.desired.map((d) => [d.inputs.item, d.block?.status, d.block?.code]), [['notes@other-market', 'needs-consent', 'person-step'], ['helper@example-bundled', 'needs-consent', 'person-step']]);
  assert.match(lists.desired[0].block.reason, /no address for the marketplace other-market in codexPlugins\.marketplaces/);
  assert.match(lists.desired[1].block.reason, /no address for the marketplace example-bundled in codexPlugins\.marketplaces/);
  assert.deepEqual(m.changes(), []);
});

test('a scope may name a plugin of the list, and a plugin the profile does not list is refused', () => {
  const ctx = { platform: process.platform, home: os.tmpdir() };
  const scope = (names) => ({ file: 'scopes/runner.json', tools: [], skills: {}, files: [], lists: { 'codexPlugins.marketplace': names } });
  assert.deepEqual([...checkScope(scope([PLUGIN]), profile, ctx).get('codexPlugins.marketplace')], [PLUGIN]);
  assert.throws(() => checkScope(scope(['other@' + MARKET]), profile, ctx), /other@example-market is not an item of the list codexPlugins\.marketplace/);
});

// A scope that does not name config.toml leaves it alone, so a plugin config.toml enables never reaches the
// machine; the list item is what puts the plugin there, through agenv load --scope and its approval.
test('a scoped load puts the plugin and its marketplace on a machine whose config.toml it leaves alone', async (t) => {
  const m = machine(t);
  const dataRoot = path.join(m.root, 'profile');
  const put = (rel, text) => { mkdirSync(path.dirname(path.join(dataRoot, rel)), { recursive: true }); writeFileSync(path.join(dataRoot, rel), text); };
  put('manifest.json', JSON.stringify({ $comment: 'An invented profile.', files: [{ repo: 'configs/codex/config.toml', live: '{HOME}/.codex/config.toml' }], dirs: [], tools: [], codexPlugins: { ...profile.codexPlugins, enabled: [PLUGIN] } }, null, 2) + '\n');
  put('configs/codex/config.toml', 'model = "fixture"\n\n[plugins."' + PLUGIN + '"]\nenabled = true\n');
  put('scopes/runner.json', JSON.stringify({ lists: { 'codexPlugins.marketplace': [PLUGIN] } }, null, 2) + '\n');
  const stateRoot = path.join(m.root, 'state');
  let journal = null;
  const cmd = { home: m.home, stateRoot, installRoot: path.join(m.root, 'tools'), platform: process.platform, arch: process.arch, env: m.env, journal: () => (journal ??= openJournal({ stateRoot, home: m.home })) };
  const preview = await load({ 'data-root': dataRoot, scope: 'runner' }, cmd);
  assert.equal(preview.exitCode, 3, preview.lines.join('\n'));
  assert.deepEqual(preview.plan.actions.map((a) => a.adapterId + ' ' + a.operation + ' ' + a.target), ['lists configure codexPlugins.marketplace ' + PLUGIN]);
  const applied = await load({ 'data-root': dataRoot, scope: 'runner', approve: preview.plan.digest }, cmd);
  assert.equal(applied.exitCode, 0, applied.lines.join('\n'));
  assert.deepEqual(m.changes(), ['codex plugin marketplace add ' + ADDRESS, 'codex plugin add ' + PLUGIN]);
  assert.doesNotMatch(readFileSync(path.join(m.codexHome, 'config.toml'), 'utf8'), /model = "fixture"/, 'the profile config.toml stays out of a scoped load');
  const second = await load({ 'data-root': dataRoot, scope: 'runner' }, cmd);
  assert.deepEqual([second.exitCode, second.plan.actions.length], [0, 0]);
});

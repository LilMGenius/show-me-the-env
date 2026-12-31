// One program, one install: a profile that names it both as a pinned tool and as a winget package gets the
// route the plan chose, a copy already here is never doubled, and a pin never takes a newer copy back. The
// adapters are the shipped ones, over a home and programs that exist only for the test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { lists } from '../src/commands/lists.mjs';
import { load } from '../src/commands/load.mjs';
import { save } from '../src/commands/save.mjs';
import { openJournal } from '../src/journal.mjs';
import { builtinRegistry } from '../src/inventory.mjs';
import { planTools } from '../src/tool-plan.mjs';
import { fakeCommand } from './fixtures/fake-manager.mjs';

const windows = { skip: process.platform !== 'win32' && 'winget packages exist only on Windows' };
const WINGET = String.raw`
const fs = require('fs'), a = process.argv.slice(2), have = JSON.parse(process.env.FAKE_WINGET || '[]');
if (a[0] === 'export') fs.writeFileSync(a[a.indexOf('--output') + 1], JSON.stringify({ Sources: [{ SourceDetails: { Name: 'winget' }, Packages: have.map((x) => ({ PackageIdentifier: x })) }] }));
else process.exit(0x8a150014);
`;

// running maps a command to the version it prints, at <root>/<command>/, first on PATH.
function machine(t, { tools = [], winget = [], running = {}, here = [], fresh } = {}) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'agenv-owners-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const [home, bin, dataRoot] = ['home', 'bin', 'profile'].map((d) => { mkdirSync(path.join(root, d), { recursive: true }); return path.join(root, d); });
  fakeCommand(bin, 'winget', WINGET);
  fakeCommand(bin, 'tar', '');
  for (const [name, version] of Object.entries(running)) fakeCommand(bin, name, 'console.log(' + JSON.stringify(version) + ')');
  writeFileSync(path.join(dataRoot, 'manifest.json'), JSON.stringify({ files: [], dirs: [], tools, packageLists: { wingetPackages: winget } }));
  const base = Object.fromEntries(Object.entries(process.env).filter(([k]) => !['PATH', 'CODEX_HOME', 'CLAUDE_CONFIG_DIR', 'AGENV_DATA_ROOT'].includes(k.toUpperCase())));
  const env = { ...base, PATH: bin + ';' + path.dirname(process.execPath), HOME: home, USERPROFILE: home, LOCALAPPDATA: path.join(home, 'AppData', 'Local'), ProgramFiles: path.join(root, 'Program Files'), FAKE_WINGET: JSON.stringify(here) };
  const stateRoot = path.join(root, 'state');
  // VS Code's update service, so the archive route of a version winget does not offer can be planned.
  const fetchImpl = async (url) => ({ ok: true, json: async () => ({ productVersion: String(url).match(/versions\/([^/]+)/)[1], sha256hash: 'a'.repeat(64), url: 'https://example.test/code.zip' }) });
  const m = { home, env, platform: 'win32', arch: 'x64', stateRoot, installRoot: path.join(root, 'tools'), journal: () => openJournal({ stateRoot, home }), ctx: { fetchImpl, freshWhich: async () => null, ...(fresh ? { freshPath: () => fresh(root) } : {}) }, ...(fresh ? { freshPath: () => fresh(root) } : {}) };
  return { root, dataRoot, m, load: () => load({ 'data-root': dataRoot }, m) };
}
const planned = (r) => r.plan.actions.map((a) => a.operation + ' ' + a.target).sort();
const leftOut = (r) => r.lists.flatMap((l) => l.skipped ?? []);

test('gh as a pinned tool and as GitHub.cli is installed once, by the pin when agenv can install it', windows, async (t) => {
  const r = await machine(t, { tools: [{ id: 'gh', version: '2.106.1' }], winget: ['GitHub.cli', 'Example.Other'] }).load();
  assert.deepEqual(planned(r), ['configure packageLists.wingetPackages Example.Other', 'install gh 2.106.1']);
  assert.match(leftOut(r)[0], /^GitHub\.cli .*\bgh\b/);
});

test('gh is installed once by winget when agenv cannot install the pinned version', windows, async (t) => {
  const r = await machine(t, { tools: [{ id: 'gh', version: '2.108.0' }], winget: ['GitHub.cli'] }).load();
  assert.deepEqual(planned(r), ['configure packageLists.wingetPackages GitHub.cli']);
});

test('gh from another installer is not doubled by its winget package', windows, async (t) => {
  const r = await machine(t, { tools: [{ id: 'gh', version: '2.106.1' }], winget: ['GitHub.cli'], running: { gh: 'gh version 2.106.1' } }).load();
  assert.deepEqual(planned(r), []);
  assert.match(leftOut(r)[0], /^GitHub\.cli /);
});

test('an edition that runs beside the tool is still installed', windows, async (t) => {
  const r = await machine(t, { tools: [{ id: 'vscode', version: '1.145.0' }], winget: ['Microsoft.VisualStudioCode', 'Microsoft.VisualStudioCode.Insiders'] }).load();
  assert.deepEqual(planned(r), ['configure packageLists.wingetPackages Microsoft.VisualStudioCode.Insiders', 'install vscode 1.145.0']);
});

test('an app that brings the tool with it is the one install', windows, async (t) => {
  const r = await machine(t, { tools: [{ id: 'git', version: '2.56.0.4' }, { id: 'node', version: '24.22.1' }, { id: 'opencodex', version: '2.100.35' }], winget: ['Git.Git', 'lidge-jun.OpenCodex'], running: { node: 'v24.22.1' } }).load();
  assert.deepEqual(planned(r), ['configure packageLists.wingetPackages Git.Git', 'configure packageLists.wingetPackages lidge-jun.OpenCodex']);
});

test('load finds a tool installed after its shell was opened', windows, async (t) => {
  const w = machine(t, { tools: [{ id: 'opencodex', version: '2.100.35' }], fresh: (root) => path.join(root, 'later') });
  fakeCommand(path.join(w.root, 'later'), 'ocx', 'console.log("opencodex 2.100.40")');
  assert.deepEqual(planned(await w.load()), []);
});

test('a pin never plans a step below the version installed, and still plans one above it', async () => {
  const registry = await builtinRegistry();
  const plan = (id, version, pin) => planTools({ registry, profile: { tools: [{ id, version: pin }] }, inventory: { tools: [{ id, installed: true, executable: null, route: { version, manager: 'msix', realPath: 'C:\\Store\\' + id } }] }, ctx: { platform: 'win32', home: os.tmpdir(), env: { PATH: '' } } });
  assert.deepEqual(await plan('windows-terminal', '1.25.3551.0', '1.24.12741.0'), []);
  assert.deepEqual(await plan('pwsh', '7.7.1', '7.6.10'), []);
  assert.deepEqual((await plan('windows-terminal', '1.24.12741.0', '1.25.3551.0')).map((e) => e.operation), ['update']);
});

// Windows starts a Store app's alias and refuses to open it, which no test file can play, so this reads the
// machine's own alias where there is one.
const aliases = path.join(process.env.LOCALAPPDATA ?? '', 'Microsoft', 'WindowsApps');
const noAlias = process.platform !== 'win32' || !readdirSync(aliases).includes('pwsh.exe');
test('a Store package behind an alias nothing can read still reports its version', { skip: noAlias && 'no PowerShell from the Store here' }, async (t) => {
  const w = machine(t);
  const seen = await (await builtinRegistry()).get('pwsh').detect({ ...w.m, env: { ...process.env, PATH: aliases } });
  assert.deepEqual([seen.route.manager, seen.executable], ['msix', true]);
  assert.match(seen.route.version, /^\d+\.\d+\.\d+/);
});

test('a program pinned as a tool is refused as an npm global whatever route its adapter takes', async (t) => {
  const w = machine(t, { tools: [{ id: 'claude-code', version: '2.1.347' }] });
  await assert.rejects(lists({ 'data-root': w.dataRoot }, { ...w.m, args: ['add', 'npmGlobals', '@anthropic-ai/claude-code@2.1.347'] }), /owned by tools\[0\] \(claude-code\)/);
});

test('save pins the version a Store app reports, though it is read and never started', windows, async (t) => {
  const w = machine(t, { tools: [{ id: 'windows-terminal', version: '1.24.12741.0' }] });
  w.m.ctx.msixRecord = async () => ({ Version: '1.25.3551.0', InstallLocation: 'C:\\Store\\Terminal' });
  const r = await save({ 'data-root': w.dataRoot }, w.m);
  assert.deepEqual(r.preview.pinChanges, [{ id: 'windows-terminal', from: '1.24.12741.0', to: '1.25.3551.0' }]);
});

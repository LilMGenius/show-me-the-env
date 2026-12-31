// The lists whose owner program installs through its own command line (uv, rustup, Chocolatey,
// dotnet global tools, gh extensions and the account's remote Codex plugins), against a throwaway
// home and fake programs: load plans only what each program does not report, runs that program's
// own install command, and a second plan is empty; save proposes each list as the program reports
// it. test/lists.test.mjs drives npm, Claude plugins, skills, git and VS Code the same way; together
// they are the evidence behind the support rows that say a list is reinstalled on load.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { listAdapter, planLists, readLists } from '../src/profiles/lists.mjs';
import { applyLoad, planLoad } from '../src/profiles/load.mjs';
import { openJournal } from '../src/journal.mjs';
import { builtinRegistry, loadSupport } from '../src/inventory.mjs';
import { preview } from '../src/profiles/save.mjs';
import { fakeCommand } from './fixtures/fake-manager.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

// Each fake prints its list in the shape the real program does and records an install in one state file.
const FAKE = String.raw`
const fs = require('fs'); const path = require('path');
const name = path.basename(process.argv[1]).replace(/\.cjs$/, '');
const args = process.argv.slice(2);
const st = JSON.parse(fs.readFileSync(process.env.FAKE_STATE, 'utf8'));
st.calls.push([name, ...args].join(' '));
const have = st.have[name];
const out = (s) => process.stdout.write(s);
const cmd = args.join(' ');
// What winget list exits with when nothing matches; a POSIX exit code cannot carry it.
const NONE_FOUND = process.platform === 'win32' ? 0x8a150014 : 0;
if (name === 'uv' && args[0] === 'tool' && args[1] === 'list') out(have.map((x) => x + ' v1.0.0' + (args.includes('--show-python') ? ' [CPython 3.12.1]' : '') + '\n- ' + x).join('\n') + '\n');
else if (name === 'uv' && args[1] === 'install') have.push(args[2]);
else if (name === 'rustup' && cmd === 'toolchain list') out(have.length ? have.map((x, i) => x + (i === 0 ? ' (default)' : '')).join('\n') + '\n' : 'no installed toolchains\n');
else if (name === 'rustup' && args[1] === 'install') have.push(args[2]);
else if (name === 'choco' && args[0] === 'list') out(['chocolatey|2.4.0', ...have.map((x) => x + '|1.0.0')].join('\n') + '\n');
else if (name === 'choco' && args[0] === 'install') have.push(args[2]);
else if (name === 'dotnet' && cmd === '--version') { if (st.have.dotnetRuntimeOnly) process.exit(145); out('10.0.401\n'); }
else if (name === 'dotnet' && cmd === 'tool list -g') out('Package Id      Version      Commands\n-------------------------------------\n' + have.map((x) => x + '      1.0.0      ' + x).join('\n') + '\n');
else if (name === 'dotnet' && args[1] === 'install') have.push(args[3]);
else if (name === 'gh' && cmd === 'extension list') out(have.map((x) => 'gh ' + x.split('/')[1] + '\t' + x + '\tv1.0.0').join('\n') + '\n');
else if (name === 'gh' && args[1] === 'install') have.push(args[2]);
else if (name === 'codex' && cmd === 'plugin list --json') out(JSON.stringify({ installed: have.map((pluginId) => ({ pluginId, installed: true })) }));
else if (name === 'codex' && args[1] === 'add') have.push(args[2]);
else if (name === 'bun' && cmd === 'pm ls -g') out(process.env.FAKE_HOME + ' node_modules (' + have.length + ')\n' + have.map((x) => '├── ' + x + '@1.0.0').join('\n') + '\n');
else if (name === 'bun' && args[0] === 'add') have.push(args[2]);
else if (name === 'pnpm' && args[0] === 'ls') out(JSON.stringify([{ dependencies: Object.fromEntries(have.map((x) => [x, { version: '1.0.0' }])) }]));
else if (name === 'pnpm' && args[0] === 'add') have.push(args[2]);
else if (name === 'winget' && args[0] === 'export') {
  fs.writeFileSync(args[args.indexOf('--output') + 1], JSON.stringify({ Sources: [{ SourceDetails: { Name: 'winget' }, Packages: have.map((x) => ({ PackageIdentifier: x })) }] }));
  if (st.have.wingetFails === 'export') { process.stderr.write('Failed when opening source(s)\n'); process.exit(1); }
}
else if (name === 'winget' && args[0] === 'list' && st.have.wingetFails === 'list') { out('No sources match the given value\n'); process.exit(process.platform === 'win32' ? 0x8a150012 : 1); }
else if (name === 'winget' && args[0] === 'install' && args[args.indexOf('--id') + 1] === 'Slow.Register') { st.have.slow = 3; fs.writeFileSync(process.env.FAKE_STATE, JSON.stringify(st)); }
else if (name === 'winget' && args[0] === 'install' && args[args.indexOf('--id') + 1] === 'Broken.Manifest') { fs.writeFileSync(process.env.FAKE_STATE, JSON.stringify(st)); process.exit(0x8a150011); }
else if (name === 'winget' && args[0] === 'install') { const id = args[args.indexOf('--id') + 1]; const hidden = st.have.wingetHidden ?? []; if (have.includes(id) || hidden.includes(id)) { fs.writeFileSync(process.env.FAKE_STATE, JSON.stringify(st)); process.exit(process.platform === 'win32' ? 0x8a15002b : 0); } if (/^Hidden\./.test(id)) { hidden.push(id); st.have.wingetHidden = hidden; } else have.push(id); }
else if (name === 'winget' && args[0] === 'list' && args[args.indexOf('--id') + 1] === 'Slow.Register') { const n = st.have.slow ?? -1; if (n > 0) st.have.slow = n - 1; fs.writeFileSync(process.env.FAKE_STATE, JSON.stringify(st)); if (n !== 0 && n !== 1) { out('No installed package found\n'); process.exit(NONE_FOUND); } out('Slow.Register 1.0\n'); }
else if (name === 'winget' && args[0] === 'list') { const id = args[args.indexOf('--id') + 1]; if (![...have, ...(st.have.wingetHidden ?? [])].includes(id)) { out('No installed package found matching input criteria.\n'); fs.writeFileSync(process.env.FAKE_STATE, JSON.stringify(st)); process.exit(NONE_FOUND); } out('Name Id Version\n' + id + ' ' + id + ' 1.0\n'); }
else if (name === 'code' && args[0] === '--list-extensions') out(have.join('\n') + '\n');
else if (name === 'code' && args[0] === '--install-extension') have.push(args[1]);
fs.writeFileSync(process.env.FAKE_STATE, JSON.stringify(st));
`;
const PROGRAMS = ['uv', 'rustup', 'choco', 'dotnet', 'bun', 'pnpm', 'winget', 'gh', 'codex', 'code'];

function machine(t, have) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'agenv-package-lists-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, 'home');
  const bin = path.join(root, 'bin');
  mkdirSync(home, { recursive: true });
  for (const n of PROGRAMS) fakeCommand(bin, n, FAKE);
  const stateFile = path.join(root, 'state.json');
  writeFileSync(stateFile, JSON.stringify({ calls: [], have: { ...Object.fromEntries(PROGRAMS.map((n) => [n, []])), ...have } }));
  const base = Object.fromEntries(Object.entries(process.env).filter(([k]) => k.toUpperCase() !== 'PATH'));
  const env = { ...base, PATH: bin + path.delimiter + path.dirname(process.execPath), FAKE_STATE: stateFile, FAKE_HOME: home, PNPM_HOME: path.join(root, 'pnpm'), CODEX_HOME: path.join(home, '.codex'), LOCALAPPDATA: path.join(home, 'AppData', 'Local') };
  const ctx = { env, platform: process.platform, arch: process.arch, home, applicationRoot: ROOT, userEnv: new Map(), userPath: () => '', fetch: async () => ({ ok: true, status: 200, json: async () => ({}) }) };
  return { root, home, ctx, state: () => JSON.parse(readFileSync(stateFile, 'utf8')) };
}

const profile = {
  packageLists: { uvTools: ['ruff', 'black'], rustupToolchains: ['stable', 'nightly'], chocoPackages: ['git'], dotnetTools: ['dotnet-ef'], bunGlobals: ['cowsay'], pnpmGlobals: ['serve'], wingetPackages: ['Example.Tool'] },
  ghExtensions: ['example/gh-dash'],
  vscodeExtensions: ['example.theme'],
  codexPlugins: { remote: ['notes@openai-curated-remote'] },
};

async function loadOnce(m) {
  const lists = await planLists({ profile, ctx: m.ctx });
  const planned = planLoad({ dataRoot: m.root, profile: { files: [], dirs: [] }, home: m.home, support: loadSupport(), lists: lists.desired });
  return { lists, planned };
}

test('load installs each missing package through its own program and a second load has nothing to do', async (t) => {
  const m = machine(t, { uv: ['ruff'], rustup: ['stable'] });
  // A signed-in Codex, which the remote plugin catalog needs.
  mkdirSync(path.join(m.home, '.codex'), { recursive: true });
  writeFileSync(path.join(m.home, '.codex', 'auth.json'), '{}');
  const first = await loadOnce(m);
  assert.deepEqual(first.planned.plan.actions.map((a) => a.action.inputs.list + ' ' + a.action.inputs.item).sort(), [
    'codexPlugins.remote notes@openai-curated-remote', 'ghExtensions example/gh-dash', 'packageLists.bunGlobals cowsay', 'packageLists.chocoPackages git',
    'packageLists.dotnetTools dotnet-ef', 'packageLists.pnpmGlobals serve', 'packageLists.rustupToolchains nightly', 'packageLists.uvTools black', 'packageLists.wingetPackages Example.Tool', 'vscodeExtensions example.theme',
  ]);
  const stateRoot = path.join(m.root, 'state');
  const run = await applyLoad({ planned: first.planned, approval: first.planned.digest, stateRoot, journal: openJournal({ stateRoot, home: m.home }), adapters: { lists: listAdapter({ profile, ctx: m.ctx }) } });
  assert.deepEqual(run.results.map((r) => r.status), Array(10).fill('changed'), JSON.stringify(run.results.map((r) => r.evidence[0].summary)));
  const reads = /^(uv tool list|rustup toolchain list|choco list|dotnet tool list|bun pm ls|pnpm ls|winget export|winget list|gh extension list|codex plugin list|code --list-extensions)/;
  assert.deepEqual(m.state().calls.filter((c) => !reads.test(c)).sort(), ['bun add -g cowsay', 'choco install -y git', 'code --install-extension example.theme', 'codex plugin add notes@openai-curated-remote', 'dotnet tool install -g dotnet-ef', 'gh extension install example/gh-dash', 'pnpm add -g serve', 'rustup toolchain install nightly', 'uv tool install black', 'winget install --id Example.Tool --exact --source winget --accept-package-agreements --accept-source-agreements --disable-interactivity']);
  const second = await loadOnce(m);
  assert.deepEqual(second.planned.plan.actions, []);
});

test('save proposes each package list as its program reports it, remote plugins only from the curated marketplace', async (t) => {
  const m = machine(t, { uv: ['ruff', 'black', 'httpie'], rustup: ['stable'], choco: ['git'], dotnet: ['dotnet-ef'], bun: ['cowsay'], pnpm: ['serve', 'vite'], winget: ['Example.Tool'], gh: ['example/gh-dash'], codex: ['notes@openai-curated-remote', 'local@my-market'], code: ['example.theme'] });
  const toml = '[plugins."notes@openai-curated-remote"]\nenabled = true\n\n[plugins."local@my-market"]\nenabled = true\n';
  const declared = { ...profile, codexPlugins: { enabled: [], remote: profile.codexPlugins.remote } };
  writeFileSync(path.join(m.root, 'manifest.json'), JSON.stringify(declared, null, 2) + '\n');
  const lists = await readLists({ profile: declared, ctx: m.ctx, file: (repo) => (repo === 'configs/codex/config.toml' ? toml : null) });
  const changes = preview({ entries: [], conflicts: [], refused: [], failures: [], authRequirements: [], lists: lists.values, dataRoot: m.root }).preview.listChanges;
  assert.deepEqual(changes.map((c) => [c.key, c.removed, c.added]).sort(), [
    ['codexPlugins.enabled', [], ['local@my-market', 'notes@openai-curated-remote']],
    ['packageLists.pnpmGlobals', [], ['vite']],
    ['packageLists.rustupToolchains', ['nightly'], []],
    // uv tools are saved with the Python they run on, so the names saved bare are replaced.
    ['packageLists.uvTools', ['ruff', 'black'], ['black python=3.12', 'httpie python=3.12', 'ruff python=3.12']],
    // Every manager here is a fake outside winget, so save names the winget package of each.
    ['packageLists.wingetPackages', [], ['Chocolatey.Chocolatey', 'Microsoft.DotNet.SDK.10', 'Oven-sh.Bun', 'Rustlang.Rustup', 'astral-sh.uv', 'pnpm.pnpm']],
  ].sort());
});

// The user environment is a Windows list (a POSIX shell reads variables from its own startup files);
// ctx.userEnv stands in for the user registry hive the real read and write go through.
test('a rustup without a toolchain is an empty list, never its sentence saying so', async (t) => {
  const m = machine(t, { rustup: [] });
  const lists = await readLists({ profile: { packageLists: { rustupToolchains: ['stable'] } }, ctx: m.ctx, file: () => null });
  assert.deepEqual(lists.values['packageLists.rustupToolchains'], []);
});

// Measured 2026-11-06 on the clean Windows guest: every remote plugin failed with chatgpt
// authentication required, since a new PC has no Codex sign-in until a person makes it.
test('a remote Codex plugin waits for a person while Codex is not signed in', async (t) => {
  const m = machine(t, {});
  const p = { codexPlugins: { remote: ['notes@openai-curated-remote'] } };
  const before = await planLists({ profile: p, ctx: m.ctx });
  assert.deepEqual(before.desired.map((d) => [d.inputs.item, d.block?.status, d.block?.code]), [['notes@openai-curated-remote', 'needs-consent', 'person-step']]);
  mkdirSync(path.join(m.home, '.codex'), { recursive: true });
  writeFileSync(path.join(m.home, '.codex', 'auth.json'), '{}');
  const after = await planLists({ profile: p, ctx: m.ctx });
  assert.deepEqual(after.desired.map((d) => [d.inputs.item, d.block]), [['notes@openai-curated-remote', undefined]]);
});

// Measured 2026-11-06 on the clean Windows guest: rustup came with Rustlang.Rustup from the winget list,
// but its toolchains were planned blocked as rustup not on PATH, so only a second load added them.
test('a package list whose manager a winget entry of the same load installs is planned after it', async (t) => {
  const m = machine(t, {});
  for (const f of readdirSync(path.join(m.root, 'bin')).filter((f) => /^rustup(\.|$)/.test(f))) rmSync(path.join(m.root, 'bin', f));
  const p = { packageLists: { wingetPackages: ['Rustlang.Rustup'], rustupToolchains: ['nightly'], uvTools: ['ruff'] } };
  const lists = await planLists({ profile: p, ctx: m.ctx });
  const rust = lists.desired.filter((d) => d.inputs.list === 'packageLists.rustupToolchains');
  assert.deepEqual(rust.map((d) => [d.inputs.item, d.block?.code ?? null, d.after]), [['nightly', null, ['list:packageLists.wingetPackages:Rustlang.Rustup']]]);
});

// Measured 2026-11-06: uv (its own installer), bun (its install script) and the .NET SDK (with Visual
// Studio) ran on the source machine outside winget, so the profile named no way to install them and a
// new PC could not restore uvTools, bunGlobals or dotnetTools.
test('save adds the winget package of a list manager installed some other way, and load counts it there', async (t) => {
  const m = machine(t, { winget: ['Example.Tool'], uv: ['ruff'], dotnet: ['dotnet-ef'] });
  const declared = { packageLists: { wingetPackages: ['Example.Tool'], uvTools: ['ruff'], dotnetTools: ['dotnet-ef'], bunGlobals: [] } };
  const lists = await readLists({ profile: declared, ctx: m.ctx, file: () => null });
  assert.deepEqual(lists.values['packageLists.wingetPackages'], ['Example.Tool', 'astral-sh.uv', 'Microsoft.DotNet.SDK.10']);
  const again = { packageLists: { ...declared.packageLists, wingetPackages: lists.values['packageLists.wingetPackages'] } };
  assert.deepEqual((await planLists({ profile: again, ctx: m.ctx })).desired, [], 'a manager this machine already runs is not installed a second time');
});

test('the .NET SDK is still installed on a machine whose dotnet program came with a runtime alone', async (t) => {
  const m = machine(t, { dotnetRuntimeOnly: true });
  const p = { packageLists: { wingetPackages: ['Microsoft.DotNet.SDK.11'] } };
  assert.deepEqual((await planLists({ profile: p, ctx: m.ctx })).desired.map((d) => d.inputs.item), ['Microsoft.DotNet.SDK.11']);
});

// Measured 2026-11-06 on the clean Windows guest: uv tool install graphifyy and rembg picked a Python with no
// wheel for tree-sitter or scikit-image and failed building them without C++ tools; on the source machine
// they run on CPython 3.14 and 3.11, which uv tool list --show-python reports.
test('a uv tool is saved with the Python minor it runs on and installed on it', async (t) => {
  const m = machine(t, { uv: ['ruff'] });
  const declared = { packageLists: { uvTools: ['ruff'] } };
  const lists = await readLists({ profile: declared, ctx: m.ctx, file: () => null });
  assert.deepEqual(lists.values['packageLists.uvTools'], ['ruff python=3.12']);
  const p = { packageLists: { uvTools: ['ruff', 'rembg python=3.11'] } };
  const planned = planLoad({ dataRoot: m.root, profile: { files: [], dirs: [] }, home: m.home, support: loadSupport(), lists: (await planLists({ profile: p, ctx: m.ctx })).desired });
  assert.deepEqual(planned.plan.actions.map((a) => a.action.inputs.item), ['rembg python=3.11'], 'an entry saved without its Python is still the tool by name');
  const stateRoot = path.join(m.root, 'state');
  const run = await applyLoad({ planned, approval: planned.digest, stateRoot, journal: openJournal({ stateRoot, home: m.home }), adapters: { lists: listAdapter({ profile: p, ctx: m.ctx }) } });
  assert.deepEqual(run.results.map((r) => r.status), ['changed'], run.results[0].evidence[0].summary);
  assert.ok(m.state().calls.includes('uv tool install rembg --python 3.11'), m.state().calls.join(' | '));
});

test('a list waits for the winget entry of the same load that installs its program', async (t) => {
  const m = machine(t, {});
  const p = { vscodeExtensions: ['example.theme'], ghExtensions: ['example/gh-dash'], packageLists: { wingetPackages: ['Microsoft.VisualStudioCode', 'Example.Other'] } };
  const lists = await planLists({ profile: p, ctx: { ...m.ctx, registry: await builtinRegistry() } });
  const after = Object.fromEntries(lists.desired.map((d) => [d.inputs.item, d.after]));
  assert.deepEqual(after['example.theme'], ['list:packageLists.wingetPackages:Microsoft.VisualStudioCode']);
  assert.deepEqual(after['example/gh-dash'], []);
});

// Measured 2026-11-06 on the clean Windows guest: Unity, Slack and Claude installed and were missing
// from winget export, and three runtimes already there made winget install exit 0x8A15002B.
test('a winget package export leaves out counts as there when winget list finds it', async (t) => {
  const m = machine(t, { winget: ['Already.There'], wingetHidden: ['Hidden.Old'] });
  const p = { packageLists: { wingetPackages: ['Already.There', 'Hidden.Old', 'Hidden.New'] } };
  const lists = await planLists({ profile: p, ctx: m.ctx });
  assert.deepEqual(lists.desired.map((d) => d.inputs.item), ['Hidden.New']);
  const planned = planLoad({ dataRoot: m.root, profile: { files: [], dirs: [] }, home: m.home, support: loadSupport(), lists: lists.desired });
  const stateRoot = path.join(m.root, 'state');
  const run = await applyLoad({ planned, approval: planned.digest, stateRoot, journal: openJournal({ stateRoot, home: m.home }), adapters: { lists: listAdapter({ profile: p, ctx: m.ctx }) } });
  assert.deepEqual(run.results.map((r) => r.status + ' ' + r.evidence[0].summary), ['changed added Hidden.New to packageLists.wingetPackages']);
  assert.deepEqual((await planLists({ profile: p, ctx: m.ctx })).desired, []);
});

// Measured 2026-11-06 on the clean Windows guest: Bandisoft.Bandizip's download did not match the hash
// its winget-pkgs manifest names, which no setting on this machine can fix.
test('a winget package whose manifest hash is wrong upstream is a gap naming that manifest', { skip: process.platform !== 'win32' && 'winget exit codes are Windows exit codes' }, async (t) => {
  const m = machine(t, {});
  const p = { packageLists: { wingetPackages: ['Broken.Manifest'] } };
  const planned = planLoad({ dataRoot: m.root, profile: { files: [], dirs: [] }, home: m.home, support: loadSupport(), lists: (await planLists({ profile: p, ctx: m.ctx })).desired });
  const stateRoot = path.join(m.root, 'state');
  const run = await applyLoad({ planned, approval: planned.digest, stateRoot, journal: openJournal({ stateRoot, home: m.home }), adapters: { lists: listAdapter({ profile: p, ctx: m.ctx }) } });
  assert.deepEqual(run.results.map((r) => r.status), ['unsupported']);
  assert.match(run.results[0].evidence[0].summary, /^upstream-manifest: the winget-pkgs manifest of Broken\.Manifest/);
});

// Measured 2026-11-06 on the clean Windows guest: winget list found Anthropic.Claude minutes after its
// install returned, so the read right after the install called it missing.
test('a winget package its installer registers after returning is found by asking again', async (t) => {
  const m = machine(t, {});
  m.ctx.settleMs = 10;
  const p = { packageLists: { wingetPackages: ['Slow.Register'] } };
  const planned = planLoad({ dataRoot: m.root, profile: { files: [], dirs: [] }, home: m.home, support: loadSupport(), lists: (await planLists({ profile: p, ctx: m.ctx })).desired });
  const stateRoot = path.join(m.root, 'state');
  const run = await applyLoad({ planned, approval: planned.digest, stateRoot, journal: openJournal({ stateRoot, home: m.home }), adapters: { lists: listAdapter({ profile: p, ctx: m.ctx }) } });
  assert.deepEqual(run.results.map((r) => r.status + ' ' + r.evidence[0].summary), ['changed added Slow.Register to packageLists.wingetPackages']);
});

test('a winget install that finds the package already there is no failure', { skip: process.platform !== 'win32' && 'winget exit codes are Windows exit codes' }, async (t) => {
  const m = machine(t, { wingetHidden: ['Hidden.Runtime'] });
  const p = { packageLists: { wingetPackages: ['Hidden.Runtime'] } };
  const entry = { list: 'packageLists.wingetPackages', item: 'Hidden.Runtime' };
  const planned = planLoad({ dataRoot: m.root, profile: { files: [], dirs: [] }, home: m.home, support: loadSupport(), lists: [{ id: 'list:packageLists.wingetPackages:Hidden.Runtime', adapterId: 'lists', operation: 'configure', inputs: entry, writes: ['package:winget/Hidden.Runtime'], after: [], permissions: ['network', 'write-home'] }] });
  const stateRoot = path.join(m.root, 'state');
  const run = await applyLoad({ planned, approval: planned.digest, stateRoot, journal: openJournal({ stateRoot, home: m.home }), adapters: { lists: listAdapter({ profile: p, ctx: m.ctx }) } });
  assert.deepEqual(run.results.map((r) => r.status), ['changed'], run.results[0].evidence[0].summary);
});

test('a PATH entry under the home is found by the action the plan made portable', { skip: process.platform !== 'win32' && 'the registry user PATH is Windows only' }, async (t) => {
  // Measured 2026-11-06 on the clean Windows guest: every pathEntries action failed as no list
  // entry {HOME}\.local\bin in this profile, since the plan writes the home as a token.
  const m = machine(t, {});
  const added = [];
  m.ctx.addToPath = async (d) => { added.push(d); return { changed: true }; };
  m.ctx.userPath = () => added.join(';');
  const p = { pathEntries: ['{HOME}/.local/bin'] };
  const planned = planLoad({ dataRoot: m.root, profile: { files: [], dirs: [] }, home: m.home, support: loadSupport(), lists: (await planLists({ profile: p, ctx: m.ctx })).desired });
  assert.equal(planned.plan.actions[0].action.inputs.item, '{HOME}\\.local\\bin');
  const stateRoot = path.join(m.root, 'state');
  const run = await applyLoad({ planned, approval: planned.digest, stateRoot, journal: openJournal({ stateRoot, home: m.home }), adapters: { lists: listAdapter({ profile: p, ctx: m.ctx }) } });
  assert.deepEqual(run.results.map((r) => r.status), ['changed'], run.results[0].evidence[0].summary);
  assert.deepEqual(added, [path.join(m.home, '.local', 'bin')]);
});

test('a manager that starts a program the same load installed finds it on its PATH', async (t) => {
  // Measured 2026-11-06 on the clean Windows guest: npx skills and claude plugin marketplace add
  // found no git, which Git arrived with after agenv started.
  const m = machine(t, {});
  const later = path.join(m.root, 'later');
  mkdirSync(later, { recursive: true });
  if (process.platform === 'win32') writeFileSync(path.join(later, 'helper.cmd'), '@exit /b 0\r\n');
  else { writeFileSync(path.join(later, 'helper'), '#!/bin/sh\nexit 0\n'); chmodSync(path.join(later, 'helper'), 0o755); }
  const ghFake = String.raw`
const r = require('child_process').spawnSync('helper', [], { shell: true, stdio: 'ignore' });
const fs = require('fs'); const st = JSON.parse(fs.readFileSync(process.env.FAKE_STATE, 'utf8'));
if (process.argv[2] === 'extension' && process.argv[3] === 'list') process.stdout.write(st.have.gh.map((x) => 'gh ' + x + '\t' + x + '\tv1').join('\n') + '\n');
else if (r.status !== 0) { console.error('helper: command not found (status ' + r.status + ', error ' + (r.error && r.error.code) + ', PATH ' + process.env.PATH + ')'); process.exit(1); }
else { st.have.gh.push(process.argv[4]); fs.writeFileSync(process.env.FAKE_STATE, JSON.stringify(st)); }
`;
  fakeCommand(path.join(m.root, 'bin'), 'gh', ghFake);
  m.ctx.freshPath = () => later;
  const p = { ghExtensions: ['example/gh-dash'] };
  const planned = planLoad({ dataRoot: m.root, profile: { files: [], dirs: [] }, home: m.home, support: loadSupport(), lists: (await planLists({ profile: p, ctx: m.ctx })).desired });
  const stateRoot = path.join(m.root, 'state');
  const run = await applyLoad({ planned, approval: planned.digest, stateRoot, journal: openJournal({ stateRoot, home: m.home }), adapters: { lists: listAdapter({ profile: p, ctx: m.ctx }) } });
  assert.deepEqual(run.results.map((r) => r.status + ' ' + r.evidence[0].summary), ['changed added example/gh-dash to ghExtensions']);
});

test('a list whose program arrives earlier in the same load is read back through a fresh lookup', async (t) => {
  // Measured 2026-11-06 on the clean Windows guest: VS Code, Claude Code, Codex and npm installed by
  // the same load were missing from agenv's own PATH, so every extension and plugin they installed
  // read back as absent and its action failed.
  const m = machine(t, {});
  const later = path.join(m.root, 'later');
  for (const f of readdirSync(path.join(m.root, 'bin')).filter((f) => /^code(\.|$)/.test(f))) renameSync(path.join(m.root, 'bin', f), path.join(mkdirSync(later, { recursive: true }) ?? later, f));
  let installed = false;
  m.ctx.freshWhich = async (c) => (installed && c === 'code' ? path.join(later, process.platform === 'win32' ? 'code.cmd' : 'code') : null);
  const p = { vscodeExtensions: ['example.theme'] };
  const lists = await planLists({ profile: p, ctx: m.ctx, installing: new Set(['vscode']) });
  const planned = planLoad({ dataRoot: m.root, profile: { files: [], dirs: [] }, home: m.home, support: loadSupport(), lists: lists.desired });
  installed = true;
  const stateRoot = path.join(m.root, 'state');
  const run = await applyLoad({ planned, approval: planned.digest, stateRoot, journal: openJournal({ stateRoot, home: m.home }), adapters: { lists: listAdapter({ profile: p, ctx: m.ctx }) } });
  assert.deepEqual(run.results.map((r) => r.status + ' ' + r.evidence[0].summary), ['changed added example.theme to vscodeExtensions']);
});

test('load sets a missing user environment variable once and a second load has nothing to do', { skip: process.platform !== 'win32' && 'the env list restores only on Windows' }, async (t) => {
  const m = machine(t, {});
  const p = { env: { AGENV_FIXTURE_HOME: '{HOME}/fixture' } };
  const plan = async () => planLoad({ dataRoot: m.root, profile: { files: [], dirs: [] }, home: m.home, support: loadSupport(), lists: (await planLists({ profile: p, ctx: m.ctx })).desired });
  const first = await plan();
  assert.deepEqual(first.plan.actions.map((a) => a.action.inputs.list + ' ' + a.action.inputs.item), ['env AGENV_FIXTURE_HOME']);
  const stateRoot = path.join(m.root, 'state');
  const run = await applyLoad({ planned: first, approval: first.digest, stateRoot, journal: openJournal({ stateRoot, home: m.home }), adapters: { lists: listAdapter({ profile: p, ctx: m.ctx }) } });
  assert.deepEqual(run.results.map((r) => r.status), ['changed']);
  assert.equal(m.ctx.userEnv.get('AGENV_FIXTURE_HOME'), path.join(m.home, 'fixture').replaceAll('/', '\\'));
  assert.deepEqual((await plan()).plan.actions, []);
});

// Connectors and Chrome extensions are read from the files their owners keep (the tool list Codex
// caches for the signed-in account, the named Chrome profile's preferences), and a missing one is a
// step for a person, since both need a sign-in or a store click that agenv never makes.
function personLists(m) {
  const cache = path.join(m.home, '.codex', 'cache', 'codex_apps_tools');
  mkdirSync(cache, { recursive: true });
  writeFileSync(path.join(cache, 'tools.json'), JSON.stringify({ tools: [{ connector_id: 'connector_gmail', connector_name: 'Gmail' }, { connector_id: 'connector_openai_web', connector_name: 'Web' }] }));
  const userData = process.platform === 'win32' ? path.join(m.home, 'AppData', 'Local', 'Google', 'Chrome', 'User Data') : process.platform === 'darwin' ? path.join(m.home, 'Library', 'Application Support', 'Google', 'Chrome') : path.join(m.home, '.config', 'google-chrome');
  mkdirSync(path.join(userData, 'Profile 1'), { recursive: true });
  writeFileSync(path.join(userData, 'Local State'), JSON.stringify({ profile: { info_cache: { 'Profile 1': { name: 'Work' } } } }));
  writeFileSync(path.join(userData, 'Profile 1', 'Preferences'), JSON.stringify({ extensions: { settings: { aaa: { manifest: { name: 'Reader' }, location: 1 }, bbb: { manifest: { name: 'Component' }, location: 5 } } } }));
  return userData;
}

test('Chrome account selection survives a renamed profile and declines ambiguous or missing accounts', async (t) => {
  const m = machine(t, {});
  const userData = personLists(m);
  const cache = {
    'Profile 1': { name: 'Renamed', user_name: 'reader@example.test' },
    'Profile 2': { name: 'Work', user_name: 'other@example.test' },
  };
  const writeState = () => writeFileSync(path.join(userData, 'Local State'), JSON.stringify({ profile: { info_cache: cache } }));
  writeState();
  const profile = { chromeExtensions: { profile: 'Work', account: ' Reader@Example.Test ', list: ['aaa Reader'] } };
  const plan = () => planLists({ profile, ctx: m.ctx });
  const loaded = await plan();
  assert.equal(loaded.report.find((row) => row.key === 'chromeExtensions.list').present, 1);
  assert.doesNotMatch(JSON.stringify(loaded), /example\.test/i);
  const saved = await readLists({ profile, ctx: m.ctx, file: () => null });
  assert.deepEqual(saved.values['chromeExtensions.list'], ['aaa Reader']);
  cache['Profile 2'].user_name = cache['Profile 1'].user_name;
  writeState();
  for (const account of [profile.chromeExtensions.account, 'absent@example.test']) {
    profile.chromeExtensions.account = account;
    const result = await plan();
    assert.equal(result.desired[0].block.code, 'list-unreadable');
    assert.doesNotMatch(JSON.stringify(result), /example\.test/i);
  }
});

test('connectors and Chrome extensions are saved from their owners\' files and a missing one is planned for a person', async (t) => {
  const m = machine(t, {});
  personLists(m);
  const saved = { chatgptConnectors: { list: [] }, chromeExtensions: { profile: 'Work', list: [] } };
  writeFileSync(path.join(m.root, 'manifest.json'), JSON.stringify(saved, null, 2) + '\n');
  const lists = await readLists({ profile: saved, ctx: m.ctx, file: () => null });
  const changes = preview({ entries: [], conflicts: [], refused: [], failures: [], authRequirements: [], lists: lists.values, dataRoot: m.root }).preview.listChanges;
  assert.deepEqual(changes.map((c) => [c.key, c.added]), [['chatgptConnectors.list', ['Gmail']], ['chromeExtensions.list', ['aaa Reader']]]);
  const wanted = { chatgptConnectors: { list: ['Gmail', 'Linear'] }, chromeExtensions: { profile: 'Work', list: ['aaa Reader', 'ccc Notes'] } };
  const planned = await planLists({ profile: wanted, ctx: m.ctx });
  assert.deepEqual(planned.desired.map((x) => [x.inputs.list, x.inputs.item, x.block?.code].join(' ')).sort(), ['chatgptConnectors.list Linear person-step', 'chromeExtensions.list ccc Notes person-step']);
});

test('a winget export that failed after writing part of its file is no list, for load or save', async (t) => {
  const m = machine(t, { winget: ['Example.Part'], wingetFails: 'export' });
  const p = { packageLists: { wingetPackages: ['Example.Part', 'Example.Rest'] } };
  const { desired } = await planLists({ profile: p, ctx: m.ctx });
  assert.deepEqual(desired.map((d) => d.block?.code), ['list-unreadable']);
  assert.match(desired[0].block.reason, /Failed when opening source/);
  const lists = await readLists({ profile: p, ctx: m.ctx, file: () => null });
  assert.deepEqual(lists.values, {});
  assert.deepEqual(lists.skipped.map((x) => x.key), ['packageLists.wingetPackages']);
});

test('a winget search that failed blocks its package instead of planning an install over it', async (t) => {
  const m = machine(t, { winget: ['Example.Here'], wingetFails: 'list' });
  const { desired, report } = await planLists({ profile: { packageLists: { wingetPackages: ['Example.Here', 'Example.Unknown'] } }, ctx: m.ctx });
  assert.deepEqual(desired.map((d) => [d.inputs.item, d.block?.code]), [['Example.Unknown', 'list-unreadable']]);
  assert.match(desired[0].block.reason, /No sources match/);
  assert.equal(report[0].present, 1);
});

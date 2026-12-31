// The manifest lists on load and save, against a throwaway home and fake owner programs: load plans
// only the entries the fake programs do not report, applies each through its program's own command
// (npm install -g at the pinned version, claude plugin install, the skills CLI with the profile's
// arguments, git config --global) and a second plan is empty; save proposes the lists the programs
// report. The coverage gate fails on any top-level manifest section that neither save nor load
// handles and no exclusion explains.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pinConflicts } from '../src/package-owners.mjs';
import { LISTS, listAdapter, planLists, readLists } from '../src/profiles/lists.mjs';
import { COVERAGE, uncovered } from '../src/profiles/sections.mjs';
import { applyLoad, planLoad } from '../src/profiles/load.mjs';
import { openJournal } from '../src/journal.mjs';
import { loadSupport } from '../src/inventory.mjs';
import { commitSave, preview } from '../src/profiles/save.mjs';
import { fakeCommand } from './fixtures/fake-manager.mjs';
import { sandboxHome } from './helpers/sandbox.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

// Every program shares one state file: what it holds, and every argument list it was called with.
const FAKE = String.raw`
const fs = require('fs'); const path = require('path');
const name = path.basename(process.argv[1]).replace(/\.cjs$/, '');
const args = process.argv.slice(2);
const st = JSON.parse(fs.readFileSync(process.env.FAKE_STATE, 'utf8'));
st.calls.push([name, ...args]);
const save = () => fs.writeFileSync(process.env.FAKE_STATE, JSON.stringify(st));
const out = (s) => process.stdout.write(s);
if (name === 'npm' && args[0] === 'ls') out(JSON.stringify({ dependencies: Object.fromEntries(st.npm.map((s) => [s.slice(0, s.lastIndexOf('@')), { version: s.slice(s.lastIndexOf('@') + 1) }])) }));
else if (name === 'npm' && args[0] === 'install') { const spec = args[2]; st.npm = st.npm.filter((s) => s.slice(0, s.lastIndexOf('@')) !== spec.slice(0, spec.lastIndexOf('@'))).concat(spec); }
else if (name === 'claude' && args.join(' ') === 'plugin list --json') out(JSON.stringify(st.claude.map((id) => ({ id }))));
else if (name === 'claude' && args.join(' ') === 'plugin marketplace list --json') out(JSON.stringify(st.markets.map((name) => ({ name }))));
else if (name === 'claude' && args[1] === 'install') st.claude.push(args[2]);
else if (name === 'npx') { const src = args[args.indexOf('add') + 1]; const lock = path.join(process.env.FAKE_HOME, '.agents', '.skill-lock.json'); fs.mkdirSync(path.dirname(lock), { recursive: true }); const l = fs.existsSync(lock) ? JSON.parse(fs.readFileSync(lock, 'utf8')) : { skills: {} }; const skill = src.split('/').pop(); if (!st.dropped) { const dir = path.join(process.env.FAKE_HOME, '.agents', 'skills', skill); fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, 'SKILL.md'), '# ' + skill); } l.skills[skill] = { sourceUrl: src + '.git' }; fs.writeFileSync(lock, JSON.stringify(l)); }
else if (name === 'git' && args.includes('--get-regexp')) { if (!Object.keys(st.git).length) process.exit(1); out(Object.entries(st.git).map(([k, v]) => k + '\n' + v + '\0').join('')); }
else if (name === 'git' && args[0] === 'config') st.git[args[2]] = args[3];
else if (name === 'git' && args[0] === '--exec-path') out((process.env.FAKE_GIT_ROOT ?? '') + '/mingw64/libexec/git-core\n');
else if (name === 'code' && args[0] === '--list-extensions') out(st.code.join('\n') + '\n');
save();
`;

function machine(t, state) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'agenv-lists-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, 'home');
  const bin = path.join(root, 'bin');
  mkdirSync(home, { recursive: true });
  for (const n of ['npm', 'claude', 'npx', 'git', 'code']) fakeCommand(bin, n, FAKE);
  const stateFile = path.join(root, 'state.json');
  writeFileSync(stateFile, JSON.stringify({ calls: [], npm: [], claude: [], markets: [], git: {}, code: [], ...state }));
  const base = Object.fromEntries(Object.entries(process.env).filter(([k]) => k.toUpperCase() !== 'PATH'));
  const env = { ...base, PATH: bin + path.delimiter + path.dirname(process.execPath), FAKE_STATE: stateFile, FAKE_HOME: home };
  const ctx = { env, platform: process.platform, arch: process.arch, home, applicationRoot: ROOT, userEnv: new Map(), userPath: () => '', fetch: async () => ({ ok: true, status: 200, json: async () => ({}) }) };
  return { root, home, ctx, state: () => JSON.parse(readFileSync(stateFile, 'utf8')) };
}

const profile = {
  npmGlobals: ['have@1.0.0', 'want@2.0.0'],
  claudePlugins: { marketplaces: { official: 'github:example/official' }, enabled: ['kept@official', 'new@official', 'cc@builtin'] },
  skillPackages: [{ source: 'https://github.com/example/skills' }],
  skillInstall: { cli: 'npx -y skills@latest', args: ['add', '<source>', '--global', '--agent', '*', '--skill', '*', '-y'] },
  git: { config: { 'user.name': 'Fixture User' } },
};

async function loadOnce(m, p = profile) {
  const lists = await planLists({ profile: p, ctx: m.ctx });
  const planned = planLoad({ dataRoot: m.root, profile: { files: [], dirs: [] }, home: m.home, support: loadSupport(), lists: lists.desired });
  return { lists, planned };
}

test('load plans only the missing list entries, runs each owner program, and a second load has nothing to do', async (t) => {
  const m = machine(t, { npm: ['have@1.0.0', 'want@1.9.0'], claude: ['kept@official'], markets: ['official'] });
  const first = await loadOnce(m);
  assert.deepEqual(first.planned.plan.actions.map((a) => a.action.inputs.list + ' ' + a.action.inputs.item).sort(), ['claudePlugins.enabled new@official', 'git user.name=Fixture User', 'npmGlobals want@2.0.0', 'skillPackages https://github.com/example/skills']);
  assert.deepEqual(first.lists.report.find((r) => r.key === 'claudePlugins.enabled').skipped, ['cc@builtin ships with Claude Code']);
  const run = await applyLoad({ planned: first.planned, approval: first.planned.digest, stateRoot: path.join(m.root, 'state'), journal: openJournal({ stateRoot: path.join(m.root, 'state'), home: m.home }), adapters: { lists: listAdapter({ profile, ctx: m.ctx }) } });
  assert.deepEqual(run.results.map((r) => r.status), ['changed', 'changed', 'changed', 'changed'], JSON.stringify(run.results.map((r) => r.evidence[0].summary)));
  const calls = m.state().calls.filter((c) => !['ls', 'list', '--get-regexp'].some((v) => c.includes(v)));
  assert.deepEqual(calls.map((c) => c.join(' ')).filter((c) => c !== 'npm --version').sort(), ['claude plugin install new@official', 'git config --global user.name Fixture User', 'npm install -g want@2.0.0 --ignore-scripts', 'npx -y skills@latest add https://github.com/example/skills --global --agent * --skill * -y']);
  const second = await loadOnce(m);
  assert.deepEqual(second.planned.plan.actions, []);
});

// The skills lock outlives a folder someone deleted, so the folder is what says the skill is here.
test('a skill package whose folder is gone is planned again and comes back, whatever the skills lock says', async (t) => {
  const m = machine(t, {});
  const p = { skillPackages: [{ source: 'https://github.com/example/skills' }] };
  const [skills, lock] = [path.join(m.home, '.agents', 'skills'), path.join(m.home, '.agents', '.skill-lock.json')];
  const row = async (profile = p) => (await planLists({ profile, ctx: m.ctx })).report[0];
  const apply = async () => { const [d] = (await planLists({ profile: p, ctx: m.ctx })).desired; return listAdapter({ profile: p, ctx: m.ctx }).apply({ ...d, resourceKeys: d.writes }); };
  mkdirSync(path.join(skills, 'my-skill.v2'), { recursive: true });
  writeFileSync(path.join(skills, 'my-skill.v2', 'SKILL.md'), '# mine');
  const record = (extra = {}) => writeFileSync(lock, JSON.stringify({ skills: { skills: { sourceUrl: 'https://github.com/example/skills.git', ...extra }, 'My Skill.v2': { sourceUrl: 'https://github.com/example/skills.git' }, other: { sourceUrl: 'https://github.com/example/other.git' } } }));
  record();
  const gone = await row();
  assert.deepEqual([gone.present, gone.missing], [0, 1], 'one of its two folders is gone');
  assert.match(gone.note, /skills lock records skills, .*no folder/, 'the note names the skill and not the one that is there');
  assert.equal((await apply()).status, 'changed');
  assert.deepEqual([(await row()).present, readFileSync(path.join(skills, 'skills', 'SKILL.md'), 'utf8')], [1, '# skills']);
  // Copies in an agent's own folder leave none in the shared one, so there the lock is all there is to read.
  rmSync(path.join(skills, 'skills'), { recursive: true });
  record({ installMode: 'copy' });
  assert.equal((await row()).present, 1);
  record();
  for (const args of [['add', '<source>', '--global', '--agent', 'claude-code', '-y'], ['add', '<source>', '--global', '--agent', '*', '--copy']]) assert.equal((await row({ ...p, skillInstall: { args } })).present, 1, args.join(' '));
  assert.equal((await row({ ...p, skillInstall: { args: ['add', '<source>', '-a', 'codex', 'claude-code', '-y'] } })).missing, 1);
});

test('a skill its source no longer ships fails the install with what to run', async (t) => {
  const m = machine(t, { dropped: true });
  const p = { skillPackages: [{ source: 'https://github.com/example/skills' }] };
  const [d] = (await planLists({ profile: p, ctx: m.ctx })).desired;
  const done = await listAdapter({ profile: p, ctx: m.ctx }).apply({ ...d, resourceKeys: d.writes });
  assert.equal(done.status, 'failed');
  assert.match(done.summary, /skills.*no folder.*skills remove skills --global/);
});

// The real git, whose global file the test names.
test('a global Git configuration that cannot be read blocks the list, and one that is not there is empty', async (t) => {
  const m = machine(t, {});
  const p = { git: { config: { 'user.name': 'Fixture User', 'core.editor': 'vi' } } };
  const file = path.join(m.root, 'gitconfig');
  const plan = () => planLists({ profile: p, ctx: { ...m.ctx, env: { ...process.env, GIT_CONFIG_GLOBAL: file } } });
  assert.deepEqual((await plan()).desired.map((d) => [d.inputs.item, d.block ?? null]), [['user.name=Fixture User', null], ['core.editor=vi', null]]);
  writeFileSync(file, '[user]\n\tname = Fixture User\n[alias]\n\tx = "!f() {\\n}"\n');
  assert.deepEqual((await plan()).desired.map((d) => d.inputs.item), ['core.editor=vi']);
  writeFileSync(file, '{ "not": "a git config" }\n');
  const { desired: [broken], report } = await plan();
  assert.equal(broken.block.code, 'list-unreadable');
  assert.match(broken.block.reason, /bad config line 1/);
  assert.equal(report[0].present, 0);
});

// Measured 2026-11-06 on the clean Windows guest: gpg.exe was not there yet when the load planned, so
// git never got its gpg.program though Git for Windows arrived from the winget list of that load.
test('git gets the gpg Git for Windows ships when the winget list of the same load installs it', { skip: process.platform !== 'win32' && 'it plans the list as win32, whose command lookup needs the Windows file extensions the fake git lacks elsewhere' }, async (t) => {
  const m = machine(t, {});
  const p = { git: { config: {}, gpgProgram: { windows: path.join(m.root, 'Git', 'usr', 'bin', 'gpg.exe') } }, packageLists: { wingetPackages: ['Git.Git'] } };
  const items = (await planLists({ profile: p, ctx: { ...m.ctx, platform: 'win32' } })).desired.filter((d) => d.inputs.list === 'git');
  assert.deepEqual(items.map((d) => d.inputs.item.split(/[= ]/)[0]).sort(), ['PATH', 'gpg.program']);
  assert.ok(items.every((d) => d.after.includes('list:packageLists.wingetPackages:Git.Git') || d.after.length === 0), 'ordered after the Git for Windows entry when it is planned');
});

// A Git for Windows of this machine, in a folder of the test.
const gpgSkip = { skip: process.platform !== 'win32' && 'gpg.program is set on Windows only' };
function gitForWindows(t, { gpg }) {
  const m = machine(t, {});
  const root = path.join(m.root, 'apps', 'Git');
  const file = path.join(root, 'usr', 'bin', 'gpg.exe');
  const ship = () => { mkdirSync(path.dirname(file), { recursive: true }); writeFileSync(file, ''); };
  if (gpg) ship();
  const onPath = [];
  Object.assign(m.ctx, { env: { ...m.ctx.env, FAKE_GIT_ROOT: root.replaceAll('\\', '/') }, userPath: () => onPath.join(';'), addToPath: (dir) => { onPath.push(dir); return { changed: true }; } });
  const declared = 'Q:/Example/Git/usr/bin/gpg.exe';
  const apply = async (p, desired) => {
    const adapter = listAdapter({ profile: p, ctx: m.ctx });
    for (const d of desired) { const r = await adapter.apply({ ...d, resourceKeys: d.writes }); assert.equal(r.status, 'changed', r.summary); }
  };
  return { m, file, ship, declared, onPath, apply };
}

test('a gpg path of another machine becomes the gpg of the Git installed here', gpgSkip, async (t) => {
  const { m, file, declared, onPath, apply } = gitForWindows(t, { gpg: true });
  const p = { git: { config: {}, gpgProgram: { windows: declared } } };
  const { desired } = await planLists({ profile: p, ctx: m.ctx });
  assert.deepEqual(desired.map((d) => [d.inputs.item, d.block]), [['gpg.program=' + file.replaceAll('\\', '/'), undefined], ['PATH ' + path.dirname(file), undefined]]);
  await apply(p, desired);
  assert.equal(m.state().git['gpg.program'], file.replaceAll('\\', '/'));
  assert.deepEqual(onPath, [path.dirname(file)]);
  assert.deepEqual((await planLists({ profile: p, ctx: m.ctx })).desired, []);
});

test('a gpg found nowhere is a blocked item that says where it was looked for', gpgSkip, async (t) => {
  const { m, declared } = gitForWindows(t, { gpg: false });
  const { desired } = await planLists({ profile: { git: { config: {}, gpgProgram: { windows: declared } } }, ctx: m.ctx });
  assert.equal(desired.length, 1);
  assert.ok(desired[0].block.reason.includes(declared), desired[0].block.reason);
  assert.match(desired[0].block.reason, /PATH/);
});

test('the gpg that arrives with Git for Windows is used where that installer put it', gpgSkip, async (t) => {
  const { m, file, ship, declared, apply } = gitForWindows(t, { gpg: false });
  const p = { git: { config: {}, gpgProgram: { windows: declared } }, packageLists: { wingetPackages: ['Git.Git'] } };
  const desired = (await planLists({ profile: p, ctx: m.ctx })).desired.filter((d) => d.inputs.list === 'git');
  assert.deepEqual(desired.map((d) => d.block), [undefined, undefined]);
  ship();
  await apply(p, desired);
  assert.equal(m.state().git['gpg.program'], file.replaceAll('\\', '/'));
});

// Measured 2026-11-06: npm install -g pyright after basedpyright (or the other way round) exits with
// File exists on the pyright shim, so a new PC never held both packages the profile declares.
test('a declared npm package whose command another declared package already ships still installs', async (t) => {
  const m = machine(t, {});
  const prefix = path.join(m.root, 'prefix');
  const npmFake = String.raw`
const fs = require('fs'); const path = require('path');
const st = JSON.parse(fs.readFileSync(process.env.FAKE_STATE, 'utf8')); const args = process.argv.slice(2);
const prefix = process.env.FAKE_PREFIX; fs.mkdirSync(prefix, { recursive: true });
if (args[0] === 'ls') process.stdout.write(JSON.stringify({ dependencies: Object.fromEntries(st.npm.map((s) => [s.slice(0, s.lastIndexOf('@')), { version: s.slice(s.lastIndexOf('@') + 1) }])) }));
else if (args[0] === 'install') { const spec = args.find((arg) => arg.includes('@')); const name = spec.slice(0, spec.lastIndexOf('@')); const shim = path.join(prefix, 'pyright.cmd');
  if (fs.existsSync(shim) && !args.includes('--force')) { process.stderr.write('npm error code EEXIST\nnpm error File exists: ' + shim + '\nnpm error Remove the existing file and try again\n'); process.exit(1); }
  fs.writeFileSync(shim, '"%dp0%\\node_modules\\' + name + '\\index.js" %*\r\n'); st.npm.push(spec); fs.writeFileSync(process.env.FAKE_STATE, JSON.stringify(st)); }
`;
  fakeCommand(path.join(m.root, 'bin'), 'npm', npmFake);
  m.ctx.env.FAKE_PREFIX = prefix;
  const p = { npmGlobals: ['basedpyright@1.40.2', 'pyright@1.1.414'] };
  const planned = planLoad({ dataRoot: m.root, profile: { files: [], dirs: [] }, home: m.home, support: loadSupport(), lists: (await planLists({ profile: p, ctx: m.ctx })).desired });
  const stateRoot = path.join(m.root, 'state');
  const run = await applyLoad({ planned, approval: planned.digest, stateRoot, journal: openJournal({ stateRoot, home: m.home }), adapters: { lists: listAdapter({ profile: p, ctx: m.ctx }) } });
  assert.deepEqual(run.results.map((r) => r.status), ['changed', 'changed'], JSON.stringify(run.results.map((r) => r.evidence[0].summary)));
  writeFileSync(path.join(prefix, 'pyright.cmd'), 'a file no declared package wrote');
  const other = { npmGlobals: ['basedpyright@1.40.2', 'pyright@1.1.414', 'third@1.0.0'] };
  const third = planLoad({ dataRoot: m.root, profile: { files: [], dirs: [] }, home: m.home, support: loadSupport(), lists: (await planLists({ profile: other, ctx: m.ctx })).desired });
  const refused = await applyLoad({ planned: third, approval: third.digest, stateRoot, journal: openJournal({ stateRoot, home: m.home }), adapters: { lists: listAdapter({ profile: other, ctx: m.ctx }) } });
  assert.deepEqual(refused.results.map((r) => r.status), ['failed'], 'a file no declared package owns is never overwritten');
});

test('a plugin from a private GitHub marketplace waits for the person to sign in to GitHub', async (t) => {
  const m = machine(t, { markets: ['official'], claude: [] });
  const dataRoot = path.join(m.root, 'data');
  mkdirSync(path.join(dataRoot, 'configs', 'claude'), { recursive: true });
  writeFileSync(path.join(dataRoot, 'configs', 'claude', 'settings.json'), JSON.stringify({ extraKnownMarketplaces: { mine: { source: { source: 'github', repo: 'me/private' } }, open: { source: { source: 'github', repo: 'me/public' } } } }));
  const ctx = { ...m.ctx, dataRoot, fetch: async (url) => ({ status: url.endsWith('/private') ? 404 : 200 }) };
  const p = { claudePlugins: { marketplaces: { official: 'github:example/official' }, enabled: ['a@mine', 'b@open', 'c@official'] } };
  const lists = await planLists({ profile: p, ctx });
  assert.deepEqual(lists.desired.filter((d) => d.inputs.list === 'claudePlugins.enabled').map((d) => [d.inputs.item, d.block?.code ?? null]).sort(), [['a@mine', 'person-step'], ['b@open', null], ['c@official', null]]);
});

test('a list whose program is missing is one blocked action naming it, and nothing runs for it', async (t) => {
  const m = machine(t, {});
  const lists = await planLists({ profile: { vscodeExtensions: ['a.b'], ghExtensions: ['x/y'] }, ctx: { ...m.ctx, env: { ...m.ctx.env, PATH: path.dirname(process.execPath) } } });
  assert.deepEqual(lists.desired.map((d) => [d.id, d.block?.code]), [['list:ghExtensions', 'missing-manager'], ['list:vscodeExtensions', 'missing-manager']]);
});

test('save proposes each list as its program reports it, and a second save has nothing to change', async (t) => {
  const m = machine(t, { npm: ['have@1.1.0', 'other@9.0.0'], code: ['b.c', 'a.b'] });
  const dataRoot = path.join(m.root, 'data');
  mkdirSync(dataRoot);
  const manifest = { files: [], dirs: [], npmGlobals: ['have@1.0.0', 'gone@2.0.0'], vscodeExtensions: ['a.b'], mcpServers: { sources: { codex: 'configs/codex/config.toml' }, codex: [] } };
  writeFileSync(path.join(dataRoot, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  const toml = '[mcp_servers.docs]\nurl = "https://example.invalid/mcp?x=1"\n\n[mcp_servers.local]\ncommand = "C:/tools/run.exe"\nargs = ["--x"]\n';
  const file = (repo) => (repo === 'configs/codex/config.toml' ? toml : null);
  const lists = await readLists({ profile: manifest, ctx: m.ctx, file });
  const prepared = preview({ entries: [], conflicts: [], refused: [], failures: [], authRequirements: [], lists: lists.values, dataRoot });
  assert.deepEqual(prepared.preview.listChanges, [
    { key: 'npmGlobals', removed: ['have@1.0.0', 'gone@2.0.0'], added: ['have@1.1.0'] },
    { key: 'vscodeExtensions', removed: [], added: ['b.c'] },
    { key: 'mcpServers.codex', removed: [], added: ['docs http https://example.invalid/mcp', 'local stdio run.exe'] },
  ]);
  commitSave(prepared, { approval: prepared.preview.digest });
  const saved = JSON.parse(readFileSync(path.join(dataRoot, 'manifest.json'), 'utf8'));
  assert.deepEqual([saved.npmGlobals, saved.vscodeExtensions, saved.mcpServers.codex], [['have@1.1.0'], ['a.b', 'b.c'], ['docs http https://example.invalid/mcp', 'local stdio run.exe']]);
  const again = await readLists({ profile: saved, ctx: m.ctx, file });
  assert.deepEqual(preview({ entries: [], conflicts: [], refused: [], failures: [], authRequirements: [], lists: again.values, dataRoot }).preview.listChanges, []);
});

// Measured 2026-12-10: Gemini's and Kiro's settings were never captured, so every save skipped their
// MCP lists and a server deleted from the machine stayed in the profile until it was cut by hand.
test('save empties an MCP list whose config file the profile does not hold, and a second save has nothing to change', async (t) => {
  const m = machine(t, {});
  const dataRoot = path.join(m.root, 'data');
  mkdirSync(dataRoot);
  const manifest = { files: [], dirs: [], mcpServers: { sources: { gemini: 'configs/gemini/settings.json' }, gemini: ['pencil stdio pencil.exe'] } };
  writeFileSync(path.join(dataRoot, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  const file = () => null;
  const lists = await readLists({ profile: manifest, ctx: m.ctx, file });
  assert.deepEqual(lists.skipped, []);
  const prepared = preview({ entries: [], conflicts: [], refused: [], failures: [], authRequirements: [], lists: lists.values, dataRoot });
  assert.deepEqual(prepared.preview.listChanges, [{ key: 'mcpServers.gemini', removed: ['pencil stdio pencil.exe'], added: [] }]);
  commitSave(prepared, { approval: prepared.preview.digest });
  const saved = JSON.parse(readFileSync(path.join(dataRoot, 'manifest.json'), 'utf8'));
  assert.deepEqual(saved.mcpServers.gemini, []);
  const again = await readLists({ profile: saved, ctx: m.ctx, file });
  assert.deepEqual(preview({ entries: [], conflicts: [], refused: [], failures: [], authRequirements: [], lists: again.values, dataRoot }).preview.listChanges, []);
});

// The sections a profile manifest may carry: the schema's and the synthetic profile's.
function knownSections() {
  const keys = new Set(Object.keys(JSON.parse(readFileSync(path.join(ROOT, 'schemas', 'profile-manifest.schema.json'), 'utf8')).properties));
  for (const k of Object.keys(JSON.parse(readFileSync(path.join(ROOT, 'test', 'fixtures', 'profile', 'manifest.json'), 'utf8')))) keys.add(k);
  return Object.fromEntries([...keys].map((k) => [k, k === 'packageLists' ? { uvTools: [], rustupToolchains: [], chocoPackages: [], dotnetTools: [], bunGlobals: [], pnpmGlobals: [], wingetPackages: [], condaEnvs: [] } : []]));
}

test('coverage gate: every manifest section is saved and loaded or excluded with a reason', () => {
  const sections = knownSections();
  assert.ok(Object.keys(sections).length >= 20, Object.keys(sections).join(','));
  assert.deepEqual(uncovered(sections), []);
  for (const [k, c] of Object.entries(COVERAGE)) for (const dir of ['save', 'load']) assert.ok(c[dir]?.how || c[dir]?.excluded?.length > 10, k + ' ' + dir + ' names how or why not');
});

test('coverage gate: a planted unknown section or packageLists manager turns it red', () => {
  assert.deepEqual(uncovered({ ...knownSections(), brewCasks: [] }), ['brewCasks (save)', 'brewCasks (load)']);
  assert.deepEqual(uncovered({ packageLists: { cargoCrates: [] } }), ['packageLists.cargoCrates (save) (load)']);
});

// Safe while red: SystemRoot names a folder with no PowerShell in it, so a missing guard fails to
// start the writer instead of changing this user's registry.
test('a sandbox whose USERPROFILE names a fake home never sets a user environment variable', async (t) => {
  sandboxHome(t, { SystemRoot: path.join(os.tmpdir(), 'agenv-no-windows') });
  const env = LISTS.find((l) => l.key === 'env');
  await assert.rejects(env.apply({ env: process.env, platform: 'win32', home: os.homedir() }, { item: 'AGENV_SANDBOX_PROBE', value: 'x' }), /refusing to change the user environment/);
});

test('pin validation uses npm package names, including scope, rather than version strings', () => {
  const tools = [{ id: 'fixture', version: '1.0.0' }];
  const ownedPackages = new Map([['@example/tool', 'fixture']]);
  assert.deepEqual(pinConflicts({ tools, npmGlobals: ['@example/tool-extra@1.0.0', '@other/tool@1.0.0'] }, ownedPackages), []);
  assert.deepEqual(pinConflicts({ npmGlobals: ['@example/tool@1.0.0'] }, new Map()), []);
  const conflicts = pinConflicts({ tools, npmGlobals: ['@example/tool', '@example/tool@2.0.0'] }, ownedPackages);
  assert.deepEqual(conflicts, [
    'npmGlobals[0] declares @example/tool, owned by tools[0] (fixture); keep its version only in tools',
    'npmGlobals[1] repeats @example/tool from npmGlobals[0]; keep one entry',
    'npmGlobals[1] declares @example/tool, owned by tools[0] (fixture); keep its version only in tools',
  ]);
});

test('npm list reconciliation excludes packages owned by a tool pin', () => {
  const spec = LISTS.find((l) => l.key === 'npmGlobals');
  const ctx = { ownedPackages: new Map([['@openai/codex', 'codex']]) };
  const next = spec.save(ctx, { declared: ['@openai/codex@0.166.0', 'sharp@0.35.5'], have: ['@openai/codex@0.171.0', 'sharp@0.35.5'] });
  assert.deepEqual(next, ['sharp@0.35.5']);
  assert.deepEqual(spec.save({}, { declared: ['@openai/codex@0.166.0'], have: ['@openai/codex@0.171.0'] }), ['@openai/codex@0.171.0']);
});

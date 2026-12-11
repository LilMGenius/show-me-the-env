// uv tools installed from a source other than PyPI: agenv save keeps each tool's source, read from uv's own
// receipt (<uv tool dir>/<name>/uv-receipt.toml), as '<name> from=<source> python=X.Y', and agenv load
// installs such an item with uv tool install --from <source>. agenv load --tool-archive uv:<name>=<wheel>
// installs the item from a wheel the person brought instead, refusing a wheel of another distribution, and
// the plan binds the wheel's sha256. The machine is Linux, with programs this process's node runs (a PATH
// no host has, so nothing on the host is found). Every name, address and digest here is invented.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRegistry } from '../src/adapters.mjs';
import { load } from '../src/commands/load.mjs';
import { save } from '../src/commands/save.mjs';
import { openJournal } from '../src/journal.mjs';
import { fakeProgram } from './fixtures/fake-manager.mjs';

const sha = (b) => createHash('sha256').update(b).digest('hex');
const COMMIT = '0123456789abcdef0123456789abcdef01234567';
const GIT = 'git+https://git.example.invalid/fixture/glyph-tools@' + COMMIT;
const URL_SOURCE = 'https://files.example.invalid/web_fetcher-2.0.0-py3-none-any.whl';
const GIT_ITEM = 'glyph-tools from=' + GIT + ' python=3.12';

// uv as its own command line answers: the tools it holds with their Python, its tool folder, and installs.
const UV = String.raw`
const fs = require('fs');
const args = process.argv.slice(2);
const st = JSON.parse(fs.readFileSync(process.env.FAKE_STATE, 'utf8'));
st.calls.push(args);
const done = (code = 0) => { fs.writeFileSync(process.env.FAKE_STATE, JSON.stringify(st)); process.exit(code); };
const cmd = args.slice(0, 2).join(' ');
if (cmd === 'tool list') process.stdout.write(Object.entries(st.tools).map(([n, t]) => n + ' v1.0.0' + (args.includes('--show-python') ? ' [CPython ' + t.python + '.4]' : '') + '\n- ' + n + '\n').join(''));
else if (cmd === 'tool dir') { if (st.dirFails) { process.stderr.write('error: the tool folder cannot be named\n'); done(2); } process.stdout.write(st.toolDir + '\n'); }
else if (cmd === 'tool install') {
  const rest = args.slice(2);
  const value = (flag) => (rest.includes(flag) ? rest[rest.indexOf(flag) + 1] : null);
  const name = rest.find((a, i) => !a.startsWith('--') && !['--from', '--python'].includes(rest[i - 1]));
  st.tools[name] = { python: value('--python') ?? '3.12', from: value('--from') };
}
else done(1);
done();
`;

// What uv writes for a tool: its requirements under [tool], the first naming the tool itself.
const receipt = (requirements) => '[tool]\nrequirements = ' + requirements + '\nentrypoints = [\n    { name = "glyph", install-path = "/agenv-fixture/bin/glyph", from = "glyph-tools" },\n]\n\n[tool.options]\nexclude-newer = "2026-12-01T00:00:00Z"\n';
const RECEIPTS = {
  'glyph-tools': receipt('[{ name = "glyph-tools", git = "https://git.example.invalid/fixture/glyph-tools?rev=' + COMMIT + '" }]'),
  'tidy-lint': receipt('[{ name = "tidy-lint" }]'),
  'web-fetcher': receipt('[\n    { name = "web-fetcher", url = "' + URL_SOURCE + '" },\n    { name = "extra-dep", specifier = ">=1.0" },\n]'),
};

// tools: what uv holds here, by name, with the Python each runs on; a tool in RECEIPTS has its receipt.
function world(t, { tools = {}, uvTools, dirFails = false } = {}) {
  const root = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'agenv-uv-sources-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, 'home');
  const dataRoot = path.join(root, 'profile');
  const stateRoot = path.join(root, 'state');
  const toolDir = path.join(root, 'uv-tools');
  mkdirSync(home, { recursive: true });
  for (const name of Object.keys(tools)) if (RECEIPTS[name]) { mkdirSync(path.join(toolDir, name), { recursive: true }); writeFileSync(path.join(toolDir, name, 'uv-receipt.toml'), RECEIPTS[name]); }
  const stateFile = path.join(root, 'uv-state.json');
  writeFileSync(stateFile, JSON.stringify({ calls: [], tools: Object.fromEntries(Object.entries(tools).map(([n, python]) => [n, { python }])), toolDir, dirFails }));
  const uv = fakeProgram(path.join(root, 'fixture-bin'), 'uv', UV);
  const manifest = path.join(dataRoot, 'manifest.json');
  mkdirSync(dataRoot, { recursive: true });
  writeFileSync(manifest, JSON.stringify({ files: [], dirs: [], packageLists: { uvTools } }, null, 2) + '\n');
  const requests = [];
  const env = { PATH: '/agenv-fixture/bin', HOME: home, USER: 'fixture', SHELL: '/bin/bash', FAKE_STATE: stateFile };
  const ctx = { freshWhich: async (command) => (command === 'uv' ? uv : null), fetchImpl: async (url) => { requests.push(String(url)); throw new Error('no request may leave the machine: ' + url); }, cacheDir: path.join(root, 'cache') };
  let journal = null;
  const m = { home, stateRoot, installRoot: path.join(root, 'install'), platform: 'linux', arch: 'x64', env, registry: createRegistry([]), ctx, journal: () => (journal ??= openJournal({ stateRoot, home })) };
  const agenv = async (values = {}) => {
    try { return await load({ 'data-root': dataRoot, ...values }, m); }
    catch (e) { if (e.exitCode === undefined) throw e; return { exitCode: e.exitCode, lines: [e.message] }; }
  };
  const state = () => JSON.parse(readFileSync(stateFile, 'utf8'));
  const installs = () => state().calls.filter((c) => c[1] === 'install');
  const file = (name, bytes) => { const f = path.join(root, name); writeFileSync(f, bytes); return f; };
  return { root, home, dataRoot, stateRoot, manifest, toolDir, requests, agenv, save: (values = {}) => save({ 'data-root': dataRoot, ...values }, m), state, installs, file };
}

// The values bin/agenv.mjs parses from the printed next command.
function valuesOf(argv) {
  const values = {};
  for (let i = 2; i < argv.length; i += 2) {
    const key = argv[i].slice(2);
    if (key === 'tool-archive') (values[key] ??= []).push(argv[i + 1]);
    else values[key] = argv[i + 1];
  }
  return values;
}

test('save keeps the git or URL source each uv receipt names, saves a PyPI tool as before, and says which tool it could not read', async (t) => {
  const w = world(t, { tools: { 'glyph-tools': '3.12', 'tidy-lint': '3.12', 'web-fetcher': '3.11', 'broken-tool': '3.13' }, uvTools: ['glyph-tools python=3.12', 'tidy-lint python=3.12'] });
  const preview = await w.save();
  assert.equal(preview.exitCode, 3, preview.lines.join('\n'));
  assert.deepEqual(preview.preview.listChanges, [{ key: 'packageLists.uvTools', removed: ['glyph-tools python=3.12'], added: ['broken-tool python=3.13', GIT_ITEM, 'web-fetcher from=' + URL_SOURCE + ' python=3.11'] }]);
  const note = preview.lines.find((l) => l.includes('broken-tool') && l.includes('uv-receipt.toml'));
  assert.ok(note?.startsWith('list packageLists.uvTools: '), preview.lines.join('\n'));
  const written = await w.save({ approve: preview.preview.digest });
  assert.equal(written.exitCode, 0, written.lines.join('\n'));
  assert.deepEqual(JSON.parse(readFileSync(w.manifest, 'utf8')).packageLists.uvTools, ['tidy-lint python=3.12', 'broken-tool python=3.13', GIT_ITEM, 'web-fetcher from=' + URL_SOURCE + ' python=3.11']);
  // The same machine saves the same profile, and still says what it could not read.
  const again = await w.save();
  assert.deepEqual([again.exitCode, again.status], [0, 'satisfied'], again.lines.join('\n'));
  assert.ok(again.lines.includes(note), again.lines.join('\n'));
});

test('a machine whose uv cannot name its tool folder saves every uv tool as before and says so', async (t) => {
  const w = world(t, { tools: { 'glyph-tools': '3.12', 'tidy-lint': '3.12' }, uvTools: ['glyph-tools python=3.12', 'tidy-lint python=3.12'], dirFails: true });
  const r = await w.save();
  assert.deepEqual([r.exitCode, r.status], [0, 'satisfied'], r.lines.join('\n'));
  assert.ok(r.lines.some((l) => l.startsWith('list packageLists.uvTools: ') && l.includes('uv tool dir')), r.lines.join('\n'));
});

test('load installs an item with from= through uv tool install --from, and an item without it as before', async (t) => {
  const w = world(t, { uvTools: [GIT_ITEM, 'tidy-lint python=3.12'] });
  const preview = await w.agenv();
  assert.equal(preview.exitCode, 3, preview.lines.join('\n'));
  assert.deepEqual(preview.plan.actions.map((a) => a.target).sort(), ['packageLists.uvTools ' + GIT_ITEM, 'packageLists.uvTools tidy-lint python=3.12']);
  const applied = await w.agenv({ approve: preview.plan.digest });
  assert.equal(applied.exitCode, 0, applied.lines.join('\n'));
  assert.deepEqual(w.installs().map((c) => c.join(' ')).sort(), ['tool install --from ' + GIT + ' glyph-tools --python 3.12', 'tool install tidy-lint --python 3.12']);
  const again = await w.agenv();
  assert.deepEqual([again.exitCode, again.plan.actions.length], [0, 0], again.lines.join('\n'));
});

test('--tool-archive uv:<name>=<wheel> installs that item from the wheel with no request, and the plan carries its sha256', async (t) => {
  const w = world(t, { uvTools: [GIT_ITEM, 'tidy-lint python=3.12'] });
  const bytes = Buffer.from('an invented wheel of glyph-tools 1.2.0\n');
  const wheel = w.file('glyph_tools-1.2.0-py3-none-any.whl', bytes);
  const plain = await w.agenv();
  const preview = await w.agenv({ 'tool-archive': ['uv:glyph-tools=' + wheel] });
  assert.equal(preview.exitCode, 3, preview.lines.join('\n'));
  const line = preview.lines.find((l) => l.includes('packageLists.uvTools glyph-tools'));
  assert.ok(line?.includes(wheel) && line.includes(sha(bytes)), 'the plan line names the wheel and its sha256: ' + preview.lines.join('\n'));
  const action = preview.plan.actions.find((a) => a.target.startsWith('packageLists.uvTools glyph-tools'));
  assert.deepEqual(action.archive, { file: wheel, sha256: sha(bytes), distribution: 'glyph_tools', version: '1.2.0' });
  assert.notEqual(preview.plan.digest, plain.plan.digest, 'the digest binds the wheel');
  assert.deepEqual(preview.next.slice(2, 6), ['--data-root', w.dataRoot, '--tool-archive', 'uv:glyph-tools=' + wheel]);
  const applied = await w.agenv(valuesOf(preview.next));
  assert.equal(applied.exitCode, 0, applied.lines.join('\n'));
  const glyph = w.installs().find((c) => c.includes('glyph-tools'));
  const from = glyph[glyph.indexOf('--from') + 1];
  assert.deepEqual([glyph.slice(0, 2), glyph.slice(-3)], [['tool', 'install'], ['glyph-tools', '--python', '3.12']]);
  assert.equal(path.basename(from), 'glyph_tools-1.2.0-py3-none-any.whl');
  assert.deepEqual(readFileSync(from), bytes, 'uv installs the bytes the plan named');
  assert.ok(w.installs().some((c) => c.join(' ') === 'tool install tidy-lint --python 3.12'));
  assert.deepEqual(w.requests, [], 'no request left the machine');
  // A bake script loads again with the same wheel: the item is there, so the file is not used.
  const repeat = await w.agenv({ 'tool-archive': ['uv:glyph-tools=' + wheel] });
  assert.equal(repeat.exitCode, 0, repeat.lines.join('\n'));
  assert.ok(repeat.lines.some((l) => l.includes(wheel) && l.includes('not used')), repeat.lines.join('\n'));
});

test('a wheel of another distribution exits 2, and preview and --approve given different wheels do not apply', async (t) => {
  const w = world(t, { uvTools: [GIT_ITEM] });
  const other = w.file('other_tool-1.0.0-py3-none-any.whl', Buffer.from('an invented wheel of another tool\n'));
  const refused = await w.agenv({ 'tool-archive': ['uv:glyph-tools=' + other] });
  assert.equal(refused.exitCode, 2, refused.lines.join('\n'));
  for (const part of ['--tool-archive', other, 'other_tool', 'glyph-tools']) assert.ok(refused.lines.join('\n').includes(part), part + ': ' + refused.lines.join('\n'));
  const first = w.file('glyph_tools-1.2.0-py3-none-any.whl', Buffer.from('the wheel the preview was given\n'));
  const second = w.file('glyph_tools-1.2.1-py3-none-any.whl', Buffer.from('another wheel given to the approval\n'));
  const preview = await w.agenv({ 'tool-archive': ['uv:glyph-tools=' + first] });
  assert.equal(preview.exitCode, 3, preview.lines.join('\n'));
  const swapped = await w.agenv({ 'tool-archive': ['uv:glyph-tools=' + second], approve: preview.plan.digest });
  assert.equal(swapped.exitCode, 3, swapped.lines.join('\n'));
  assert.match(swapped.lines.join('\n'), /approval does not name this plan/);
  assert.deepEqual(w.installs(), [], 'nothing was installed');
  assert.equal(existsSync(w.stateRoot), false, 'no journal opened');
});

// The plan this machine had before from= and uv wheels existed: the same items, saved without a source.
test('items without from= and no archive plan what the base commit planned, to the digest', async (t) => {
  const w = world(t, { uvTools: ['glyph-tools python=3.12', 'tidy-lint python=3.12'] });
  const r = await w.agenv();
  t.diagnostic('digest ' + r.plan.digest);
  assert.deepEqual(r.plan.actions.map((a) => a.target).sort(), ['packageLists.uvTools glyph-tools python=3.12', 'packageLists.uvTools tidy-lint python=3.12']);
  assert.equal(r.plan.digest, BASE_DIGEST);
});
// Measured by this test on the base commit 401708b94367a34cbc4870c7d93650f6885f9107, before uv sources existed.
const BASE_DIGEST = '15b9b577f7ffb48662ba073de0dbbcd41cd50af55e49d6e12c6f5aa49ed704ba';


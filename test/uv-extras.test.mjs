// A uv tool installed with extras, <name>[a,b]: agenv save keeps the extras its own receipt requirement
// names in the item's first word, normalized as PEP 685 does and sorted, and agenv load installs them, an
// index item as uv tool install <name>[a,b] and an item with from= through the PEP 508 direct reference
// '<name>[a,b] @ <source>'. A scope may name a uv tool with fewer extras than the profile holds, and the
// load then plans the scope's spelling. agenv load --tool-archive uv:<name>=<file> also takes a .zip or
// .tar.gz of wheels, unpacked into the download cache and installed with --no-index --find-links, so uv
// reaches no index. The same fixtures without those spellings and archives plan what the base commit
// planned, to the digest. The machine is Linux, with programs this process's node runs (a PATH no host
// has, so nothing on the host is found). Every name, address and digest here is invented.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRegistry } from '../src/adapters.mjs';
import { load } from '../src/commands/load.mjs';
import { save } from '../src/commands/save.mjs';
import { openJournal } from '../src/journal.mjs';
import { fakeProgram } from './fixtures/fake-manager.mjs';
import { tarGz, zip } from './helpers/archives.mjs';

const sha = (b) => createHash('sha256').update(b).digest('hex');
const COMMIT = 'fedcba9876543210fedcba9876543210fedcba98';
const GIT = 'git+https://git.example.invalid/fixture/quill-kit@' + COMMIT;
// The items as save wrote them before extras, and as it writes them with the extras each receipt names.
const QUILL = 'quill-kit from=' + GIT + ' python=3.12';
const QUILL_X = 'quill-kit[cli,fonts-extra] from=' + GIT + ' python=3.12';
const QUILL_CLI = 'quill-kit[cli] from=' + GIT + ' python=3.12';
const TIDY = 'tidy-lint python=3.11';
const TIDY_X = 'tidy-lint[toml-support,yaml] python=3.11';
const PLAIN = 'plain-tool python=3.12';
const BARE = 'bare-extras python=3.13';

// uv as its own command line answers: the tools it holds with their Python, its tool folder, and installs,
// each call kept with the wheels a --find-links folder held when uv was started (name to sha256).
const UV = String.raw`
const fs = require('fs');
const path = require('path');
const { createHash } = require('crypto');
const args = process.argv.slice(2);
const st = JSON.parse(fs.readFileSync(process.env.FAKE_STATE, 'utf8'));
const call = { args };
const done = (code = 0) => { st.calls.push(call); fs.writeFileSync(process.env.FAKE_STATE, JSON.stringify(st)); process.exit(code); };
const cmd = args.slice(0, 2).join(' ');
if (cmd === 'tool list') process.stdout.write(Object.entries(st.tools).map(([n, t]) => n + ' v1.0.0' + (args.includes('--show-python') ? ' [CPython ' + t.python + '.4]' : '') + '\n- ' + n + '\n').join(''));
else if (cmd === 'tool dir') process.stdout.write(st.toolDir + '\n');
else if (cmd === 'tool install') {
  const rest = args.slice(2);
  const takes = ['--from', '--python', '--find-links'];
  const value = (flag) => (rest.includes(flag) ? rest[rest.indexOf(flag) + 1] : null);
  const spec = rest.find((a, i) => !a.startsWith('--') && !takes.includes(rest[i - 1]));
  const links = value('--find-links');
  if (links) call.wheels = Object.fromEntries(fs.readdirSync(links).sort().map((f) => [f, createHash('sha256').update(fs.readFileSync(path.join(links, f))).digest('hex')]));
  st.tools[spec.replace(/\[.*$/, '')] = { python: value('--python') || '3.12' };
}
else done(1);
done();
`;

// What uv writes for a tool: its requirements under [tool], the first naming the tool itself.
const receipt = (requirements) => '[tool]\nrequirements = ' + requirements + '\nentrypoints = [\n    { name = "quill", install-path = "/agenv-fixture/bin/quill", from = "quill-kit" },\n]\n\n[tool.options]\nexclude-newer = "2026-12-01T00:00:00Z"\n';
const RECEIPTS = {
  // A git tool installed as quill-kit[cli,Fonts_Extra]: the receipt keeps the extras as they were given.
  'quill-kit': receipt('[{ name = "quill-kit", extras = ["Fonts_Extra", "cli"], git = "https://git.example.invalid/fixture/quill-kit?rev=' + COMMIT + '" }]'),
  // An index tool with an extra named twice, and a package --with added, whose extras save never keeps.
  'tidy-lint': receipt('[\n    { name = "tidy-lint", extras = ["yaml", "Toml.Support", "yaml"] },\n    { name = "plug-pack", extras = ["all"], specifier = ">=1.0" },\n]'),
  'plain-tool': receipt('[{ name = "plain-tool" }]'),
  'bare-extras': receipt('[{ name = "bare-extras", extras = [] }]'),
};

// tools: what uv holds here, by name, with the Python each runs on; a tool in RECEIPTS has its receipt.
// lists: the profile's packageLists; scopes: scopes/<name>.json of the profile.
function world(t, { tools = {}, lists = {}, scopes = {} } = {}) {
  const root = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'agenv-uv-extras-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, 'home');
  const dataRoot = path.join(root, 'profile');
  const stateRoot = path.join(root, 'state');
  const toolDir = path.join(root, 'uv-tools');
  const cacheDir = path.join(root, 'cache');
  mkdirSync(home, { recursive: true });
  for (const name of Object.keys(tools)) if (RECEIPTS[name]) { mkdirSync(path.join(toolDir, name), { recursive: true }); writeFileSync(path.join(toolDir, name, 'uv-receipt.toml'), RECEIPTS[name]); }
  const stateFile = path.join(root, 'uv-state.json');
  writeFileSync(stateFile, JSON.stringify({ calls: [], tools: Object.fromEntries(Object.entries(tools).map(([n, python]) => [n, { python }])), toolDir }));
  const uv = fakeProgram(path.join(root, 'fixture-bin'), 'uv', UV);
  const manifest = path.join(dataRoot, 'manifest.json');
  mkdirSync(path.join(dataRoot, 'scopes'), { recursive: true });
  writeFileSync(manifest, JSON.stringify({ files: [], dirs: [], packageLists: lists }, null, 2) + '\n');
  for (const [name, doc] of Object.entries(scopes)) writeFileSync(path.join(dataRoot, 'scopes', name + '.json'), JSON.stringify(doc, null, 2) + '\n');
  const requests = [];
  const env = { PATH: '/agenv-fixture/bin', HOME: home, USER: 'fixture', SHELL: '/bin/bash', FAKE_STATE: stateFile };
  const ctx = { freshWhich: async (command) => (command === 'uv' ? uv : null), fetchImpl: async (url) => { requests.push(String(url)); throw new Error('no request may leave the machine: ' + url); }, cacheDir };
  let journal = null;
  const m = { home, stateRoot, installRoot: path.join(root, 'install'), platform: 'linux', arch: 'x64', env, registry: createRegistry([]), ctx, journal: () => (journal ??= openJournal({ stateRoot, home })) };
  const agenv = async (values = {}) => {
    try { return await load({ 'data-root': dataRoot, ...values }, m); }
    catch (e) { if (e.exitCode === undefined) throw e; return { exitCode: e.exitCode, lines: [e.message] }; }
  };
  const installs = () => JSON.parse(readFileSync(stateFile, 'utf8')).calls.filter((c) => c.args[1] === 'install');
  const file = (name, bytes) => { const f = path.join(root, name); writeFileSync(f, bytes); return f; };
  return { root, home, dataRoot, stateRoot, cacheDir, manifest, requests, agenv, save: (values = {}) => save({ 'data-root': dataRoot, ...values }, m), installs, file };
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
const sorted = (list) => [...list].sort();
const argvs = (calls) => calls.map((c) => c.args).sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1));
const targets = (r) => sorted(r.plan.actions.map((a) => a.target));
const uvTarget = (item) => 'packageLists.uvTools ' + item;

test('save writes the extras of a uv tool receipt requirement, normalized and sorted, and a tool without extras as before', async (t) => {
  const w = world(t, { tools: { 'quill-kit': '3.12', 'tidy-lint': '3.11', 'plain-tool': '3.12', 'bare-extras': '3.13' }, lists: { uvTools: [QUILL, TIDY, PLAIN, BARE] } });
  const preview = await w.save();
  assert.equal(preview.exitCode, 3, preview.lines.join('\n'));
  assert.deepEqual(preview.preview.listChanges.map((c) => ({ key: c.key, removed: sorted(c.removed), added: sorted(c.added) })), [{ key: 'packageLists.uvTools', removed: [QUILL, TIDY], added: [QUILL_X, TIDY_X] }]);
  const written = await w.save({ approve: preview.preview.digest });
  assert.equal(written.exitCode, 0, written.lines.join('\n'));
  assert.deepEqual(sorted(JSON.parse(readFileSync(w.manifest, 'utf8')).packageLists.uvTools), sorted([QUILL_X, TIDY_X, PLAIN, BARE]));
  // The same machine saves the same profile.
  const again = await w.save();
  assert.deepEqual([again.exitCode, again.status], [0, 'satisfied'], again.lines.join('\n'));
});

test('load installs an item with extras, an index item as <name>[extras] and one with from= as <name>[extras] @ <source>, and a tool here by its name counts as there', async (t) => {
  const w = world(t, { tools: { 'ink-format': '3.12' }, lists: { uvTools: [QUILL_X, TIDY_X, PLAIN, 'ink-format[cli] python=3.12'] } });
  const preview = await w.agenv();
  assert.equal(preview.exitCode, 3, preview.lines.join('\n'));
  assert.deepEqual(targets(preview), [QUILL_X, TIDY_X, PLAIN].map(uvTarget).sort());
  const applied = await w.agenv({ approve: preview.plan.digest });
  assert.equal(applied.exitCode, 0, applied.lines.join('\n'));
  assert.deepEqual(argvs(w.installs()), argvs([
    { args: ['tool', 'install', '--from', 'quill-kit[cli,fonts-extra] @ ' + GIT, 'quill-kit', '--python', '3.12'] },
    { args: ['tool', 'install', 'tidy-lint[toml-support,yaml]', '--python', '3.11'] },
    { args: ['tool', 'install', 'plain-tool', '--python', '3.12'] },
  ]));
  const again = await w.agenv();
  assert.deepEqual([again.exitCode, again.plan.actions.length], [0, 0], again.lines.join('\n'));
});

test('a scope names a uv tool with fewer extras than the profile holds, [] and no brackets name the base package, and the load installs the scope spelling', async (t) => {
  const w = world(t, {
    lists: { uvTools: [QUILL_X, TIDY_X, PLAIN] },
    scopes: {
      slim: { lists: { 'packageLists.uvTools': [QUILL_CLI, 'tidy-lint[] python=3.11', 'plain-tool[] python=3.12'] } },
      bare: { lists: { 'packageLists.uvTools': ['tidy-lint python=3.11'] } },
      empty: { lists: { 'packageLists.uvTools': ['tidy-lint[] python=3.11'] } },
    },
  });
  const preview = await w.agenv({ scope: 'slim' });
  assert.equal(preview.exitCode, 3, preview.lines.join('\n'));
  assert.deepEqual(targets(preview), [QUILL_CLI, TIDY, PLAIN].map(uvTarget).sort());
  assert.ok(preview.lines.some((l) => l.startsWith('configure ' + uvTarget(QUILL_CLI))), preview.lines.join('\n'));
  const strip = (r) => r.plan.actions.map((a) => ({ adapterId: a.adapterId, operation: a.operation, target: a.target }));
  assert.deepEqual(strip(await w.agenv({ scope: 'empty' })), strip(await w.agenv({ scope: 'bare' })));
  const applied = await w.agenv(valuesOf(preview.next));
  assert.equal(applied.exitCode, 0, applied.lines.join('\n'));
  assert.ok(applied.results.some((r) => r.summary === 'added ' + QUILL_CLI + ' to packageLists.uvTools'), JSON.stringify(applied.results));
  assert.deepEqual(argvs(w.installs()), argvs([
    { args: ['tool', 'install', '--from', 'quill-kit[cli] @ ' + GIT, 'quill-kit', '--python', '3.12'] },
    { args: ['tool', 'install', 'tidy-lint', '--python', '3.11'] },
    { args: ['tool', 'install', 'plain-tool', '--python', '3.12'] },
  ]));
});

test('a scope naming an extra the profile item lacks exits 2 naming the item and the extra, and items of another list keep their exact spelling', async (t) => {
  const w = world(t, {
    lists: { uvTools: [QUILL_X, TIDY_X], bunGlobals: ['brush-cli'] },
    scopes: {
      wide: { lists: { 'packageLists.uvTools': ['quill-kit[cli,docs,fonts-extra] from=' + GIT + ' python=3.12'] } },
      other: { lists: { 'packageLists.bunGlobals': ['brush-cli[]'] } },
    },
  });
  const wide = await w.agenv({ scope: 'wide' });
  assert.equal(wide.exitCode, 2, wide.lines.join('\n'));
  const said = wide.lines.join('\n');
  for (const part of ['quill-kit[cli,docs,fonts-extra] from=', QUILL_X, 'docs']) assert.ok(said.includes(part), part + ': ' + said);
  assert.doesNotMatch(said, /extras? (cli|fonts-extra)\b/, 'only the extra the profile lacks is named: ' + said);
  const other = await w.agenv({ scope: 'other' });
  assert.equal(other.exitCode, 2, other.lines.join('\n'));
  assert.match(other.lines.join('\n'), /brush-cli\[\] is not an item of the list packageLists\.bunGlobals/);
  assert.deepEqual(w.installs(), []);
  assert.equal(existsSync(w.stateRoot), false, 'no journal opened');
});

const QUILL_WHEEL = Buffer.from('an invented wheel of quill-kit 1.0.0\n');
const INK_WHEEL = Buffer.from('an invented wheel of ink-core 2.0.0, which the cli extra of quill-kit requires\n');
const HOUSE = { 'quill_kit-1.0.0-py3-none-any.whl': QUILL_WHEEL, 'ink_core-2.0.0-py3-none-any.whl': INK_WHEEL };
const WHEELS = ['ink_core-2.0.0-py3-none-any.whl', 'quill_kit-1.0.0-py3-none-any.whl'];

for (const [form, bytes] of [['.zip', zip(HOUSE)], ['.tar.gz', tarGz({ './': '', ...Object.fromEntries(Object.entries(HOUSE).map(([n, b]) => ['./' + n, b])) })]]) {
  test('a wheelhouse ' + form + ' installs its tool with --no-index --find-links from the folder it was unpacked into, and the plan binds its sha256 and wheels', async (t) => {
    const w = world(t, { lists: { uvTools: [QUILL_CLI, PLAIN] } });
    const house = w.file('quill-house' + form, bytes);
    const plain = await w.agenv();
    const preview = await w.agenv({ 'tool-archive': ['uv:quill-kit=' + house] });
    assert.equal(preview.exitCode, 3, preview.lines.join('\n'));
    const action = preview.plan.actions.find((a) => a.target === uvTarget(QUILL_CLI));
    assert.deepEqual(action.archive, { file: house, sha256: sha(bytes), distribution: 'quill_kit', version: '1.0.0', wheels: WHEELS });
    const line = preview.lines.find((l) => l.includes(uvTarget(QUILL_CLI)));
    for (const part of [house, sha(bytes), ...WHEELS]) assert.ok(line.includes(part), part + ': ' + line);
    assert.notEqual(preview.plan.digest, plain.plan.digest, 'the digest binds the wheelhouse');
    const applied = await w.agenv(valuesOf(preview.next));
    assert.equal(applied.exitCode, 0, applied.lines.join('\n'));
    const quill = w.installs().find((c) => c.args.includes('quill-kit[cli]'));
    const folder = quill.args[4];
    assert.deepEqual([quill.args.slice(0, 4), quill.args.slice(5)], [['tool', 'install', '--no-index', '--find-links'], ['quill-kit[cli]', '--python', '3.12']]);
    assert.ok(folder.startsWith(w.cacheDir + path.sep) && folder.split(path.sep).includes(sha(bytes)), 'the folder is in the download cache under the sha256: ' + folder);
    assert.deepEqual(quill.wheels, Object.fromEntries(WHEELS.map((n) => [n, sha(HOUSE[n])])), 'uv found exactly the wheels the plan named');
    assert.deepEqual(w.requests, [], 'no request left the machine');
  });
}

test('a wheelhouse with no wheel of the name, two of them, or an entry that is not a top-level .whl exits 2 naming it, and different wheelhouses at preview and --approve do not apply', async (t) => {
  const w = world(t, { lists: { uvTools: [QUILL_CLI] } });
  const cases = [
    ['none.zip', zip({ 'ink_core-2.0.0-py3-none-any.whl': INK_WHEEL }), ['no wheel of quill-kit']],
    ['two.zip', zip({ ...HOUSE, 'quill_kit-1.1.0-py3-none-any.whl': QUILL_WHEEL }), ['quill_kit-1.0.0-py3-none-any.whl', 'quill_kit-1.1.0-py3-none-any.whl']],
    ['readme.zip', zip({ ...HOUSE, 'README.txt': 'not a wheel\n' }), ['README.txt']],
    ['nested.zip', zip({ 'wheels/quill_kit-1.0.0-py3-none-any.whl': QUILL_WHEEL }), ['wheels/quill_kit-1.0.0-py3-none-any.whl']],
    ['folder.tar.gz', tarGz({ 'wheels/': '', ...HOUSE }), ['wheels/']],
  ];
  for (const [name, bytes, parts] of cases) {
    const f = w.file(name, bytes);
    const r = await w.agenv({ 'tool-archive': ['uv:quill-kit=' + f] });
    assert.equal(r.exitCode, 2, name + ': ' + r.lines.join('\n'));
    for (const part of ['--tool-archive', f, ...parts]) assert.ok(r.lines.join('\n').includes(part), name + ', ' + part + ': ' + r.lines.join('\n'));
  }
  const first = w.file('first.zip', zip(HOUSE));
  const second = w.file('second.zip', zip({ ...HOUSE, 'ink_core-2.0.1-py3-none-any.whl': INK_WHEEL }));
  const preview = await w.agenv({ 'tool-archive': ['uv:quill-kit=' + first] });
  assert.equal(preview.exitCode, 3, preview.lines.join('\n'));
  const swapped = await w.agenv({ 'tool-archive': ['uv:quill-kit=' + second], approve: preview.plan.digest });
  assert.equal(swapped.exitCode, 3, swapped.lines.join('\n'));
  assert.match(swapped.lines.join('\n'), /approval does not name this plan/);
  assert.deepEqual(w.installs(), [], 'nothing was installed');
  assert.equal(existsSync(w.stateRoot), false, 'no journal opened');
});

test('a single wheel given to an item with extras installs through <name>[extras] @ <file URL of the wheel>', async (t) => {
  const w = world(t, { lists: { uvTools: [QUILL_CLI] } });
  const wheel = w.file('quill_kit-1.0.0-py3-none-any.whl', QUILL_WHEEL);
  const preview = await w.agenv({ 'tool-archive': ['uv:quill-kit=' + wheel] });
  assert.equal(preview.exitCode, 3, preview.lines.join('\n'));
  const applied = await w.agenv(valuesOf(preview.next));
  assert.equal(applied.exitCode, 0, applied.lines.join('\n'));
  const [call] = w.installs();
  const ref = call.args[3];
  assert.deepEqual([call.args.slice(0, 3), call.args.slice(4)], [['tool', 'install', '--from'], ['quill-kit', '--python', '3.12']]);
  assert.match(ref, /^quill-kit\[cli\] @ file:\/\//);
  assert.deepEqual(readFileSync(fileURLToPath(ref.slice(ref.indexOf(' @ ') + 3))), QUILL_WHEEL, 'uv installs the bytes the plan named');
});

// The plans this machine had before extras, narrower scopes and wheelhouses: the same items, a scope that
// names them as the profile spells them, and a single wheel.
test('items without extras, a scope naming them as the profile does and a single wheel plan what the base commit planned, to the digest', async (t) => {
  const w = world(t, { lists: { uvTools: [QUILL, TIDY, PLAIN] }, scopes: { exact: { lists: { 'packageLists.uvTools': [QUILL, PLAIN] } } } });
  const whole = await w.agenv();
  assert.deepEqual(targets(whole), [QUILL, TIDY, PLAIN].map(uvTarget).sort());
  const scoped = await w.agenv({ scope: 'exact' });
  assert.deepEqual(targets(scoped), [QUILL, PLAIN].map(uvTarget).sort());
  const wheel = w.file('quill_kit-1.0.0-py3-none-any.whl', QUILL_WHEEL);
  const withWheel = await w.agenv({ 'tool-archive': ['uv:quill-kit=' + wheel] });
  t.diagnostic('digests ' + JSON.stringify({ whole: whole.plan.digest, scoped: scoped.plan.digest, wheel: withWheel.plan.digest }));
  assert.deepEqual(withWheel.plan.actions.find((a) => a.target === uvTarget(QUILL)).archive, { file: wheel, sha256: sha(QUILL_WHEEL), distribution: 'quill_kit', version: '1.0.0' });
  assert.ok(withWheel.lines.some((l) => l.startsWith('configure ' + uvTarget(QUILL) + ' with its archive from ' + wheel + ' (wheel sha256 ' + sha(QUILL_WHEEL) + ')')), withWheel.lines.join('\n'));
  assert.deepEqual({ whole: whole.plan.digest, scoped: scoped.plan.digest, wheel: withWheel.plan.digest }, BASE);
  const applied = await w.agenv(valuesOf(withWheel.next));
  assert.equal(applied.exitCode, 0, applied.lines.join('\n'));
  const quill = w.installs().find((c) => c.args.includes('quill-kit'));
  assert.deepEqual([quill.args.slice(0, 3), quill.args.slice(4)], [['tool', 'install', '--from'], ['quill-kit', '--python', '3.12']]);
  assert.equal(path.basename(quill.args[3]), 'quill_kit-1.0.0-py3-none-any.whl');
  assert.deepEqual(readFileSync(quill.args[3]), QUILL_WHEEL);
});
// Measured by this test on the base commit 105b8bed823bf7743b1f1b5dc49974ae2ecd489c, before extras existed.
const BASE = { whole: 'f0c94a06a085ba8ce98fa37359c8e6e0ee6b2495d744d37d4b227f339d63be2a', scoped: '8592727f6b68312386d23c25d95c510eda812551a9379202410f51de4628b5f6', wheel: '3c5e0f2be5796f54c24172a73d7cc0fc56193b0752d370473f241b3579c58ffd' };


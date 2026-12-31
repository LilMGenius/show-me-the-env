// What load says of the machine: it matches only when every source was there, every read answered and nothing differs. After
// an apply the chosen scope is read and planned again, so a step that undid another, a read that failed since and what waits
// for a restart are named, in the same words for the CLI's JSON, its text and the window's engine.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRegistry, whichAll } from '../src/adapters.mjs';
import { load } from '../src/commands/load.mjs';
import { checkLines, compare, idle } from '../src/load-check.mjs';
import { openJournal } from '../src/journal.mjs';
import { lifecycleAdapter, notApplicable, route } from '../src/lifecycle.mjs';
import { applyPlan as applyPosixPath, planPosixPath } from '../src/platform/posix-path.mjs';
import { createEngine } from '../src/ui/engine.mjs';
import { checkout, discoveryWorld, github } from './fixtures/skill-discovery.mjs';

const put = (root, rel, text) => { mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); writeFileSync(path.join(root, rel), text); };
const file = (name, extra = {}) => ({ repo: 'configs/' + name, live: '{HOME}/' + name, ...extra });
const EMPTY = { differs: [], unread: [], missing: [], unsupported: [], separate: [], restart: [], leftOut: [] };
const only = (part) => ({ matches: false, ...EMPTY, ...part });
const FEATURES = ['Microsoft-Windows-Subsystem-Linux', 'VirtualMachinePlatform', 'Microsoft-Hyper-V-All', 'Containers-DisposableClientVM', 'Containers'];
const win = process.platform === 'win32';
const appliedList = win ? { env: { EXAMPLE: 'on' } } : { pathEntries: ['{HOME}/fixture-bin'] };

// Windows user settings are stand-ins; POSIX tests write their PATH to the disposable home.
function machine(t, profile, { set = () => {}, signal, registry, ctx = () => ({}), platform = process.platform } = {}) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'agenv-check-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const [home, dataRoot, stateRoot] = ['home', 'data', 'state'].map((d) => path.join(root, d));
  mkdirSync(home);
  put(dataRoot, 'manifest.json', JSON.stringify(profile));
  const variables = new Map();
  const windows = { features: Object.fromEntries(FEATURES.map((n) => [n, 2])), hypervisor: false, virtualization: true, startOptions: '', longPaths: 0, bitlocker: 2, pending: [] };
  const windowsHost = {
    async read() { if (windows.error) throw new Error(windows.error); return structuredClone(windows); },
    async apply(names) { windows.pending.push(...names); return Object.fromEntries(names.map((n) => [n, { reason: null, restart: true }])); },
  };
  const m = {
    home, stateRoot, platform, arch: 'x64', env: { PATH: '', HOME: home, USERPROFILE: home }, signal, registry,
    ctx: {
      ...ctx(home), windowsHost,
      userEnv: { get: (n) => variables.get(n), set: (n, v) => { variables.set(n, v); set({ home, windows }); } },
      addToPath: (dir) => {
        const result = applyPosixPath(planPosixPath({ platform, home, dir }));
        set({ home, windows });
        return result;
      },
    },
    journal: () => openJournal({ stateRoot, home }),
  };
  const values = { 'data-root': dataRoot };
  return { home, dataRoot, stateRoot, windows, engine: createEngine(values, m), load: (extra = {}) => load({ ...values, ...extra }, m) };
}
const applied = async (m, choice = {}) => m.load({ ...choice, approve: (await m.load(choice)).plan.digest });

test('a profile without a required file or folder never reads as matching, and an optional one alone does', async (t) => {
  const m = machine(t, { files: [file('a.json'), file('extra.json', { optional: true })], dirs: [{ repo: 'configs/rules', live: '{HOME}/rules' }] });
  const out = await m.load();
  assert.deepEqual([out.status, out.exitCode, out.plan.actions], ['failed', 5, []]);
  assert.deepEqual(out.check, only({ missing: ['configs/a.json', 'configs/rules'] }));
  assert.ok(out.lines.some((l) => l.includes('configs/a.json') && l.includes('configs/rules') && !l.includes('extra.json')), out.lines.join('\n'));
  assert.equal(out.lines.some((l) => /already matches/.test(l)), false);
  put(m.dataRoot, 'configs/a.json', 'a');
  mkdirSync(path.join(m.dataRoot, 'configs/rules'));
  put(m.home, 'a.json', 'a');
  const whole = await m.load();
  assert.deepEqual([whole.status, whole.exitCode, whole.check], ['satisfied', 0, { matches: true, ...EMPTY }]);
});

test('an apply still restores what is there and ends unfinished while a required file is missing', async (t) => {
  const m = machine(t, { files: [file('a.json'), file('b.json')] });
  put(m.dataRoot, 'configs/b.json', 'b');
  const preview = await m.load();
  assert.equal(preview.exitCode, 3);
  assert.deepEqual(preview.check.missing, ['configs/a.json']);
  const done = await m.load({ approve: preview.plan.digest });
  assert.equal(readFileSync(path.join(m.home, 'b.json'), 'utf8'), 'b');
  assert.deepEqual([done.status, done.exitCode, done.check], ['failed', 5, only({ missing: ['configs/a.json'] })]);
});

test('an apply that leaves the machine as the profile wants says so from a second read, and names its log', async (t) => {
  const m = machine(t, { files: [file('a.json')], ...appliedList });
  put(m.dataRoot, 'configs/a.json', 'a');
  const done = await applied(m);
  assert.deepEqual([done.status, done.exitCode, done.check], ['changed', 0, { matches: true, ...EMPTY }]);
  assert.deepEqual(done.lists, [{ key: win ? 'env' : 'pathEntries', declared: 1, present: 1, missing: 0 }], 'the lists are counted after the apply');
  assert.ok(readFileSync(done.log, 'utf8').includes(done.runId));
  assert.ok(done.lines.some((l) => l.includes(done.log)));
});

test('a step that undoes what already matched leaves the load unfinished and names the file', async (t) => {
  const m = machine(t, { files: [file('a.json')], ...appliedList }, { set: ({ home }) => put(home, 'a.json', 'rewritten by an installer') });
  put(m.dataRoot, 'configs/a.json', 'a');
  put(m.home, 'a.json', 'a');
  const done = await applied(m);
  assert.deepEqual(done.results.map((r) => r.status), ['changed']);
  assert.deepEqual([done.status, done.exitCode, done.check], ['failed', 5, only({ differs: [{ target: 'configs/a.json' }] })]);
  assert.ok(done.lines.some((l) => /still differs.*configs\/a\.json/.test(l)), done.lines.join('\n'));
});

test('a list that cannot be read after the apply is named as unread', async (t) => {
  const m = machine(t, { windowsSettings: ['long-paths'], env: { EXAMPLE: 'on' } }, { platform: 'win32', set: ({ windows }) => { windows.error = 'Access denied'; } });
  m.windows.longPaths = 1;
  const done = await applied(m);
  assert.equal(done.exitCode, 5);
  assert.deepEqual(done.check.unread.map((u) => u.target), ['windowsSettings']);
  assert.match(done.check.unread[0].reason, /Access denied/);
  assert.deepEqual(done.check.differs, []);
});

test('a skill repository GitHub would not describe keeps an empty plan from reading as a match', async (t) => {
  const w = discoveryWorld(t);
  // No Desktop here, so no launcher is planned and the plan is empty.
  rmSync(w.desktop, { recursive: true });
  checkout(path.join(w.home, 'code'), 'atlas', { origin: github('ExampleOrg', 'atlas'), skills: ['atlas-make'] });
  w.env.FAKE_GH_FAIL = '1';
  w.profile({ discover: { roots: ['{HOME}/code'], owners: ['ExampleOrg'] } });
  const m = { home: w.home, stateRoot: path.join(w.root, 'state'), platform: 'linux', arch: 'x64', env: w.env };
  const out = await load({ 'data-root': w.dataRoot }, m);
  assert.deepEqual([out.status, out.exitCode, out.plan.actions], ['failed', 5, []]);
  assert.deepEqual(out.check.unread.map((u) => u.target), ['skillLinks']);
  assert.match(out.check.unread[0].reason, /ExampleOrg\/atlas.*GitHub could not be read/);
});

test('what a person left for later is named as left out and fails nothing', async (t) => {
  const m = machine(t, { files: [file('a.json'), file('b.json')] });
  for (const f of ['a.json', 'b.json']) put(m.dataRoot, 'configs/' + f, f);
  const deferred = await applied(m, { defer: ['configs/b.json'] });
  assert.deepEqual([deferred.status, deferred.exitCode, deferred.check], ['changed', 0, only({ leftOut: ['configs/b.json'] })]);
  assert.equal(deferred.lines.some((l) => /matches the profile/.test(l)), false);
});

test('a picked change ends well whatever else the profile still wants', async (t) => {
  const m = machine(t, { files: [file('a.json'), file('b.json'), file('gone.json')] });
  for (const f of ['a.json', 'b.json']) put(m.dataRoot, 'configs/' + f, f);
  const picked = await applied(m, { pick: ['configs/a.json'] });
  assert.deepEqual([picked.status, picked.exitCode, picked.check], ['changed', 0, only({ missing: ['configs/gone.json'], leftOut: ['configs/b.json'] })]);
});

test('a setting turned on by the load waits for a restart instead of matching', async (t) => {
  const done = await applied(machine(t, { windowsSettings: ['Containers'] }, { platform: 'win32' }));
  assert.deepEqual([done.status, done.exitCode, done.check], ['changed', 0, only({ restart: ['Containers'] })]);
});

// What the lists found, as planLists returns it, with a section a script of its own applies.
const outside = { unread: [], unsupported: [], restart: [], separate: [{ target: 'ignoredSync', reason: 'its task is not registered; run pwsh repair.ps1' }] };

test('a section another procedure applies is named with its command, keeps a machine from matching and fails no load', () => {
  const { check, exitCode } = compare({ actions: [], lists: outside });
  assert.deepEqual([check, exitCode], [only({ separate: outside.separate }), 0], 'load did its part');
  assert.deepEqual(idle(check), { status: 'needs-command', exitCode: 3 }, 'a preview with nothing else leaves a step for the person');
  assert.ok(checkLines(check).some((l) => l.includes('ignoredSync') && l.includes('run pwsh repair.ps1')));
  assert.equal(idle({ ...check, missing: ['configs/a.json'] }).exitCode, 5, 'a gap in the profile still comes first');
});

// A tool whose installer puts its folder on the PATH a new terminal gets, never on this process's.
const SOURCE = 'https://example.invalid/sampletool';
const none = notApplicable('the sample has none', SOURCE);
const installedTool = win ? 'installed/sampletool.exe' : 'installed/sampletool';
const sampletool = (detect) => createRegistry([lifecycleAdapter({
  id: 'sampletool', surface: 'cli', commands: ['sampletool'], sources: [SOURCE], detect,
  operations: { install: route({ os: ['windows', 'linux', 'macos'], source: SOURCE, plan: () => [], apply: async (ctx) => {
    put(ctx.home, installedTool, '');
    if (!win) chmodSync(path.join(ctx.home, installedTool), 0o755);
    return { status: 'changed', summary: 'installed' };
  }, verify: () => true }), update: none, configure: none, repair: none, auth: none, service: none, uninstall: none },
})]);
const seen = (file) => ({ id: 'sampletool', installed: Boolean(file), executable: file ? true : null, reachable: null, authenticated: null, inferenceVerified: null, route: file ? { path: file, realPath: file, version: '1.0.0', manager: null } : null, candidates: [], ambiguities: [] });

test('a tool only a new terminal finds after its install counts as there', async (t) => {
  const registry = sampletool(async (ctx) => seen((await whichAll('sampletool', { env: ctx.env, platform: ctx.platform }))[0]));
  const m = machine(t, { tools: [{ id: 'sampletool', version: '1.0.0' }] }, { registry, ctx: (home) => ({ freshWhich: async () => path.join(home, installedTool) }) });
  const done = await applied(m);
  assert.deepEqual([done.exitCode, done.check], [0, { matches: true, ...EMPTY }], done.lines.join('\n'));
});

test('a tool whose version could not be read is unread, not different', async (t) => {
  const registry = sampletool(async () => { throw new Error('sampletool --version timed out'); });
  const out = await machine(t, { tools: [{ id: 'sampletool', version: '1.0.0' }] }, { registry }).load();
  assert.deepEqual(out.check, only({ unread: [{ target: 'sampletool 1.0.0', reason: 'sampletool --version timed out' }] }));
  assert.ok(out.lines.some((l) => /could not be read: sampletool.*timed out/.test(l)));
});

test('a cancelled load says the machine was not read again', async (t) => {
  const controller = new AbortController();
  const m = machine(t, { env: { EXAMPLE: 'on', OTHER: 'on' } }, { platform: 'win32', set: () => controller.abort(), signal: controller.signal });
  const done = await applied(m);
  assert.equal(done.exitCode, 130);
  assert.match(done.check.unread[0].reason, /cancelled/);
  assert.equal(done.check.matches, false);
});

test('a log that could not be written is said, and the load still counts', async (t) => {
  const m = machine(t, { files: [file('a.json')] });
  put(m.dataRoot, 'configs/a.json', 'a');
  put(m.stateRoot, 'logs', 'a file where the folder goes');
  const done = await applied(m);
  assert.equal(done.exitCode, 0, done.lines.join('\n'));
  assert.ok(done.logError);
  assert.ok(done.lines.some((l) => l.includes(done.logError)));
});

test('the window reads the same answer the CLI prints, before and after an apply', async (t) => {
  const m = machine(t, { files: [file('a.json'), file('gone.json')] });
  put(m.dataRoot, 'configs/a.json', 'a');
  const cli = await m.load();
  assert.deepEqual(await m.engine.loadPlan(), cli);
  const done = await m.engine.loadApply({ digest: cli.plan.digest });
  assert.deepEqual([done.exitCode, done.check], [5, only({ missing: ['configs/gone.json'] })]);
  assert.deepEqual((await m.load()).check, done.check);
});

test('the window saves only the preview its digest names', async (t) => {
  const m = machine(t, { files: [file('a.json')] });
  put(m.home, 'a.json', '{"kept":true}');
  const { preview } = await m.engine.savePreview();
  assert.notEqual((await m.engine.saveApply({ digest: 'f'.repeat(64) })).status, 'changed');
  assert.equal(existsSync(path.join(m.dataRoot, 'configs/a.json')), false);
  assert.equal((await m.engine.saveApply({ digest: preview.digest })).status, 'changed');
  assert.equal(readFileSync(path.join(m.dataRoot, 'configs/a.json'), 'utf8'), '{"kept":true}');
});

// agenv load --scope on Linux and macOS: a scoped tool on the node tarball route or an npm route is
// agenv's own copy at the profile's pin, installed beside the copies other installers own. node goes into
// <home>/.local/share/agenv/tools/node/v<pin>; an npm tool is installed with that node's npm into its
// global prefix, the same folder. A copy found on PATH is read and reported, never changed, and never
// blocks the scoped tool. The machine is simulated so a Linux load runs on every host: a program is a JSON
// file the run stub plays, and the image's vendor copies sit at /usr/bin/node and /usr/local/bin/codex as
// detection reports them. Every value here is invented.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { classifyManager, createRegistry } from '../src/adapters.mjs';
import { load } from '../src/commands/load.mjs';
import { builtinRegistry, loadSupport } from '../src/inventory.mjs';
import { openJournal } from '../src/journal.mjs';
import { lifecycleAdapter, route, unsupported } from '../src/lifecycle.mjs';
import { planTools } from '../src/tool-plan.mjs';
import { planLoad } from '../src/profiles/load.mjs';
import { userToolRoot } from '../src/managers.mjs';

const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const PINS = { node: '30.1.0', codex: '0.501.0', opencodex: '3.4.5' };
const SRC = 'https://example.invalid/node/download';
const VENDOR_NODE = '/usr/bin/node';
const VENDOR_CODEX = '/usr/local/bin/codex';
// The release the node route downloads: the archive the fetch stub serves and the simulated tar unpacks.
const ARCHIVE_URL = 'https://example.invalid/node/v' + PINS.node + '/node-v' + PINS.node + '-linux-x64.tar.xz';
const ARCHIVE = Buffer.from(JSON.stringify({ node: PINS.node }));
// What each npm package puts in its prefix's bin folder, and what that command prints for --version.
const PACKAGES = { '@openai/codex': { command: 'codex', prints: (v) => 'codex-cli ' + v }, '@bitkyc08/opencodex': { command: 'ocx', prints: (v) => v } };
const SCOPES = { image: { $comment: 'An invented machine image: node, Codex and opencodex.', tools: ['node', 'codex', 'opencodex'] }, 'codex-only': { tools: ['codex'] }, 'npm-only': { tools: ['codex', 'opencodex'] } };

const put = (file, body) => { mkdirSync(path.dirname(file), { recursive: true }); writeFileSync(file, JSON.stringify(body) + '\n'); return file; };

// The node adapter's tarball route for an invented release: fetched, unpacked by tar into the folder the
// shipped route unpacks into, and put on the login PATH. Its tar is an absolute fixture path, so nothing
// looks it up on the simulated PATH.
function nodeAdapter(detect, tar) {
  const tarball = route({ os: ['macos', 'linux'], owner: 'agenv', pin: 'table', permissions: ['network', 'path', 'write-home'], source: SRC, plan: (ctx, { version }) => {
    const dir = userToolRoot(ctx, 'node', version);
    return [{ fetch: { url: ARCHIVE_URL, sha256: sha(ARCHIVE), as: 'archive' } }, { mkdir: dir }, { run: [tar, '-xJf', '{archive}', '-C', dir, '--strip-components=1'] }, { pathAdd: path.join(dir, 'bin') }];
  } });
  const no = unsupported('fixture', SRC);
  return lifecycleAdapter({ id: 'node', commands: ['node'], detect, sources: [SRC], defaultVersion: PINS.node, operations: { install: tarball, update: tarball, configure: no, repair: no, auth: no, service: no, uninstall: no } });
}

// A Linux machine image: the vendor's node 20 and its codex on PATH, and a profile pinning node, codex and
// opencodex. codex is the version the vendor's codex reports.
async function world(t, { codex = PINS.codex, platform = 'linux' } = {}) {
  const root = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'agenv-own-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, 'home');
  const dataRoot = path.join(root, 'profile');
  const stateRoot = path.join(root, 'state');
  // The vendor's programs at the paths detection reports, each kept in the scratch folder.
  const vendor = new Map([[VENDOR_NODE, { prints: 'v20.1.0' }], [VENDOR_CODEX, { prints: 'codex-cli ' + codex }]].map(([p, body]) => [p, put(path.join(root, 'vendor', ...p.split('/').filter(Boolean)), body)]));
  const tar = put(path.join(root, 'fixture-bin', 'tar'), { tar: true });
  const ownRoot = userToolRoot({ home }, 'node', PINS.node);
  const calls = [];
  const added = [];
  // A program is a vendor path or a file in the scratch folder; nothing on the host is ever read or run.
  const program = (at) => { const file = vendor.get(at) ?? (at.startsWith(root) ? at : null); return file && existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null; };
  const record = (executable, args, exit, out = '', err = '') => ({ executable, args, exit, signal: null, timedOut: false, error: exit === null ? 'ENOENT' : null, status: exit === 0 ? 'satisfied' : 'failed', stdout: { text: out, sha256: sha(out), bytes: Buffer.byteLength(out), truncated: false }, stderr: { text: err, sha256: sha(err), bytes: Buffer.byteLength(err), truncated: false } });
  // Plays one program: prints its version, unpacks the node archive as tar, or installs a package as npm.
  const run = async ({ executable, args = [], env = {} }) => {
    calls.push({ executable, args: [...args], PATH: env.PATH });
    const p = program(executable);
    if (!p) return record(executable, args, null);
    if (p.prints) return record(executable, args, 0, p.prints + '\n');
    if (p.tar) {
      const dir = args[args.indexOf('-C') + 1];
      const { node } = JSON.parse(readFileSync(args[args.indexOf('-xJf') + 1], 'utf8'));
      put(path.join(dir, 'bin', 'node'), { prints: 'v' + node });
      put(path.join(dir, 'bin', 'npm'), { npm: true });
      return record(executable, args, 0);
    }
    if (p.npm && args[0] === '--version') return record(executable, args, 0, '12.2.3\n');
    if (p.npm && args[0] === 'install') {
      const prefix = args[args.indexOf('--prefix') + 1];
      const spec = args.find((arg) => PACKAGES[arg.slice(0, arg.lastIndexOf('@'))]);
      const at = spec.lastIndexOf('@');
      const pkg = PACKAGES[spec.slice(0, at)];
      put(path.join(prefix, 'bin', pkg.command), { prints: pkg.prints(spec.slice(at + 1)) });
      return record(executable, args, 0, 'added 1 package\n');
    }
    return record(executable, args, 1, '', 'the fixture program does not do that');
  };
  // Detection as commandAdapter reports it: every copy of the command on PATH in order, the first one run
  // for its version.
  const detectOn = (id, command) => async (ctx) => {
    const found = String(ctx.env.PATH).split(':').map((dir) => dir + '/' + command).filter((p) => vendor.has(p));
    const candidates = found.map((p) => ({ path: p, realPath: p, manager: classifyManager(p) }));
    const seen = { id, installed: found.length > 0, executable: false, reachable: null, authenticated: null, inferenceVerified: null, route: null, candidates, ambiguities: [] };
    if (!found.length) return seen;
    const r = await run({ executable: found[0], args: ['--version'], env: ctx.env });
    return { ...seen, executable: true, route: { ...candidates[0], architecture: null, ownership: 'system', version: r.stdout.text.match(/(\d+\.\d+\.\d+)/)?.[1] ?? null } };
  };
  const shipped = await builtinRegistry();
  const as = (adapter, command) => ({ ...adapter, detect: detectOn(adapter.id, command) });
  const registry = createRegistry([nodeAdapter(detectOn('node', 'node'), tar), as(shipped.get('codex'), 'codex'), as(shipped.get('opencodex'), 'ocx')]);
  const profile = { $comment: 'An invented profile for a machine image.', tools: Object.entries(PINS).map(([id, version]) => ({ id, version })) };
  put(path.join(dataRoot, 'manifest.json'), profile);
  for (const [name, doc] of Object.entries(SCOPES)) put(path.join(dataRoot, 'scopes', name + '.json'), doc);
  // A fresh login shell: the image's /usr/local/bin first (its launchers), then each folder a load put on
  // the login PATH, then /usr/bin.
  const freshLaunch = async (command) => {
    for (const dir of ['/usr/local/bin', ...added, '/usr/bin']) {
      const at = dir.startsWith(root) ? path.join(dir, command) : dir + '/' + command;
      const p = program(at);
      if (p?.prints) return { status: 'satisfied', selected: at, versionText: p.prints };
    }
    return { status: 'failed', reason: 'a fresh login shell does not find ' + command };
  };
  const env = { PATH: '/usr/local/bin:/usr/bin', HOME: home, USER: 'fixture', SHELL: '/bin/bash' };
  const seams = { run, freshLaunch, fetchImpl: async (url) => (url === ARCHIVE_URL ? new Response(ARCHIVE) : new Response('missing', { status: 404 })), cacheDir: path.join(root, 'cache'), addToPath: async (dir) => { added.push(dir); return { changed: true }; } };
  let journal = null;
  const m = { home, stateRoot, installRoot: path.join(root, 'install'), platform, arch: 'x64', env, registry, ctx: seams, journal: () => (journal ??= openJournal({ stateRoot, home })) };
  const agenv = (values = {}) => load({ 'data-root': dataRoot, ...values }, m);
  const bytes = () => [...vendor.values()].map((f) => readFileSync(f));
  return { root, home, dataRoot, stateRoot, profile, registry, ctx: { ...seams, env, platform, arch: 'x64', home }, tar, ownRoot, ownBin: path.join(ownRoot, 'bin'), vendor, calls, added, agenv, bytes };
}

// Each scoped tool's receipt as the tests read it: the fields the contract names.
const receipt = (r) => Object.fromEntries((r.scope?.tools ?? []).map((x) => [x.id, { pin: x.pin, path: x.path, version: x.version, others: x.others, status: x.status }]));
const toolActions = (r) => Object.fromEntries(r.plan.actions.filter((a) => Object.hasOwn(PINS, a.adapterId)).map((a) => [a.adapterId, a]));

test('a scoped node, codex and opencodex are agenv\'s own copies at the pins, beside the vendor copies it leaves as found', async (t) => {
  const w = await world(t);
  const own = { node: path.join(w.ownBin, 'node'), codex: path.join(w.ownBin, 'codex'), opencodex: path.join(w.ownBin, 'ocx') };
  const preview = await w.agenv({ scope: 'image' });
  assert.equal(preview.exitCode, 3, preview.lines.join('\n'));
  const acts = toolActions(preview);
  assert.deepEqual(Object.keys(acts).sort(), ['codex', 'node', 'opencodex']);
  for (const [id, a] of Object.entries(acts)) {
    // The vendor's node 20 is no update and no foreign install: the own copy is missing, so it is installed.
    assert.deepEqual([a.operation, a.blocked ?? null], ['install', null], id + ': ' + JSON.stringify(a));
    assert.ok(a.target.includes(PINS[id]) && a.target.includes(own[id]), id + ' names its own copy: ' + a.target);
    assert.ok(preview.lines.some((l) => l.startsWith('install ' + id) && l.includes(own[id])), id + ' plan line');
  }
  // The vendor's codex reports the pin, and still the own copy is what counts.
  assert.deepEqual(receipt(preview), {
    node: { pin: PINS.node, path: own.node, version: null, others: [{ path: VENDOR_NODE, version: '20.1.0' }], status: 'planned' },
    codex: { pin: PINS.codex, path: own.codex, version: null, others: [{ path: VENDOR_CODEX, version: PINS.codex }], status: 'planned' },
    opencodex: { pin: PINS.opencodex, path: own.opencodex, version: null, others: [], status: 'planned' },
  });
  const before = w.bytes();
  const applied = await w.agenv({ scope: 'image', approve: preview.plan.digest });
  assert.equal(applied.exitCode, 0, applied.lines.join('\n'));
  assert.deepEqual(applied.results.map((r) => r.status), ['changed', 'changed', 'changed'], applied.lines.join('\n'));
  // node was unpacked into its own folder and that folder's bin put on the login PATH.
  assert.deepEqual(w.calls.filter((c) => c.executable === w.tar).map((c) => c.args.slice(2)), [['-C', w.ownRoot, '--strip-components=1']]);
  assert.deepEqual(w.added, [w.ownBin]);
  // codex and opencodex were installed by the own node's npm into its prefix, its bin first on the child's PATH.
  const npm = w.calls.filter((c) => c.executable === path.join(w.ownBin, 'npm') && c.args[0] === 'install');
  assert.deepEqual(npm.map((c) => c.args).sort(), ['@bitkyc08/opencodex@' + PINS.opencodex, '@openai/codex@' + PINS.codex].map((spec) => ['install', '-g', '--prefix', w.ownRoot, spec, '--dangerously-allow-all-scripts=false']));
  for (const c of npm) assert.ok(c.PATH.startsWith(w.ownBin + ':'), c.PATH);
  // The vendor's copies were only asked their version, and are byte for byte as they were.
  assert.deepEqual([...new Set(w.calls.filter((c) => w.vendor.has(c.executable)).map((c) => c.args.join(' ')))], ['--version']);
  assert.deepEqual(w.bytes(), before);
  const json = JSON.parse(JSON.stringify(applied));
  assert.deepEqual(receipt(json), {
    node: { pin: PINS.node, path: own.node, version: PINS.node, others: [{ path: VENDOR_NODE, version: '20.1.0' }], status: 'changed' },
    codex: { pin: PINS.codex, path: own.codex, version: PINS.codex, others: [{ path: VENDOR_CODEX, version: PINS.codex }], status: 'changed' },
    opencodex: { pin: PINS.opencodex, path: own.opencodex, version: PINS.opencodex, others: [], status: 'changed' },
  });
  // A fresh login shell starts the vendor's codex first: a warning that names it, and the load still passes.
  const launch = Object.fromEntries(json.scope.tools.map((x) => [x.id, x.launch]));
  assert.deepEqual(launch, { node: { path: own.node, version: PINS.node, own: true }, codex: { path: VENDOR_CODEX, version: PINS.codex, own: false }, opencodex: { path: own.opencodex, version: PINS.opencodex, own: true } });
  const warnings = applied.lines.filter((l) => l.startsWith('warning: '));
  assert.equal(warnings.length, 1, warnings.join('\n'));
  assert.ok(warnings[0].includes(VENDOR_CODEX) && warnings[0].includes(own.codex), warnings[0]);
  assert.equal(json.scope.tools.find((x) => x.id === 'codex').warning, warnings[0].slice('warning: '.length));
  // With the own copies here the scope has nothing to do, while the vendor's node still reports 20.1.0.
  const again = await w.agenv({ scope: 'image' });
  assert.deepEqual([again.exitCode, again.status, again.plan.actions.length], [0, 'satisfied', 0], again.lines.join('\n'));
  assert.deepEqual(receipt(again).node, { pin: PINS.node, path: own.node, version: PINS.node, others: [{ path: VENDOR_NODE, version: '20.1.0' }], status: 'satisfied' });
  assert.deepEqual(Object.values(receipt(again)).map((x) => x.status), ['satisfied', 'satisfied', 'satisfied']);
  // Without --scope the same machine plans what planTools and planLoad plan, the vendor's node refused as before.
  const whole = await w.agenv();
  const entries = await planTools({ registry: w.registry, profile: w.profile, inventory: null, ctx: w.ctx });
  const expected = planLoad({ dataRoot: w.dataRoot, profile: w.profile, home: w.home, platform: 'linux', arch: 'x64', toolPlan: entries, support: loadSupport() });
  assert.equal(whole.plan.digest, expected.digest);
  assert.equal(toolActions(whole).node.blocked?.code, 'foreign-install');
  assert.equal('scope' in whole, false);
});

test('a vendor codex at another version is left as found, and the own copy is planned the same way', async (t) => {
  const w = await world(t, { codex: '0.500.0' });
  const preview = await w.agenv({ scope: 'image' });
  const codex = toolActions(preview).codex;
  assert.deepEqual([codex.operation, codex.blocked ?? null], ['install', null], JSON.stringify(codex));
  assert.deepEqual(receipt(preview).codex.others, [{ path: VENDOR_CODEX, version: '0.500.0' }]);
  // Unscoped, the vendor's codex is an update agenv refuses, as before.
  const whole = await w.agenv();
  assert.deepEqual([toolActions(whole).codex?.operation, toolActions(whole).codex?.blocked?.code], ['update', 'foreign-install']);
});

test('a scope naming an npm tool and not node exits 2 before anything is planned', async (t) => {
  const w = await world(t);
  for (const [name, named] of [['codex-only', /names codex without node/], ['npm-only', /names codex, opencodex without node/]]) {
    await assert.rejects(w.agenv({ scope: name }), (e) => {
      assert.equal(e.exitCode, 2, e.message);
      assert.ok(e.message.includes(path.join(w.dataRoot, 'scopes', name + '.json')), e.message);
      assert.match(e.message, named);
      assert.match(e.message, /installed with agenv's own node, so the scope must name node/);
      return true;
    });
  }
  assert.deepEqual(w.calls, [], 'no program was read before the refusal');
  assert.equal(existsSync(w.stateRoot), false);
});

test('on Windows a scope plans as before: no own copy, and an npm tool needs no node in the scope', async (t) => {
  const w = await world(t, { codex: '0.500.0', platform: 'win32' });
  const r = await w.agenv({ scope: 'codex-only' });
  assert.deepEqual(r.plan.actions.map((a) => [a.adapterId, a.operation, a.target, a.blocked?.code]), [['codex', 'update', 'codex ' + PINS.codex, 'foreign-install']]);
  assert.equal('tools' in r.scope, false);
});

test('the shipped node, codex and npm-global adapters get own copies on Linux and macOS, and none on Windows', async () => {
  const { ownKind } = await import('../src/own-copy.mjs');
  const registry = await builtinRegistry();
  const ids = ['node', 'codex', 'opencodex', 'gemini', 'opencode', 'openclaw', 'git', 'gh', 'claude-code', 'lazycodex', 'pwsh'];
  const kinds = (platform) => Object.fromEntries(ids.map((id) => [id, ownKind(registry.get(id), platform)]));
  for (const platform of ['linux', 'darwin']) assert.deepEqual(kinds(platform), { node: 'node', codex: 'npm', opencodex: 'npm', gemini: 'npm', opencode: 'npm', openclaw: 'npm', git: null, gh: null, 'claude-code': null, lazycodex: null, pwsh: null }, platform);
  assert.deepEqual(Object.values(kinds('win32')).filter(Boolean), []);
});

// The unscoped plan of this machine, compiled the way the base commit compiled it: the vendor's node is an
// update refused as another installer's copy, and opencodex waits behind it.
test('without --scope the same machine plans what the base commit planned, to the digest', async (t) => {
  const w = await world(t);
  const entries = await planTools({ registry: w.registry, profile: w.profile, inventory: null, ctx: w.ctx });
  assert.deepEqual(entries.map((e) => [e.id, e.operation, e.preflight?.blocked?.code ?? null]), [['node', 'update', 'foreign-install'], ['opencodex', 'install', 'blocked-behind']]);
  assert.match(entries[0].preflight.blocked.reason, /node 20\.1\.0 at \/usr\/bin\/node was installed by system-package/);
  const planned = planLoad({ dataRoot: w.dataRoot, profile: w.profile, home: w.home, platform: 'linux', arch: 'x64', toolPlan: entries });
  t.diagnostic('unscoped digest ' + planned.digest);
  assert.equal(planned.digest, BASE_DIGEST);
});
// Measured by this test on the base commit f799235d310fa65cd603ca2563466e844c2dba5e, before own copies existed.
const BASE_DIGEST = 'ba90b7360c3070be2984e308f946caa8c90bc27169c9bee6819769e19a5677cf';

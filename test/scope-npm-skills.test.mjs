// agenv load --scope with a skill set named npm:<package>: the skill folders an npm package ships under its
// skills/ folder are copied, after the scope's npmGlobals step, from the global prefix that step used into
// <home>/.agents/skills, where every scoped skill goes. On Linux and macOS a scoped npmGlobals item is
// installed as a scoped npm tool is, by the npm of agenv's own node into that node's prefix. The machine is
// simulated as in test/load-scope-own.test.mjs (a program is a JSON file the run stub plays), so a Linux
// load runs on every host. Every name and version here is invented.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRegistry } from '../src/adapters.mjs';
import { load } from '../src/commands/load.mjs';
import { openJournal } from '../src/journal.mjs';
import { lifecycleAdapter, route, unsupported } from '../src/lifecycle.mjs';
import { userToolRoot } from '../src/managers.mjs';

const sha = (b) => createHash('sha256').update(b).digest('hex');
const NODE = '30.1.0';
const PKG = 'pixel-forge';
const ITEM = PKG + '@3.1.0';
const SRC = 'https://example.invalid/node/download';
const ARCHIVE_URL = SRC + '/node-v' + NODE + '-linux-x64.tar.gz';
const ARCHIVE = Buffer.from(JSON.stringify({ node: NODE }));
// What the package holds once npm installed it: two skills under skills/ and files beside them.
const SHIPPED = {
  'package.json': JSON.stringify({ name: PKG, version: '3.1.0' }) + '\n',
  'bin/pixel-forge.js': 'console.log("pixel-forge")\n',
  'skills/sketch/SKILL.md': '---\nname: sketch\ndescription: an invented skill\n---\nSketch.\n',
  'skills/sketch/scripts/draw.mjs': 'console.log("draw")\n',
  'skills/palette/SKILL.md': '---\nname: palette\ndescription: an invented skill\n---\nPalette.\n',
  'skills/palette/assets/colors.txt': 'red\r\nblue\r\n',
};
const SET = 'npm:' + PKG;
const SCOPES = {
  image: { $comment: 'An invented machine image: node and the skills an npm package ships.', tools: ['node'], lists: { npmGlobals: [ITEM] }, skills: { [SET]: ['sketch', 'palette'] } },
  plain: { tools: ['node'] },
  nolist: { tools: ['node'], skills: { [SET]: ['sketch'] } },
  unpinned: { tools: ['node'], lists: { npmGlobals: [ITEM] }, skills: { 'npm:absent-kit': ['sketch'] } },
  lacking: { tools: ['node'], lists: { npmGlobals: [ITEM] }, skills: { [SET]: ['sketch', 'nosuch'] } },
  nonode: { lists: { npmGlobals: [ITEM] }, skills: { [SET]: ['sketch'] } },
};

const put = (file, body) => { mkdirSync(path.dirname(file), { recursive: true }); writeFileSync(file, body); return file; };
const program = (file, body) => put(file, JSON.stringify(body) + '\n');
// The files of one shipped skill by their path inside it, and the folder digest a receipt carries.
const shipped = (name) => new Map(Object.entries(SHIPPED).filter(([p]) => p.startsWith('skills/' + name + '/')).map(([p, v]) => [p.slice(('skills/' + name + '/').length), Buffer.from(v)]));
const digestOf = (files) => sha([...files].map(([p, b]) => sha(b) + '  ' + p + '\n').sort().join(''));
function tree(dir) {
  const out = new Map();
  const walk = (rel) => {
    for (const e of readdirSync(path.join(dir, rel), { withFileTypes: true })) {
      const r = rel ? rel + '/' + e.name : e.name;
      if (e.isDirectory()) walk(r);
      else out.set(r, readFileSync(path.join(dir, r)));
    }
  };
  walk('');
  return out;
}

// A Linux machine with no node of its own and a profile pinning node and two npm globals. Nothing on the
// host is read or run: PATH names a folder no host has, and every program is a file in the scratch folder.
function world(t) {
  const root = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'agenv-npm-skills-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, 'home');
  const dataRoot = path.join(root, 'profile');
  const stateRoot = path.join(root, 'state');
  const tar = program(path.join(root, 'fixture-bin', 'tar'), { tar: true });
  const ownRoot = userToolRoot({ home }, 'node', NODE);
  const ownBin = path.join(ownRoot, 'bin');
  const calls = [];
  const read = (at) => { try { return at.startsWith(root) ? JSON.parse(readFileSync(at, 'utf8')) : null; } catch { return null; } };
  const record = (executable, args, exit, out = '', err = '') => ({ executable, args, exit, signal: null, timedOut: false, error: exit === null ? 'ENOENT' : null, status: exit === 0 ? 'satisfied' : 'failed', stdout: { text: out, sha256: sha(out), bytes: Buffer.byteLength(out), truncated: false }, stderr: { text: err, sha256: sha(err), bytes: Buffer.byteLength(err), truncated: false } });
  // Plays tar unpacking node, the node it unpacked answering its version, and that node's npm installing a package into a prefix.
  const run = async ({ executable, args = [], env = {} }) => {
    calls.push({ executable, args: [...args], PATH: env.PATH });
    const p = read(executable);
    if (!p) return record(executable, args, null);
    if (p.prints) return record(executable, args, 0, p.prints + '\n');
    if (p.tar) {
      const dir = args[args.indexOf('-C') + 1];
      program(path.join(dir, 'bin', 'node'), { prints: 'v' + NODE });
      program(path.join(dir, 'bin', 'npm'), { npm: true });
      return record(executable, args, 0);
    }
    if (p.npm && args[0] === 'install') {
      const prefix = args[args.indexOf('--prefix') + 1];
      if (args.at(-1) !== ITEM || !prefix) return record(executable, args, 1, '', 'npm error 404 ' + args.at(-1));
      for (const [rel, body] of Object.entries(SHIPPED)) put(path.join(prefix, 'lib', 'node_modules', PKG, ...rel.split('/')), body);
      return record(executable, args, 0, 'added 1 package\n');
    }
    return record(executable, args, 1, '', 'the fixture program does not do that');
  };
  const no = unsupported('fixture', SRC);
  const tarball = route({ os: ['macos', 'linux'], owner: 'agenv', pin: 'table', permissions: ['network', 'path', 'write-home'], source: SRC, plan: (ctx, { version }) => {
    const dir = userToolRoot(ctx, 'node', version);
    return [{ fetch: { url: ARCHIVE_URL, sha256: sha(ARCHIVE), as: 'archive' } }, { mkdir: dir }, { run: [tar, '-xzf', '{archive}', '-C', dir, '--strip-components=1'] }, { pathAdd: path.join(dir, 'bin') }];
  } });
  const absent = async () => ({ id: 'node', installed: false, executable: false, reachable: null, authenticated: null, inferenceVerified: null, route: null, candidates: [], ambiguities: [] });
  const registry = createRegistry([lifecycleAdapter({ id: 'node', commands: ['node'], detect: absent, sources: [SRC], defaultVersion: NODE, operations: { install: tarball, update: tarball, configure: no, repair: no, auth: no, service: no, uninstall: no } })]);
  const profile = { $comment: 'An invented profile for a machine image.', tools: [{ id: 'node', version: NODE }], npmGlobals: [ITEM, 'other-cli@2.0.0'] };
  put(path.join(dataRoot, 'manifest.json'), JSON.stringify(profile, null, 2) + '\n');
  for (const [name, doc] of Object.entries(SCOPES)) put(path.join(dataRoot, 'scopes', name + '.json'), JSON.stringify(doc, null, 2) + '\n');
  const freshLaunch = async (command) => {
    const at = path.join(ownBin, command);
    const p = read(at);
    return p?.prints ? { status: 'satisfied', selected: at, versionText: p.prints } : { status: 'failed', reason: 'a fresh login shell does not find ' + command };
  };
  const requests = [];
  const env = { PATH: '/agenv-fixture/bin', HOME: home, USER: 'fixture', SHELL: '/bin/bash' };
  const seams = { run, freshLaunch, fetchImpl: async (url) => { requests.push(url); return url === ARCHIVE_URL ? new Response(ARCHIVE) : new Response('missing', { status: 404 }); }, cacheDir: path.join(root, 'cache'), addToPath: async () => ({ changed: true }) };
  let journal = null;
  const m = { home, stateRoot, installRoot: path.join(root, 'install'), platform: 'linux', arch: 'x64', env, registry, ctx: seams, journal: () => (journal ??= openJournal({ stateRoot, home })) };
  const agenv = (values = {}) => load({ 'data-root': dataRoot, ...values }, m);
  return { root, home, dataRoot, stateRoot, ownRoot, ownBin, calls, agenv, skills: path.join(home, '.agents', 'skills') };
}

const usage = (pattern) => (e) => { assert.equal(e.exitCode, 2, e.message); assert.match(e.message, pattern); return true; };

test('a scope naming npm:<package> copies the skills that package ships after its npmGlobals step, with the package version in each receipt', async (t) => {
  const w = world(t);
  const preview = await w.agenv({ scope: 'image' });
  assert.equal(preview.exitCode, 3, preview.lines.join('\n'));
  const targets = preview.plan.actions.map((a) => a.adapterId + ' ' + a.target);
  assert.ok(targets.includes('lists npmGlobals ' + ITEM + ' at ' + w.ownRoot), "the npm global goes into agenv's own node: " + targets.join(' | '));
  for (const name of ['sketch', 'palette']) assert.ok(targets.includes('skill-copies skill ' + SET + '/' + name + ' at 3.1.0'), name + ': ' + targets.join(' | '));
  assert.equal(targets.some((x) => x.includes('other-cli')), false, 'an npm global the scope does not name is not planned');
  // The copies wait for the npm step, which waits for node.
  const at = (pattern) => targets.findIndex((x) => pattern.test(x));
  assert.ok(at(/^node /) < at(/^lists npmGlobals /) && at(/^lists npmGlobals /) < at(/^skill-copies .*sketch/) && at(/^lists npmGlobals /) < at(/^skill-copies .*palette/), targets.join(' | '));
  assert.deepEqual(preview.scope.skills, ['sketch', 'palette'].map((name) => ({ set: SET, name, version: '3.1.0', files: null, bytes: null, sha256: null, status: 'planned' })));

  const applied = await w.agenv({ scope: 'image', approve: preview.plan.digest });
  assert.equal(applied.exitCode, 0, applied.lines.join('\n'));
  assert.deepEqual(applied.results.map((r) => r.status), ['changed', 'changed', 'changed', 'changed'], applied.lines.join('\n'));
  const npm = w.calls.filter((c) => c.executable === path.join(w.ownBin, 'npm'));
  assert.deepEqual(npm.map((c) => c.args), [['--prefix', w.ownRoot, '--version'], ['install', '-g', '--ignore-scripts', '--prefix', w.ownRoot, ITEM]]);
  assert.ok(npm[0].PATH.startsWith(w.ownBin + ':'), npm[0].PATH);
  for (const name of ['sketch', 'palette']) assert.deepEqual(tree(path.join(w.skills, name)), shipped(name), name + ' byte for byte');
  assert.deepEqual(readdirSync(w.skills).sort(), ['palette', 'sketch']);
  const receipt = (status) => ['sketch', 'palette'].map((name) => { const files = shipped(name); return { set: SET, name, version: '3.1.0', files: files.size, bytes: [...files.values()].reduce((n, b) => n + b.length, 0), sha256: digestOf(files), status }; });
  assert.deepEqual(JSON.parse(JSON.stringify(applied)).scope.skills, receipt('changed'));
  const again = await w.agenv({ scope: 'image' });
  assert.deepEqual([again.exitCode, again.status, again.plan.actions.length], [0, 'satisfied', 0], again.lines.join('\n'));
  assert.deepEqual(again.scope.skills, receipt('satisfied'));
});

test('a skill name the package does not ship fails its own step with its path, and the rest of the scope applies', async (t) => {
  const w = world(t);
  const preview = await w.agenv({ scope: 'lacking' });
  assert.equal(preview.exitCode, 3, preview.lines.join('\n'));
  const applied = await w.agenv({ scope: 'lacking', approve: preview.plan.digest });
  assert.equal(applied.exitCode, 5, applied.lines.join('\n'));
  const missing = path.join(w.ownRoot, 'lib', 'node_modules', PKG, 'skills', 'nosuch');
  const failed = applied.results.filter((r) => r.status !== 'changed');
  assert.equal(failed.length, 1, applied.lines.join('\n'));
  assert.ok(failed[0].summary.includes(missing), failed[0].summary);
  assert.deepEqual(tree(path.join(w.skills, 'sketch')), shipped('sketch'));
  assert.deepEqual(readdirSync(w.skills), ['sketch']);
  assert.deepEqual(applied.scope.skills.map((s) => [s.name, s.status]), [['sketch', 'changed'], ['nosuch', 'failed']]);
});

test('an npm: set whose package the scope does not name in npmGlobals, one the profile does not pin, or npm globals without node exit 2', async (t) => {
  const w = world(t);
  const file = (name) => path.join(w.dataRoot, 'scopes', name + '.json');
  await assert.rejects(w.agenv({ scope: 'nolist' }), (e) => {
    assert.equal(e.exitCode, 2, e.message);
    for (const part of [file('nolist'), SET, ITEM, 'npmGlobals']) assert.ok(e.message.includes(part), part + ' is not named: ' + e.message);
    return true;
  });
  await assert.rejects(w.agenv({ scope: 'unpinned' }), usage(/npm:absent-kit[\s\S]*absent-kit/));
  await assert.rejects(w.agenv({ scope: 'nonode' }), (e) => {
    assert.equal(e.exitCode, 2, e.message);
    assert.ok(e.message.includes(file('nonode')) && e.message.includes(ITEM), e.message);
    assert.match(e.message, /without node/);
    return true;
  });
  assert.deepEqual(w.calls, [], 'no program ran before a refusal');
  assert.equal(existsSync(w.stateRoot), false);
});

// The plans this machine had before npm: sets existed: the whole profile, and a scope naming node alone.
test('without an npm: set the same machine plans what the base commit planned, to the digest', async (t) => {
  const w = world(t);
  const whole = await w.agenv();
  const plain = await w.agenv({ scope: 'plain' });
  t.diagnostic('unscoped ' + whole.plan.digest + ' plain ' + plain.plan.digest);
  assert.deepEqual([whole.plan.digest, plain.plan.digest], [BASE.whole, BASE.plain]);
});
// Measured on both Windows and Linux at 401708b94367a34cbc4870c7d93650f6885f9107, before npm: sets existed.
const BASE = {
  whole: '7b305f98aedd37477158feba4852b41751d10f1be40ca3766fc22fd8407eb01a',
  plain: process.platform === 'win32'
    ? 'f4a62ef18775ba11b2b86616846adde9d4ab29f201bb51f5df0fcafaad76e982'
    : 'f5ce3889e45085aad32f33fd461f98ad15a4f7b51a852f259925cd26cf8999cc',
};


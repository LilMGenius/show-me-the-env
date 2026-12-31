// agenv load --scope <name> restores only what scopes/<name>.json in the profile names: the tools it
// names at their pins, the profile files and list items it names, and its skills copied whole from the
// profile's skill-link checkouts into <home>/.agents/skills. Secrets, held records, signing keys, the
// ignored store, backups, launchers and tasks never load under a scope. Every value here is invented.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRegistry, whichAll } from '../src/adapters.mjs';
import { load } from '../src/commands/load.mjs';
import { openJournal } from '../src/journal.mjs';
import { applyOperation } from '../src/lifecycle-apply.mjs';
import { lifecycleAdapter, route, unsupported } from '../src/lifecycle.mjs';
import { userToolRoot } from '../src/managers.mjs';
import { planTools } from '../src/tool-plan.mjs';
import { planLoad } from '../src/profiles/load.mjs';
import { run } from '../src/runtime.mjs';
import { fakeAdapter, fakeCommand, world as fakeWorld } from './fixtures/fake-manager.mjs';

const bin = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'agenv.mjs');
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const put = (root, rel, bytes) => { mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); writeFileSync(path.join(root, rel), bytes); };

// Every regular file under a folder by its relative posix path.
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
// The folder digest the receipt carries: sha256 over the sorted lines "<sha256 of the file>  <relative posix path>", each ending in a newline.
const folderSha = (dir) => sha([...tree(dir)].map(([p, b]) => sha(b) + '  ' + p + '\n').sort().join(''));

const [gitExe] = await whichAll('git');
const git = (cwd, ...args) => execFileSync(gitExe, ['-c', 'user.name=Fixture User', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=none', '-c', 'core.autocrlf=false', ...args], { cwd, encoding: 'utf8', windowsHide: true }).trim();
const checkout = (dir) => { git(dir, 'init', '-q'); git(dir, 'add', '-A'); git(dir, 'commit', '-qm', 'fixture'); return git(dir, 'rev-parse', 'HEAD'); };

// A fixture npm that reads an empty global list and installs nothing, so no test reaches the real one.
const NPM = String.raw`
const a = process.argv.slice(2);
if (a[0] === 'ls') { console.log('{"dependencies":{}}'); process.exit(0); }
console.error('the fixture npm installs nothing'); process.exit(9);
`;

const posix = ['linux', 'darwin'].includes(process.platform);
const scopedTools = (...ids) => posix ? ['node', ...ids] : ids;
const scopedTarget = (home, id, version, executable = id) => id + ' ' + version + (posix ? ' at ' + path.join(userToolRoot({ home }, 'node', process.versions.node), 'bin', executable) : '');
const SCOPES = {
  demo: { $comment: 'An invented machine image: two tools, three skills and one settings file.', tools: scopedTools('codex', 'opencodex'), skills: { 'alpha-kit': ['one', 'three'], 'beta-kit': ['four'] }, files: ['configs/alpha/settings.json'] },
  other: { tools: scopedTools('codex'), skills: { 'alpha-kit': ['two'] } },
  partial: { skills: { 'alpha-kit': ['one', 'nope'], 'gamma-kit': ['six'] } },
  lists: { lists: { npmGlobals: ['example-cli@1.0.0'] } },
};

// A profile carrying four tools, settings files, a settings folder, a secrets/ file, a held record,
// signing keys, list items and three skill-link sources: two checkouts whose skills sit at depths one
// to three, and one never cloned here. The home has a Desktop, so an unscoped load plans the product's
// desktop launchers. tools: whether codex and opencodex run here at their pins (fixture commands).
async function world(t, { tools = false } = {}) {
  const root = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'agenv-scope-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, 'home');
  const dataRoot = path.join(root, 'profile');
  const stateRoot = path.join(root, 'state');
  const fixtureBin = path.join(root, 'bin');
  put(home, 'src/alpha-kit/README.md', 'alpha kit\n');
  put(home, 'src/alpha-kit/skills/one/SKILL.md', '---\nname: one\ndescription: an invented skill\n---\nOne.\n');
  put(home, 'src/alpha-kit/skills/one/scripts/run.mjs', 'console.log("one")\n');
  put(home, 'src/alpha-kit/skills/one/references/notes.md', 'notes\n');
  put(home, 'src/alpha-kit/skills/two/SKILL.md', '---\nname: two\ndescription: an invented skill\n---\nTwo.\n');
  put(home, 'src/alpha-kit/skills/two/data.bin', Buffer.from([0, 1, 2, 254, 255]));
  put(home, 'src/alpha-kit/skills/group/three/SKILL.md', '---\nname: three\ndescription: an invented skill\n---\nThree.\n');
  put(home, 'src/alpha-kit/skills/group/three/assets/a.txt', 'a\r\nb\r\n');
  put(home, 'src/beta-kit/skills/deep/er/four/SKILL.md', '---\nname: four\ndescription: an invented skill\n---\nFour.\n');
  put(home, 'src/beta-kit/skills/five/SKILL.md', '---\nname: five\ndescription: an invented skill\n---\nFive.\n');
  mkdirSync(path.join(home, 'Desktop'), { recursive: true });
  const commits = { 'alpha-kit': checkout(path.join(home, 'src/alpha-kit')), 'beta-kit': checkout(path.join(home, 'src/beta-kit')) };
  const skillDir = { one: 'src/alpha-kit/skills/one', two: 'src/alpha-kit/skills/two', three: 'src/alpha-kit/skills/group/three', four: 'src/beta-kit/skills/deep/er/four' };
  const manifest = {
    $comment: 'An invented profile.',
    files: [
      { repo: 'configs/codex/config.toml', live: '{HOME}/.codex/config.toml' },
      { repo: 'configs/alpha/settings.json', live: '{HOME}/.alpha/settings.json' },
      { repo: 'secrets/alpha/auth.json', live: '{HOME}/.alpha/auth.json' },
    ],
    dirs: [{ repo: 'configs/rules', live: '{HOME}/.rules' }],
    tools: [{ id: 'claude-code', version: '1.0.0' }, { id: 'codex', version: '0.166.0' }, { id: 'gh', version: '1.0.0' }, { id: 'opencodex', version: '2.97.0' }],
    settings: { opencodex: { route: 'direct' } },
    held: ['configs/held/register.json'],
    signingKeys: { repo: 'secrets/gpg', keys: ['0000000000000000000000000000000000000000'] },
    npmGlobals: ['example-cli@1.0.0', 'other-cli@2.0.0'],
    git: { config: { 'user.name': 'Fixture User', 'user.email': 'fixture@example.invalid' } },
    skillLinks: { sources: ['{HOME}/src/alpha-kit/skills', '{HOME}/src/beta-kit/skills', '{HOME}/src/gamma-kit/skills'] },
  };
  // Scoped npm tools use agenv's Node on POSIX. Keep that pin already installed so these tests exercise the scope itself.
  const toolBin = posix ? path.join(userToolRoot({ home }, 'node', process.versions.node), 'bin') : fixtureBin;
  if (posix) {
    manifest.tools.push({ id: 'node', version: process.versions.node });
    mkdirSync(toolBin, { recursive: true });
    symlinkSync(process.execPath, path.join(toolBin, 'node'));
    fakeCommand(toolBin, 'npm', NPM);
  }
  put(dataRoot, 'manifest.json', JSON.stringify(manifest, null, 2) + '\n');
  put(dataRoot, 'configs/codex/config.toml', 'model = "fixture"\n');
  put(dataRoot, 'configs/alpha/settings.json', '{"theme":"dark"}\n');
  put(dataRoot, 'configs/rules/a.rules', 'allow a\n');
  put(dataRoot, 'configs/held/register.json', '{"register":"invented"}\n');
  put(dataRoot, 'secrets/alpha/auth.json', '{"session":"invented"}\n');
  put(dataRoot, 'secrets/gpg/pubring.kbx', 'invented');
  for (const [name, doc] of Object.entries(SCOPES)) put(dataRoot, 'scopes/' + name + '.json', JSON.stringify(doc, null, 2) + '\n');
  fakeCommand(fixtureBin, 'npm', NPM);
  if (tools) {
    fakeCommand(toolBin, 'codex', "console.log('codex-cli 0.166.0')");
    fakeCommand(toolBin, 'ocx', "console.log('2.97.0')");
  }
  const base = Object.fromEntries(Object.entries(process.env).filter(([k]) => k.toUpperCase() !== 'PATH' && !k.startsWith('AGENV_')));
  const env = { ...base, PATH: [fixtureBin, path.dirname(gitExe), path.dirname(process.execPath)].join(path.delimiter), HOME: home, USERPROFILE: home, CODEX_HOME: path.join(home, '.codex') };
  let journal = null;
  const m = { home, stateRoot, installRoot: path.join(root, 'tools'), platform: process.platform, arch: process.arch, env, journal: () => (journal ??= openJournal({ stateRoot, home })) };
  const agenv = (values = {}) => load({ 'data-root': dataRoot, ...values }, m);
  const cli = async (...args) => {
    const r = await run({ executable: process.execPath, args: [bin, ...args], env: { ...env, AGENV_STATE_ROOT: stateRoot }, timeoutMs: 120_000 });
    return { exit: r.exit, out: r.stdout.text, err: r.stderr.text, json: args.includes('--json') && r.stdout.text ? JSON.parse(r.stdout.text) : null };
  };
  const scope = (name, doc) => put(dataRoot, 'scopes/' + name + '.json', typeof doc === 'string' ? doc : JSON.stringify(doc, null, 2) + '\n');
  return { root, home, dataRoot, stateRoot, commits, skillDir, agenv, cli, scope, skills: path.join(home, '.agents', 'skills') };
}

const what = (actions) => actions.map((a) => a.adapterId + ' ' + a.operation + ' ' + a.target).sort();
const usage = (pattern) => (e) => { assert.equal(e.exitCode, 2, e.message); assert.match(e.message, pattern); return true; };

test('a scope naming two tools, three skills and one file plans exactly those and nothing else', async (t) => {
  const w = await world(t);
  const whole = await w.agenv();
  const scoped = await w.agenv({ scope: 'demo' });
  assert.equal(scoped.exitCode, 3);
  const ids = scoped.plan.actions.map((a) => a.adapterId).sort();
  assert.deepEqual(ids, ['codex', 'files', 'opencodex', 'skill-copies', 'skill-copies', 'skill-copies']);
  assert.deepEqual(scoped.plan.actions.filter((a) => a.adapterId === 'files').map((a) => a.target), ['configs/alpha/settings.json']);
  const codex = scopedTarget(w.home, 'codex', '0.166.0');
  const opencodex = scopedTarget(w.home, 'opencodex', '2.97.0', 'ocx');
  assert.deepEqual(scoped.plan.actions.filter((a) => ['codex', 'opencodex'].includes(a.adapterId)).map((a) => a.operation + ' ' + a.target).sort(), ['install ' + codex, 'install ' + opencodex]);
  const skills = scoped.scope.skills.map((s) => s.set + '/' + s.name).sort();
  assert.deepEqual(skills, ['alpha-kit/one', 'alpha-kit/three', 'beta-kit/four']);
  for (const s of scoped.scope.skills) {
    const dir = path.join(w.home, w.skillDir[s.name]);
    const files = tree(dir);
    assert.deepEqual([s.commit, s.files, s.bytes, s.sha256], [w.commits[s.set], files.size, [...files.values()].reduce((n, b) => n + b.length, 0), folderSha(dir)], s.name);
  }
  // The whole profile plans what the scope leaves out: the other tools, the other settings, the lists and the launchers.
  for (const adapter of ['claude-code', 'gh', 'lists', 'desktop-launchers']) assert.ok(whole.plan.actions.some((a) => a.adapterId === adapter), 'an unscoped load plans ' + adapter);
  assert.ok(whole.plan.actions.some((a) => a.target === 'configs/codex/config.toml'), 'an unscoped load writes codex settings');
  assert.equal(whole.plan.actions.some((a) => a.adapterId === 'skill-copies'), false, 'an unscoped load copies no skill');
  for (const a of scoped.plan.actions) assert.ok(!/secrets\/|held|gpg|keepRunning|skillLinks|desktop|retired/.test(a.target + ' ' + a.adapterId), 'a scoped load never plans ' + a.target);
});

test('a scoped tool brings no settings file and no configure action unless the scope names them', async (t) => {
  const w = await world(t);
  const codex = scopedTarget(w.home, 'codex', '0.166.0');
  const opencodex = scopedTarget(w.home, 'opencodex', '2.97.0', 'ocx');
  w.scope('bare', { tools: scopedTools('codex', 'opencodex') });
  const bare = await w.agenv({ scope: 'bare' });
  assert.deepEqual(what(bare.plan.actions), ['codex install ' + codex, 'opencodex install ' + opencodex]);
  w.scope('named', { tools: scopedTools('codex'), files: ['configs/codex/config.toml'] });
  const named = await w.agenv({ scope: 'named' });
  assert.deepEqual(what(named.plan.actions), ['codex install ' + codex, 'files configure configs/codex/config.toml']);
  // The configure action a profile's settings give a tool: planned for the whole profile, never under a scope.
  const fw = fakeWorld(path.join(w.root, 'fake'));
  const SRC = 'https://example.invalid/configurable';
  const configurable = lifecycleAdapter({ id: 'faketool', commands: ['faketool'], defaultVersion: '1.0.0', detect: async () => ({ id: 'faketool', installed: true, executable: true, route: { version: '1.0.0' } }), sources: [SRC], operations: {
    install: route({ os: ['windows', 'macos', 'linux'], manager: 'fakemgr', pin: 'exact', permissions: ['network'], source: SRC, plan: (c, { version }) => [{ run: ['fakemgr', 'install', 'faketool', '--version', version] }] }),
    configure: route({ os: ['windows', 'macos', 'linux'], permissions: ['write-home'], source: SRC, plan: () => [], satisfied: async () => false }),
    update: unsupported('fixture', SRC), repair: unsupported('fixture', SRC), auth: unsupported('fixture', SRC), service: unsupported('fixture', SRC), uninstall: unsupported('fixture', SRC),
  } });
  const profile = { tools: [{ id: 'faketool', version: '1.0.0' }], settings: { faketool: { theme: 'dark' } } };
  const registry = createRegistry([configurable]);
  const all = await planTools({ registry, profile, inventory: null, ctx: fw.ctx });
  assert.deepEqual(all.map((e) => e.operation), ['configure']);
  const scoped = await planTools({ registry, profile, inventory: null, ctx: fw.ctx, scope: new Set(['faketool']) });
  assert.deepEqual(scoped.map((e) => e.operation), []);
});

test('a prerequisite the scope does not name is satisfied at any version here, and blocks its tool when missing', async (t) => {
  const w = await world(t);
  const fw = fakeWorld(path.join(w.root, 'fake'));
  const registry = createRegistry([fakeAdapter(), fakeAdapter({ id: 'needy', requires: ['faketool'] })]);
  const profile = { tools: [{ id: 'faketool', version: '1.0.0' }, { id: 'needy', version: '2.0.0' }] };
  const missing = await planTools({ registry, profile, inventory: null, ctx: fw.ctx, scope: new Set(['needy']) });
  const by = Object.fromEntries(missing.map((e) => [e.id, e]));
  assert.deepEqual([by.faketool?.preflight?.blocked?.code, by.needy?.preflight?.blocked?.code], ['out-of-scope', 'blocked-behind']);
  assert.match(by.faketool.preflight.blocked.reason, /needy/);
  assert.match(by.faketool.preflight.blocked.reason, /scope does not name faketool/);
  // Present at a version the whole profile would update, it satisfies the scoped tool and nothing touches it.
  await applyOperation(fakeAdapter(), 'install', fw.ctx, { version: '0.9.0' });
  const ctx = { ...fw.ctx, env: { ...fw.ctx.env, PATH: fw.fresh + path.delimiter + fw.ctx.env.PATH } };
  assert.ok((await planTools({ registry, profile, inventory: null, ctx })).some((e) => e.id === 'faketool' && e.operation === 'update'), 'the whole profile updates the prerequisite');
  const present = await planTools({ registry, profile, inventory: null, ctx, scope: new Set(['needy']) });
  assert.deepEqual(present.map((e) => e.id + ' ' + e.operation), ['needy install']);
});

test('a scope naming secrets, held records, signing keys, the ignored store, backups or tasks exits 2 naming each', async (t) => {
  const w = await world(t);
  w.scope('bad', { files: ['secrets/alpha/auth.json', 'configs/held/register.json', 'secrets/gpg/pubring.kbx', 'ignored/ledger.md', 'backups/settings.json'], lists: { keepRunning: ['fixture-daemon'], 'skillLinks.tasks': ['Windows skill tasks'] } });
  await assert.rejects(w.agenv({ scope: 'bad' }), (e) => {
    assert.equal(e.exitCode, 2);
    for (const named of ['secrets/alpha/auth.json', 'configs/held/register.json', 'secrets/gpg/pubring.kbx', 'ignored/ledger.md', 'backups/settings.json', 'keepRunning', 'skillLinks.tasks']) assert.ok(e.message.includes(named), 'names ' + named + ': ' + e.message);
    for (const why of [/secret/, /held/, /signing/, /ignored/, /backup/, /task/]) assert.match(e.message, why);
    return true;
  });
  w.scope('keys', { held: ['configs/held/register.json'], signingKeys: true, tools: ['codex'] });
  await assert.rejects(w.agenv({ scope: 'keys' }), usage(/held[\s\S]*signingKeys|signingKeys[\s\S]*held/));
  await assert.rejects(w.agenv({ scope: 'demo', 'include-secrets': true }), usage(/--include-secrets/));
  assert.equal(existsSync(w.stateRoot), false, 'a refused scope opens no journal');
});

test('a missing, unparsable or empty scope, or one naming what the profile lacks, exits 2 naming the path', async (t) => {
  const w = await world(t);
  const file = (name) => path.join(w.dataRoot, 'scopes', name + '.json');
  await assert.rejects(w.agenv({ scope: 'nosuch' }), usage(new RegExp(file('nosuch').replace(/[\\.]/g, '\\$&'))));
  w.scope('broken', '{ "tools": [');
  await assert.rejects(w.agenv({ scope: 'broken' }), usage(new RegExp(file('broken').replace(/[\\.]/g, '\\$&'))));
  for (const [name, doc] of [['empty', {}], ['hollow', { $comment: 'nothing here', tools: [], skills: {}, files: [], lists: {} }]]) {
    w.scope(name, doc);
    await assert.rejects(w.agenv({ scope: name }), usage(new RegExp(file(name).replace(/[\\.]/g, '\\$&') + '[\\s\\S]*names nothing')));
  }
  await assert.rejects(w.agenv({ scope: '../manifest' }), usage(/--scope/));
  w.scope('typo', { tool: ['codex'] });
  await assert.rejects(w.agenv({ scope: 'typo' }), usage(/typo\.json is not a valid scope: tool is not one of its keys/));
  w.scope('unknown', { tools: ['codex', 'no-such-tool'] });
  await assert.rejects(w.agenv({ scope: 'unknown' }), usage(/unknown tool for --scope unknown: no-such-tool \(known: .*codex/));
  w.scope('unpinned', { tools: ['git'] });
  await assert.rejects(w.agenv({ scope: 'unpinned' }), usage(/git.*not.*pin|pin.*git/));
  w.scope('stray', { files: ['configs/absent.json'] });
  await assert.rejects(w.agenv({ scope: 'stray' }), usage(/configs\/absent\.json/));
  w.scope('nolist', { lists: { noSuchList: ['x'] } });
  await assert.rejects(w.agenv({ scope: 'nolist' }), usage(/noSuchList/));
  w.scope('noitem', { lists: { npmGlobals: ['absent-cli@9.9.9'] } });
  await assert.rejects(w.agenv({ scope: 'noitem' }), usage(/absent-cli@9\.9\.9/));
  w.scope('noset', { skills: { 'delta-kit': ['seven'] } });
  await assert.rejects(w.agenv({ scope: 'noset' }), usage(/delta-kit/));
});

test('a scope plans only the list items it names, spelled as the list spells them', async (t) => {
  const w = await world(t);
  // On Linux and macOS a scoped npm global goes into agenv's own node, so this scope, which does not name
  // node, exits 2 there; test/scope-npm-skills.test.mjs plans a scope's npm globals with node beside them.
  if (process.platform !== 'win32') {
    await assert.rejects(w.agenv({ scope: 'lists' }), usage(/names npmGlobals example-cli@1\.0\.0 without node/));
    return;
  }
  const r = await w.agenv({ scope: 'lists' });
  assert.deepEqual(what(r.plan.actions), ['lists install npmGlobals example-cli@1.0.0']);
  assert.deepEqual(r.lists.map((l) => l.key), ['npmGlobals']);
});

test('the digest binds the scope name and bytes, and an approval for one plan is refused for another', async (t) => {
  const w = await world(t);
  const whole = await w.agenv();
  t.diagnostic('unscoped digest ' + whole.plan.digest);
  const demo = await w.agenv({ scope: 'demo' });
  const other = await w.agenv({ scope: 'other' });
  assert.equal(new Set([whole.plan.digest, demo.plan.digest, other.plan.digest]).size, 3);
  assert.deepEqual(demo.next.slice(0, 2), ['agenv', 'load']);
  assert.deepEqual(demo.next.slice(demo.next.indexOf('--scope'), demo.next.indexOf('--scope') + 2), ['--scope', 'demo']);
  assert.match(demo.lines.at(-1), /--scope demo --approve [0-9a-f]{64}$/);
  // The same actions under the same name from other bytes are another plan.
  w.scope('demo', { ...SCOPES.demo, $comment: 'The same image, described again.' });
  const again = await w.agenv({ scope: 'demo' });
  assert.deepEqual(again.plan.actions, demo.plan.actions);
  assert.notEqual(again.plan.digest, demo.plan.digest);
  for (const [values, current] of [[{ scope: 'other', approve: again.plan.digest }, other], [{ approve: again.plan.digest }, whole], [{ scope: 'demo', approve: whole.plan.digest }, again]]) {
    const refused = await w.agenv(values);
    assert.equal(refused.exitCode, 3);
    assert.match(refused.lines.join('\n'), /approval does not name this plan/);
    assert.equal(refused.next.at(-1), current.plan.digest);
    assert.equal(refused.next.includes('--scope'), Boolean(values.scope));
  }
  assert.equal(existsSync(w.skills), false, 'a refused approval copies nothing');
});

test('an approved scope copies each skill whole and returns its receipt, and a second load has nothing to do', async (t) => {
  const w = await world(t, { tools: true });
  // A link from an earlier skill-link run is replaced by a copy; the checkout it points into stays.
  mkdirSync(w.skills, { recursive: true });
  symlinkSync(path.join(w.home, w.skillDir.three), path.join(w.skills, 'three'), 'junction');
  const preview = await w.agenv({ scope: 'demo' });
  assert.deepEqual(what(preview.plan.actions).map((x) => x.split(' ').slice(0, 2).join(' ')), ['files configure', 'skill-copies configure', 'skill-copies configure', 'skill-copies configure']);
  const applied = await w.agenv({ scope: 'demo', approve: preview.plan.digest });
  assert.equal(applied.exitCode, 0, applied.lines.join('\n'));
  assert.deepEqual(applied.results.map((r) => r.status), ['changed', 'changed', 'changed', 'changed']);
  for (const name of ['one', 'three', 'four']) {
    const target = path.join(w.skills, name);
    assert.equal(lstatSync(target).isSymbolicLink(), false, name + ' is a copy');
    assert.deepEqual(tree(target), tree(path.join(w.home, w.skillDir[name])), name + ' byte for byte');
  }
  assert.equal(existsSync(path.join(w.skills, 'two')), false, 'a skill the scope does not name is not copied');
  assert.ok(existsSync(path.join(w.home, w.skillDir.three, 'SKILL.md')), 'the checkout the link pointed into is kept');
  assert.deepEqual(applied.scope.skills.map((s) => [s.set, s.name, s.commit, s.files, s.bytes, s.sha256, s.status]).sort(), ['one', 'three', 'four'].map((name) => {
    const dir = path.join(w.home, w.skillDir[name]);
    const files = tree(dir);
    const set = name === 'four' ? 'beta-kit' : 'alpha-kit';
    return [set, name, w.commits[set], files.size, [...files.values()].reduce((n, b) => n + b.length, 0), folderSha(dir), 'changed'];
  }).sort());
  const second = await w.agenv({ scope: 'demo' });
  assert.deepEqual([second.exitCode, second.status, second.plan.actions.length], [0, 'satisfied', 0]);
  assert.deepEqual(second.scope.skills.map((s) => s.status), ['satisfied', 'satisfied', 'satisfied']);
  // A copy that differs is written beside the target, swapped in, and the old one kept as a rollback copy.
  writeFileSync(path.join(w.skills, 'one', 'SKILL.md'), 'edited here\n');
  const drift = await w.agenv({ scope: 'demo' });
  assert.deepEqual(drift.plan.actions.map((a) => a.target.split(' ')[1]), ['alpha-kit/one']);
  const fixed = await w.agenv({ scope: 'demo', approve: drift.plan.digest });
  assert.equal(fixed.exitCode, 0, fixed.lines.join('\n'));
  assert.deepEqual(tree(path.join(w.skills, 'one')), tree(path.join(w.home, w.skillDir.one)));
  const intent = openJournal({ stateRoot: w.stateRoot, home: w.home }).operations().filter((e) => e.type === 'intent' && e.runId === fixed.runId);
  assert.equal(intent.length, 1);
  assert.equal(readFileSync(path.join(intent[0].copy, 'SKILL.md'), 'utf8'), 'edited here\n');
  assert.deepEqual(readdirSync(w.skills).sort(), ['four', 'one', 'three'], 'nothing is left beside the copies');
  assert.deepEqual(readdirSync(path.join(w.home, '.agents')), ['skills'], 'no staging folder is left behind');
});

test('a missing checkout or skill is blocked and the rest of the scope applies', async (t) => {
  const w = await world(t);
  const preview = await w.agenv({ scope: 'partial' });
  const blocked = preview.plan.actions.filter((a) => a.blocked).map((a) => a.blocked.code).sort();
  assert.deepEqual(blocked, ['checkout-missing', 'skill-missing']);
  assert.equal(preview.plan.actions.filter((a) => !a.blocked).length, 1);
  const applied = await w.agenv({ scope: 'partial', approve: preview.plan.digest });
  assert.equal(applied.exitCode, 5, 'a blocked action still counts as a failure');
  assert.deepEqual(tree(path.join(w.skills, 'one')), tree(path.join(w.home, w.skillDir.one)));
  assert.deepEqual(readdirSync(w.skills), ['one']);
});

test('agenv load --scope previews through the command line and names the scope in its next command', async (t) => {
  const w = await world(t);
  const help = await w.cli('--help');
  assert.match(help.out, /--scope <name>/);
  const r = await w.cli('load', '--data-root', w.dataRoot, '--scope', 'other', '--json');
  assert.equal(r.exit, 3, r.err);
  assert.equal(r.json.scope.name, 'other');
  assert.ok(r.json.next.includes('--scope'));
});

// The unscoped plan of one fixed profile, compiled the way the base commit compiled it: a load
// without --scope keeps the same actions and the same digest.
test('a load without --scope plans what it planned before, to the byte', async (t) => {
  const root = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'agenv-scope-base-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, 'home');
  const dataRoot = path.join(root, 'profile');
  put(dataRoot, 'configs/alpha/settings.json', '{"theme":"dark"}\n');
  put(dataRoot, 'configs/rules/a.rules', 'allow a\n');
  put(dataRoot, 'secrets/alpha/auth.json', '{"session":"invented"}\n');
  put(home, '.alpha/settings.json', '{"theme":"light"}\n');
  const profile = {
    files: [{ repo: 'configs/alpha/settings.json', live: '{HOME}/.alpha/settings.json' }, { repo: 'secrets/alpha/auth.json', live: '{HOME}/.alpha/auth.json' }],
    dirs: [{ repo: 'configs/rules', live: '{HOME}/.rules' }],
    tools: [{ id: 'codex', version: '0.166.0' }, { id: 'gh', version: '2.80.0' }],
  };
  const toolPlan = [
    { id: 'codex', operation: 'install', version: '0.166.0', after: [], state: 'a'.repeat(64), preflight: { status: 'planned', permissions: ['network', 'path'] } },
    { id: 'gh', operation: 'install', version: '2.80.0', after: [], state: 'b'.repeat(64), preflight: { status: 'blocked', blocked: { status: 'failed', code: 'missing-manager', reason: 'winget is not on PATH' }, permissions: [] } },
  ];
  const lists = [{ id: 'list:npmGlobals:example-cli@1.0.0', adapterId: 'lists', operation: 'install', owner: 'node', inputs: { list: 'npmGlobals', item: 'example-cli@1.0.0', version: '1.0.0' }, writes: ['package:npm/example-cli'], after: [], permissions: ['network', 'write-home'] }];
  // Paths are joined with / so the plan, which holds the home as {HOME}, is the same on every platform.
  const launchers = [{ name: 'alpha.command', launcher: 'launchers/alpha.command', destination: home + '/Desktop/alpha.command', mode: 'copy', install: 'copy', state: null, sha256: 'c'.repeat(64) }];
  const retired = [{ host: 'claude', id: 'old-plugin@old-market' }];
  const planned = planLoad({ dataRoot, profile, home, platform: 'linux', arch: 'x64', toolPlan, lists, launchers, retired });
  assert.deepEqual(planned.plan.actions.map((a) => a.action.adapterId).sort(), ['codex', 'desktop-launchers', 'files', 'files', 'gh', 'lists', 'retired-plugins']);
  assert.equal(planned.digest, BASE_DIGEST);
});
// Measured by this test on the base commit d6577d561f36ac75487efd7f959cc34aa597503f, before --scope existed.
const BASE_DIGEST = 'b0e4b50ed2ecd9e1f07b2fccae10de3a93807b2aef27266ed2461a82209b0145';


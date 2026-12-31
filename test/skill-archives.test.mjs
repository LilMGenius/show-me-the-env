// A skill package from GitHub given as an archive: agenv load --tool-archive skills:<source>=<file> takes the
// folders the skills CLI would write for that source, as a .tar.gz or .zip, and installs them into the
// global skills folder with no npx and no request; the plan line, the digest and the receipt carry each
// folder's sha256, computed as a scoped skill copy's is. A package given no archive runs the skills CLI as
// before. The machine is Linux, with programs this process's node runs (a PATH no host has). Every name,
// address and file here is invented.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRegistry } from '../src/adapters.mjs';
import { load } from '../src/commands/load.mjs';
import { openJournal } from '../src/journal.mjs';
import { fakeProgram } from './fixtures/fake-manager.mjs';
import { tarGz, zip } from './helpers/archives.mjs';

const sha = (b) => createHash('sha256').update(b).digest('hex');
const SOURCE = 'https://git.example.invalid/fixture/brush-kit';
// The skills CLI as the fixture plays it: it records the call and the source in its lock, as the real one does.
const NPX = "const fs = require('fs'); const path = require('path');\nconst args = process.argv.slice(2);\nconst st = JSON.parse(fs.readFileSync(process.env.FAKE_STATE, 'utf8'));\nst.calls.push(['npx', ...args]);\nconst source = args[args.indexOf('add') + 1];\nconst lock = path.join(process.env.FAKE_HOME, '.agents', '.skill-lock.json');\nfs.mkdirSync(path.dirname(lock), { recursive: true });\nconst l = fs.existsSync(lock) ? JSON.parse(fs.readFileSync(lock, 'utf8')) : { version: 3, skills: {} };\nconst skill = source.split('/').pop();\nconst dir = path.join(process.env.FAKE_HOME, '.agents', 'skills', skill);\nfs.mkdirSync(dir, { recursive: true });\nfs.writeFileSync(path.join(dir, 'SKILL.md'), '# ' + skill);\nl.skills[skill] = { source, sourceUrl: source + '.git' };\nfs.writeFileSync(lock, JSON.stringify(l));\nfs.writeFileSync(process.env.FAKE_STATE, JSON.stringify(st));\n";
// The folders the skills CLI writes for the source: a skill with a script beside it, and a single-file one.
const FOLDERS = {
  'brush/SKILL.md': '---\nname: brush\ndescription: an invented skill\n---\nBrush.\n',
  'brush/scripts/paint.mjs': 'console.log("paint")\n',
  'easel/SKILL.md': '---\nname: easel\ndescription: an invented skill from a repository whose SKILL.md sits at its root\n---\nEasel.\n',
};
const withFolders = (files) => ({ 'brush/': '', 'easel/': '', ...files });
const inFolder = (files, name) => new Map(Object.entries(files).filter(([p]) => p.startsWith(name + '/') && !p.endsWith('/')).map(([p, v]) => [p.slice(name.length + 1), Buffer.from(v)]));
const digestOf = (files) => sha([...files].map(([p, b]) => sha(b) + '  ' + p + '\n').sort().join(''));
const skillOf = (files, name) => { const f = inFolder(files, name); return { name, files: f.size, bytes: [...f.values()].reduce((n, b) => n + b.length, 0), sha256: digestOf(f) }; };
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

function world(t) {
  const root = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'agenv-skill-archives-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, 'home');
  const dataRoot = path.join(root, 'profile');
  const stateRoot = path.join(root, 'state');
  mkdirSync(home, { recursive: true });
  mkdirSync(dataRoot, { recursive: true });
  writeFileSync(path.join(dataRoot, 'manifest.json'), JSON.stringify({ files: [], dirs: [], skillPackages: [{ source: SOURCE }] }, null, 2) + '\n');
  const stateFile = path.join(root, 'npx-state.json');
  writeFileSync(stateFile, JSON.stringify({ calls: [] }));
  const npx = fakeProgram(path.join(root, 'fixture-bin'), 'npx', NPX);
  const requests = [];
  const env = { PATH: '/agenv-fixture/bin', HOME: home, USER: 'fixture', SHELL: '/bin/bash', FAKE_STATE: stateFile, FAKE_HOME: home };
  const ctx = { freshWhich: async (command) => (command === 'npx' ? npx : null), fetchImpl: async (url) => { requests.push(String(url)); throw new Error('no request may leave the machine: ' + url); }, cacheDir: path.join(root, 'cache') };
  let journal = null;
  const m = { home, stateRoot, installRoot: path.join(root, 'install'), platform: 'linux', arch: 'x64', env, registry: createRegistry([]), ctx, journal: () => (journal ??= openJournal({ stateRoot, home })) };
  const agenv = async (values = {}) => {
    try { return await load({ 'data-root': dataRoot, ...values }, m); }
    catch (e) { if (e.exitCode === undefined) throw e; return { exitCode: e.exitCode, lines: [e.message] }; }
  };
  const file = (name, bytes) => { const f = path.join(root, name); writeFileSync(f, bytes); return f; };
  const npxCalls = () => JSON.parse(readFileSync(stateFile, 'utf8')).calls;
  return { root, home, dataRoot, stateRoot, requests, agenv, file, npxCalls, skills: path.join(home, '.agents', 'skills'), lock: path.join(home, '.agents', '.skill-lock.json') };
}

function valuesOf(argv) {
  const values = {};
  for (let i = 2; i < argv.length; i += 2) {
    const key = argv[i].slice(2);
    if (key === 'tool-archive') (values[key] ??= []).push(argv[i + 1]);
    else values[key] = argv[i + 1];
  }
  return values;
}

test('a skill package given its folders as a .tar.gz installs them with no npx and no request, and the plan carries each folder sha256', async (t) => {
  const w = world(t);
  const bytes = tarGz(withFolders(FOLDERS));
  const archive = w.file('brush-kit.tar.gz', bytes);
  const flag = 'skills:' + SOURCE + '=' + archive;
  const plain = await w.agenv();
  const preview = await w.agenv({ 'tool-archive': [flag] });
  assert.equal(preview.exitCode, 3, preview.lines.join('\n'));
  const skills = [skillOf(FOLDERS, 'brush'), skillOf(FOLDERS, 'easel')];
  const line = preview.lines.find((l) => l.includes('skillPackages ' + SOURCE));
  assert.ok(line?.includes(archive) && skills.every((s) => line.includes(s.sha256)), 'the plan line names the file and each folder sha256: ' + preview.lines.join('\n'));
  assert.deepEqual(preview.plan.actions.map((a) => a.archive), [{ file: archive, sha256: sha(bytes), skills }]);
  assert.notEqual(preview.plan.digest, plain.plan.digest, 'the digest binds the folders');
  // A .zip of the same folders is the same plan.
  const zipped = w.file('brush-kit.zip', zip(withFolders(FOLDERS)));
  assert.equal((await w.agenv({ 'tool-archive': ['skills:' + SOURCE + '=' + zipped] })).plan.digest, preview.plan.digest);
  // A copy an earlier install left is replaced whole.
  mkdirSync(path.join(w.skills, 'brush'), { recursive: true });
  writeFileSync(path.join(w.skills, 'brush', 'stale.md'), 'left by an earlier install\n');
  // A link an earlier skill-link run left is replaced, and the checkout it points at keeps its files.
  const linked = path.join(w.root, 'checkout', 'easel');
  mkdirSync(linked, { recursive: true });
  writeFileSync(path.join(linked, 'SKILL.md'), 'the checkout copy\n');
  symlinkSync(linked, path.join(w.skills, 'easel'), 'junction');
  const applied = await w.agenv(valuesOf(preview.next));
  assert.equal(applied.exitCode, 0, applied.lines.join('\n'));
  assert.deepEqual(applied.results.map((r) => r.status), ['changed']);
  assert.deepEqual(w.npxCalls(), [], 'the skills CLI never ran');
  assert.deepEqual(w.requests, [], 'no request left the machine');
  for (const name of ['brush', 'easel']) assert.deepEqual(tree(path.join(w.skills, name)), inFolder(FOLDERS, name), name + ' byte for byte');
  assert.deepEqual(readdirSync(w.skills).sort(), ['brush', 'easel']);
  assert.equal(lstatSync(path.join(w.skills, 'easel')).isSymbolicLink(), false);
  assert.equal(readFileSync(path.join(linked, 'SKILL.md'), 'utf8'), 'the checkout copy\n');
  assert.deepEqual(JSON.parse(JSON.stringify(applied)).plan.actions.map((a) => a.archive), [{ file: archive, sha256: sha(bytes), skills }]);
  const again = await w.agenv();
  assert.deepEqual([again.exitCode, again.plan.actions.length], [0, 0], 'the source is in the skills lock now: ' + again.lines.join('\n'));
  const repeat = await w.agenv({ 'tool-archive': [flag] });
  assert.equal(repeat.exitCode, 0, repeat.lines.join('\n'));
  assert.ok(repeat.lines.some((l) => l.includes(archive) && l.includes('not used')), repeat.lines.join('\n'));
});

test('preview and --approve given different archives do not apply', async (t) => {
  const w = world(t);
  const first = w.file('first.tar.gz', tarGz(withFolders(FOLDERS)));
  const second = w.file('second.zip', zip(withFolders({ ...FOLDERS, 'brush/SKILL.md': '---\nname: brush\ndescription: an edited skill\n---\nBrush, edited.\n' })));
  const preview = await w.agenv({ 'tool-archive': ['skills:' + SOURCE + '=' + first] });
  assert.equal(preview.exitCode, 3, preview.lines.join('\n'));
  const swapped = await w.agenv({ 'tool-archive': ['skills:' + SOURCE + '=' + second], approve: preview.plan.digest });
  assert.equal(swapped.exitCode, 3, swapped.lines.join('\n'));
  assert.match(swapped.lines.join('\n'), /approval does not name this plan/);
  assert.equal(existsSync(w.skills), false, 'nothing was installed');
  assert.deepEqual(w.npxCalls(), []);
});

test('an archive for a source the load does not plan, one that is not a .tar.gz or .zip, or one holding no skill folder exits 2', async (t) => {
  const w = world(t);
  const good = w.file('good.tar.gz', tarGz(withFolders(FOLDERS)));
  const cases = [
    ['skills:https://git.example.invalid/fixture/other-kit=' + good, /other-kit/],
    ['skills:' + SOURCE + '=' + w.file('plain.txt', 'not an archive\n'), /\.tar\.gz|\.zip/],
    ['skills:' + SOURCE + '=' + w.file('loose.tar.gz', tarGz({ 'SKILL.md': FOLDERS['easel/SKILL.md'] })), /SKILL\.md[\s\S]*folder|folder[\s\S]*SKILL\.md/],
    ['skills:' + SOURCE + '=' + w.file('bare.zip', zip({ 'notes/': '', 'notes/readme.txt': 'no skill here\n' })), /notes[\s\S]*SKILL\.md/],
    ['skills:' + SOURCE + '=' + w.file('climb.tar.gz', tarGz({ 'brush/SKILL.md': 'x', '../outside/SKILL.md': 'x' })), /\.\.\/outside/],
  ];
  for (const [value, why] of cases) {
    const r = await w.agenv({ 'tool-archive': [value] });
    const text = r.lines.join('\n');
    assert.equal(r.exitCode, 2, value + ': ' + text);
    assert.match(text, /--tool-archive/, value);
    assert.match(text, why, value);
  }
  assert.equal(existsSync(w.stateRoot), false, 'no journal opened');
  assert.equal(existsSync(w.skills), false);
  assert.deepEqual(w.npxCalls(), []);
});

// The plan this machine had before skill archives existed, and the skills CLI it runs.
test('a skill package given no archive keeps its plan, to the digest, and runs the skills CLI', async (t) => {
  const w = world(t);
  const preview = await w.agenv();
  t.diagnostic('digest ' + preview.plan.digest);
  assert.deepEqual(preview.plan.actions.map((a) => a.operation + ' ' + a.target), ['configure skillPackages ' + SOURCE]);
  assert.equal(preview.plan.digest, BASE_DIGEST);
  const applied = await w.agenv({ approve: preview.plan.digest });
  assert.equal(applied.exitCode, 0, applied.lines.join('\n'));
  assert.deepEqual(w.npxCalls(), [['npx', '-y', 'skills@latest', 'add', SOURCE, '--global', '--agent', '*', '-y']]);
});
// Measured by this test once the plan covered the installer's arguments (test/load-approval.test.mjs); without them it was
// 8b9ad8b7949290656799de4b5ce0276568632401e95a3f9c86433b906b8b9dda, on 401708b94367a34cbc4870c7d93650f6885f9107, before skill archives existed.
const BASE_DIGEST = '2f832a0956b8c20e6f5a2ee8026aefc6ef34507288acd7578174cf3534867624';


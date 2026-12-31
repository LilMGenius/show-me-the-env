// skillLinks.repositories: save records the repositories discovery links on a machine, and load clones each recorded one a machine
// lacks and links its skills in the same load. Real git runs in a throwaway home, where every github.com address is a bare
// repository beside it (hub in fixtures/skill-discovery.mjs) and a fake gh answers GitHub's reads.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { test } from 'node:test';
import { load } from '../src/commands/load.mjs';
import { save } from '../src/commands/save.mjs';
import { openJournal } from '../src/journal.mjs';
import { planLists, readLists } from '../src/profiles/lists.mjs';
import { validate } from '../src/schema.mjs';
import { cloneRoot } from '../scripts/checkouts.mjs';
import { checkout, discoveryWorld, github, hub } from './fixtures/skill-discovery.mjs';

const KEY = 'skillLinks.repositories';
const discover = { roots: ['{HOME}/elsewhere', '{HOME}/Desktop'], owners: ['ExampleOrg'] };
const REPOS = { 'ExampleOrg/atlas': { skills: ['atlas-make'] }, 'ExampleOrg/kit': { skills: ['kit-read', 'kit-write'] } };
const BOTH = Object.keys(REPOS);

// A discovery world with the repositories on its hub, and agenv load and save over its profile.
function world(t, { skillLinks, repos = REPOS } = {}) {
  const w = discoveryWorld(t);
  hub(w, repos);
  w.gh(Object.fromEntries(Object.keys(repos).map((r) => [r, {}])));
  const log = path.join(w.root, 'gh.log');
  w.env.FAKE_GH_LOG = log;
  const profile = { files: [], dirs: [], skillLinks: { discover, repositories: BOTH, ...skillLinks } };
  writeFileSync(path.join(w.dataRoot, 'manifest.json'), JSON.stringify(profile, null, 2) + '\n');
  const stateRoot = path.join(w.root, 'state');
  let journal = null;
  const m = { home: w.home, stateRoot, platform: process.platform, arch: process.arch, env: w.env, journal: () => (journal ??= openJournal({ stateRoot, home: w.home })) };
  const ctx = () => ({ home: w.home, platform: process.platform, env: w.env });
  return Object.assign(w, {
    asked: () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)[1]) : []),
    held: () => JSON.parse(readFileSync(path.join(w.dataRoot, 'manifest.json'), 'utf8')).skillLinks[KEY.split('.')[1]],
    load: (values = {}) => load({ 'data-root': w.dataRoot, ...values }, m),
    save: (values = {}) => save({ 'data-root': w.dataRoot, ...values }, m),
    plan: async () => (await planLists({ profile, ctx: ctx() })).desired.filter((d) => d.inputs.list === KEY),
    read: () => readLists({ profile, ctx: ctx(), file: () => null }),
  });
}
const clones = (out) => out.plan.actions.filter((a) => a.target.startsWith(KEY + ' ')).map((a) => a.target.slice(KEY.length + 1)).sort();
const linkedTo = (w, folder, skill) => w.targets.map(() => w.real(path.join(w.desktop, folder, 'skills', skill)));

test('save records the repositories discovery links once the profile names the list, in the spelling it held', async (t) => {
  const w = world(t, { skillLinks: { repositories: ['exampleorg/ATLAS', 'ExampleOrg/gone'] } });
  checkout(w.desktop, 'atlas', { origin: github('ExampleOrg', 'atlas'), skills: ['atlas-make'] });
  checkout(w.desktop, 'kit', { origin: github('ExampleOrg', 'kit'), skills: ['kit-read'] });
  checkout(w.desktop, 'notes', { origin: github('ExampleOrg', 'notes') });
  const preview = await w.save();
  assert.deepEqual(preview.preview.listChanges, [{ key: KEY, removed: ['ExampleOrg/gone'], added: ['ExampleOrg/kit'] }]);
  assert.equal((await w.save({ approve: preview.preview.digest })).exitCode, 0);
  assert.deepEqual(w.held(), ['exampleorg/ATLAS', 'ExampleOrg/kit']);
  assert.equal((await w.save()).status, 'satisfied');
  const unnamed = world(t, { skillLinks: { repositories: undefined } });
  checkout(unnamed.desktop, 'kit', { origin: github('ExampleOrg', 'kit'), skills: ['kit-read'] });
  assert.equal((await unnamed.save()).status, 'satisfied');
  assert.deepEqual(unnamed.asked(), [], 'a list the profile does not name asks GitHub nothing');
});

test('a machine that cannot tell what it links leaves the list as it was, with the reason', async (t) => {
  const kit = (w, folder = 'kit') => checkout(w.desktop, folder, { origin: github('ExampleOrg', 'kit'), skills: ['kit-read'] });
  for (const [why, prepare, skillLinks] of [
    [/GitHub could not be read/, (w) => { kit(w); w.env.FAKE_GH_FAIL = '1'; }],
    [/discover root .*nowhere.* cannot be read/, kit, { discover: { ...discover, roots: ['{HOME}/nowhere'] } }],
    [/discover root .*a-file.* cannot be read/, (w) => { kit(w); writeFileSync(path.join(w.home, 'a-file'), ''); }, { discover: { ...discover, roots: ['{HOME}/a-file', '{HOME}/Desktop'] } }],
    [/2 checkouts/, (w) => { kit(w, 'kit-a'); kit(w, 'kit-b'); }],
    [/git is not on PATH/, (w) => { kit(w); w.env.PATH = w.bin; }],
    [/skillLinks\.discover names no roots/, kit, { discover: undefined }],
  ]) {
    const w = world(t, { skillLinks });
    prepare(w);
    const { values, skipped } = await w.read();
    assert.equal(KEY in values, false, String(why));
    assert.match(skipped.find((s) => s.key === KEY).reason, why);
  }
});

test('load clones each recorded repository with no checkout here and links its skills in the same load', async (t) => {
  const w = world(t);
  const own = checkout(w.desktop, 'my-atlas', { origin: github('ExampleOrg', 'atlas'), skills: ['atlas-mine'] });
  const first = await w.load();
  assert.deepEqual(clones(first), ['ExampleOrg/kit'], 'a checkout under any root, whatever its folder is called, is enough');
  assert.equal(first.lists.find((l) => l.key === KEY).note, 'a missing one is cloned into ' + w.desktop);
  assert.equal(existsSync(path.join(w.desktop, 'kit')), false, 'a preview clones nothing');
  const done = await w.load({ approve: first.plan.digest });
  assert.equal(done.exitCode, 0, done.lines.join('\n'));
  assert.ok(done.lines.some((l) => l.endsWith('ExampleOrg/kit to ' + KEY + '; cloned to ' + path.join(w.desktop, 'kit') + ' and linked 2 skills')), done.lines.join('\n'));
  assert.deepEqual(w.resolved('kit-write'), linkedTo(w, 'kit', 'kit-write'));
  assert.deepEqual(w.resolved('atlas-mine'), w.targets.map(() => w.real(path.join(own, 'skills', 'atlas-mine'))));
  assert.equal((await w.load()).status, 'satisfied');
});

test('one load asks GitHub about each repository once, however many it clones', async (t) => {
  const repos = Object.fromEntries(['a', 'b', 'c'].map((n) => ['ExampleOrg/' + n, { skills: [n + '-skill'] }]));
  const w = world(t, { repos, skillLinks: { repositories: Object.keys(repos) } });
  checkout(w.desktop, 'here', { origin: github('ExampleOrg', 'here'), skills: ['here-skill'] });
  w.gh({ 'ExampleOrg/here': {}, ...Object.fromEntries(Object.keys(repos).map((r) => [r, {}])) });
  const pick = [KEY];
  const digest = (await w.load({ pick })).plan.digest;
  const before = w.asked().length;
  const done = await w.load({ pick, approve: digest });
  assert.equal(done.exitCode, 0, done.lines.join('\n'));
  assert.deepEqual(w.asked().slice(before).sort(), [...new Set(w.asked().slice(before))].sort());
});

test('a skill another source ships is linked from neither, and an archived repository is cloned and says it links nothing', async (t) => {
  const w = world(t, { repos: { 'ExampleOrg/kit': { skills: ['kit-read', 'shared'] }, 'ExampleOrg/old': { skills: ['old-skill'] } }, skillLinks: { repositories: ['ExampleOrg/kit', 'ExampleOrg/old'] } });
  checkout(w.desktop, 'atlas', { origin: github('ExampleOrg', 'atlas'), skills: ['shared'] });
  w.gh({ 'ExampleOrg/atlas': {}, 'ExampleOrg/kit': {}, 'ExampleOrg/old': { archived: true } });
  const pick = [KEY];
  const done = await w.load({ pick, approve: (await w.load({ pick })).plan.digest });
  assert.equal(done.exitCode, 0, done.lines.join('\n'));
  assert.deepEqual(w.resolved('kit-read'), linkedTo(w, 'kit', 'kit-read'));
  assert.deepEqual(w.resolved('shared'), [null, null]);
  assert.ok(done.lines.some((l) => /ExampleOrg\/old .*none of its skills is linked: archived$/.test(l)), done.lines.join('\n'));
});

test('a clone goes into the first root that is here, else the first this machine can make', async (t) => {
  const w = world(t, { skillLinks: { discover: { ...discover, roots: ['{HOME}/new/src', '{HOME}/other'] }, repositories: ['ExampleOrg/kit'] } });
  const foreign = process.platform === 'win32' ? '/srv/src' : 'D:/src';
  const missingDrive = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('').find((d) => !existsSync(d + ':\\'));
  const unmakeable = process.platform === 'win32' ? missingDrive + ':/src' : path.join(w.root, 'a-file', 'src');
  writeFileSync(path.join(w.root, 'a-file'), '');
  assert.equal(cloneRoot([foreign, '{HOME}/Desktop'], w.home), w.desktop);
  assert.equal(cloneRoot([foreign, '{HOME}/new/src', '{HOME}/other'], w.home), path.join(w.home, 'new', 'src'));
  assert.equal(cloneRoot([foreign], w.home), null);
  if (process.platform === 'win32') assert.equal(cloneRoot([unmakeable, '{HOME}/other'], w.home), path.join(w.home, 'other'));
  const done = await w.load({ approve: (await w.load()).plan.digest });
  assert.equal(done.exitCode, 0, done.lines.join('\n'));
  assert.equal(w.resolved('kit-read')[0], w.real(path.join(w.home, 'new', 'src', 'kit', 'skills', 'kit-read')));
  const nowhere = world(t, { skillLinks: { discover: { ...discover, roots: [foreign] } } });
  assert.deepEqual((await nowhere.plan()).map((d) => d.block?.code), ['no-root', 'no-root']);
});

test('a folder that is there is never overwritten or moved', async (t) => {
  const w = world(t);
  const mine = path.join(w.desktop, 'kit', 'notes.txt');
  mkdirSync(path.dirname(mine));
  writeFileSync(mine, 'mine');
  const preview = await w.load();
  const [blocked] = preview.plan.actions.filter((a) => a.blocked);
  assert.equal(blocked.target, KEY + ' ExampleOrg/kit');
  assert.equal(blocked.blocked.code, 'folder-in-the-way');
  // One that appears after the preview is found again before git starts: an empty folder is one git itself would fill.
  const { listAdapter } = await import('../src/profiles/lists.mjs');
  const profile = { skillLinks: { discover, repositories: ['ExampleOrg/atlas'] } };
  const ctx = { home: w.home, platform: process.platform, env: w.env };
  const [planned] = (await planLists({ profile, ctx })).desired.filter((d) => d.inputs.list === KEY);
  mkdirSync(path.join(w.desktop, 'atlas'));
  const late = await listAdapter({ profile, ctx }).apply({ ...planned, resourceKeys: planned.writes });
  assert.equal(late.status, 'failed');
  assert.match(late.summary, /atlas is there and is no checkout of ExampleOrg\/atlas/);
  assert.equal(existsSync(path.join(w.desktop, 'atlas', '.git')), false);
  assert.equal(readFileSync(mine, 'utf8'), 'mine');
});

test("a repository this machine's sign-in cannot reach is a person's step naming the sign-in, and a dead connection is not", async (t) => {
  const answer = async (status) => {
    const server = http.createServer((q, s) => { s.writeHead(status, status === 401 ? { 'WWW-Authenticate': 'Basic realm="GitHub"' } : {}); s.end(); });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    return server;
  };
  for (const status of [401, 403, 404]) {
    const server = await answer(status);
    try {
      const w = world(t, { skillLinks: { repositories: ['ExampleOrg/kit'] } });
      hub(w, {}, 'http://127.0.0.1:' + server.address().port + '/');
      // The program Git Bash names here opens a window; this one leaves a mark instead.
      const asked = path.join(w.root, 'asked');
      const askpass = path.join(w.bin, 'askpass.sh');
      writeFileSync(askpass, '#!/bin/sh\necho asked > "' + asked.replaceAll('\\', '/') + '"\n', { mode: 0o755 });
      w.env.SSH_ASKPASS = askpass.replaceAll('\\', '/');
      const [step] = await w.plan();
      assert.equal(existsSync(asked), false, 'nobody is asked for a password');
      assert.deepEqual([step.block?.status, step.block?.code], ['needs-consent', 'person-step'], status + ': ' + JSON.stringify(step.block));
      assert.match(step.block.reason, /sign in to GitHub .*an account that can read ExampleOrg\/kit \(gh auth login/);
    } finally { server.closeAllConnections(); await new Promise((r) => server.close(r)); }
  }
  const server = await answer(200);
  const { port } = server.address();
  await new Promise((r) => server.close(r));
  const w = world(t, { skillLinks: { repositories: ['ExampleOrg/kit'] } });
  hub(w, {}, 'http://127.0.0.1:' + port + '/');
  const [failed] = await w.plan();
  assert.deepEqual([failed.block?.status, failed.block?.code], ['failed', 'repository-unreadable']);
});

test('--pick and --defer work per repository, and a scope plans only the repositories it names', async (t) => {
  const w = world(t);
  assert.deepEqual(clones(await w.load()), BOTH);
  assert.deepEqual(clones(await w.load({ pick: [KEY + ' ExampleOrg/kit'] })), ['ExampleOrg/kit']);
  assert.deepEqual(clones(await w.load({ defer: [KEY + ' ExampleOrg/kit'] })), ['ExampleOrg/atlas']);
  mkdirSync(path.join(w.dataRoot, 'scopes'));
  const scope = (name, lists) => writeFileSync(path.join(w.dataRoot, 'scopes', name + '.json'), JSON.stringify({ lists }));
  scope('other', { [KEY]: ['ExampleOrg/atlas'] });
  assert.deepEqual(clones(await w.load({ scope: 'other' })), ['ExampleOrg/atlas']);
  writeFileSync(path.join(w.dataRoot, 'manifest.json'), JSON.stringify({ files: [{ repo: 'configs/a.json', live: '{HOME}/a.json' }], skillLinks: { discover, repositories: BOTH } }));
  mkdirSync(path.join(w.dataRoot, 'configs'));
  writeFileSync(path.join(w.dataRoot, 'configs', 'a.json'), '{}');
  writeFileSync(path.join(w.dataRoot, 'scopes', 'files.json'), JSON.stringify({ files: ['configs/a.json'] }));
  assert.deepEqual(clones(await w.load({ scope: 'files' })), []);
});

test('an excluded repository and one of another owner are left out by name, and a list without git waits for its install', async (t) => {
  const w = world(t, { skillLinks: { repositories: [...BOTH, 'someone-else/tool'], exclude: { kit: 'its plugin ships them' } } });
  const out = await w.load();
  assert.deepEqual(clones(out), ['ExampleOrg/atlas']);
  assert.deepEqual(out.lists.find((l) => l.key === KEY).skipped, ['ExampleOrg/kit', 'someone-else/tool'].map((r) => r + ' is left out by skillLinks.exclude or discover.owners'));
  const profile = { skillLinks: { discover, repositories: ['ExampleOrg/atlas'] } };
  const ctx = { home: w.home, platform: process.platform, env: { ...w.env, PATH: w.bin } };
  const plan = async (installing) => (await planLists({ profile, ctx, installing })).desired.filter((d) => d.inputs.list === KEY).map((d) => [d.inputs.item, d.block?.code]);
  assert.deepEqual(await plan(new Set()), [[undefined, 'missing-manager']]);
  assert.deepEqual(await plan(new Set(['git'])), [['ExampleOrg/atlas', undefined]]);
});

test('the profile schema takes owner/name and nothing that leaves the root it is cloned into', () => {
  const ok = (repositories) => validate('profile-manifest', { skillLinks: { discover, repositories } }).ok;
  assert.equal(ok(['ExampleOrg/kit', 'example-person/kit.js']), true);
  for (const bad of ['kit', 'ExampleOrg/..', 'ExampleOrg/.', 'ExampleOrg/a/b', '../kit', 'ExampleOrg/kit --x', 'https://github.com/ExampleOrg/kit']) assert.equal(ok([bad]), false, bad);
  assert.equal(ok(['ExampleOrg/kit', 'ExampleOrg/kit']), false);
});

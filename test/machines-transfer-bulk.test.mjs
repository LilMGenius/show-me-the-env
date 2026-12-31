import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { transfer } from '../src/commands/transfer.mjs';
import { planBulk, runBulk } from '../src/machines/transfer/bulk.mjs';
import { fakeFastCopy, fakeProgram } from './fixtures/fake-fastcopy.mjs';

// The machine is invented: a stand-in for FastCopy on a PATH of one folder, and a home below a disposable directory.
const TIME = new Date(1_790_000_000_123);
const BUILD = 'build output the project makes again';
const PACKAGES = 'dependencies a package manager installs again';

function world(t, files, behaviour) {
  const temp = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'agenv-bulk-'));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true, maxRetries: 3 }));
  const put = (rel, text = rel) => { const file = path.join(temp, rel); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); fs.utimesSync(file, TIME, TIME); return file; };
  for (const rel of files) put('old/' + rel, rel.endsWith('package.json') ? '{}' : rel);
  fs.mkdirSync(path.join(temp, 'home'), { recursive: true });
  fakeProgram(path.join(temp, 'bin'), [5, 12, 1]);
  const fake = fakeFastCopy(behaviour);
  const m = { home: path.join(temp, 'home'), env: { PATH: path.join(temp, 'bin') }, platform: 'win32', run: fake.run, registeredFastCopy: async () => [], onlineOnlyFiles: async () => [] };
  const [old, out] = [path.join(temp, 'old'), path.join(temp, 'new')];
  const go = async (verb, values = {}) => {
    try { return await transfer({ root: [old], ...values }, m, [verb, out]); } catch (error) { return { exitCode: error.exitCode, error: error.message }; }
  };
  const approved = async (verb) => go(verb, { approve: (await go(verb)).approval });
  const list = (dir) => fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => !e.isDirectory()).map((e) => path.relative(dir, path.join(e.parentPath, e.name)).split(path.sep).join('/')).sort();
  return { temp, old, out, m, put, go, approved, list, calls: fake.calls };
}

test('a copy previews what goes and what stays, writes nothing before approval and then only what differs', async (t) => {
  const w = world(t, ['app/package.json', 'app/main.js', 'app/build/out.js', 'app/node_modules/dep/index.js', 'docs/build/guide.md']);
  fs.mkdirSync(path.join(w.old, 'empty'));
  const preview = await w.go('copy');
  assert.equal(preview.exitCode, 3);
  assert.deepEqual([preview.files, preview.copies, preview.leftOutByReason], [3, 3, { [PACKAGES]: 1, [BUILD]: 1 }]);
  assert.match(preview.lines.join('\n'), /1 left out: build output[\s\S]*Folders left out:[\s\S]*app.build/);
  assert.equal(fs.existsSync(w.out), false);
  assert.deepEqual(w.calls, []);
  const done = await w.go('copy', { approve: preview.approval });
  assert.deepEqual([done.status, done.exitCode, done.copied], ['changed', 0, 3], done.lines?.join('\n') ?? done.error);
  assert.deepEqual(w.list(path.join(w.out, 'old')), ['app/main.js', 'app/package.json', 'docs/build/guide.md']);
  assert.ok(fs.statSync(path.join(w.out, 'old', 'empty')).isDirectory());
  assert.deepEqual([(await w.go('copy')).status, w.calls.length], ['satisfied', 1]);
  const main = w.put('old/app/main.js', 'edited');
  fs.utimesSync(main, TIME, new Date(+TIME + 60_000));
  const second = await w.go('copy');
  assert.deepEqual([second.copies, second.updates, second.same, second.replaces], [1, 1, 2, []]);
  assert.equal((await w.go('copy', { approve: second.approval })).copied, 1);
  assert.equal(fs.readFileSync(path.join(w.out, 'old', 'app', 'main.js'), 'utf8'), 'edited');
});

test('an approval holds while files keep changing, and ends when a newer file would be replaced or another folder is left out', async (t) => {
  const w = world(t, ['log.txt', 'plan.txt']);
  const first = await w.go('copy');
  w.put('old/log.txt', 'grew after the preview');
  assert.equal((await w.go('copy', { approve: first.approval })).copied, 2);
  const edited = path.join(w.out, 'old', 'plan.txt');
  fs.writeFileSync(edited, 'newer work at the destination');
  const refused = await w.go('copy', { approve: first.approval });
  assert.equal(refused.exitCode, 4);
  assert.equal(fs.readFileSync(edited, 'utf8'), 'newer work at the destination');
  const second = await w.go('copy');
  assert.deepEqual([second.updates, second.replaces], [0, [edited]]);
  assert.match(second.lines.join('\n'), /Replaces a newer file at the destination:\n {2}.*plan\.txt/);
  w.put('old/node_modules/dep/index.js');
  assert.equal((await w.go('copy', { approve: second.approval })).exitCode, 4);
});

test('FastCopy is kept away from its own log when the copied folder holds the temporary folder', async (t) => {
  const w = world(t, ['one.txt', 'temporary/two.txt']);
  const names = ['TEMP', 'TMP', 'TMPDIR'];
  const before = names.map((name) => process.env[name]);
  for (const name of names) process.env[name] = path.join(w.old, 'temporary');
  try {
    const done = await w.approved('copy');
    assert.deepEqual([done.status, done.copied, done.failed], ['changed', 2, []], done.error);
  } finally { names.forEach((name, i) => { if (before[i] === undefined) delete process.env[name]; else process.env[name] = before[i]; }); }
});

test('a move removes only the source files FastCopy compared with their copy, and names every other one', async (t) => {
  const w = world(t, ['a/kept.txt', 'a/sub/kept.txt', 'gone.txt', 'locked.txt', 'spoiled.txt', 'late.txt', 'node_modules/dep/index.js'], {
    locked: ['locked.txt'],
    between: ({ mode, source }) => { if (mode === 'verify') { fs.writeFileSync(path.join(source, 'late.txt'), 'written while it ran'); fs.rmSync(path.join(source, 'gone.txt')); } },
  });
  w.put('new/old/spoiled.txt', 'SPOILED.TXT');
  fs.symlinkSync(path.join(w.old, 'a'), path.join(w.old, 'link'), 'junction');
  const done = await w.approved('move');
  assert.deepEqual([done.status, done.exitCode, done.removed], ['incomplete', 5, 2], done.error);
  const failed = Object.fromEntries(done.failed.map(({ path: file, why }) => [path.basename(file), why]));
  assert.deepEqual(Object.keys(failed).sort(), ['gone.txt', 'late.txt', 'locked.txt', 'spoiled.txt']);
  assert.match(failed['locked.txt'], /OpenFile.*32/);
  assert.match(failed['spoiled.txt'], /Verify Error/);
  assert.match(failed['late.txt'], /changed while the move ran/);
  assert.deepEqual(done.unread.map((entry) => path.basename(entry.path)), ['link']);
  assert.deepEqual(w.list(w.old), ['late.txt', 'link', 'locked.txt', 'node_modules/dep/index.js', 'spoiled.txt']);
  assert.equal(fs.existsSync(path.join(w.old, 'a')), false, 'an emptied folder goes');
  assert.deepEqual(w.list(path.join(w.out, 'old', 'a')), ['kept.txt', 'sub/kept.txt']);
  assert.ok(fs.readdirSync(done.logs).length);
  fs.rmSync(done.logs, { recursive: true });
});

test('a move whose files are already at the destination still compares each one before removing it', async (t) => {
  const w = world(t, ['one.txt', 'two.txt']);
  assert.equal((await w.approved('copy')).exitCode, 0);
  const done = await w.approved('move');
  assert.deepEqual([done.status, done.copied, done.removed], ['changed', 0, 2], done.error);
  assert.equal(fs.existsSync(w.old), false);
  assert.deepEqual(w.calls.map((call) => call.mode), ['diff', 'verify']);
});

test('a move keeps a source file whose copy is the same file on disk', async (t) => {
  const w = world(t, ['one.txt', 'two.txt']);
  fs.mkdirSync(path.join(w.out, 'old'), { recursive: true });
  fs.linkSync(path.join(w.old, 'one.txt'), path.join(w.out, 'old', 'one.txt'));
  const done = await w.approved('move');
  assert.deepEqual([done.status, done.removed, done.failed.map((entry) => entry.why)], ['incomplete', 1, ['its copy is the same file seen through another path']], done.error);
  assert.deepEqual(w.list(w.old), ['one.txt']);
  fs.rmSync(done.logs, { recursive: true });
});

test('a second move leaves the build output of a project whose manifest the first one moved, and a copy still takes a look-alike', async (t) => {
  const w = world(t, ['app/package.json', 'app/build/out.js']);
  assert.equal((await w.approved('move')).removed, 1);
  const second = await w.go('move');
  assert.deepEqual([second.status, second.files, second.leftOutByReason], ['satisfied', 0, { [BUILD]: 1 }]);
  assert.deepEqual(w.list(w.old), ['app/build/out.js']);
  assert.equal((await w.go('copy')).copies, 1);
});

test('an online-only file is never handed to FastCopy, is named and keeps the run from reading as done', async (t) => {
  const w = world(t, ['here.txt', 'cloud.txt']);
  w.m.onlineOnlyFiles = async (folders) => folders.map((folder) => path.join(folder, 'cloud.txt'));
  const done = await w.approved('move');
  assert.deepEqual([done.status, done.exitCode, done.removed], ['incomplete', 5, 1], done.error);
  assert.match(done.lines.join('\n'), /cloud\.txt: online only/);
  assert.deepEqual([w.list(w.old), w.list(path.join(w.out, 'old'))], [['cloud.txt'], ['here.txt']]);
  assert.equal((await w.go('copy')).exitCode, 5, 'nothing left to copy is still not a whole copy');
});

test('a FastCopy that ends without a result copies nothing in the report and a move removes nothing', async (t) => {
  const w = world(t, ['one.txt'], { dead: true });
  const done = await w.approved('move');
  assert.deepEqual([done.status, done.exitCode, done.copied, done.removed], ['incomplete', 5, 0, 0], done.error);
  assert.match(done.lines.join('\n'), /exit 3221226356 and no clean result/);
  assert.deepEqual(w.list(w.old), ['one.txt']);
  fs.rmSync(done.logs, { recursive: true });
});

test('more exclusions than one FastCopy filter holds are split over runs that copy exactly the plan', async (t) => {
  const projects = Array.from({ length: 60 }, (_, i) => 'work/project ' + i + ' [draft]; a name long enough');
  const cloud = Array.from({ length: 80 }, (_, i) => 'synced/online only file number ' + i + '.txt');
  const w = world(t, ['mine/build/notes.md', ...projects.flatMap((dir) => [dir + '/package.json', dir + '/build/out.js']), ...cloud, 'synced/here [1].txt', 'synced/here 2.txt', 'work/top.txt']);
  w.m.onlineOnlyFiles = async () => cloud.map((rel) => path.join(w.old, rel));
  const done = await w.approved('copy');
  assert.deepEqual([done.copied, done.failed], [64, []], done.error);
  assert.deepEqual(w.list(path.join(w.out, 'old')), ['mine/build/notes.md', ...projects.map((dir) => dir + '/package.json'), 'synced/here [1].txt', 'synced/here 2.txt', 'work/top.txt'].sort());
  assert.ok(w.calls.length > 1);
  for (const { exclude, include } of w.calls) assert.ok(Math.max(exclude.length, include.length) <= 1900, 'FastCopy 5.12.1 failed on a filter of 1,924 characters');
});

test('FastCopy is found on PATH, in its install folders or where it registered, and a missing, foreign or older one is named', async (t) => {
  const w = world(t, ['one.txt']);
  const found = async (over) => { const { lines, error } = await transfer({ root: [w.old] }, { ...w.m, env: {}, ...over }, ['copy', w.out]).catch((e) => ({ error: e.message })); return error ?? lines.at(-2); };
  assert.match(await found({}), /winget install --id FastCopy\.FastCopy --exact.*packageLists\.wingetPackages.*Pro licence.*Nothing was copied/);
  fakeProgram(path.join(w.temp, 'chosen'), [5, 12, 1]);
  assert.match(await found({ registeredFastCopy: async () => [path.join(w.temp, 'chosen')] }), /FastCopy 5\.12\.1 at .*chosen/);
  fakeProgram(path.join(w.m.home, 'FastCopy'), [5, 7, 8]);
  assert.match(await found({}), /5\.7\.9 or newer is needed, and .* is 5\.7\.8/);
  fakeProgram(path.join(w.m.home, 'FastCopy'), [5, 8, 0]);
  fakeProgram(path.join(w.temp, 'other'), [9, 9, 9], 'Another copier');
  assert.match(await found({ env: { PATH: path.join(w.temp, 'other') } }), /FastCopy 5\.8\.0 at .*home/);
});

test('macOS and Linux are told what to use there', async (t) => {
  const w = world(t, ['one.txt']);
  w.m.platform = 'linux';
  const { exitCode, error } = await w.go('move');
  assert.equal(exitCode, 5);
  assert.match(error, /rsync .*--checksum --remove-source-files.*transfer pack/);
});

test('a selection that could copy into itself, lose a file or carry what can be had again is refused before anything is written', async (t) => {
  const w = world(t, ['one.txt', 'app/node_modules/dep/index.js']);
  const twin = path.dirname(w.put('twin/old/one.txt'));
  const alias = path.join(w.temp, 'alias');
  fs.symlinkSync(w.temp, alias, 'junction');
  const refused = async (folder, values) => { try { await transfer({ root: [w.old], ...values }, w.m, ['move', folder]); return 0; } catch (error) { return error.exitCode; } };
  assert.equal(await refused(w.temp), 2, 'onto itself');
  assert.equal(await refused(alias), 2, 'onto itself through a link');
  assert.equal(await refused(path.join(w.old, 'inside')), 2);
  assert.equal(await refused(w.out, { root: [w.old, twin] }), 2, 'two folders of one name');
  assert.equal(await refused(w.out, { root: [w.old, path.join(w.old, 'app')] }), 2);
  assert.equal(await refused(w.out, { root: [path.parse(w.old).root] }), 2, 'a whole drive');
  assert.equal(await refused(w.out, { root: [path.join(w.old, 'app', 'node_modules')] }), 2);
  assert.equal(await refused(w.out, { root: undefined }), 2);
  fs.mkdirSync(path.join(w.out, 'old', 'one.txt'), { recursive: true });
  assert.equal(await refused(w.out), 4, 'a folder stands where a file goes');
  assert.deepEqual(w.calls, []);
});

test('a copy that does not fit on the destination is not started', async (t) => {
  const w = world(t, ['one.txt']);
  const plan = await planBulk({ move: false, roots: [w.old], destination: w.out, home: w.m.home, again: () => null, onlineOnly: async () => [] });
  assert.ok(plan.availableBytes > plan.neededBytes);
  await assert.rejects(runBulk({ ...plan, availableBytes: plan.neededBytes - 1 }, { fastCopy: { run: w.m.run } }), /bytes free and the copy needs/);
  assert.deepEqual(w.calls, []);
});

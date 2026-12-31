// What an offline transfer packs and refuses to pack.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pack } from '../src/machines/transfer/pack.mjs';
import { cli, fixture } from './helpers/transfer.mjs';

test('transfer commands are discoverable in help and usage errors', (t) => {
  const { temp, folder, run } = fixture(t);
  const help = spawnSync(process.execPath, [cli, '--help'], { cwd: temp, encoding: 'utf8', windowsHide: true });
  assert.equal(help.status, 0, help.stderr);
  const usage = run(2, 'verify', folder, '--out', temp).error;
  for (const verb of ['plan', 'pack', 'pack-sessions', 'verify', 'restore', 'retire']) {
    const command = new RegExp(`agenv machine transfer ${verb} <`);
    assert.match(help.stdout, command);
    assert.match(usage, command);
  }
});

test('offline CLI packs only the selected folders and restores missing files after review', (t) => {
  const { temp, home, source, target, folder, run } = fixture(t);
  fs.mkdirSync(path.join(home, 'Letters'));
  fs.writeFileSync(path.join(home, 'Letters', 'second'), 'second');
  fs.mkdirSync(path.join(source, 'Empty'));
  fs.writeFileSync(path.join(home, 'other.txt'), 'unselected');
  const packed = run(0, 'pack', folder, '--root', 'Photos', '--root', 'Letters');
  assert.equal(packed.files, 2);
  assert.equal(fs.existsSync(path.join(folder, '01-Files', 'other.txt')), false);
  assert.equal(run(0, 'verify', folder).digest, packed.digest);
  const preview = run(3, 'restore', folder, '--out', target);
  assert.equal(preview.missing, 3);
  assert.equal(preview.missingBytes, 13);
  assert.deepEqual(fs.readdirSync(target), []);
  const other = path.join(temp, 'other');
  fs.mkdirSync(other);
  run(4, 'restore', folder, '--out', other, '--approve', preview.approval);
  assert.deepEqual(fs.readdirSync(other), []);
  run(4, 'restore', folder, '--out', target, '--approve', 'wrong');
  assert.deepEqual(fs.readdirSync(target), []);
  const done = run(0, 'restore', folder, '--out', target, '--approve', preview.approval);
  assert.equal(done.copied, 3);
  assert.equal(done.missing, 0);
  assert.equal(done.copiedBytes, 13);
  assert.equal(fs.readFileSync(path.join(target, 'Photos', 'notes.txt'), 'utf8'), 'keep me');
  assert(fs.statSync(path.join(target, 'Photos', 'Empty')).isDirectory());
  const repeated = run(0, 'restore', folder, '--out', target);
  assert.equal(repeated.same, 3);
  assert.equal(repeated.sameBytes, 13);
  assert.equal(repeated.missingBytes, 0);
  assert(!fs.existsSync(path.join(temp, 'state')));
});

test('preflight counts transferable candidates without opening payloads or creating the output', (t) => {
  const { source, folder, run } = fixture(t);
  fs.mkdirSync(path.join(source, 'app', 'node_modules'), { recursive: true });
  fs.writeFileSync(path.join(source, 'app', 'node_modules', 'dependency.js'), 'exclude before inventory');
  fs.writeFileSync(path.join(source, 'app', 'node_modules.md'), 'keep');
  fs.mkdirSync(path.join(source, 'app', 'build'));
  fs.writeFileSync(path.join(source, 'app', 'build', 'out.js'), 'made from the project');
  fs.writeFileSync(path.join(source, 'app', 'package.json'), '{}');
  fs.mkdirSync(path.join(source, 'build'));
  fs.writeFileSync(path.join(source, 'build', 'plan.txt'), 'mine');
  fs.mkdirSync(path.join(source, 'repo', '.git'), { recursive: true });
  fs.mkdirSync(path.join(source, 'worktree'));
  fs.writeFileSync(path.join(source, 'worktree', '.git'), 'gitdir: elsewhere');
  const plan = run(0, 'plan', folder, '--root', 'Photos');
  assert.equal(plan.status, 'planned');
  assert.equal(plan.files, 4);
  assert.equal(plan.bytes, 17);
  assert.equal(plan.largestFileBytes, 7);
  assert.deepEqual(plan.excludedByReason, { 'dependencies a package manager installs again': 1, 'build output the project makes again': 1, private: 2 });
  assert.equal(plan.repositories, 1);
  assert.equal(plan.linkedWorktrees, 1);
  assert.equal(fs.existsSync(folder), false);
  assert.equal(typeof plan.availableBytes, 'number');
  run(2, 'plan', folder, '--root', 'Photos/app/node_modules');
});

test('packing prunes installed dependencies before enumeration and keeps project inputs and similar names', async (t) => {
  const { home, source, folder, target, run } = fixture(t);
  const installed = ['node_modules', 'work/app/node_modules', 'work/lib/NODE_MODULES'];
  for (const rel of installed) {
    const dir = path.join(source, rel, '.vite', 'deps');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'generated.js'), 'generated');
  }
  const kept = ['work/app/package.json', 'work/app/package-lock.json', 'work/app/main.js', 'node_modules.md', 'my_node_modules/notes.txt'];
  for (const rel of kept) {
    fs.mkdirSync(path.dirname(path.join(source, rel)), { recursive: true });
    fs.writeFileSync(path.join(source, rel), rel);
  }
  const read = t.mock.method(fs, 'readdirSync');
  const packed = await pack(home, folder, ['Photos']);
  const visited = read.mock.calls.map(call => call.arguments[0]);
  for (const rel of installed) assert(!visited.includes(path.join(source, rel)), rel);
  assert.equal(packed.excluded, installed.length);
  assert.equal(packed.files, kept.length + 1);
  const records = fs.readFileSync(path.join(folder, '02-Reports', 'records.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(records.filter(row => row.skip), installed.map(() => ({ skip: 'dependencies a package manager installs again' })));
  assert.deepEqual(packed.excludedByReason, { 'dependencies a package manager installs again': installed.length });
  assert.equal(run(0, 'verify', folder).digest, packed.digest);
  const restore = ['restore', folder, '--out', target];
  const preview = run(3, ...restore);
  run(0, ...restore, '--approve', preview.approval);
  for (const rel of kept) assert.equal(fs.readFileSync(path.join(target, 'Photos', rel), 'utf8'), rel);
  for (const rel of installed) assert(!fs.existsSync(path.join(target, 'Photos', rel)));
  const direct = path.join(target, 'direct');
  run(2, 'pack', direct, '--root', 'Photos/work/app/node_modules/.vite');
  assert(!fs.existsSync(direct));
});

test('no implicit roots, profile options, remote paths or reused output folders', (t) => {
  const { source, folder, run } = fixture(t);
  run(2, 'pack', folder);
  for (const rel of ['.', '../outside', 'Photos/..', 'Photos/.ssh', 'OneDrive/Photos', 'NUL']) {
    run(2, 'pack', folder, '--root', rel);
  }
  run(2, 'pack', folder, '--root', 'Photos', '--include-secrets');
  const refused = run(2, 'pack', folder, '--root', 'Photos', '--send', 'draft');
  assert.match(refused.error, /machine transfer/);
  run(2, 'pack', '//example.invalid/share', '--root', 'Photos');
  run(2, 'pack', path.join(source, 'nested'), '--root', 'Photos');
  assert(!fs.existsSync(folder));
  assert(!fs.existsSync(path.join(source, 'nested')));
  run(0, 'pack', folder, '--root', 'Photos');
  run(2, 'pack', folder, '--root', 'Photos');
  run(2, 'restore', folder);
  run(0, 'verify', folder);
});

test('Windows packing excludes files with private or unreviewed streams', { skip: process.platform !== 'win32' }, (t) => {
  const { source, folder, run } = fixture(t);
  fs.writeFileSync(path.join(source, 'notes.txt:Zone.Identifier'), 'AGENV_CANARY_' + '12345678');
  fs.writeFileSync(path.join(source, 'other'), 'ordinary');
  fs.writeFileSync(path.join(source, 'other:hidden'), 'private');
  assert.equal(run(0, 'pack', folder, '--root', 'Photos').excluded, 2);
  assert.deepEqual(fs.readdirSync(path.join(folder, '01-Files')), []);
});

test('nested cloud folders, credential paths, secret-shaped content and links stay out', (t) => {
  const { source, folder, target, run } = fixture(t);
  for (const sub of ['OneDrive - Example', '.ssh', 'credentials', '.git', '.agenv', 'keys']) {
    fs.mkdirSync(path.join(source, sub));
    fs.writeFileSync(path.join(source, sub, 'private'), 'excluded');
  }
  for (const name of ['auth.json', 'account.key', '.env.test', 'tokens.json', 'access.pub', 'privateKey.json']) {
    fs.writeFileSync(path.join(source, name), 'excluded');
  }
  fs.writeFileSync(path.join(source, 'ordinary.txt'), 'AGENV_CANARY_' + '12345678');
  fs.symlinkSync(target, path.join(source, 'link'), 'junction');
  fs.linkSync(path.join(source, 'auth.json'), path.join(source, 'other.txt'));
  const pack = run(0, 'pack', folder, '--root', 'Photos');
  assert.equal(pack.excluded, 15);
  assert.doesNotMatch(fs.readFileSync(path.join(folder, '02-Reports', 'records.jsonl'), 'utf8'), /auth\.json|credentials|other\.txt/);
  assert.deepEqual(fs.readdirSync(path.join(folder, '01-Files', 'Photos')), ['notes.txt']);
  run(0, 'verify', folder);
  run(2, 'pack', path.join(target, 'more'), '--root', 'Photos/link/sub');
  fs.symlinkSync(source, path.join(target, 'Photos'), 'junction');
  run(2, 'restore', folder, '--out', target);
});

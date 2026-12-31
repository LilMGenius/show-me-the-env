import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { pack } from '../src/machines/transfer/pack.mjs';
import { checkBundle } from '../src/machines/transfer/restore.mjs';

const cli = fileURLToPath(new URL('../bin/agenv.mjs', import.meta.url));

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

function fixture(t) {
  const temp = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'offline-transfer-'));
  // A Windows scanner can briefly hold a file after a transfer subprocess has exited.
  t.after(() => fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const home = path.join(temp, 'home');
  const source = path.join(home, 'Photos');
  const target = path.join(temp, 'target');
  const folder = path.join(temp, 'snapshot');
  fs.mkdirSync(source, { recursive: true });
  fs.mkdirSync(target);
  fs.writeFileSync(path.join(source, 'notes.txt'), 'keep me');
  const env = { HOME: home, USERPROFILE: home, AGENV_STATE_ROOT: path.join(temp, 'state') };
  if (process.env.SystemRoot) env.SystemRoot = process.env.SystemRoot;
  function run(code, ...args) {
    const result = spawnSync(process.execPath, [cli, 'machine', 'transfer', ...args, '--json'], {
      cwd: temp, env, encoding: 'utf8', windowsHide: true,
    });
    assert.equal(result.status, code, result.stderr + result.stdout);
    return JSON.parse(result.stdout || result.stderr);
  }
  return { temp, home, source, target, folder, run };
}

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

test('restore identifies a recorded path landing on the physical Desktop', async (t) => {
  const { home, target, folder, run } = fixture(t);
  const desktop = path.join(home, 'Desktop');
  fs.mkdirSync(desktop);
  fs.writeFileSync(path.join(desktop, 'notes.txt'), 'keep me');
  run(0, 'pack', folder, '--root', 'Desktop');
  const preview = await checkBundle({ folder, out: home, physicalDesktop: desktop });
  assert.equal(preview.restoredDesktop, desktop);
  assert.equal(preview.same, 1);
  const staging = await checkBundle({ folder, out: target, physicalDesktop: desktop });
  assert.equal(staging.restoredDesktop, undefined);
  assert.equal(staging.missing, 1);
  assert.deepEqual(fs.readdirSync(target), []);
});

test('a home restore and retirement use the redirected Desktop for recorded Desktop paths', async (t) => {
  const { home, target, folder, run } = fixture(t);
  const desktop = path.join(home, 'Desktop');
  const redirected = path.join(home, 'OneDrive', 'Desktop');
  fs.mkdirSync(desktop);
  fs.mkdirSync(redirected, { recursive: true });
  fs.writeFileSync(path.join(desktop, 'notes.txt'), 'original payload');
  run(0, 'pack', folder, '--root', 'Desktop');
  fs.writeFileSync(path.join(desktop, 'notes.txt'), 'keep old folder untouched');
  const options = { folder, out: home, physicalDesktop: desktop, resolveDesktop: async () => redirected };
  const preview = await checkBundle(options);
  assert.equal(preview.restoredDesktop, redirected);
  assert.equal(preview.missing, 1);
  const changed = path.join(home, 'AnotherDesktop');
  fs.mkdirSync(changed);
  await assert.rejects(checkBundle({ ...options, approve: preview.approval, resolveDesktop: async () => changed }), /Restore preview changed/);
  assert.deepEqual(fs.readdirSync(changed), []);
  const privateFolder = path.join(redirected, '.ssh');
  fs.mkdirSync(privateFolder);
  await assert.rejects(checkBundle({ ...options, resolveDesktop: async () => privateFolder }), /Choose a separate local folder/);
  const staging = await checkBundle({ ...options, out: target });
  assert.equal(staging.restoredDesktop, undefined);
  const remapped = await checkBundle({ ...options, approve: preview.approval });
  assert.equal(remapped.copied, 1);
  assert.equal(fs.readFileSync(path.join(redirected, 'notes.txt'), 'utf8'), 'original payload');
  assert.equal(fs.readFileSync(path.join(desktop, 'notes.txt'), 'utf8'), 'keep old folder untouched');
  const retirement = await checkBundle({ ...options, retire: true });
  assert.equal((await checkBundle({ ...options, retire: true, approve: retirement.approval })).removed, 1);
});

test('retirement checks every original destination before removing listed duplicates and can resume', (t) => {
  const { source, target, folder, run } = fixture(t);
  fs.writeFileSync(path.join(source, 'second.txt'), 'second');
  run(0, 'pack', folder, '--root', 'Photos');
  const restore = ['restore', folder, '--out', target];
  const retire = ['retire', folder, '--out', target];
  run(4, ...retire);
  run(0, ...restore, '--approve', run(3, ...restore).approval);
  const payload = path.join(folder, '01-Files', 'Photos');
  fs.writeFileSync(path.join(payload, 'unlisted.txt'), 'keep in bundle');
  const first = run(3, ...retire);
  assert.equal(first.remaining, 2);
  fs.writeFileSync(path.join(target, 'Photos', 'second.txt'), 'changed');
  run(4, ...retire, '--approve', first.approval);
  assert.ok(fs.existsSync(path.join(payload, 'notes.txt')));
  fs.writeFileSync(path.join(target, 'Photos', 'second.txt'), 'second');
  fs.unlinkSync(path.join(payload, 'notes.txt')); // interruption after the first duplicate was removed
  run(4, ...retire, '--approve', first.approval);
  const resumed = run(3, ...retire);
  assert.equal(resumed.remaining, 1);
  assert.equal(run(0, ...retire, '--approve', resumed.approval).removed, 1);
  assert.equal(run(0, ...retire).remaining, 0);
  assert.deepEqual(fs.readdirSync(payload), ['unlisted.txt']);
  assert.equal(fs.readFileSync(path.join(target, 'Photos', 'notes.txt'), 'utf8'), 'keep me');
});

test('Windows transfer keeps the zone bytes and refuses changed or missing streams before retirement', { skip: process.platform !== 'win32' }, (t) => {
  const { source, target, folder, run } = fixture(t);
  const zone = Buffer.from('[ZoneTransfer]\r\nZoneId=3\r\n');
  fs.writeFileSync(path.join(source, 'notes.txt:Zone.Identifier'), zone);
  run(0, 'pack', folder, '--root', 'Photos');
  const payload = path.join(folder, '01-Files', 'Photos', 'notes.txt:Zone.Identifier');
  assert.deepEqual(fs.readFileSync(payload), zone);
  const dest = path.join(target, 'Photos', 'notes.txt');
  fs.mkdirSync(path.dirname(dest));
  fs.writeFileSync(dest, 'keep me');
  const retire = ['retire', folder, '--out', target];
  const restore = ['restore', folder, '--out', target];
  run(4, ...retire);
  run(4, ...restore);
  fs.unlinkSync(dest);
  run(0, ...restore, '--approve', run(3, ...restore).approval);
  assert.deepEqual(fs.readFileSync(dest + ':Zone.Identifier'), zone);
  const { approval } = run(3, ...retire);
  fs.writeFileSync(dest + ':Zone.Identifier', Buffer.from('[ZoneTransfer]\r\nZoneId=2\r\n'));
  run(4, ...retire, '--approve', approval);
  assert.deepEqual(fs.readFileSync(payload), zone);
  fs.writeFileSync(payload, 'changed');
  assert.match(run(5, 'verify', folder).error, /stream/i);
});

test('Windows packing excludes files with private or unreviewed streams', { skip: process.platform !== 'win32' }, (t) => {
  const { source, folder, run } = fixture(t);
  fs.writeFileSync(path.join(source, 'notes.txt:Zone.Identifier'), 'AGENV_CANARY_' + '12345678');
  fs.writeFileSync(path.join(source, 'other'), 'ordinary');
  fs.writeFileSync(path.join(source, 'other:hidden'), 'private');
  assert.equal(run(0, 'pack', folder, '--root', 'Photos').excluded, 2);
  assert.deepEqual(fs.readdirSync(path.join(folder, '01-Files')), []);
});

test('legacy files remain recoverable with unverified streams and cannot authorize retirement', (t) => {
  const { folder, target, run } = fixture(t);
  run(0, 'pack', folder, '--root', 'Photos');
  const restore = ['restore', folder, '--out', target];
  const log = path.join(folder, '02-Reports', 'records.jsonl');
  const end = path.join(folder, '02-Reports', 'receipt.json');
  const { rel, sha, size, mtime } = JSON.parse(fs.readFileSync(log, 'utf8'));
  const text = JSON.stringify({ rel, sha, size, mtime }) + '\n';
  fs.writeFileSync(log, text);
  const receipt = JSON.parse(fs.readFileSync(end, 'utf8'));
  receipt.format = 1;
  receipt.digest = createHash('sha256').update(text).digest('hex');
  fs.writeFileSync(end, JSON.stringify(receipt));
  const payload = path.join(folder, '01-Files', rel);
  const checked = run(3, 'verify', folder);
  assert.equal(checked.status, 'unverified');
  assert.equal(checked.streamVerification, 'unverified');
  let preview = run(3, ...restore);
  assert.equal(preview.streamVerification, 'unverified');
  const zone = Buffer.from('[ZoneTransfer]\r\nZoneId=3\r\n');
  if (process.platform === 'win32') {
    fs.writeFileSync(payload + ':Zone.Identifier', zone);
    run(4, ...restore, '--approve', preview.approval);
    assert.deepEqual(fs.readdirSync(target), []);
    preview = run(3, ...restore);
  }
  const done = run(0, ...restore, '--approve', preview.approval);
  assert.equal(done.streamVerification, 'unverified');
  assert.equal(fs.readFileSync(path.join(target, rel), 'utf8'), 'keep me');
  if (process.platform === 'win32') assert.deepEqual(fs.readFileSync(path.join(target, rel) + ':Zone.Identifier'), zone);
  assert.match(run(2, 'retire', folder, '--out', target).error, /stream/i);
  assert.equal(fs.readFileSync(payload, 'utf8'), 'keep me');
  fs.writeFileSync(payload, 'invalid');
  run(5, 'verify', folder);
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

test('a changed destination or corrupt payload cannot cause a partial restore', (t) => {
  const { source, target, folder, run } = fixture(t);
  fs.writeFileSync(path.join(source, 'a.txt'), 'first');
  run(0, 'pack', folder, '--root', 'Photos');
  const args = ['restore', folder, '--out', target];
  const { approval } = run(3, ...args);
  fs.mkdirSync(path.join(target, 'Photos'));
  const current = path.join(target, 'Photos', 'notes.txt');
  fs.writeFileSync(current, 'new work');
  run(4, ...args, '--approve', approval);
  assert.equal(fs.readFileSync(current, 'utf8'), 'new work');
  assert(!fs.existsSync(path.join(target, 'Photos', 'a.txt')));
  fs.writeFileSync(path.join(folder, '01-Files', 'Photos', 'notes.txt'), 'altered');
  run(5, 'verify', folder);
  run(5, ...args, '--approve', approval);
  assert(!fs.existsSync(path.join(target, 'Photos', 'a.txt')));
});

test('a replacement receipt cannot authorize traversal or an excluded destination', (t) => {
  const { folder, target, run } = fixture(t);
  run(0, 'pack', folder, '--root', 'Photos');
  const log = path.join(folder, '02-Reports', 'records.jsonl');
  const end = path.join(folder, '02-Reports', 'receipt.json');
  const row = JSON.parse(fs.readFileSync(log, 'utf8'));
  const receipt = JSON.parse(fs.readFileSync(end, 'utf8'));
  fs.appendFileSync(log, ' ');
  run(5, 'verify', folder);
  for (const rel of ['../outside', 'Photos/.ssh/item', 'Photos/OneDrive/item']) {
    const text = JSON.stringify({ ...row, rel }) + '\n';
    fs.writeFileSync(log, text);
    receipt.digest = createHash('sha256').update(text).digest('hex');
    fs.writeFileSync(end, JSON.stringify(receipt));
    run(2, 'restore', folder, '--out', target, '--approve', receipt.digest);
    assert.deepEqual(fs.readdirSync(target), []);
  }
});

test('restore leaves in the bundle what an earlier version packed and this one can have again', (t) => {
  const { source, folder, target, run } = fixture(t);
  fs.mkdirSync(path.join(source, 'app', 'output'), { recursive: true });
  fs.writeFileSync(path.join(source, 'app', 'package.json'), '{}');
  fs.writeFileSync(path.join(source, 'app', 'output', 'out.js'), 'made from the project');
  run(0, 'pack', folder, '--root', 'Photos');
  const log = path.join(folder, '02-Reports', 'records.jsonl');
  const end = path.join(folder, '02-Reports', 'receipt.json');
  const payload = path.join(folder, '01-Files', 'Photos', 'app');
  fs.renameSync(path.join(payload, 'output'), path.join(payload, 'dist'));
  const text = fs.readFileSync(log, 'utf8').replace('app/output/', 'app/dist/');
  fs.writeFileSync(log, text);
  const receipt = JSON.parse(fs.readFileSync(end, 'utf8'));
  receipt.digest = createHash('sha256').update(text).digest('hex');
  fs.writeFileSync(end, JSON.stringify(receipt));
  const restore = ['restore', folder, '--out', target];
  const preview = run(3, ...restore);
  assert.deepEqual(preview.leftOutByReason, { 'build output the project makes again': 1 });
  assert.equal(preview.missing, 2);
  run(0, ...restore, '--approve', preview.approval);
  assert.deepEqual(fs.readdirSync(path.join(target, 'Photos', 'app')), ['package.json']);
  const retire = ['retire', folder, '--out', target];
  run(0, ...retire, '--approve', run(3, ...retire).approval);
  assert.deepEqual(fs.readdirSync(path.join(payload, 'dist')), ['out.js']);
});

test('session backup carries SQLite WAL state and transcripts while leaving auth and config behind', async (t) => {
  const sqlite = await import('node:sqlite');
  if (typeof sqlite.backup !== 'function') return t.skip('SQLite backup requires Node 22.16 or newer');
  const { home, target, folder, run } = fixture(t);
  const codex = path.join(home, '.codex');
  const active = path.join(codex, 'sessions', '2026', '12', '20');
  const archive = path.join(codex, 'archived_sessions');
  const claude = path.join(home, '.claude', 'projects', 'demo');
  fs.mkdirSync(active, { recursive: true });
  fs.mkdirSync(archive);
  fs.mkdirSync(claude, { recursive: true });
  fs.writeFileSync(path.join(active, 'rollout-record.jsonl'), '{"type":"session_meta"}\n');
  fs.writeFileSync(path.join(archive, 'rollout-older.jsonl.zst'), Buffer.from('opaque compressed bytes'));
  fs.writeFileSync(path.join(claude, 'thread.jsonl'), '{"type":"user"}\n');
  fs.writeFileSync(path.join(codex, 'session_index.jsonl'), '{"id":"record"}\n');
  fs.writeFileSync(path.join(codex, 'auth.json'), '{"access_token":"private"}');
  fs.writeFileSync(path.join(home, '.claude', 'settings.json'), '{"configuration":"private"}');
  const db = new sqlite.DatabaseSync(path.join(codex, 'state_5.sqlite'));
  try {
    db.exec("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; CREATE TABLE threads (id TEXT); INSERT INTO threads VALUES ('indexed-from-wal');");
    assert(fs.existsSync(path.join(codex, 'state_5.sqlite-wal')));
    const packed = run(0, 'pack-sessions', folder, '--root', 'codex', '--root', 'claude');
    assert.equal(packed.kind, 'sessions');
    assert.equal(packed.files, 5);
    assert.equal(run(0, 'verify', folder).kind, 'sessions');
    const data = path.join(folder, '01-Files');
    assert(!fs.existsSync(path.join(data, '.codex', 'auth.json')));
    assert(!fs.existsSync(path.join(data, '.codex', 'state_5.sqlite-wal')));
    assert(!fs.existsSync(path.join(data, '.claude', 'settings.json')));
    const args = ['restore', folder, '--out', target];
    const preview = run(3, ...args);
    assert.deepEqual(fs.readdirSync(target), []);
    assert.equal(run(0, ...args, '--approve', preview.approval).copied, 5);
    const copy = new sqlite.DatabaseSync(path.join(target, '.codex', 'state_5.sqlite'), { readOnly: true });
    try {
      assert.equal(copy.prepare('SELECT id FROM threads').get().id, 'indexed-from-wal');
    } finally {
      copy.close();
    }
    const conflict = path.join(target, '.codex', 'session_index.jsonl');
    fs.writeFileSync(conflict, '{"id":"more recent"}\n');
    run(4, ...args);
    assert.match(fs.readFileSync(conflict, 'utf8'), /more recent/);
  } finally {
    db.close();
  }
});

test('session packs reject an arbitrary root or a linked session tree', (t) => {
  const { home, source, folder, run } = fixture(t);
  run(2, 'pack-sessions', folder, '--root', 'Photos');
  run(2, 'pack-sessions', folder, '--root', 'codex', '--include-secrets');
  const codex = path.join(home, '.codex');
  fs.symlinkSync(source, codex, 'junction');
  run(2, 'pack-sessions', folder, '--root', 'codex');
  assert(!fs.existsSync(folder));
});

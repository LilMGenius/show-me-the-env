// What an offline transfer restores, and when the originals may be retired.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { transfer } from '../src/commands/transfer.mjs';
import { checkBundle } from '../src/machines/transfer/restore.mjs';
import { fixture } from './helpers/transfer.mjs';

test('restore identifies a recorded path landing on the physical Desktop', async (t) => {
  const { home, target, folder, run } = fixture(t);
  const desktop = path.join(home, 'Desktop');
  fs.mkdirSync(desktop);
  fs.writeFileSync(path.join(desktop, 'notes.txt'), 'keep me');
  run(0, 'pack', folder, '--root', 'Desktop');
  const preview = await checkBundle({ folder, out: home, home, physicalDesktop: desktop });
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
  const options = { folder, out: home, home, physicalDesktop: redirected };
  const preview = await checkBundle(options);
  assert.equal(preview.restoredDesktop, redirected);
  assert.equal(preview.missing, 1);
  const changed = path.join(home, 'AnotherDesktop');
  fs.mkdirSync(changed);
  await assert.rejects(checkBundle({ ...options, approve: preview.approval, physicalDesktop: changed }), /Restore preview changed/);
  assert.deepEqual(fs.readdirSync(changed), []);
  const privateFolder = path.join(redirected, '.ssh');
  fs.mkdirSync(privateFolder);
  await assert.rejects(checkBundle({ ...options, physicalDesktop: privateFolder }), /Choose a separate local folder/);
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

test('the transfer command uses the Windows Desktop in a home restore', async (t) => {
  const { home, folder, run } = fixture(t);
  const old = path.join(home, 'Desktop');
  const actual = path.join(home, 'OneDrive', 'Arbeitsfläche');
  fs.mkdirSync(old);
  fs.mkdirSync(actual, { recursive: true });
  fs.writeFileSync(path.join(old, 'notes.txt'), 'original payload');
  run(0, 'pack', folder, '--root', 'Desktop');
  fs.writeFileSync(path.join(old, 'notes.txt'), 'keep the old folder untouched');
  const m = { home, platform: 'win32', env: process.env, ctx: {
    knownFolders: { readFolders: async () => ({ Desktop: actual }) },
  } };
  const preview = await transfer({ out: home }, m, ['restore', folder]);
  assert.equal(preview.restoredDesktop, actual);
  assert.equal(preview.missing, 1);
  assert.equal((await transfer({ out: home, approve: preview.approval }, m, ['restore', folder])).copied, 1);
  assert.equal(fs.readFileSync(path.join(actual, 'notes.txt'), 'utf8'), 'original payload');
  assert.equal(fs.readFileSync(path.join(old, 'notes.txt'), 'utf8'), 'keep the old folder untouched');
});

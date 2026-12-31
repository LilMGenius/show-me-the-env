// Session records in an offline transfer.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fixture } from './helpers/transfer.mjs';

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

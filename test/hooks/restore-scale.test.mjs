import assert from 'node:assert/strict';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { watchPass } from '../../src/hooks/heal.mjs';
import { readySpare, retainedBundle } from '../../src/hooks/retention.mjs';

// The bundle of the 2026-12-13 incident: the omo version a Codex update emptied held 1,597 files in
// 315 directories, and the watcher put it back 18 s after its scan found it gone while the open
// session's PostToolUse hooks exited -196608 (CASE-46). The same eight top-level entries carry
// either a few files or that many, so a restore whose writes do not grow with the bundle makes the
// same number of them for both.
const SHAPES = { few: { files: 40, dirs: 12 }, incident: { files: 1597, dirs: 315 } };
const TOP = ['.codex-plugin', 'hooks', 'bootstrap', 'components', 'dist', 'docs', 'node_modules', 'skills'];
const WRITES = ['copyFileSync', 'cpSync', 'linkSync', 'mkdirSync', 'renameSync', 'rmdirSync', 'rmSync', 'symlinkSync', 'unlinkSync', 'writeFileSync'];

function populate(target, version, { files, dirs }) {
  const all = TOP.map((name) => join(target, name));
  for (let i = 0; all.length < dirs - 1; i++) all.push(join(all[2 + (i % (all.length - 2))], 'd' + i));
  for (const dir of all) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(join(target, '.codex-plugin', 'plugin.json'), JSON.stringify({ name: 'example', version, hooks: './hooks/hooks.json' }));
  fs.writeFileSync(join(target, 'hooks', 'hooks.json'), JSON.stringify({ hooks: { PostToolUse: [] }, version }));
  fs.writeFileSync(join(target, 'package.json'), JSON.stringify({ name: 'example', version }));
  for (let i = 0; i < files - 3; i++) fs.writeFileSync(join(all[2 + (i % (all.length - 2))], 'f' + i + '.js'), version + ' file ' + i + '\n');
}

function restoreWrites(t, shape) {
  const home = fs.mkdtempSync(join(tmpdir(), 'agenv-hooks-scale-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const host = { label: 'Codex', loadsHighestVersion: true, manifestDir: '.codex-plugin',
    cacheDir: join(home, 'cache'), stateDir: join(home, 'state') };
  const base = join(host.cacheDir, 'test', 'example');
  const install = (version) => {
    const staged = join(host.cacheDir, 'test', 'plugin-install-' + version);
    populate(staged, version, shape);
    fs.mkdirSync(base, { recursive: true });
    fs.renameSync(staged, join(base, version));
  };
  const root = join(base, '1.0.0');
  install('1.0.0');
  watchPass(host, { starting: true, reap: false });
  install('1.0.1');
  for (let i = 0; i < 6 && !readySpare(host, root, retainedBundle(host, root)); i++) watchPass(host, { reap: false, changed: new Set() });
  assert.ok(readySpare(host, root, retainedBundle(host, root)), 'a spare of 1.0.0 is staged before the update');

  // A Codex update empties the root; a process still holds the directory, so only its contents go.
  const held = fs.lstatSync(root, { bigint: true }).ino;
  for (const name of fs.readdirSync(root)) fs.rmSync(join(root, name), { recursive: true });

  const counts = Object.fromEntries(WRITES.map((op) => [op, 0]));
  const real = Object.fromEntries(WRITES.map((op) => [op, fs[op]]));
  for (const op of WRITES) fs[op] = function (...args) { counts[op]++; return real[op].apply(this, args); };
  syncBuiltinESMExports();
  const started = performance.now();
  try {
    // A scan while the update's file events still arrive: it restores, and copies nothing.
    watchPass(host, { reap: false, changed: new Set(), capture: false });
  } finally {
    Object.assign(fs, real);
    syncBuiltinESMExports();
  }
  const ms = performance.now() - started;
  assert.equal(fs.lstatSync(root, { bigint: true }).ino, held, 'the held directory is filled in place');
  assert.equal(fs.readFileSync(join(root, 'hooks', 'hooks.json'), 'utf8'), JSON.stringify({ hooks: { PostToolUse: [] }, version: '1.0.0' }));
  const line = fs.readFileSync(join(host.stateDir, 'root-watch.log'), 'utf8').match(/event=restored original plugin bundle example\/1\.0\.0 \(test\), (\d+) ms after this scan found it gone, from its spare; found (\S+)Z, started \+(\d+) ms, checked \+(\d+) ms, placed \+(\d+) ms, confirmed \+(\d+) ms$/m);
  assert.ok(line, 'the line says the spare put it back, and when its restore started, ended its check before placing, placed the root and checked it (CASE-48, CASE-49)');
  const [back, , begun, checked, placed, confirmed] = [Number(line[1]), line[2], Number(line[3]), Number(line[4]), Number(line[5]), Number(line[6])];
  assert.ok(begun <= checked && checked <= placed && placed === back && placed <= confirmed,
    'the stages follow one another: started ' + begun + ', checked ' + checked + ', placed ' + placed + ', confirmed ' + confirmed);
  const writes = Object.values(counts).reduce((a, b) => a + b, 0);
  t.diagnostic(shape.files + ' files: ' + writes + ' writes ' + JSON.stringify(Object.fromEntries(Object.entries(counts).filter(([, n]) => n))) + ' in ' + Math.round(ms) + ' ms');
  return writes;
}

test('an emptied root goes back from its ready spare with as many writes for 1,597 files as for 40', (t) => {
  const few = restoreWrites(t, SHAPES.few);
  const incident = restoreWrites(t, SHAPES.incident);
  assert.equal(incident, few, 'restoring the bundle of the incident took ' + incident + ' writes and a bundle of ' + SHAPES.few.files + ' files ' + few
    + '; the root stays partly filled, and its sessions\' hooks keep failing, for every write that grows with the bundle');
});


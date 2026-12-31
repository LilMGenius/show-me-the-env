import assert from 'node:assert/strict';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { watchPass } from '../../src/hooks/heal.mjs';
import { readySpare, retainedBundle } from '../../src/hooks/retention.mjs';
import { restoreBundles } from '../../src/hooks/restore-bundles.mjs';

// On the leader's first update after CASE-48 a restore started at once, yet placing one agenv root
// took 1.9 to 9.0 s, against 34 to 459 ms on a runner (CASE-49). An agenv version holds about 1,500
// entries, and the check before placing walked the retained bundle and the spare side by side, a
// directory read and a stat per entry on each. The spare must still be read whole, since a spare
// that lost a file must not become a root, but the bundle's side is the same list every time.
const SHAPE = { files: 1250, dirs: 250 };
const ENTRIES = SHAPE.files + SHAPE.dirs;
// Lookups that do not grow with the bundle: the bundle pointer, the spare, the vacant root, the
// entry list and the claim.
const FIXED = 16;
const READS = ['lstatSync', 'statSync', 'readdirSync', 'readFileSync', 'existsSync', 'opendirSync', 'accessSync', 'realpathSync', 'readlinkSync'];
const MOVES = ['renameSync', 'linkSync'];

function populate(target, version) {
  const all = ['.codex-plugin', 'hooks', 'src', 'node_modules', 'docs'].map((name) => join(target, name));
  for (let i = 0; all.length < SHAPE.dirs; i++) all.push(join(all[2 + (i % (all.length - 2))], 'd' + i));
  for (const dir of all) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(join(target, '.codex-plugin', 'plugin.json'), JSON.stringify({ name: 'agenv', version, hooks: './hooks/hooks.json' }));
  fs.writeFileSync(join(target, 'hooks', 'hooks.json'), JSON.stringify({ hooks: { PostToolUse: [] }, version }));
  for (let i = 0; i < SHAPE.files - 2; i++) fs.writeFileSync(join(all[2 + (i % (all.length - 2))], 'f' + i + '.js'), version + ' file ' + i + '\n');
}

// Plant two versions, let the watcher retain the older one and stage its spare, empty it the way an
// update does, and count the reads its restore makes before its first rename or link.
function placeOne(t, held, { earlier = false } = {}) {
  const home = fs.mkdtempSync(join(tmpdir(), 'agenv-hooks-place-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const host = { label: 'Codex', loadsHighestVersion: true, manifestDir: '.codex-plugin',
    cacheDir: join(home, 'cache'), stateDir: join(home, 'state') };
  const base = join(host.cacheDir, 'show-me-the-env', 'agenv');
  const install = (version) => {
    const staged = join(host.cacheDir, 'show-me-the-env', 'plugin-install-' + version);
    populate(staged, version);
    fs.mkdirSync(base, { recursive: true });
    fs.renameSync(staged, join(base, version));
  };
  const root = join(base, '1.0.0');
  install('1.0.0');
  watchPass(host, { starting: true, reap: false });
  install('1.0.1');
  for (let i = 0; i < 6; i++) watchPass(host, { reap: false, changed: new Set() });
  const spare = readySpare(host, root, retainedBundle(host, root));
  assert.ok(spare, 'a spare of 1.0.0 is staged before the update');
  if (earlier) {
    // A spare an earlier release staged has no entry list: a quiet scan writes one for it.
    fs.rmSync(spare + '.shape');
    watchPass(host, { reap: false, changed: new Set() });
    assert.ok(fs.existsSync(spare + '.shape'), 'a quiet scan writes the entry list of a spare staged without one');
    // One the scan has not reached yet is still checked, against its bundle.
    fs.rmSync(spare + '.shape');
  }
  if (held) for (const name of fs.readdirSync(root)) fs.rmSync(join(root, name), { recursive: true });
  else fs.rmSync(root, { recursive: true });

  const calls = [];
  const real = Object.fromEntries([...READS, ...MOVES].map((op) => [op, fs[op]]));
  for (const op of [...READS, ...MOVES]) fs[op] = function (...args) { calls.push([op, performance.now()]); return real[op].apply(this, args); };
  syncBuiltinESMExports();
  const results = [];
  const begun = performance.now();
  try {
    restoreBundles(host, [{ root }], (job, result) => results.push(result));
  } finally {
    Object.assign(fs, real);
    syncBuiltinESMExports();
  }
  assert.equal(results.length, 1);
  assert.equal(results[0].how, 'spare', 'the root went back from its spare: ' + JSON.stringify(results[0]));
  assert.equal(fs.readFileSync(join(root, 'hooks', 'hooks.json'), 'utf8'), JSON.stringify({ hooks: { PostToolUse: [] }, version: '1.0.0' }));
  const move = calls.findIndex(([op]) => MOVES.includes(op));
  const before = calls.slice(0, move).filter(([op]) => READS.includes(op));
  const after = calls.slice(move).filter(([op]) => READS.includes(op));
  const byOp = (list) => JSON.stringify(Object.fromEntries(READS.map((op) => [op, list.filter(([o]) => o === op).length]).filter(([, n]) => n)));
  t.diagnostic((held ? 'emptied root' : 'removed root') + ', ' + ENTRIES + ' entries: ' + before.length + ' reads before placing ' + byOp(before)
    + ' in ' + Math.round(calls[move][1] - begun) + ' ms; ' + after.length + ' reads from placing to the check after ' + byOp(after)
    + ', whole restore ' + Math.round(performance.now() - begun) + ' ms');
  return before.length;
}

for (const held of [false, true]) {
  test('placing a ' + (held ? 'held, emptied' : 'removed') + ' root of ' + ENTRIES + ' entries reads its spare once and not its bundle', (t) => {
    const reads = placeOne(t, held);
    assert.ok(reads <= ENTRIES + FIXED, reads + ' reads before the spare went in, more than one per entry of the spare (' + ENTRIES
      + ') and ' + FIXED + ' lookups: the check walks the retained bundle beside the spare, and its sessions\' hooks fail meanwhile');
  });
}

test('a spare staged without an entry list still goes in, checked against its bundle', (t) => {
  const reads = placeOne(t, false, { earlier: true });
  assert.ok(reads > 2 * ENTRIES, 'with no list the spare is compared with the bundle itself: ' + reads + ' reads');
});


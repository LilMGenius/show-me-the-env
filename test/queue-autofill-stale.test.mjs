import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fillPass } from '../src/machines/queue.mjs';
import { load, unit, world } from './helpers/queue-world.mjs';

const entry = (id) => 'project TODO.local.md ' + id;
const row = (id, status = '진행') => `**[${id}] Example ${id}**: **${status}**(등록 2001-01-01, 기한 2001-01-02, 기기 러너 아무나).`;
const auto = (id, ledgerEntry) => unit('AUTO-' + id, { ledgerEntry, startNow: 'autofill' });

function fixture(t) {
  const w = world(t);
  const fleet = w.fleet();
  const ledger = path.join(w.workspace, 'project', 'TODO.local.md');
  const archive = path.join(w.workspace, 'project', 'TODO.done.local.md');
  const writeLedger = (file, rows) => writeFileSync(file, '# Example\n\n' + rows.join('\n\n') + '\n');
  const check = path.join(w.base, 'ledger-check.mjs');
  // Stand-in for the installed brief CLI: resolve only open entries in the current ledger, and return its structured result.
  writeFileSync(check, `
    import { readFileSync } from 'node:fs';
    const [ledger, ref] = process.argv.slice(2);
    const id = ref.split(' ').at(-1);
    const open = readFileSync(ledger, 'utf8').split(/\\r?\\n/).filter(line => line.includes('**: **진행**'));
    const found = open.some(line => line.startsWith('**[' + id + '] '));
    const unresolved = open.length && !found ? [ref] : [];
    console.log(JSON.stringify({ block: null, ledger: open.length > 0, unresolved, faults: unresolved.length ? ['No open entry: ' + ref] : [] }));
    process.exitCode = unresolved.length ? 1 : 0;
  `);
  const brief = process.env.AGENV_TEST_AUTOFILL_BRIEF;
  fleet.preflight = { command: brief
    ? ['node', brief, '{ledgerEntry}', path.dirname(ledger), '--snapshots', w.base, '--surface', '{files}']
    : ['node', check, ledger, '{ledgerEntry}'] };
  const pass = (io = w.io()) => fillPass({ fleet, queueFile: w.queueFile, io, autofill: true });
  return { w, fleet, ledger, archive, writeLedger, pass };
}

test('autofill writes neither closed nor archived candidates nor a line claimed while the selector ran', async (t) => {
  const { w, fleet, ledger, archive, writeLedger, pass } = fixture(t);
  const ids = ['P1-01', 'P1-02', 'P1-03', 'P1-04'];
  const candidates = ids.map((id) => ({ ...auto(id, entry(id)), title: 'Fix an example', promptText: '# Example prompt\n' }));
  const manual = unit('MANUAL', { ledgerEntry: entry(ids[2]) });
  writeLedger(ledger, [row(ids[0], '끝'), row(ids[2]), row(ids[3])]);
  writeLedger(archive, [row(ids[1], '끝')]);
  w.units([]);
  writeFileSync(path.join(w.workspace, manual.prompt), '# Manual prompt\n');
  const selector = path.join(w.base, 'selector.mjs');
  // Simulate an operator adding a queue row after the selector's snapshot. Its reference has a cut note.
  writeFileSync(selector, `
    import { readFileSync, writeFileSync } from 'node:fs';
    readFileSync(0, 'utf8');
    writeFileSync(${JSON.stringify(w.queueFile)}, ${JSON.stringify(JSON.stringify({ units: [{ ...manual, ledgerEntry: manual.ledgerEntry + '; cut: earlier run interrupted' }] }))});
    console.log(JSON.stringify({ candidates: ${JSON.stringify(candidates)} }));
  `);
  fleet.autofill = { command: ['node', selector] };

  await pass();

  assert.deepEqual(JSON.parse(readFileSync(w.queueFile, 'utf8')).units.map((r) => r.id), [manual.id, 'AUTO-P1-04']);
  assert.deepEqual(candidates.filter((r) => existsSync(path.join(fleet.promptsDir, 'autofill', r.name + '.md'))).map((r) => r.id), ['AUTO-P1-04']);
});

test('a queued autofill row disappears from waiting when its ledger line closes, even with no free seats', async (t) => {
  const { w, fleet, ledger, writeLedger, pass } = fixture(t);
  const id = 'P1-01';
  const waiting = auto(id, entry(id));
  w.units([waiting]);
  const full = w.io({ readLoads: async () => ({ 'RUNNER-A': load(6), 'RUNNER-B': load(6) }) });
  const pending = () => JSON.parse(readFileSync(fleet.state, 'utf8')).lastPass.waiting;
  writeLedger(ledger, [row(id)]);
  await pass(full);
  const before = pending();

  writeLedger(ledger, [row(id, '끝')]);
  await pass(full);

  assert.deepEqual([before, pending()], [1, 0]);
});

test('a queued autofill row yields to a manual row for the same line, even when the manual row follows it', async (t) => {
  const { w, ledger, writeLedger, pass } = fixture(t);
  const id = 'P1-01';
  const manual = unit('MANUAL', { ledgerEntry: entry(id) });
  writeLedger(ledger, [row(id)]);
  w.units([auto(id, entry(id)), manual]);

  const { launched } = await pass();

  assert.deepEqual(launched, [manual.id]);
});

test('autofill leaves a slot free when the ledger closes during dispatch planning', async (t) => {
  const { w, fleet, ledger, writeLedger, pass } = fixture(t);
  const manual = unit('MANUAL', { ledgerEntry: entry('P1-01') });
  const generated = auto('P1-02', entry('P1-02'));
  writeLedger(ledger, [row('P1-01'), row('P1-02')]);
  w.units([manual, generated]);
  const close = path.join(w.base, 'close.mjs');
  writeFileSync(close, `
    import { writeFileSync } from 'node:fs';
    if (process.argv[2] === 'MANUAL') writeFileSync(${JSON.stringify(ledger)}, ${JSON.stringify('# Example\n\n' + row('P1-01', '끝') + '\n\n' + row('P1-02', '끝') + '\n')});
  `);
  fleet.preflight.also = [['node', close, '{id}']];

  const { launched } = await pass(w.io({ readLoads: async () => ({ 'RUNNER-A': load(4), 'RUNNER-B': load(6) }) }));

  assert.deepEqual([launched, JSON.parse(readFileSync(fleet.state, 'utf8')).lastPass.waiting], [[manual.id], 0]);
});

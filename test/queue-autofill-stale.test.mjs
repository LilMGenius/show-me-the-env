import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fillPass } from '../src/machines/queue.mjs';
import { load, unit, world } from './helpers/queue-world.mjs';

const entry = (id) => 'project TODO.local.md ' + id;
const row = (id, status = '진행') => `**[${id}] Example ${id}**: **${status}**(등록 2001-01-01, 기한 2001-01-02, 기기 러너 아무나).`;
const auto = (id, ledgerEntry) => unit('AUTO-' + id, { ledgerEntry, startNow: 'autofill' });

// A shaped reader fixture lets CI exercise the watcher without the operator's installed skills.
// A focused run can point AGENV_TEST_AUTOFILL_BRIEF at the real todo-split installation instead.
function installReaders(home) {
  const root = path.join(home, '.agents', 'skills');
  const scripts = path.join(root, 'todo-split', 'scripts');
  const carriers = path.join(root, 'session-defrag', 'scripts', 'lib');
  mkdirSync(path.join(scripts, 'lib'), { recursive: true });
  mkdirSync(carriers, { recursive: true });
  writeFileSync(path.join(scripts, 'brief.mjs'), `
    export function ledgerUnitsFor(ref, units) {
      return { entries: units.filter(u => ref === u.repo + ' ' + u.file + ' ' + u.id) };
    }
  `);
  writeFileSync(path.join(scripts, 'lib', 'form.mjs'), `
    import path from 'node:path';
    export const ledgerRepos = (workspace) => [path.join(workspace, 'project')];
  `);
  writeFileSync(path.join(scripts, 'lib', 'surface.mjs'), `
    import { readFileSync } from 'node:fs';
    import path from 'node:path';
    export const openUnits = (repos) => repos.flatMap(dir => {
      const file = 'TODO.local.md';
      return readFileSync(path.join(dir, file), 'utf8').split('\\n').flatMap(text => {
        const m = /^\\*\\*\\[([^\\]]+)\\] .*?\\*\\*: \\*\\*(진행|보류|외부)\\*\\*/.exec(text);
        return m ? [{ repo: path.basename(dir), file, id: m[1], status: m[2], text }] : [];
      });
    });
  `);
  writeFileSync(path.join(carriers, 'ledgers.mjs'), `
    export const carrierOf = (line) => ({ said: /담당 ([^.]+)/.exec(line)?.[1] ?? null });
  `);
}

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
    const open = readFileSync(ledger, 'utf8').split(/\\r?\\n/).filter(line => /\\*\\*: \\*\\*(진행|보류)\\*\\*/.test(line));
    const found = open.some(line => line.startsWith('**[' + id + '] '));
    const unresolved = open.length && !found ? [ref] : [];
    console.log(JSON.stringify({ block: null, ledger: open.length > 0, unresolved, faults: unresolved.length ? ['No open entry: ' + ref] : [] }));
    process.exitCode = unresolved.length ? 1 : 0;
  `);
  const brief = process.env.AGENV_TEST_AUTOFILL_BRIEF;
  fleet.preflight = { command: brief
    ? ['node', brief, '{ledgerEntry}', path.dirname(ledger), '--snapshots', w.base, '--surface', '{files}']
    : ['node', check, ledger, '{ledgerEntry}'] };
  if (!brief) installReaders(w.home);
  const pass = (io = w.io()) => fillPass({ fleet, queueFile: w.queueFile, home: w.home, io, autofill: true });
  const select = (...ids) => {
    const candidates = ids.map((id) => ({ ...auto(id, entry(id)), title: 'Fix an example', promptText: '# Example prompt\n' }));
    const selector = path.join(w.base, 'selector.mjs');
    writeFileSync(selector, `console.log(JSON.stringify({ candidates: ${JSON.stringify(candidates)} }));`);
    fleet.autofill = { command: ['node', selector] };
  };
  return { w, fleet, ledger, archive, writeLedger, pass, select };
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

for (const scenario of [
  { name: 'does not append for a completed operator row awaiting landing', claim: true },
  { name: 'does not append when an open line names the runner unit', owner: 'example-run', claim: true },
  { name: 'does not append when a held line names the queue ID', owner: 'PF-EXAMPLE-01', status: '보류', claim: true },
  { name: 'does not treat a hold verdict as a landing', verdict: 'Verdict: hold, waiting to land', claim: true },
  { name: 'can append after six hours even if the owner is unchanged', owner: 'example-run', hours: 6 },
  { name: 'can append after the retried session is marked landed', owner: 'example-run', ledgerEntry: true, verdict: 'Verdict: landed on main' },
  { name: 'can append after the retried session is dropped', verdict: 'dropped: superseded by a later patch' },
  { name: 'can append after the ledger records the attempt was dropped', owner: 'example-run', ledgerEntry: true, note: 'example-run-r2 판정 drop.' },
  { name: 'can append after the ledger records the attempt landed', note: 'example-run-r2: landed on main.' },
  { name: 'keeps a claim when the ledger gives a future landing instruction', note: 'example-run-r2: land after review.', claim: true },
]) test('autofill ' + scenario.name, async (t) => {
  const { w, fleet, ledger, writeLedger, pass, select } = fixture(t);
  const now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const manual = unit('PF-EXAMPLE-01', { name: 'example-run', ledgerEntry: !scenario.owner || scenario.ledgerEntry ? entry('P1-01') : undefined });
  const attempt = manual.name + '-r2';
  const owner = scenario.owner ? ` 담당 example_lander(일은 러너 단위 ${scenario.owner}, 착륙 대기).` : '';
  writeLedger(ledger, [row('P1-01', scenario.status) + owner + (scenario.note ? ' ' + scenario.note : ''), row('P1-02')]);
  w.units([manual]);
  writeFileSync(fleet.state, JSON.stringify({ launched: { [manual.id]: {
    name: attempt, host: 'RUNNER-A', ended: new Date(now - (scenario.hours ?? 1) * 3_600_000).toISOString(), last: 'DONE ' + attempt,
  } } }));
  if (scenario.verdict) {
    const dir = path.join(fleet.resultsDir, attempt);
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, 'VERDICT.md'), scenario.verdict + '\n');
  }
  select('P1-01', 'P1-02');

  await pass();

  assert.deepEqual(JSON.parse(readFileSync(w.queueFile, 'utf8')).units.map((u) => u.id),
    [manual.id, ...(scenario.claim ? [] : ['AUTO-P1-01']), 'AUTO-P1-02']);
});

test('autofill tells the selector about open landing claims, not closed ones', async (t) => {
  const { w, fleet, ledger, writeLedger, pass } = fixture(t);
  const manual = ['P1-01', 'P1-02'].map((id) => unit('MANUAL-' + id, { ledgerEntry: entry(id) }));
  const ended = new Date(Date.now() - 3_600_000).toISOString();
  writeLedger(ledger, [row('P1-01'), row('P1-02', '끝')]);
  w.units(manual);
  writeFileSync(fleet.state, JSON.stringify({ launched: Object.fromEntries(manual.map((u) => [u.id, { name: u.name, ended, last: 'DONE ' + u.name }])) }));
  const selector = path.join(w.base, 'selector.mjs');
  const receipt = path.join(w.base, 'occupied.json');
  writeFileSync(selector, `
    import { readFileSync, writeFileSync } from 'node:fs';
    writeFileSync(${JSON.stringify(receipt)}, JSON.stringify(JSON.parse(readFileSync(0, 'utf8')).occupied));
    console.log(JSON.stringify({ candidates: [] }));
  `);
  fleet.autofill = { command: ['node', selector] };

  await pass();

  assert.deepEqual(JSON.parse(readFileSync(receipt, 'utf8')), [entry('P1-01')]);
});

test('an already queued autofill row cannot take a seat while the named operator result awaits landing', async (t) => {
  const { w, fleet, ledger, writeLedger, pass } = fixture(t);
  const manual = unit('PF-EXAMPLE-01', { name: 'example-run' });
  writeLedger(ledger, [row('P1-01') + ' 담당 example_lander(일은 러너 단위 example-run, PF-EXAMPLE-01).', row('P1-02')]);
  w.units([manual, auto('P1-01', entry('P1-01')), auto('P1-02', entry('P1-02'))]);
  writeFileSync(fleet.state, JSON.stringify({ launched: { [manual.id]: {
    name: manual.name, host: 'RUNNER-A', ended: new Date(Date.now() - 3_600_000).toISOString(), last: 'DONE ' + manual.name,
  } } }));

  const { launched } = await pass();

  assert.deepEqual(launched, ['AUTO-P1-02']);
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

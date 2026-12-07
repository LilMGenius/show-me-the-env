import assert from 'node:assert/strict';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { replenish } from '../src/machines/queue-autofill.mjs';
import { unit, world } from './helpers/queue-world.mjs';

test('autofill retains a row added and does not resurrect a row removed after its write snapshot', async (t) => {
  const w = world(t);
  const fleet = w.fleet();
  const kept = unit('KEPT'), removed = unit('REMOVED'), manual = unit('MANUAL');
  const auto = { ...unit('AUTO-NEW'), ledgerEntry: 'project TODO.local.md P1-02', title: 'Fix an example', promptText: '# Example prompt\n' };
  w.units([kept, removed]);
  const operator = JSON.parse(readFileSync(w.queueFile, 'utf8'));
  const selector = path.join(w.base, 'selector.mjs');
  writeFileSync(selector, `console.log(JSON.stringify({ candidates: ${JSON.stringify([auto])} }));\n`);
  fleet.autofill = { command: ['node', selector] };
  let ready = false, published = false;
  const notes = [];

  await replenish({
    fleet, queueFile: w.queueFile, home: w.base, units: [kept, removed], freeSeats: 1, waiting: 0, activeNames: [], hasCheckout: () => true,
    preflightOf: async () => { ready = true; return {}; },
    getState: () => {
      // The selector and preflight have finished. The old autofill writer has now read its final snapshot,
      // but not renamed it yet. Publish the operator's changes from the same starting snapshot.
      if (ready && !published) {
        operator.units = operator.units.filter((row) => row.id !== removed.id).concat(manual);
        const tmp = w.queueFile + '.operator';
        writeFileSync(tmp, JSON.stringify(operator) + '\n');
        renameSync(tmp, w.queueFile);
        published = true;
      }
      return { launched: {} };
    },
    say: (line) => notes.push(line),
  });

  assert.equal(published, true);
  assert.deepEqual(JSON.parse(readFileSync(w.queueFile, 'utf8')).units.map(({ id }) => id).sort(), ['AUTO-NEW', 'KEPT', 'MANUAL'], notes.join('\n'));
});

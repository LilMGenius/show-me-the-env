import fs from 'node:fs';
import { validNotOn } from './queue-placement.mjs';

const ROW_FAULT = 'invalid queue row: ';
export const isRowFault = (reason) => typeof reason === 'string' && reason.startsWith(ROW_FAULT);

// Cut notes travel with the row, but they do not change the ledger reference.
export const ledgerKey = (u) => String(u.ledgerEntry ?? '').replace(/;\s*cut: [\s\S]*$/, '').trim();

export function parseQueue(raw) {
  const queue = JSON.parse(raw);
  if (!Array.isArray(queue?.units)) throw new TypeError('The queue must be a JSON object with a units array');
  return queue;
}

export function readQueueRows(file) {
  const { units } = parseQueue(fs.readFileSync(file, 'utf8'));
  const rows = [], faults = new Map();
  for (const [index, row] of units.entries()) {
    if (!row || typeof row !== 'object' || Array.isArray(row) || typeof row.id !== 'string' || !row.id.trim()) {
      let label = `row #${index + 1}`;
      while (units.some((other) => other?.id === label)) label += ' (no ID)';
      faults.set(label, ROW_FAULT + 'each unit must be an object with a nonempty id');
      continue;
    }
    // A live session still needs its row for carry, result collection and overlap checks, even if its placement is now invalid.
    rows.push(row);
    const { id, notOn } = row;
    if (!validNotOn(notOn)) faults.set(id, ROW_FAULT + 'notOn must be an array of runner IDs, machine names, or objects with a nonempty machine');
  }
  return { units: rows, faults };
}

// Reread just before annotating a cut so a change made during the pass is kept. Return null if the row was removed.
export function markLedger(queueFile, id, note) {
  const raw = fs.readFileSync(queueFile, 'utf8');
  const data = parseQueue(raw);
  const u = data.units.find((x) => x?.id === id);
  if (!u) return null;
  u.ledgerEntry = (String(u.ledgerEntry ?? '').trim() ? String(u.ledgerEntry).trimEnd() + '; ' : '') + note;
  writeQueue(queueFile, raw, data);
  return u.ledgerEntry;
}

// Preserve the operator's indentation and replace the file only once the new snapshot is complete.
export function writeQueue(file, raw, queue) {
  const indent = /^\{\r?\n([ \t]+)/.exec(raw)?.[1] ?? '';
  const tmp = file + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(queue, null, indent) + '\n');
  fs.renameSync(tmp, file);
}

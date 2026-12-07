import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { sha256 } from '../canonical.mjs';
import { validNotOn } from './queue-placement.mjs';
import { acquireQueueWriteLock, QueueConflictError } from './queue-write-lock.mjs';

export { QueueConflictError };

const ROW_FAULT = 'invalid queue row: ';
export const isRowFault = (reason) => typeof reason === 'string' && reason.startsWith(ROW_FAULT);

// Cut notes travel with the row, but they do not change the ledger reference.
export const ledgerKey = (u) => String(u.ledgerEntry ?? '').replace(/;\s*cut: [\s\S]*$/, '').trim();

export function parseQueue(raw) {
  const queue = JSON.parse(raw);
  if (!Array.isArray(queue?.units)) throw new TypeError('The queue must be a JSON object with a units array');
  return queue;
}

const hasRowId = (row) => row && typeof row === 'object' && !Array.isArray(row) && typeof row.id === 'string' && Boolean(row.id.trim());

export function queueRowFault(row) {
  if (!hasRowId(row)) return ROW_FAULT + 'each unit must be an object with a nonempty id';
  if (!validNotOn(row.notOn)) return ROW_FAULT + 'notOn must be an array of runner IDs, machine names, or objects with a nonempty machine';
  return null;
}

export function readQueueRows(file) {
  const { units } = parseQueue(fs.readFileSync(file, 'utf8'));
  const rows = [], faults = new Map();
  for (const [index, row] of units.entries()) {
    const fault = queueRowFault(row);
    if (!hasRowId(row)) {
      let label = `row #${index + 1}`;
      while (units.some((other) => other?.id === label)) label += ' (no ID)';
      faults.set(label, fault);
      continue;
    }
    // A live session still needs its row for carry, result collection and overlap checks, even if its placement is now invalid.
    rows.push(row);
    if (fault) faults.set(row.id, fault);
  }
  return { units: rows, faults };
}

const rowIds = (queue) => new Set(queue.units.filter(hasRowId).map((row) => row.id));

// Apply edits by ID to the supplied snapshot, not to a previously read copy. The synchronous callback
// may run again if a writer bypassed the lock; this reapplies only the intended changes to the latest rows.
export async function updateQueue(file, change, writer = 'queue-update') {
  const target = fs.realpathSync.native(file);
  const lock = await acquireQueueWriteLock(target + '.lock');
  try {
    for (let attempt = 0; attempt < 4; attempt++) {
      const raw = fs.readFileSync(target);
      const text = raw.toString('utf8');
      const queue = parseQueue(text);
      const indent = /^\{\r?\n([ \t]+)/.exec(text)?.[1] ?? '';
      const before = JSON.stringify(queue, null, indent);
      const idsBefore = rowIds(queue);
      const revisionBefore = sha256(raw);
      const result = change(queue);
      if (typeof result?.then === 'function') throw new TypeError('updateQueue change must be synchronous');
      if (!Array.isArray(queue.units)) throw new TypeError('updateQueue change must keep the units array');
      const after = JSON.stringify(queue, null, indent);
      const stillCurrent = () => {
        lock.assertHeld();
        return sha256(fs.readFileSync(target)) === revisionBefore;
      };
      if (after === before) {
        if (stillCurrent()) return result;
        continue;
      }
      const next = after + '\n';
      const idsAfter = rowIds(queue);
      const record = {
        at: new Date().toISOString(), writer, pid: process.pid,
        idsAdded: [...idsAfter].filter((id) => !idsBefore.has(id)),
        idsRemoved: [...idsBefore].filter((id) => !idsAfter.has(id)),
        revisionBefore, revisionAfter: sha256(next),
      };
      if (writeQueue(target, { next, record, stillCurrent })) return result;
    }
    throw new QueueConflictError('Queue changed outside the write lock; no update was written: ' + target);
  } finally { lock.release(); }
}

function writeQueue(file, { next, record, stillCurrent }) {
  const tmp = file + '.tmp-' + randomUUID();
  const log = file + '.writes.jsonl';
  const line = JSON.stringify(record) + '\n';
  try {
    fs.writeFileSync(tmp, next, { flag: 'wx' });
    // Open first so a missing/unwritable record path cannot silently permit the rename.
    const fd = fs.openSync(log, 'a');
    try {
      if (!fs.fstatSync(fd).isFile()) throw new TypeError('Queue write record is not a file: ' + log);
      if (!stillCurrent()) return false;
      fs.renameSync(tmp, file);
      try { fs.appendFileSync(fd, line); }
      catch (e) { throw new Error('Queue was updated to ' + record.revisionAfter + ' but could not append ' + log + ': ' + e.message, { cause: e }); }
      return true;
    } finally { fs.closeSync(fd); }
  } finally { fs.rmSync(tmp, { force: true }); }
}

// Return null if the operator removed the row while the pass was running.
export function markLedger(queueFile, id, note) {
  return updateQueue(queueFile, (queue) => {
    const u = queue.units.find((x) => x?.id === id);
    if (!u) return null;
    const entry = String(u.ledgerEntry ?? '').trimEnd();
    u.ledgerEntry = entry ? entry + '; ' + note : note;
    return u.ledgerEntry;
  }, 'markLedger');
}

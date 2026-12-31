// What the hourly tasks leave for a board to read. A task's log is overwritten by its next run and read by nobody unless a person
// runs a live verification: agenv-runner-skills failed on every run of 2026-12-23 and 12-24 and its machine showed nothing. A profile
// that names skillLinks.alarms, a folder some board already watches, gets one list per task there, rewritten on every run:
//   { source, at, every, log, runtime, open: [{ id, summary, since, passes, ledger }], away: [{ host, reason, since }] }
// at is the run, every the minutes between runs, and an open alarm keeps its since while it stands; ledger turns true on the second
// run in a row, since the first may be a passing refusal and the next run is the task's own repair. A list whose at has stopped moving
// says the task itself stopped. away names the machines that did not answer, which is no fault of the task and opens nothing.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { checkoutOf, expandCheckouts, expandHome } from './checkouts.mjs';

export const alarmId = (kind, ...parts) => [kind, ...parts].filter(Boolean).join('-').replace(/[^\w.-]+/g, '-').slice(0, 60);
// An id for a fault known only by its words: the same words are the same fault.
export const wordsId = (kind, words) => kind + '-' + createHash('sha256').update(words).digest('hex').slice(0, 8);

export function writeAlarms({ manifest, home, source, log, faults, away = [], at = Date.now() }) {
  const named = manifest?.skillLinks?.alarms;
  if (typeof named !== 'string' || !named) return null;
  const dir = expandHome(expandCheckouts(named, (name) => checkoutOf(name, { skillLinks: manifest.skillLinks, home })), home), file = path.join(dir, source + '.json');
  // The folder belongs to a checkout; one that was removed is not brought back as an empty folder.
  if (!existsSync(path.dirname(path.dirname(dir)))) throw new Error('skillLinks.alarms names ' + dir + ', and the folder it belongs to is not here');
  let before = {};
  try { before = JSON.parse(readFileSync(file, 'utf8')); } catch { /* the first list, or one cut mid-write, starts over */ }
  const now = new Date(at).toISOString();
  const open = [...new Map(faults.map((f) => [f.id, f])).values()].map(({ id, summary }) => {
    const held = (before.open ?? []).find((a) => a?.id === id), passes = (Number(held?.passes) || 0) + 1;
    return { id, summary, since: held?.since ?? now, passes, ledger: passes >= 2 };
  });
  const missing = away.map(({ host, reason }) => ({ host, reason, since: (before.away ?? []).find((a) => a?.host === host)?.since ?? now }));
  mkdirSync(dir, { recursive: true });
  const next = file + '.' + process.pid + '.tmp';
  writeFileSync(next, JSON.stringify({ source, at: now, every: 60, log, runtime: 'the next hourly run', open, away: missing }, null, 1) + '\n');
  renameSync(next, file);
  return file;
}

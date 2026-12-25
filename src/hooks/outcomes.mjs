// What became of the hooks of the last day, from Codex's own log and the dispatcher's. Codex has recorded every hook run that
// failed or took 2 s since openai/codex#68684 (2026-12-16); before that no record existed (CASE-50), and a check of hook files alone
// said "0 issues" while 2,820 runs failed in 6.5 hours on 2026-12-24.
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { readLog } from './dispatch-log.mjs';

const WINDOW_MS = 24 * 60 * 60 * 1000;
const field = (body, name) => body.match(new RegExp('(?:^| )' + name + '="?([^" ]+)'))?.[1];

async function fromCodex(codexHome, since) {
  const file = readdirSync(codexHome).filter((name) => /^logs_\d+\.sqlite$/.test(name)).sort((a, b) => parseInt(a.slice(5), 10) - parseInt(b.slice(5), 10)).at(-1);
  if (!file) throw new Error('no Codex log');
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(join(codexHome, file), { readOnly: true });
  try {
    const rows = db.prepare("select ts, target, feedback_log_body as body from logs where ts >= ? and ((target = 'codex_hook_timing' and feedback_log_body like '%failed=true%') or (target = 'codex_core::hook_runtime' and feedback_log_body like '%hook_name=legacy_notify%'))").all(Math.floor(since / 1000));
    return rows.map(({ ts, target, body }) => (target === 'codex_hook_timing'
      ? { hook: (field(body, 'plugin') ?? 'hooks.json') + ' ' + field(body, 'event'), timedOut: Number(field(body, 'ms')) >= 1000 * Number(field(body, 'timeout_sec')), at: ts * 1000 }
      : { hook: 'notify', timedOut: false, at: ts * 1000 }));
  } finally {
    db.close();
  }
}

function fromDispatcher(codexHome, since) {
  const { lines, damaged } = readLog(join(codexHome, 'agenv-hooks'), since);
  return { damaged, runs: lines.flatMap((line) => line.hooks.filter((hook) => hook.outcome !== 'ok').map((hook) => ({ hook: hook.name + ' ' + line.event, timedOut: hook.outcome.startsWith('timed out'), at: Date.parse(line.at) }))) };
}

// { failures: [{ hook, timedOut, failed, last }], damaged }, most first; failures is null when a log could not be read, and damaged
// counts the places in the dispatcher's log that a crash left unreadable.
export async function readOutcomes(codexHome, now = Date.now()) {
  const since = now - WINDOW_MS;
  let runs, damaged;
  try {
    const own = fromDispatcher(codexHome, since);
    damaged = own.damaged;
    runs = [...await fromCodex(codexHome, since), ...own.runs];
  } catch (error) { return { failures: null, reason: error.message }; }
  const by = new Map();
  for (const { hook, timedOut, at } of runs) {
    const entry = by.get(hook) ?? { hook, timedOut: 0, failed: 0, last: 0 };
    entry[timedOut ? 'timedOut' : 'failed'] += 1;
    entry.last = Math.max(entry.last, at);
    by.set(hook, entry);
  }
  return { failures: [...by.values()].sort((a, b) => (b.timedOut + b.failed) - (a.timedOut + a.failed)), damaged };
}

export const failedRuns = ({ failures }) => failures?.reduce((sum, f) => sum + f.timedOut + f.failed, 0) ?? null;

export function outcomeLines(read) {
  if (!read.failures) return ['hook runs of the last 24 hours could not be read: ' + read.reason];
  const lost = read.damaged ? ['  ' + read.damaged + ' damaged places in the dispatcher log were skipped, so runs written there are missing'] : [];
  if (!read.failures.length) return ['no hook run failed in the last 24 hours', ...lost];
  const at = (ms) => new Date(ms).toLocaleString('sv-SE').slice(5, 16);
  return [failedRuns(read) + ' hook runs failed in the last 24 hours:', ...read.failures.map((f) => '  ' + f.hook + '  '
    + [f.timedOut && f.timedOut + ' timed out', f.failed && f.failed + ' failed'].filter(Boolean).join(', ') + '  last ' + at(f.last)), ...lost];
}

// Only publish a queued result after its completion line has been checked against the launched session.
import fs from 'node:fs';
import path from 'node:path';

export function statusLast(file) {
  try { return fs.readFileSync(file, 'utf8').trim().split(/\r?\n/).at(-1) ?? ''; }
  catch (e) { if (e instanceof Error && e.code === 'ENOENT') return ''; throw e; }
}

export const isTerminalStatus = (line) => /^\s*(?:DONE(?:\s|$)|BLOCKED\b)/.test(line ?? '');

// A lander's disposition, not a runner's DONE line or an intent to land.
const disposition = /^[ \t]*(?:[-#]+[ \t]+)?(?:\*\*)?(?:(?:(?:verdict|판정)\s*:\s*)?(landed\b|dropped\b|착륙 완료(?=\s|[.:*]|$)|기각(?=\s|[.:*]|$))|(?:verdict|판정)\s*:\s*(land|drop)\b)/im;
export function readSessionVerdict(resultsDir, name) {
  if (!/^[a-z\d][a-z\d-]*$/.test(name ?? '')) return null;
  try {
    const match = disposition.exec(fs.readFileSync(path.join(resultsDir, name, 'VERDICT.md'), 'utf8'));
    if (!match) return null;
    return /^(?:land|착륙)/i.test(match[1] ?? match[2]) ? 'landed' : 'dropped';
  } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
}

export async function collectResult({ fleet, io, runner, name, unitName = name }) {
  fs.mkdirSync(fleet.resultsDir, { recursive: true });
  const stage = fs.mkdtempSync(path.join(fleet.resultsDir, '.incoming-'));
  try {
    const result = await io.fetchEnded({ ...fleet, resultsDir: stage }, runner, name);
    const source = path.join(stage, name);
    const lines = ['out/STATUS.md', 'work/STATUS.md', 'work/out/STATUS.md'].map(file => statusLast(path.join(source, file)));
    const [, workLast] = lines;
    const rootLast = statusLast(path.join(source, 'STATUS.md'));
    // Keep the wrapper and the legacy root file as fallbacks, but check all fetched DONE lines for a mix-up.
    const terminal = lines.find(isTerminalStatus);
    const last = terminal ?? result.last ?? (workLast || rootLast);
    // A retry of an already retried queue entry may still report the original name from its brief.
    const acceptedNames = new Set([name, unitName, name.replace(/(?:-r\d+)+$/, '')]);
    for (const line of [...lines, result.last, rootLast]) {
      const named = /^\s*DONE\s+(\S+?)[,:.]?(?=\s|$)/.exec(String(line ?? ''))?.[1];
      if (named && !acceptedNames.has(named)) {
        const observed = /^[a-z0-9][a-z0-9-]{0,47}$/.test(named) ? ': ' + named : '';
        return { rejected: 'result names another unit' + observed + ' (expected ' + [...acceptedNames].join(' or ') + ')' };
      }
    }
    if (fs.existsSync(source)) {
      const dest = path.join(fleet.resultsDir, name);
      if (fs.existsSync(dest)) fs.cpSync(source, dest, { recursive: true });
      else fs.renameSync(source, dest);
    }
    const endRecord = terminal ? { ...result.endRecord, statusLine: terminal } : result.endRecord;
    return { ...result, last: last.slice(0, 200), endRecord };
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}

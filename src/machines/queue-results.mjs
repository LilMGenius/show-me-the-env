// Only publish a queued result after its completion line has been checked against the launched session.
import fs from 'node:fs';
import path from 'node:path';

export function statusLast(file) {
  try { return fs.readFileSync(file, 'utf8').trim().split(/\r?\n/).at(-1) ?? ''; }
  catch (e) { if (e instanceof Error && e.code === 'ENOENT') return ''; throw e; }
}

export async function collectResult({ fleet, io, runner, name, unitName = name }) {
  fs.mkdirSync(fleet.resultsDir, { recursive: true });
  const stage = fs.mkdtempSync(path.join(fleet.resultsDir, '.incoming-'));
  try {
    const result = await io.fetchEnded({ ...fleet, resultsDir: stage }, runner, name);
    const source = path.join(stage, name);
    // On a retry the prompt may still name the original unit. Neither the wrapper nor either STATUS file may name a different one.
    for (const line of [result.last, statusLast(path.join(source, 'work', 'STATUS.md')), statusLast(path.join(source, 'STATUS.md'))]) {
      const named = /^\s*DONE\s+(\S+?)[,:.]?(?=\s|$)/.exec(String(line ?? ''))?.[1];
      if (named && named !== name && named !== unitName) {
        const observed = /^[a-z0-9][a-z0-9-]{0,47}$/.test(named) ? ': ' + named : '';
        return { rejected: 'result names another unit' + observed + ' (expected ' + name + (unitName === name ? '' : ' or ' + unitName) + ')' };
      }
    }
    if (fs.existsSync(source)) {
      const dest = path.join(fleet.resultsDir, name);
      if (fs.existsSync(dest)) fs.cpSync(source, dest, { recursive: true });
      else fs.renameSync(source, dest);
    }
    return result;
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}

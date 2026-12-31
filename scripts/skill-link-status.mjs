// The status the profile pass of link-skills.mjs records, and its reading: verify.ps1 and a person read a run from it alone.
// Node builtins only: the hidden tasks and each runner run an installed copy of link-skills.mjs with this file beside it.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export const plural = (n, one, many = one + 's') => n + ' ' + (n === 1 ? one : many);

// Written beside itself and renamed over, so a reader meets one whole status.
export function writeStatus(file, status) {
  const target = path.resolve(file);
  mkdirSync(path.dirname(target), { recursive: true });
  const temporary = target + '.' + process.pid + '.tmp';
  writeFileSync(temporary, JSON.stringify(status, null, 2) + '\n');
  renameSync(temporary, target);
}

// One line from a status the profile pass wrote: 0 when it is clean, 1 on an alert or a status older than two hours (the task
// stopped), 2 when it cannot be read.
export function statusCheck(file) {
  let s;
  try { s = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); } catch (e) { console.log(`skill link status unreadable: ${e.message}`); return 2; }
  const ran = Date.parse(s?.ranAt);
  if (!Number.isFinite(ran) || !Array.isArray(s.linked) || !Array.isArray(s.excluded) || !Array.isArray(s.alerts)) { console.log(`skill link status unreadable: ${file} lacks ranAt, linked, excluded or alerts`); return 2; }
  const hours = (Date.now() - ran) / 3_600_000;
  if (hours > 2) { console.log(`skill link status is ${hours.toFixed(1)} hours old (${s.ranAt}): the agenv-skill-links task stopped`); return 1; }
  if (s.alerts.length) { console.log(`${s.alerts[0]?.message ?? JSON.stringify(s.alerts[0])} (${plural(s.alerts.length, 'alert')})`); return 1; }
  const skills = s.linked.reduce((n, l) => n + (Number(l.skills) || 0), 0);
  console.log(`${plural(s.linked.length, 'repository', 'repositories')} linked (${plural(skills, 'skill')}), ${s.excluded.length} excluded`);
  return 0;
}

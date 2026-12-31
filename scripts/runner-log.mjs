// The log of the runner skill task, read back: whether its last run reached every machine it had to.
// Node builtins only: the hidden runner task runs an installed copy of runner-skills.mjs with this file beside it.
import fs from 'node:fs';

// The last run in the task's log, read against the runners and installs the profile names. Every line a run writes opens with the
// Seoul time it was written; a line without one is what the run printed on a refusal (a usage error, a source with no origin/main).
export function logCheck(file, { dataRoot, readProfile, isLocal }) {
  let runners;
  try { runners = readProfile().skillLinks?.runners; } catch (e) { console.log('runner skill check: no profile manifest in ' + dataRoot + ' (' + e.message + ')'); return 2; }
  const hosts = (runners?.hosts ?? []).filter(Boolean), installs = (runners?.install ?? []).filter(Boolean).map((s) => String(s).split('=')[0]);
  if (!hosts.length) { console.log('the profile names no runner under skillLinks.runners, so no runner skill run is expected'); return 0; }
  let text;
  try { text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''); } catch { console.log('runner skill log ' + file + ' is missing: the agenv-runner-skills task never ran, so no runner of ' + hosts.join(', ') + ' is known to hold its skills or installs'); return 1; }
  const stamp = /^(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}) (.*)$/;
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const timed = lines.map((l) => stamp.exec(l)).filter(Boolean).map((m) => ({ at: Date.parse(m[1].replace(' ', 'T') + '+09:00'), text: m[2] }));
  const refusal = lines.filter((l) => !stamp.test(l)).at(-1);
  const problems = [];
  const gone = new Set();
  if (!timed.length) problems.push('the last run wrote no line of its own' + (refusal ? ': ' + refusal : ''));
  else {
    const hours = (Date.now() - timed[0].at) / 3_600_000;
    if (hours > 2) problems.push('the last run is ' + hours.toFixed(1) + ' hours old: the agenv-runner-skills task stopped');
    if (!timed.some((l) => /^end /.test(l.text))) problems.push('the last run has no end line, so it was cut off' + (refusal ? ': ' + refusal : ''));
    if (!/^end every runner( that answered)? passed/.test(timed.at(-1)?.text ?? '')) problems.push('the last run did not finish successfully');
  }
  // The machine that runs the task installs from its own checkouts in the same run and writes the host local, unless the profile
  // names local as a runner, which already reads its install lines.
  const machines = installs.length && !hosts.some(isLocal) ? [...hosts, 'local'] : hosts;
  for (const host of machines) {
    const own = timed.filter((l) => l.text.startsWith(host + ' ')).map((l) => l.text);
    if (own.some((l) => l.startsWith(host + ' AWAY '))) { gone.add(host); continue; }
    if (!own.length && (hosts.includes(host) || !timed.length)) { if (timed.length) problems.push(host + ': no result in the last run'); continue; }
    for (const f of own.filter((l) => l.startsWith(host + ' FAIL'))) problems.push(f);
    if (hosts.includes(host) && !own.some((l) => /^\S+ (PASS|FAIL) ~\//.test(l))) problems.push(host + ': no skill folder result');
    for (const name of installs) if (!own.some((l) => new RegExp('^\\S+ (PASS|FAIL) install ' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ' ').test(l))) problems.push(host + ': no install ' + name + ' result');
  }
  if (problems.length) { console.log(problems.join('\n')); return 1; }
  const here = hosts.length - gone.size;
  console.log(here + ' runner' + (here === 1 ? '' : 's') + ' linked every expected skill' + (installs.length ? ' and passed install ' + installs.join(', ') + ', this machine included,' : '') + ' in the run of ' + new Date(timed[0].at).toLocaleString('sv-SE', { timeZone: 'Asia/Seoul' }) + (gone.size ? '; away: ' + [...gone].join(', ') : ''));
  return 0;
}

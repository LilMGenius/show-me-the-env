#!/usr/bin/env node
// Reads every Claude account the proxy (CLIProxyAPI) serves once a pass: weekly share left, Fable share left, reset tickets and
// whether the model API answers it with an account hold (organization_on_hold). It logs the reading, warns when quota runs low,
// and records the reset and any measured time to exhaustion for queue admission. On an organization hold it takes that account out of the proxy's
// rotation by giving its auth file a priority under every other account's, so new sessions go to the others, and puts the old
// priority back the first pass the account reads a share without the hold; an account --keep names gets the alert only. It never
// turns an account off or on, signs it out, removes its auth file or stops any work. The hidden agenv-quota-guard task (the product
// manifest's tasks.quotaGuard) runs one pass every 15 minutes from an installed copy, with the quota launcher cli-proxy-api-quota.cmd
// copied beside it; that launcher only reads (it asks the usage endpoint and the token count with each auth file's token and never
// prints one). state.json in --dir keeps the readings and the held accounts, and agenv run reads it as models.shareFile
// (docs/QUEUE.md). At startup the queue watcher refreshes this installed script, not state.json; only a guard pass writes a new reading.
//   node quota-guard.mjs [--dir <folder>] [--alerts <file>] [--auth-dir <folder>] [--keep <email>]... [--table <file>] [--no-toast] [--now <ISO time>]
//   --dir       the folder of state.json and quota-guard.log; default the folder this copy is in
//   --alerts    the file each alert line is appended to; default alerts.md in --dir
//   --auth-dir  the proxy's auth files: read to tell which accounts serve Fable, and a held account's priority written there;
//               default ~/.cli-proxy-api
//   --keep      an account a hold never takes out of the rotation (the profile's cliProxyApi.keepInRotation); repeat for more
//   --table     a saved quota table read instead of asking the accounts (a replay or a test, with a --dir and --auth-dir of its own)
//   --no-toast  write the alerts without a desktop notification
//   --now       the time of the pass (a replay or a test)
// Exits 0 after a pass, 1 when the reading fails, 2 on a usage error.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

export const LIMITS = {
  // An account under this share gets one warning with its time to 0: at the fastest fall measured on 2026-12-02 (7 points in 30
  // minutes) 10 points last about 40 minutes, time enough to press a reset.
  low: 10,
  // Every account together under this gets one warning to add an account or press a reset: about 85 minutes at that same fall.
  sum: 20,
  // Report a weekly balance recovering across this threshold; ticket counts do not identify a weekly refill.
  ticket: 90,
  // A Fable share under this on an account that serves Fable gets one warning; kept from the guard's first version (2026-11-30) and
  // judged again against measured Fable use.
  fable: 20,
  // Readings kept for the 30-minute use: eight passes 15 minutes apart, two hours.
  history: 8,
};

// One row per account the quota table prints: { cpa, weekly, fable, error, ticketsLeft, hold }; weekly is null when the usage
// endpoint answered with an error instead of a share, and hold is true when the row names organization_on_hold, the error code of an
// account hold.
export function parseTable(text) {
  const rows = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    const m = /^(\S+@\S+)\s+(on|off)\s+(?:(\d+(?:\.\d+)?)%|(HTTP \d+|error))(?=\s|$)/.exec(line);
    if (!m) continue;
    const fableShare = /\bFable (\d+(?:\.\d+)?)%(?=\s|,|$)/i;
    const fable = fableShare.exec(line);
    const tickets = /\s(\d+)\/(\d+)(\s|$)/.exec(line.slice(m[0].length));
    // Admission needs a machine reset with year and offset, not a saved display table's local time.
    const reset = /\s(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d))(?=\s|$)/.exec(line);
    const blocked = line.slice(m[0].length, reset?.index).replace(fableShare, '');
    rows[m[1]] = { cpa: m[2], weekly: m[3] === undefined ? null : Number(m[3]), fable: fable ? Number(fable[1]) : null, error: m[4] ?? null, ticketsLeft: tickets ? Number(tickets[1]) : null, hold: /\borganization_on_hold\b/.test(blocked), ...(reset && { resetAt: reset[1] }), ...(/\ball\b/i.test(blocked) && { allBlocked: true }), ...(/\bFable\b/i.test(blocked) && { fableBlocked: true }) };
  }
  return rows;
}

const stamp = (now) => now.toLocaleString('sv-SE');
const minute = 60_000, day = 1440 * minute;
const points = (n) => Number.isFinite(n) && n >= 0 && n <= 100;
const serving = (r, held) => r.cpa === 'on' && !r.hold && !held;
const emptyAt = (now, elapsed, before, left) => points(before) && points(left) && before > left
  ? now.getTime() + left * elapsed / (before - left) : null;

function paceOf({ row: r, previous: prev, priorSample, now, ready, fable }) {
  const reset = Date.parse(r.resetAt), days = Math.ceil((reset - now) / day);
  if (!(days >= 1 && days <= 7)) return;
  const until = reset - (days - 1) * day;
  const opening = prev?.pace?.until === until && prev.pace.reset === reset ? prev.pace.opening : r.weekly;
  const elapsed = now - Date.parse(prev?.at);
  const comparable = ready && prev?.pace?.ready && prev.at === priorSample && prev.pace.reset === reset
    && elapsed >= 10 * minute && elapsed <= 30 * minute && r.weekly <= prev.weekly;
  const forecast = {
    weekly: comparable ? emptyAt(now, elapsed, prev.weekly, r.weekly) : null,
    fable: comparable && fable > 0 ? emptyAt(now, elapsed, prev.pace.fable, fable) : null,
  };
  return { reset, until, days, opening, ready, fable, forecast };
}

// One pass over a reading: { alerts, line, state, moves }. state is { fired, last, hist, held }: fired holds each alert raised and not
// yet cleared, so an alert is raised once each time its value crosses the mark; last is each account's last share; hist the recent
// readings; held each account taken out of the rotation, with its priority before. moves are the priorities to write: { email,
// priority }, null taking the field out. priorities is each account's priority now (null when its auth file sets none).
export function pass({ rows, state: before = {}, now, servesFable = () => false, keep = [], priorities = {}, limits = LIMITS }) {
  const state = { fired: { ...(before.fired ?? {}) }, last: { ...(before.last ?? {}) }, hist: [...(before.hist ?? [])], held: { ...(before.held ?? {}) } };
  const alerts = [];
  const fire = (key, level, text) => { if (!state.fired[key]) { state.fired[key] = stamp(now); alerts.push(level + ' ' + text); } };
  const clear = (key) => { delete state.fired[key]; };

  // A hold takes the account under every other account's priority (the proxy reads a file without one as 0), so new sessions go to
  // the others, unless --keep names it; it comes back at its own priority the first pass it reads a share without the hold.
  const moves = [];
  const bottom = Math.min(0, ...Object.values(priorities).filter((p) => typeof p === 'number')) - 1;
  for (const [email, r] of Object.entries(rows)) {
    const held = state.held[email];
    if (r.hold && keep.includes(email)) fire('hold-' + email, 'HOLD', email + ' answered organization_on_hold; --keep names it, so it stays in the proxy rotation and only this alert is raised');
    else if (r.hold && !held) {
      const was = priorities[email] ?? null;
      state.held[email] = { at: now.toISOString(), was };
      moves.push({ email, priority: bottom });
      fire('hold-' + email, 'HOLD', email + ' answered organization_on_hold: taking it out of the proxy rotation (priority ' + (was ?? 'unset') + ' -> ' + bottom + '); its login and auth file stay as they are');
    } else if (!r.hold && held && typeof r.weekly === 'number') {
      delete state.held[email];
      moves.push({ email, priority: held.was });
      clear('hold-' + email);
      alerts.push('INFO ' + email + ' reads a share without the hold again: back in the proxy rotation at priority ' + (held.was ?? 'unset'));
    } else if (!r.hold && !held) clear('hold-' + email);
  }

  // Each account: its share, or its last share marked ~ when the endpoint answered with an error.
  let sum = 0, known = 0;
  const parts = [], priorSample = state.hist.at(-1)?.at;
  const eligible = (email, r) => serving(r, state.held[email]) && !r.allBlocked;
  for (const [email, r] of Object.entries(rows)) {
    const prev = state.last[email];
    const ready = eligible(email, r);
    let w = points(r.weekly) ? r.weekly : null, mark = '';
    if (w === null) {
      if (points(prev?.weekly)) { w = prev.weekly; mark = '~'; }
    } else {
      const fable = ready && points(r.fable) && !r.fableBlocked && servesFable(email) ? r.fable : 0;
      const pace = paceOf({ row: r, previous: prev, priorSample, now, ready, fable });
      state.last[email] = { weekly: w, at: now.toISOString(), ...(pace && { pace }) };
      if (points(prev?.weekly) && prev.weekly < limits.ticket && w >= limits.ticket) {
        alerts.push('INFO ' + email + ' weekly jumped ' + prev.weekly + '% -> ' + w + '%');
        clear('low-' + email);
      }
      if (w < limits.low && ready) {
        const empty = pace?.forecast?.weekly;
        const perHour = Number.isFinite(empty) && (prev.weekly - w) * 60 * minute / (now - Date.parse(prev.at));
        const eta = perHour ? 'about ' + Math.round((empty - now) / minute) + ' min to 0 at ' + perHour.toFixed(1) + ' points an hour' : 'no earlier fall to measure';
        fire('low-' + email, 'WARN', email + ' weekly ' + w + '% < ' + limits.low + ': ' + eta + '; add an account or wait for a weekly reset');
      } else clear('low-' + email);
    }
    if (w !== null && ready) { sum += w; known++; }
    parts.push(email + ' ' + (w === null ? '?' : mark + w));
  }
  const all = known > 0 && known === Object.entries(rows).filter(([email, r]) => eligible(email, r)).length;
  if (all && sum < limits.sum) fire('sum', 'WARN', 'SUM the ' + known + ' accounts together ' + sum + '% < ' + limits.sum + ' (' + parts.join(', ') + '): add an account or wait for a weekly reset');
  else if (all) clear('sum');

  for (const [email, r] of Object.entries(rows)) {
    if (r.fable === null) continue;
    if (r.fable < limits.fable && r.weekly > 0 && eligible(email, r) && !r.fableBlocked && servesFable(email)) fire('fable-' + email, 'WARN', email + ' Fable ' + r.fable + '% passed below ' + limits.fable + ' while the proxy serves Fable sessions from it');
    else if (r.fable >= limits.fable) clear('fable-' + email);
  }

  // An all-blocked row contributes no room. Only a verified zero weekly balance confirms depletion, not an unread account.
  const seats = Object.entries(rows).filter(([email, r]) => serving(r, state.held[email]));
  const drained = seats.length && seats.every(([, r]) => r.weekly === 0 && Date.parse(r.resetAt) > now.getTime());
  const observed = Object.fromEntries(seats.filter(([email, r]) => eligible(email, r) && points(r.weekly)).map(([email, r]) => [email, r.weekly]));
  state.hist = [...state.hist, { at: now.toISOString(), w: observed, ...(drained ? { drainedUntil: Math.min(...seats.map(([, r]) => Date.parse(r.resetAt))) } : {}) }].slice(-limits.history);
  const poolLeft = Object.values(observed).reduce((sum, w) => sum + w, 0);
  const back = [...state.hist].reverse().find((h) => now - Date.parse(h.at) >= 25 * 60000) ?? state.hist[0];
  let use30 = null;
  if (back !== state.hist.at(-1)) {
    const mins = (now - Date.parse(back.at)) / 60000;
    const fall = Object.entries(observed).reduce((sum, [email, w]) => sum + Math.max(0, (back.w[email] ?? w) - w), 0);
    if (mins >= 10) use30 = fall * 30 / mins;
  }
  if (use30 !== null && use30 > 0 && poolLeft < use30) {
    fire('reset-pool', 'WARN', 'POOL ' + poolLeft + '% left < ' + use30.toFixed(1) + '% used in 30 minutes: add an account or wait for a weekly reset');
  } else if (use30 !== null && poolLeft >= use30 * 2) clear('reset-pool');

  // Which accounts carried the load since the reading before.
  const prevHist = state.hist.length > 1 ? state.hist.at(-2) : null;
  const load = prevHist ? Object.entries(rows).filter(([e, r]) => typeof r.weekly === 'number' && typeof prevHist.w[e] === 'number' && prevHist.w[e] !== r.weekly).map(([e, r]) => e + ' ' + (r.weekly > prevHist.w[e] ? '+' : '') + (r.weekly - prevHist.w[e])).join(', ') : '';
  const cells = Object.entries(rows).map(([e, r]) => e + ' ' + (r.error ?? r.weekly + '%') + (r.fable === null ? '' : ' F' + r.fable) + ' ' + r.cpa + (state.held[e] ? ' held' : '')).join(' | ');
  const sumText = all ? String(sum) : known ? sum + '+?' : '?';
  const line = stamp(now) + ' ' + cells + ' | sum ' + sumText + ' | pool ' + poolLeft + (use30 === null ? '' : ' | 30-min use ' + use30.toFixed(1)) + (load ? ' | load ' + load : '') + ' | alerts ' + alerts.length;
  return { alerts, line, state, moves };
}

// The proxy's auth file of an account, or null; the proxy names each one <type>-<id>-<email>.json.
function authFile(authDir, email) {
  let names;
  try { names = fs.readdirSync(authDir); } catch { return null; }
  const name = names.find((f) => f.endsWith('-' + email + '.json'));
  return name ? path.join(authDir, name) : null;
}

const readAuth = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

// Whether the proxy serves Fable from an account: its auth file is enabled and excludes no Fable model.
function servesFable(authDir, email) {
  const file = authFile(authDir, email);
  if (!file) return false;
  const auth = readAuth(file);
  return !auth.disabled && !(auth.excluded_models ?? []).some((m) => /^claude-fable-/.test(m));
}

// An account's priority in the proxy's rotation: its auth file's, or null when the file sets none or is missing.
function priorityOf(authDir, email) {
  const file = authFile(authDir, email);
  return file ? (readAuth(file).priority ?? null) : null;
}

// Moves an account in the proxy's rotation through its auth file's priority alone (null takes the field out again), writing
// nothing when the file already says so; the proxy reloads a changed auth file. Every other field stays as the proxy wrote it, so
// the account is never turned off or signed out.
function setPriority(authDir, email, priority) {
  const file = authFile(authDir, email);
  if (!file) return 'not moved: no auth file';
  const auth = readAuth(file);
  if ((auth.priority ?? null) === priority) return 'already at priority ' + (priority ?? 'unset');
  if (priority === null) delete auth.priority;
  else auth.priority = priority;
  fs.writeFileSync(file + '.tmp', JSON.stringify(auth));
  fs.renameSync(file + '.tmp', file);
  return 'moved to priority ' + (priority ?? 'unset');
}

// The table the quota launcher prints, run from the launcher's own bytes after its #PS marker the way the launcher runs itself.
function readTable(launcher) {
  if (!fs.existsSync(launcher)) throw new Error('no quota launcher at ' + launcher + '; scripts/repair-quota-guard-task.ps1 installs it beside this script');
  const command = "$agenvQuotaGuard = $true; $s = [IO.File]::ReadAllText('" + launcher.replace(/'/g, "''") + "'); Invoke-Expression $s.Substring($s.LastIndexOf('#' + 'PS') + 3)";
  const args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', command];
  let r = spawnSync('pwsh', args, { encoding: 'utf8', windowsHide: true, timeout: 120000 });
  if (r.error?.code === 'ENOENT') r = spawnSync('powershell', args, { encoding: 'utf8', windowsHide: true, timeout: 120000 });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error('quota launcher exited without a reading (status ' + r.status + ')');
  return r.stdout;
}

function toast(title, body) {
  if (process.platform !== 'win32') return 'skipped: not Windows';
  const esc = (s) => s.replace(/[<>&'"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' })[c]);
  const script = [
    '[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] > $null',
    '[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] > $null',
    '$x = New-Object Windows.Data.Xml.Dom.XmlDocument',
    "$x.LoadXml('<toast><visual><binding template=\"ToastGeneric\"><text>" + esc(title).replace(/'/g, "''") + '</text><text>' + esc(body).replace(/'/g, "''") + "</text></binding></visual></toast>')",
    "[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe').Show([Windows.UI.Notifications.ToastNotification]::new($x))",
  ].join('; ');
  const r = spawnSync('powershell', ['-NoProfile', '-Command', script], { encoding: 'utf8', windowsHide: true, timeout: 30000 });
  return r.status === 0 ? 'shown' : 'failed: ' + (r.stderr ?? '').trim().slice(0, 120);
}

const USAGE = 'usage: node quota-guard.mjs [--dir <folder>] [--alerts <file>] [--auth-dir <folder>] [--keep <email>]... [--table <file>] [--no-toast] [--now <ISO time>]';

function main() {
  let values;
  try {
    ({ values } = parseArgs({ options: { dir: { type: 'string' }, alerts: { type: 'string' }, 'auth-dir': { type: 'string' }, keep: { type: 'string', multiple: true }, table: { type: 'string' }, 'no-toast': { type: 'boolean' }, now: { type: 'string' } } }));
  } catch (e) { console.error(e.message + '\n' + USAGE); return 2; }
  const here = path.dirname(fileURLToPath(import.meta.url));
  const dir = path.resolve(values.dir ?? here);
  const alertFile = path.resolve(values.alerts ?? path.join(dir, 'alerts.md'));
  const authDir = (values['auth-dir'] ?? '~/.cli-proxy-api').replace(/^~(?=$|[\\/])/, os.homedir());
  const now = values.now ? new Date(values.now) : new Date();
  if (Number.isNaN(now.getTime())) { console.error('--now takes an ISO time\n' + USAGE); return 2; }
  let rows = {};
  try { rows = parseTable(values.table ? fs.readFileSync(values.table, 'utf8') : readTable(path.join(here, 'cli-proxy-api-quota.cmd'))); }
  catch (e) {
    if (!(e instanceof Error)) throw e;
    console.error('quota table read failed: ' + (e.code ?? e.message));
  }
  const read = Object.keys(rows).length > 0;
  if (!read) console.error('quota table contained no account rows');
  fs.mkdirSync(dir, { recursive: true });
  const statePath = path.join(dir, 'state.json');
  const before = fs.existsSync(statePath) ? JSON.parse(fs.readFileSync(statePath, 'utf8')) : {};
  const priorities = Object.fromEntries(Object.keys(rows).map((email) => [email, priorityOf(authDir, email)]));
  const out = pass({ rows, state: before, now, servesFable: (email) => servesFable(authDir, email), keep: values.keep ?? [], priorities });
  const log = path.join(dir, 'quota-guard.log');
  fs.appendFileSync(log, out.line + '\n');
  if (out.alerts.length) fs.mkdirSync(path.dirname(alertFile), { recursive: true });
  for (const alert of out.alerts) {
    fs.appendFileSync(alertFile, '- ' + stamp(now) + ' ' + (values.table ? '[replay] ' : '') + alert + '\n');
    const shown = values['no-toast'] ? 'skipped' : toast('Claude quota ' + alert.split(' ')[0], alert.slice(alert.indexOf(' ') + 1));
    fs.appendFileSync(log, stamp(now) + ' toast ' + shown + '\n');
  }
  // A move that fails throws before the state is kept, so the next pass reads the hold as new and tries again.
  for (const move of out.moves) fs.appendFileSync(log, stamp(now) + ' ' + move.email + ' ' + setPriority(authDir, move.email, move.priority) + '\n');
  // agenv run reads this file between passes, so it is replaced whole.
  fs.writeFileSync(statePath + '.tmp', JSON.stringify(out.state, null, 1));
  fs.renameSync(statePath + '.tmp', statePath);
  console.log(out.line);
  return read ? 0 : 1;
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main();

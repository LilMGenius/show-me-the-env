#!/usr/bin/env node
// agenv hooks - the single entry point of hook repair. The plugin's own SessionStart and
// UserPromptSubmit hooks land here too, via launchers/hook-dispatch/run-hook.cmd -> run.mjs.
//
//   heal [host]    silent repair; --changed-only skips when no plugin's hooks
//                  changed since the last run (the near-free per-prompt guard),
//                  and runs in one hidden background worker so a prompt never
//                  waits on it (CASE-44);
//                  --announce speaks the result into the session (CASE-32)
//                  --announce-last speaks the last result at once and heals in
//                  the background worker, for a session that must not wait
//   status [host]  report, change nothing; --slow also starts each Codex
//                  hook's launcher with a no-op and names the hooks whose
//                  start spends half their timeout (CASE-50)
//   patch [host]   report, repair what is not healthy, prove the result;
//                  --slow measures the launchers on the resulting host
//   dispatch on|off|status  have one hook server run Codex's plugin hooks
//                  instead of a shell per hook, or give them back
//
// Progress goes to stderr, never stdout: a UserPromptSubmit hook's stdout is
// injected into the model's context. `status`, `patch`, and an announced heal
// are the exceptions - a person asked for the first two, and the third is a
// session-start hook, whose stdout both hosts inject into the session as it
// stands (CASE-32).

import { fileURLToPath } from 'node:url';
import { isWindows } from './env.mjs';
import { HOSTS } from './hosts.mjs';
import { codexOutcomes, codexUpkeep, dispatcherIsOn, dispatchVerb, lastOutcomes, watchCodex, watchServer } from './codex-upkeep.mjs';
import { adoptBackground, finishBackground, healInBackground, recordReport } from './background-heal.mjs';
import { heal, inspect, lastHeal, observePluginRoots } from './heal.mjs';
import { slowHooks, slowReport } from './status.mjs';
import { signingReport, watchSigning } from './signing-agent.mjs';
import { watchRoots } from './watch.mjs';

const USAGE = 'usage: agenv hooks [heal|status|patch|watch] [claude|codex] [--changed-only] [--announce|--announce-last] [--slow]\n       agenv hooks dispatch on|off|status';
// The flag the per-prompt guard starts its worker with (CASE-44).
const BACKGROUND = '--in-background';

const args = process.argv.slice(2);
const flags = new Set(args.filter((a) => a.startsWith('--')));
const words = args.filter((a) => !a.startsWith('--'));
const dispatch = words[0] === 'dispatch' ? words[1] ?? 'status' : null;
const command = ['heal', 'status', 'patch', 'watch'].includes(words[0]) ? words.shift() : 'heal';
const hostIds = words.length && !dispatch ? words : Object.keys(HOSTS);

if (hostIds.some((id) => !HOSTS[id]) || (dispatch && !['on', 'off', 'status'].includes(dispatch))) {
  console.error(USAGE);
  process.exit(2);
}

if (!isWindows()) {
  // Hooks run natively on macOS and Linux. Nothing to repair is not an error.
  console.error('agenv hooks: not Windows - your plugin hooks already run natively here.');
  process.exit(0);
}

if (dispatch) {
  try {
    for (const line of await dispatchVerb(dispatch)) console.log('agenv hooks: ' + line);
  } catch (error) {
    console.error('agenv hooks: the dispatcher was left as it was - ' + error.message);
    process.exitCode = 1;
  }
} else if (command === 'watch') await runWatch();
else if (command === 'heal' && flags.has('--announce-last')) {
  for (const id of hostIds) console.log(lastAnnouncement(id));
  healInBackground(hostIds, fileURLToPath(import.meta.url), BACKGROUND, []);
} else if (command === 'heal' && flags.has('--changed-only') && !flags.has('--announce') && !flags.has(BACKGROUND)) {
  healInBackground(hostIds, fileURLToPath(import.meta.url), BACKGROUND);
} else if (command === 'heal') await runHeal(flags.has('--announce'), flags.has(BACKGROUND));
else {
  const reports = [];
  for (const id of hostIds) reports.push((command === 'patch' ? patchHost(id) : statusOf(id)) + (id === 'codex' ? '\n\n  ' + (await codexOutcomes()).join('\n  ') : ''));
  const signing = command === 'status' ? await signingReport().catch((error) => ({ ok: false, line: 'signing: the gpg-agent could not be looked at - ' + error.message })) : null;
  if (signing) reports.push(signing.line);
  console.log(reports.join('\n\n'));
  process.exit(0);
}

async function runWatch() {
  const { isMainThread, parentPort } = await import('node:worker_threads');
  if (isMainThread) {
    const { followWatcher, readWatchInstall, WATCH_INSTALL_FILE } = await import('./watch-install.mjs');
    const install = readWatchInstall(new URL('../../' + WATCH_INSTALL_FILE, import.meta.url));
    if (install) {
      followWatcher(new URL(import.meta.url), install, install.hosts ?? hostIds);
      return;
    }
  }
  const close = [...hostIds.map((id) => watchRoots(HOSTS[id])), watchSigning()];
  if (hostIds.includes('codex')) close.push(watchCodex(), watchServer());
  parentPort?.once('message', () => {
    for (const stop of close) stop();
    parentPort.close();
  });
}

async function runHeal(announce, background) {
  // A surviving SessionStart can restore the other host even when its own
  // hook command no longer exists or the host has not dispatched it yet.
  if (announce) for (const fix of observePluginRoots(hostIds)) console.log('agenv hooks: ' + fix);
  if (background) adoptBackground(hostIds);
  for (const id of hostIds) {
    const lines = [];
    let checked = false;
    try {
      const result = heal(id, { changedOnly: flags.has('--changed-only') });
      checked = Boolean(result);
      if (result) {
        lines.push(...summarize(result));
        if (announce) lines.unshift(announcement(result));
      }
    } catch (e) {
      // One broken host must not take the session down with it.
      const line = 'agenv hooks: ' + HOSTS[id].label + ' repair failed - ' + e.message;
      if (background) lines.push(line);
      else console.error(line);
    }
    // Starting Codex's app server costs seconds, so a prompt that found nothing changed never does (CASE-26), nor does a session
    // start that waits for this. A heal run by hand does once the dispatcher is on, since that is what a person expects it to repair.
    if (id === 'codex' && (background ? checked : !announce && dispatcherIsOn())) {
      try {
        lines.push(...(await codexUpkeep()).map((line) => 'agenv hooks: ' + line));
      } catch (e) {
        lines.push('agenv hooks: Codex settings were left as they were - ' + e.message);
      }
    }
    if (background) finishBackground(HOSTS[id], lines);
    else {
      for (const line of lines) (announce ? console.log : console.error)(line);
      if (!announce) recordReport(HOSTS[id], lines);
    }
  }
}

// One line a person can read at session start. A silent happy path is
// indistinguishable from a hook the host never dispatched, and the run log
// cannot separate them either, since a manual repair writes the same line
// (CASE-32). Said once per session, never per prompt.
function announcement({ host, unread, scanned, patched, issues, fixes }) {
  if (unread) return 'agenv hooks: ' + host.label + ' - plugin list unread, no hook file checked; the next prompt tries again';
  return 'agenv hooks: ' + host.label + ' - ' + scanned + ' hook file(s) checked, '
    + patched.length + ' repaired, ' + Math.max(issues.length - fixes.length, 0) + ' issue(s) open';
}

// The same line from the last heal on record, with how its hooks actually ended: healthy hook files said "0 issues" through a
// day of timeouts.
function lastAnnouncement(id) {
  const last = lastHeal(id);
  const files = !last ? 'no check on record yet' : last.plugins === 'unread' ? 'plugin list unread at the last check'
    : (last.plugins ?? '?') + ' hook file(s) checked ' + Math.round((Date.now() - last.at) / 60000) + ' min ago, ' + (last.issues ?? '?') + ' issue(s) in them';
  return 'agenv hooks: ' + HOSTS[id].label + ' - ' + files + (id === 'codex' ? '; ' + lastOutcomes() : '') + '; checking again in the background';
}

function summarize({ host, patched, failed, settings, issues, fixes }) {
  const lines = [];
  for (const p of patched) lines.push('agenv hooks: patched ' + p.plugin.id + ' (' + p.hooks.join(', ') + ')');
  for (const f of failed) lines.push('agenv hooks: could not patch ' + f.plugin.id + ' - ' + f.error);
  const repaired = settings.filter((s) => !s.manual);
  if (repaired.length) lines.push('agenv hooks: repaired ' + repaired.length + ' hook command(s) in ' + host.label + ' settings');
  for (const s of settings.filter((s) => s.manual)) lines.push('agenv hooks: ' + s.type + ' in ' + s.path + ' - ' + s.to);
  lines.push(...retrustNotes(settings).map((note) => 'agenv hooks: ' + note));
  for (const f of fixes) lines.push('agenv hooks: ' + f);
  if (patched.length || fixes.length) {
    lines.push('agenv hooks: repairs are on disk - run /reload-plugins to apply them to this session.');
  }
  const unresolved = issues.length - fixes.length;
  if (unresolved > 0) lines.push('agenv hooks: ' + unresolved + ' issue(s) need attention - run /agenv:patch');
  return lines;
}

// One verb, because nobody inspects hooks for their own sake: a healthy host
// leaves nothing to decide and a broken one was always going to be repaired,
// so splitting the two only asks the user which one they needed (CASE-30).
function patchHost(id) {
  const before = inspect(id);
  if (healthy(before)) return statusOf(id, before);

  try {
    heal(id);
  } catch (e) {
    return report(before) + pastVacancies(before) + '\n\n  repair failed - ' + e.message;
  }

  const after = inspect(id);
  return report(before) + '\n\n' + statusOf(id, after, 'after repair')
    + (healthy(after) ? '\n  repairs are on disk - run /reload-plugins to apply them to this session.' : '\n  some hook issues remain after repair.')
    + retrustNotes(before.settings).map((note) => '\n  ' + note).join('');
}

// Every function below is a declaration, not a const: the dispatch above runs
// before this point in the module, and only declarations are hoisted.

// A repaired user hooks file has a new hash, and Codex skips an untrusted hook
// without a word (CASE-33), so the person is told where to trust it again.
function retrustNotes(settings) {
  return [...new Set(settings.filter((s) => s.retrust).map((s) => s.retrust))]
    .map((file) => file + ' changed, so Codex skips its hooks until you trust them again in /hooks');
}

function statusOf(id, state = inspect(id), label) {
  const slow = flags.has('--slow') && id === 'codex' ? slowReport(slowHooks(state.host, state.plugins)) : '';
  return report(state, label) + pastVacancies(state) + slow + heartbeat(state);
}

// A root an open session runs from and cannot find is a broken session, even
// though no hook file is wrong (CASE-36). A restored one is working, and is
// listed so a person can see why a version directory holds only links.
function brokenRoots(roots = []) {
  return roots.filter((r) => r.state !== 'restored');
}

function healthy({ unread, incompatible, issues, settings, roots, skills = [] }) {
  return !unread && !incompatible.length && !issues.length && !settings.length && !brokenRoots(roots).length && !skills.length;
}

function rootName(r) {
  return r.plugin + '/' + r.version + ' (' + r.marketplace + ')';
}

function rootDetail(r) {
  if (r.state === 'shadowing') {
    return 'ranks above the installed ' + r.currentVersion + ', so Codex loads it and finds no plugin there';
  }
  if (r.state === 'lapsed') return 'retired, and no running process could still use it';
  if (r.state === 'backup') return 'a copy at the name of a temporary backup the host makes while it swaps versions';
  if (r.state === 'outdated') return 'a restored copy of a version no longer installed; ' + r.currentVersion + ' is installed';
  return (r.state === 'missing' ? 'removed' : 'emptied') + ' while a session may still run from it; '
    + r.currentVersion + ' is installed';
}

function report({ host, unread, plugins, incompatible, issues, settings, roots = [], skills = [] }, heading) {
  const title = '# ' + host.label + (heading ? ' ' + heading : '')
    + ' - ' + plugins.length + ' hook file(s) scanned';
  const lines = [title];

  // The label column is measured, not guessed: a fixed width silently ran the
  // longest issue types into the plugin name beside them.
  const rows = [
    // A host CLI that gave no plugin list left every hook file unchecked (CASE-44).
    ...(unread ? [['unread list', host.label + ' plugin list', 'the host CLI gave no plugin list, so no hook file was checked']] : []),
    ...incompatible.map((i) => ['incompatible', i.id + '  [' + i.event + ']', i.command]),
    ...issues.map((i) => [i.type, i.plugin, i.detail]),
    ...settings.map((s) => [s.type, s.path, s.to]),
    ...brokenRoots(roots).map((r) => [r.state + ' root', rootName(r), rootDetail(r)]),
    // A skill folder an open session listed and cannot read (CASE-37).
    ...skills.map((s) => [s.state + ' skill', s.name, 'listed by open sessions; installed at ' + s.source.replace(/\\/g, '/')]),
  ];
  const info = roots.filter((r) => r.state === 'restored')
    .map((r) => ['restored root', rootName(r), r.original ? 'original bundle for sessions still running from it'
      : 'a copy of ' + r.currentVersion + ' for the sessions still running from it']);
  const width = Math.max(0, ...[...rows, ...info].map(([type]) => type.length));
  const line = ([type, subject, detail]) => '  ' + type.padEnd(width) + '  ' + subject + '  ' + detail;
  lines.push(...rows.map(line));
  if (!rows.length) lines.push('  healthy - every hook is Windows-compatible');
  lines.push(...info.map(line));
  return lines.join('\n');
}

// The happy path is silent, so the run log is the only way to tell a healthy
// host apart from a hook that never dispatched at all (CASE-25).
function heartbeat({ log }) {
  return '\n\n  last runs:\n'
    + (log.length ? log.map((l) => '    ' + l) : ['    (never run)']).join('\n');
}

// A root the watcher put back is healthy now, yet every hook a session ran
// from it while it was gone failed, and Codex keeps no record of that run; a
// healthy report alone hid an 18-second gap of them (CASE-46). The exit codes
// are those of a script that does not exist, measured on Windows.
function pastVacancies({ vacancies = [] }) {
  if (!vacancies.length) return '';
  const name = (v) => v.root + ' (' + v.marketplace + ')';
  const width = Math.max(...vacancies.map((v) => name(v).length));
  return '\n\n  vacant roots in the last 24 hours, from root-watch.log:\n'
    + vacancies.map((v) => '    ' + name(v).padEnd(width) + '  found gone ' + localTime(v.foundGone)
      + ', back ' + (v.ms / 1000).toFixed(1) + ' s later' + (v.how ? ', ' + v.how : '')
      + (v.started === undefined ? '' : '; its restore started after ' + (v.started / 1000).toFixed(1) + ' s'
        + (v.checked === undefined ? '' : ', began placing after ' + (v.checked / 1000).toFixed(1) + ' s')
        + ' and was checked after ' + (v.confirmed / 1000).toFixed(1) + ' s')).join('\n')
    + '\n  a hook run from one of them before it was back failed: Windows PowerShell -File exits -196608, node exits 1, pwsh 7 exits 64';
}

function localTime(ms) {
  const at = new Date(ms);
  const two = (n) => String(n).padStart(2, '0');
  const offset = -at.getTimezoneOffset();
  return at.getFullYear() + '-' + two(at.getMonth() + 1) + '-' + two(at.getDate()) + ' '
    + two(at.getHours()) + ':' + two(at.getMinutes()) + ':' + two(at.getSeconds()) + ' '
    + (offset < 0 ? '-' : '+') + two(Math.floor(Math.abs(offset) / 60)) + ':' + two(Math.abs(offset) % 60);
}

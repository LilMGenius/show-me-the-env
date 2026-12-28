// Orchestration: the one code path every surface goes through - the plugin's
// own hooks, the CLI, and the slash commands.
//
// Two rules govern this file. It prints nothing itself: a UserPromptSubmit
// hook's stdout is injected into the model's context, so progress chatter
// would silently poison every prompt. The one place that is a feature rather
// than a hazard is session start, and only the CLI decides that, from
// --announce (CASE-32). And an environmental failure degrades to a no-op
// rather than breaking the session it exists to protect.

import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { HOME, newestMtime, readJson, writeJson, writeText } from './env.mjs';
import { ensureWindowGuard } from './window-guard-install.mjs';
import { HOSTS } from './hosts.mjs';
import { findIncompatible, patchAll } from './patch.mjs';
import { migrateStateDir } from './retired.mjs';
import { fixSettings, fixUserHooks } from './settings.mjs';
import { FOUND_GONE, installedEngine, RESTORED_BY, restoreStaleRoots, STAGES, staleRoots } from './stale.mjs';
import { recordSkills, restoreSkills, staleSkills } from './skills.mjs';
import { verify } from './verify.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const TEMPLATE_CMD = join(ROOT, 'hook-dispatch/run-hook.cmd');

const stateFile = (host, name) => join(host.stateDir, name);
const WATCH_LOG = 'root-watch.log';

// Every skills root either host lists: a skill one host lost is linked to its
// install in any of them (CASE-37).
const SKILL_SOURCES = [...new Set(Object.values(HOSTS).flatMap((h) => h.skillRoots || []))];

function pointAtInstall(host, root) {
  if (!root || !existsSync(join(root, 'src/hooks/cli.mjs'))) return;
  const file = stateFile(host, 'root');
  const value = root.replace(/\\/g, '/') + '\n';
  try {
    try { if (readFileSync(file, 'utf8') === value) return; } catch { /* first write */ }
    mkdirSync(host.stateDir, { recursive: true });
    const tmp = file + '.' + process.pid;
    writeText(tmp, value);
    renameSync(tmp, file);
  } catch { /* a pointer is best effort; the npm CLI is also available */ }
}

// A machine that ran the earlier release has its state under the earlier folder name; it moves whole
// the first time anything here reads or writes the state.
function keepState(host) {
  try { migrateStateDir(host.stateDir); } catch { /* the state stays where it was; the next run retries */ }
}

// Filesystem-only: an observer outside the plugin cache can put back hooks
// that cannot dispatch their own repair. No host CLI, settings, or hook trust.
function maintainPluginRoots(host, { from = null, ...options } = {}) {
  keepState(host);
  const fixes = restoreStaleRoots(host, options);
  pointAtInstall(host, installedEngine(host) ?? from);
  return fixes;
}

export function observePluginRoots(except = []) {
  return Object.values(HOSTS).filter((host) => !except.includes(host.id)).flatMap((host) => {
    try {
      return installedEngine(host) ? maintainPluginRoots(host).lines : [];
    } catch (e) {
      return [host.label + ' root repair failed - ' + e.message];
    }
  });
}

// Proof-of-run on disk. The happy path is silent, so without this a healthy
// run, a run killed by the session-start timeout, and a hook that never
// dispatched at all are indistinguishable. Kept to the last 50 lines, or as many as `keep`.
function record(host, fields, name = 'last-run.log', keep = 50) {
  try {
    mkdirSync(host.stateDir, { recursive: true });
    const log = stateFile(host, name);
    const stamp = new Date().toISOString().replace(/\.\d+Z$/, '');
    const line = [stamp, ...Object.entries(fields).map(([k, v]) => k + '=' + v)].join('\t');
    appendFileSync(log, line + '\n');

    const lines = readFileSync(log, 'utf8').split('\n').filter(Boolean);
    if (lines.length > keep) writeFileSync(log, lines.slice(-keep).join('\n') + '\n');
  } catch { /* never fail a session over telemetry */ }
}

// Each repair is logged as it lands, so the log shows when every root came
// back; `watching` follows the first scan, which install-watch reads as proof
// that the watcher scanned once. One update can restore dozens of roots
// (45 agenv versions on 2026-12-13), and status reads a day of them back, so
// the log keeps 1,000 lines.
//
// The first scan after an update can take long (49 s on the leader, capturing
// the new bundles and their spares), so the watcher writes `starting` as it
// begins and again every few seconds between the steps of that scan, and
// install-watch tells a slow start from one that stopped (CASE-49).
const STARTING_EVERY_MS = 5_000;

export function watchPass(host, { starting, processes, changed, capture = true, dispose }) {
  let said = 0;
  const say = (fields) => {
    record(host, { pid: process.pid, ...fields }, WATCH_LOG, 1000);
    said = Date.now();
  };
  const progress = starting ? () => { if (Date.now() - said >= STARTING_EVERY_MS) say({ state: 'starting' }); } : undefined;
  if (starting) say({ state: 'starting' });
  const result = maintainPluginRoots(host, { capture, reap: Boolean(processes), processes, changed, progress, dispose, onLine: (line) => say({ event: line }) });
  if (starting) say({ state: 'watching' });
  return result;
}

// Every hook a session ran from a root while the root was vacant failed, and
// Codex keeps no record of those runs, so once the watcher has put the root
// back its own restore lines are all that tells of the gap (CASE-46). One entry
// per vacant root restored in the last 24 hours: when the scan found it gone,
// how many milliseconds later it was back, and from what when the line says. A
// line also carries when its root was found gone and when its restore started
// and was checked (CASE-48); one written before then is dated back from the
// time it was logged, which a line a restore thread finished late puts too late.
const VACANCY_WINDOW_MS = 24 * 60 * 60 * 1000;
const VACANCY = new RegExp('^(\\d{4}-\\d\\d-\\d\\dT\\d\\d:\\d\\d:\\d\\d)\\tpid=\\d+\\tevent='
  + '(?:restored original plugin bundle|restored removed root|recopied) (\\S+) .*\\(([^()]+)\\), (\\d+)' + FOUND_GONE
  + '(?:, (' + Object.values(RESTORED_BY).join('|') + '))?(?:' + STAGES + ')?$');

function readVacancies(host, now = Date.now()) {
  let text;
  try { text = readFileSync(stateFile(host, WATCH_LOG), 'utf8'); } catch { return []; }
  return text.split('\n').flatMap((line) => {
    const match = line.trimEnd().match(VACANCY);
    const back = match && Date.parse(match[1] + 'Z');
    if (!match || !(now - back < VACANCY_WINDOW_MS)) return [];
    const ms = Number(match[4]);
    const found = Date.parse(match[6]);
    return [{ root: match[2], marketplace: match[3], foundGone: Number.isFinite(found) ? found : back - ms, ms, how: match[5],
      started: match[7] && Number(match[7]), checked: match[8] && Number(match[8]), confirmed: match[10] && Number(match[10]) }];
  });
}

// Can this run be skipped? A plugin update reinstalls hooks.json in its
// unpatched form (CASE-13) after SessionStart has already fired, so the
// per-prompt guard is what re-heals mid-session (CASE-26).
//
// The guard must not enumerate: listing Codex plugins costs a subprocess plus a
// manifest read per plugin, far too much to pay on every prompt. So each full
// run records what it watched, and the guard only stats that list:
//
//   every hooks.json seen  - an update rewriting one moves its mtime
//   their parent dirs      - a hook file added or removed moves the dir's
//   the host registry      - a plugin installed, removed, or enabled moves it
//
// Anything newer than the stamp means there may be work, and only then is the
// real scan run. A false positive costs one full heal; there is no false
// negative, since nothing can change a hooks.json without moving one of these.
const watchList = (host, plugins) =>
  [...new Set([...host.registry, ...plugins.flatMap((p) => [p.hooksFile, dirname(p.hooksFile)])])];

function unchanged(host) {
  const stamp = newestMtime([stateFile(host, 'stamp')]);
  const watched = readJson(stateFile(host, 'seen.json'));
  if (!stamp || !watched.ok || !Array.isArray(watched.data)) return false;
  return newestMtime(watched.data) <= stamp;
}

// The stamp is written last, after every hooks.json this run rewrote, so a
// repair never re-triggers itself on the next prompt.
const commit = (host, plugins) => {
  try {
    mkdirSync(host.stateDir, { recursive: true });
    writeJson(stateFile(host, 'seen.json'), watchList(host, plugins));
    writeFileSync(stateFile(host, 'stamp'), '');
  } catch { /* best effort */ }
};

function pluginReaders(host) {
  let catalog;
  const readCatalog = () => {
    if (catalog === undefined) catalog = host.listCatalog?.();
    return catalog;
  };
  return {
    hooks: () => host.listPlugins(readCatalog()),
    skills: host.pluginSkills ? () => host.pluginSkills(readCatalog()) : undefined,
  };
}

// Scan, patch, and verify one host. Returns a summary; prints nothing.
export function heal(hostId, { changedOnly = false } = {}) {
  const host = HOSTS[hostId];
  const started = Date.now();
  // Before the guard: an upgrade run by another process moves nothing the
  // guard watches. A prompt can restore roots, but only full passes consult
  // the process table to retire them (CASE-36).
  const roots = maintainPluginRoots(host, { from: ROOT, reap: !changedOnly });
  const readers = pluginReaders(host);
  const skills = restoreSkills(host, SKILL_SOURCES, started, readers.skills);
  const repairs = [...roots.lines, ...skills];
  const restored = roots.restored + skills.length;
  recordSkills(host);
  if (changedOnly && unchanged(host)) {
    if (!repairs.length) return null;
    record(host, { dur: (Date.now() - started) + 'ms', restored });
    return { host, scanned: 0, patched: [], failed: [], settings: [], issues: [], fixes: repairs };
  }

  const plugins = readers.hooks();
  if (!plugins) {
    // No list was read (CASE-44): the watch list and stamp stay, so the next
    // prompt's guard tries the scan again.
    record(host, { dur: (Date.now() - started) + 'ms', plugins: 'unread', restored });
    return { host, unread: true, scanned: 0, patched: [], settings: [], issues: [], fixes: repairs,
      failed: [{ plugin: { id: host.label + ' plugin list' }, error: 'the host CLI gave no plugin list; the next prompt tries again' }] };
  }
  const { patched, failed } = patchAll(host, TEMPLATE_CMD, plugins);
  const settings = [...fixSettings(host.settingsFile, { fix: true }), ...fixUserHooks(host, { fix: true })];
  // The window guard runs as a Codex user hook, since a plugin hook's approval dies with every release.
  if (host.userHooksFile) {
    try { settings.push(...ensureWindowGuard({ home: HOME, source: join(ROOT, 'src/hooks/window-guard.mjs') }).map((c) => ({ ...c, to: c.path }))); } catch { /* best effort, like the rest of heal */ }
  }
  const { issues, fixes } = verify(host, { fix: true, templateCmd: TEMPLATE_CMD, plugins });
  fixes.push(...repairs);

  commit(host, plugins);
  record(host, {
    dur: (Date.now() - started) + 'ms',
    plugins: plugins.length,
    patched: patched.length,
    settings: settings.filter((s) => !s.manual).length,
    fixed: fixes.length,
    issues: issues.length,
    restored,
  });

  return { host, scanned: plugins.length, patched, failed, settings, issues, fixes };
}

// Report without touching anything.
export function inspect(hostId) {
  const host = HOSTS[hostId];
  keepState(host);
  // An unread list checked no hook file, so it is reported as unread rather than healthy (CASE-44).
  const readers = pluginReaders(host);
  const listed = readers.hooks();
  const plugins = listed ?? [];
  return {
    host,
    unread: !listed,
    plugins,
    incompatible: findIncompatible(host, plugins),
    issues: verify(host, { templateCmd: TEMPLATE_CMD, plugins }).issues,
    settings: [...fixSettings(host.settingsFile), ...fixUserHooks(host)],
    roots: staleRoots(host),
    skills: staleSkills(host, SKILL_SOURCES, Date.now(), readers.skills),
    log: readLog(host),
    vacancies: readVacancies(host),
  };
}

// The last heal on record, as its fields, or null when none ran.
export function lastHeal(hostId) {
  const [line] = readLog(HOSTS[hostId], 1);
  if (!line) return null;
  const [at, ...fields] = line.split('\t');
  return { at: Date.parse(at + 'Z'), ...Object.fromEntries(fields.map((field) => field.split('='))) };
}

function readLog(host, lines = 5) {
  try {
    return readFileSync(stateFile(host, 'last-run.log'), 'utf8').trim().split('\n').slice(-lines);
  } catch {
    return [];
  }
}

// The per-prompt guard returns before its heal does (CASE-44). A host kills a
// UserPromptSubmit hook at its timeout (20 s for Codex) whatever it waits on,
// and the heal can wait on a host CLI (`codex plugin list` hung 30 s on its
// remote catalogue request) or copy whole plugin roots (32 s measured). So the
// guard claims each host's lock, starts one hidden detached worker for the
// hosts it claimed, and exits; a prompt that finds a live lock starts nothing.
// The worker's report goes to last-heal.txt, since a host drops this hook's
// stderr anyway (CASE-32).
const LOCK = 'heal.lock';
// A lock older than this is a dead worker's even if its pid was reused: ten
// minutes is about twenty times the longest heal on record (32.4 s).
const LOCK_STALE_MS = 10 * 60 * 1000;
// A lock this young may still name the prompt that started the worker, which
// has exited by design, until the worker writes its own pid: thirty seconds is
// ten times the slowest node start measured on a loaded machine (about 3 s).
const LOCK_HANDOFF_MS = 30 * 1000;

function lockIsStale(file) {
  let pid, age;
  try {
    pid = Number(readFileSync(file, 'utf8'));
    age = Date.now() - statSync(file).mtimeMs;
  } catch {
    return true;
  }
  if (age > LOCK_STALE_MS) return true;
  if (age < LOCK_HANDOFF_MS || !(pid > 0)) return false;
  try {
    process.kill(pid, 0);
    return false;
  } catch (e) {
    return e.code === 'ESRCH';
  }
}

function claim(host) {
  const file = stateFile(host, LOCK);
  try { mkdirSync(host.stateDir, { recursive: true }); } catch { return false; }
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      writeFileSync(file, String(process.pid), { flag: 'wx' });
      return true;
    } catch (e) {
      if (e.code !== 'EEXIST' || !lockIsStale(file)) return false;
      try { unlinkSync(file); } catch { /* another prompt took it over first */ }
    }
  }
  return false;
}

function release(host, pid) {
  const file = stateFile(host, LOCK);
  try { if (Number(readFileSync(file, 'utf8')) === pid) unlinkSync(file); } catch { /* already gone */ }
}

export function healInBackground(hostIds, cli, flag, flags = ['--changed-only']) {
  const claimed = hostIds.filter((id) => claim(HOSTS[id]));
  if (!claimed.length) return null;
  let child;
  try {
    child = spawn(process.execPath, [cli, 'heal', ...claimed, ...flags, flag], {
      detached: true, stdio: 'ignore', windowsHide: true,
    });
    child.on('error', () => {});
    child.unref();
  } catch {
    child = null;
  }
  if (!child?.pid) for (const id of claimed) release(HOSTS[id], process.pid);
  return child?.pid ?? null;
}

// The worker takes over the locks the prompt claimed for it, and at the end of
// each host leaves its report and lets the lock go.
export function adoptBackground(hostIds) {
  for (const id of hostIds) {
    try { writeFileSync(stateFile(HOSTS[id], LOCK), String(process.pid)); } catch { /* the heal runs regardless */ }
  }
}

// What the last repair said, under its own time, and empty when it had nothing to say.
export function recordReport(host, lines) {
  const dated = lines.length ? ['agenv hooks: report of ' + new Date().toISOString(), ...lines] : [];
  try { writeText(stateFile(host, 'last-heal.txt'), dated.map((l) => l + '\n').join('')); } catch { /* best effort */ }
}

export function finishBackground(host, lines) {
  recordReport(host, lines);
  release(host, process.pid);
}

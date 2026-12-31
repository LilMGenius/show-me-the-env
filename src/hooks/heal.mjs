// Orchestration: the one code path every surface goes through - the plugin's
// own hooks, the CLI, and the slash commands.
//
// Two rules govern this file. It prints nothing itself: a UserPromptSubmit
// hook's stdout is injected into the model's context, so progress chatter
// would silently poison every prompt. The one place that is a feature rather
// than a hazard is session start, and only the CLI decides that, from
// --announce (CASE-32). And an environmental failure degrades to a no-op
// rather than breaking the session it exists to protect.

import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { HOME, newestMtime, readJson, writeJson, writeText } from './env.mjs';
import { ensureWindowGuard } from './window-guard-install.mjs';
import { HOSTS } from './hosts.mjs';
import { findIncompatible, patchAll } from './patch.mjs';
import { installedEngine } from './plugin-cache.mjs';
import { migrateStateDir } from './retired.mjs';
import { readVacancies, WATCH_LOG } from './root-log.mjs';
import { staleRoots } from './root-plan.mjs';
import { fixSettings, fixUserHooks } from './settings.mjs';
import { restoreStaleRoots } from './stale.mjs';
import { recordSkills, restoreSkills, staleSkills } from './skills.mjs';
import { verify } from './verify.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const TEMPLATE_CMD = join(ROOT, 'hook-dispatch/run-hook.cmd');

const stateFile = (host, name) => join(host.stateDir, name);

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

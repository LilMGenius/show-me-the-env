// What the background repair does for Codex beyond hook files: it moves notify and node_repl to the installed app, restores
// LazyCodex's comment checker after an upgrade Codex made on its own, keeps the dispatcher in step with plugin updates and approvals
// once a person turned it on, and counts the hook runs that failed in the last day.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, normalize } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { HOME, readJson } from './env.mjs';
import { HOSTS } from './hosts.mjs';
import { openCodex } from './dispatch-codex.mjs';
import { askServer, ensureServing, readServing } from './dispatch-serving.mjs';
import { readRecord, syncDispatch, turnOffDispatch } from './dispatch-switch.mjs';
import { waitingHooks } from './dispatch-waiting.mjs';
import { recordReport } from './background-heal.mjs';
import { failedRuns, outcomeLines, readOutcomes } from './outcomes.mjs';
import { repairAppPaths } from './notify.mjs';
import { compareVersions } from './versions.mjs';
import { readWatchInstall, WATCH_INSTALL_FILE } from './watch-install.mjs';

const APP_FILE = /[A-Za-z]:\\{1,2}Program Files\\{1,2}WindowsApps\\{1,2}[^'"\r\n;]+/g;

const codexHome = normalize(join(HOME, '.codex'));
const outcomesFile = join(codexHome, 'agenv-hooks/last-outcomes.json');
// One path no release changes, since the server that runs is replaced by what is written there.
const serverFile = join(HOME, '.local/share/show-me-the-env/hook-dispatch/server.mjs');
const options = (codex) => ({
  codexHome, codex,
  source: fileURLToPath(new URL('../../hook-dispatch/server.mjs', import.meta.url)),
  serverFile,
});

export async function codexUpkeep() {
  // Counted before anything is repaired, so a repair that fails leaves no old count for the next session start to say.
  const outcomes = await readOutcomes(codexHome);
  mkdirSync(dirname(outcomesFile), { recursive: true });
  writeFileSync(outcomesFile, JSON.stringify({ at: Date.now(), failed: failedRuns(outcomes) }));
  const lines = [];
  const codex = await openCodex(codexHome);
  try {
    const moved = await repairAppPaths(codex);
    if (moved) lines.push(moved);
    if (readRecord(codexHome)) lines.push(...(await syncDispatch(options(codex))).lines);
  } finally {
    codex.close();
  }
  try {
    const checker = await repairChecker();
    if (checker) lines.push(checker);
  } catch (error) {
    lines.push('the LazyCodex comment checker was not repaired - ' + error.message);
  }
  return lines;
}

// The adapter beside this file, or, in the watch task's pinned copy that ships src/hooks alone, the one in the package that
// registered the task.
async function repairChecker() {
  const source = readWatchInstall(new URL('../../' + WATCH_INSTALL_FILE, import.meta.url))?.source;
  for (const root of [new URL('../../', import.meta.url), ...(source ? [pathToFileURL(source + '/')] : [])]) {
    const file = new URL('adapters/lazycodex/adapter.mjs', root);
    if (!existsSync(file)) continue;
    const { repairInstalledChecker } = await import(file.href);
    if (repairInstalledChecker) return repairInstalledChecker({ env: process.env, home: HOME, platform: process.platform, arch: process.arch, cwd: HOME });
  }
  return null;
}

export const dispatcherIsOn = () => Boolean(readRecord(codexHome));

// Replaces the last report, so a line about approvals does not outlive the state it describes.
function report(lines) {
  recordReport(HOSTS.codex, lines.map((line) => 'agenv hooks: ' + line));
  return lines;
}

// The cheap read between repairs: paths in Codex's settings that an app update moved, a LazyCodex upgrade that left no checker
// package, and hooks the dispatcher gave back that a person has approved since.
export function codexDrift({ config = HOSTS.codex.registry[0], cache = HOSTS.codex.cacheDir } = {}) {
  const read = (file) => { try { return readFileSync(file, 'utf8'); } catch (error) { if (error.code === 'ENOENT') return ''; throw error; } };
  const toml = read(config);
  const drift = (toml.match(APP_FILE) ?? []).map((path) => path.replaceAll('\\\\', '\\').trim()).filter((path) => !existsSync(path));
  const omo = join(cache, 'sisyphuslabs/omo');
  const latest = existsSync(omo) && readdirSync(omo).sort(compareVersions).at(-1);
  const component = latest && join(omo, latest, 'components/comment-checker');
  if (component && existsSync(component) && !resolvesChecker(component)) drift.push(component);
  const waiting = readRecord(dirname(config)) && waitingHooks(dirname(config), toml);
  if (waiting) drift.push(waiting);
  return drift;
}

// Whether LazyCodex's hook would find the checker package, by Node's own lookup from the hook entry, parent folders included.
function resolvesChecker(component) {
  try { return existsSync(createRequire(join(component, 'dist/cli.js')).resolve('@code-yeongyu/comment-checker/package.json')); }
  catch (error) {
    if (error.code === 'MODULE_NOT_FOUND') return false;
    throw error;
  }
}

// Codex updates its app and plugins on its own and no agenv command runs then, so the watcher looks every minute (the interval
// it already reaps on) and repairs what drifted. A drift its repair left is tried again after an hour, since a failed repair is
// usually a network one, and one that was repaired and came back is repaired at once.
export function watchCodex({ every = 60_000, retry = 3_600_000, drift = codexDrift, repair = async () => report(await codexUpkeep()), log = console.error } = {}) {
  let tried = '';
  let triedAt = 0;
  let running = false;
  async function check() {
    if (running) return;
    running = true;
    try {
      const found = drift().join('\n');
      if (!found || (found === tried && Date.now() - triedAt < retry)) return;
      tried = found;
      triedAt = Date.now();
      for (const line of await repair()) log('agenv hooks: ' + line);
      if (!drift().length) tried = '';
    } catch (error) {
      log('agenv hooks: Codex upkeep - ' + error.message);
    } finally {
      running = false;
    }
  }
  void check();
  const timer = setInterval(check, every);
  return () => clearInterval(timer);
}

const isRunning = (pid) => { try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; } };

// The hook server's two processes start each other again, so this is for a start of the PC and for an end of both at once. It looks
// for the two processes four times a second, which costs nothing, because Windows tries a refused connection for about 2 s: a call
// that came meanwhile is still answered when the server is back within that.
export function watchServer({ home = codexHome, file = serverFile, every = 250, askEvery = 5_000, log = console.error } = {}) {
  let known;
  let asked = 0;
  let busy = false;
  async function check() {
    const up = known && [known.serving, known.keeping].some((pid) => pid && isRunning(pid));
    if (busy || (up && Date.now() - asked < askEvery) || !readRecord(home) || !existsSync(file)) return;
    busy = true;
    try {
      const now = up || !known ? await askServer(readServing(home)) : null;
      // One that runs and does not answer is slow, and starting a second one would only add to that.
      if (now || up) { known = now ?? known; return; }
      const serving = await ensureServing({ codexHome: home, serverFile: file });
      known = await askServer(serving);
      log('agenv hooks: the hook server was gone and ' + (known ? 'answers again' : 'did not start'));
    } catch (error) {
      log('agenv hooks: hook server - ' + error.message);
    } finally {
      asked = Date.now();
      busy = false;
    }
  }
  void check();
  const timer = setInterval(check, every);
  return () => clearInterval(timer);
}

export async function dispatchVerb(verb) {
  if (verb === 'status') {
    const record = readRecord(codexHome);
    return [record ? 'agenv runs ' + record.switchedOff.length + ' hooks for Codex' : 'the dispatcher is off, so Codex runs every hook itself'];
  }
  const codex = await openCodex(codexHome);
  try {
    return report((await (verb === 'on' ? syncDispatch : turnOffDispatch)(options(codex))).lines);
  } finally {
    codex.close();
  }
}

export const codexOutcomes = async () => outcomeLines(await readOutcomes(codexHome));

// Said at session start from what the last background repair counted, since counting takes seconds.
export function lastOutcomes() {
  const read = readJson(outcomesFile);
  if (!read.ok) return 'hook runs of the last 24 hours not counted yet';
  return read.data.failed === null ? 'hook runs of the last 24 hours could not be read' : read.data.failed + ' hook run(s) failed in the last 24 hours';
}

// What the background repair does for Codex beyond hook files: it moves notify and node_repl to the installed app, restores
// LazyCodex's comment checker after an upgrade Codex made on its own, keeps the dispatcher in step with plugin updates and approvals
// once a person turned it on, and counts the hook runs that failed in the last day.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, normalize } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { HOME, readJson } from './env.mjs';
import { HOSTS } from './hosts.mjs';
import { openCodex, serverAnswers } from './dispatch-codex.mjs';
import { readRecord, syncDispatch, turnOffDispatch } from './dispatch-switch.mjs';
import { failedRuns, outcomeLines, readOutcomes } from './outcomes.mjs';
import { repairAppPaths } from './notify.mjs';
import { compareVersions } from './stale.mjs';
import { readWatchInstall, WATCH_INSTALL_FILE } from './watch-install.mjs';

const APP_FILE = /[A-Za-z]:\\{1,2}Program Files\\{1,2}WindowsApps\\{1,2}[^'"\r\n;]+/g;

const codexHome = normalize(join(HOME, '.codex'));
const outcomesFile = join(codexHome, 'agenv-hooks/last-outcomes.json');
const options = (codex) => ({
  codexHome, codex, answers: serverAnswers,
  source: fileURLToPath(new URL('../../hook-dispatch/server.mjs', import.meta.url)),
  // One path no release changes, so the server entry and the approval outlive an agenv update.
  serverFile: join(HOME, '.local/share/show-me-the-env/hook-dispatch/server.mjs'),
});

export async function codexUpkeep() {
  const lines = [];
  const codex = await openCodex(codexHome);
  try {
    const moved = await repairAppPaths(codex);
    if (moved) lines.push(moved);
    if (readRecord(codexHome)) lines.push(...(await syncDispatch(options(codex))).lines);
  } finally {
    codex.close();
  }
  const checker = await repairChecker();
  if (checker) lines.push(checker);
  const outcomes = await readOutcomes(codexHome);
  mkdirSync(dirname(outcomesFile), { recursive: true });
  writeFileSync(outcomesFile, JSON.stringify({ at: Date.now(), failed: failedRuns(outcomes) }));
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

// The cheap read between repairs: paths in Codex's settings that an app update moved, and a LazyCodex upgrade that left no checker package.
export function codexDrift({ config = HOSTS.codex.registry[0], cache = HOSTS.codex.cacheDir } = {}) {
  const read = (file) => { try { return readFileSync(file, 'utf8'); } catch (error) { if (error.code === 'ENOENT') return ''; throw error; } };
  const drift = (read(config).match(APP_FILE) ?? []).map((path) => path.replaceAll('\\\\', '\\').trim()).filter((path) => !existsSync(path));
  const omo = join(cache, 'sisyphuslabs/omo');
  const latest = existsSync(omo) && readdirSync(omo).sort(compareVersions).at(-1);
  const component = latest && join(omo, latest, 'components/comment-checker');
  if (component && existsSync(component) && !resolvesChecker(component)) drift.push(component);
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
// it already reaps on) and repairs what drifted. The same drift is tried again after an hour, since a failed repair is usually a network one.
export function watchCodex({ every = 60_000, retry = 3_600_000, drift = codexDrift, repair = codexUpkeep, log = console.error } = {}) {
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

export async function dispatchVerb(verb) {
  if (verb === 'status') {
    const record = readRecord(codexHome);
    return [record ? 'agenv runs ' + record.switchedOff.length + ' hooks for Codex' : 'the dispatcher is off, so Codex runs every hook itself'];
  }
  const codex = await openCodex(codexHome);
  try {
    return (await (verb === 'on' ? syncDispatch : turnOffDispatch)(options(codex))).lines;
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

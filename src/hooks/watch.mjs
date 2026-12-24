import { existsSync, watch } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { watchPass } from './heal.mjs';
import { askHostProcesses } from './processes.mjs';

// Give the updater a quiet window after its last write, rename or deletion.
const SETTLE_MS = 200;
// Yet scan this often while changes keep coming: an update removes its old
// versions one after another, and a quiet window alone would leave the first
// one removed down until the last removal ended (CASE-43). Such a scan only
// restores; copying waits for a quiet one.
const MAX_WAIT_MS = 1_000;
// Reconcile missing and emptied roots even if no notification arrives.
export const RESCAN_MS = 5_000;
// Retire copies less often than we check for deletions: this asks for the process table, and the pass that has the answer retires.
const REAP_MS = 60_000;

export function watchRoots(host, { reapMs = REAP_MS } = {}) {
  let watcher;
  let queued;
  let burst;
  let lastChange = 0;
  // The first question waits its turn too: a watcher starts as sessions do, when putting their roots back needs the machine most.
  let lastAsked = Date.now();
  let asking = false;
  let stopped = false;
  const changed = new Set();
  const retry = () => {
    const now = Date.now();
    lastChange = now;
    burst ??= now;
    clearTimeout(queued);
    queued = setTimeout(() => { queued = undefined; scan(); }, Math.max(0, Math.min(SETTLE_MS, burst + MAX_WAIT_MS - now)));
  };
  const connect = () => {
    if (watcher || !existsSync(host.cacheDir)) return;
    const current = watch(host.cacheDir, { recursive: true }, (event, filename) => {
      const parts = filename?.split(/[\\/]/) ?? [];
      if (host.loadsHighestVersion && parts.length >= 3 && !parts[2].startsWith('.')) {
        changed.add(join(host.cacheDir, ...parts.slice(0, 3)).replaceAll('\\', '/').toLowerCase());
        retry();
      } else if (!filename || (event === 'rename' && parts.length <= 3)) retry();
    });
    watcher = current;
    current.on('error', () => current.close());
    current.on('close', () => { watcher = undefined; });
  };
  // Files go beside the scans too: one version of a large plugin took 30 to 90 s to delete on a loaded disk (2026-12-25), and a root
  // an update empties meanwhile must not wait for that.
  const disposing = new Set();
  const dispose = (dir) => {
    if (disposing.has(dir)) return;
    disposing.add(dir);
    rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 })
      .catch((error) => console.error(host.label + ' could not finish removing ' + dir + ' - ' + error.message)).finally(() => disposing.delete(dir));
  };
  async function ask() {
    asking = true;
    lastAsked = Date.now();
    const answer = await askHostProcesses(host);
    asking = false;
    if (answer && !stopped) scan(false, () => answer);
  }
  function scan(starting = false, processes) {
    burst = undefined;
    try { connect(); } catch (error) { console.error(host.label + ' cache watch - ' + error.message); }
    try {
      const now = Date.now();
      const quiet = now - lastChange >= SETTLE_MS;
      if (!asking && quiet && now - lastAsked >= reapMs) void ask();
      const { lines, retry } = watchPass(host, { starting, processes: quiet ? processes : undefined, changed, capture: quiet, dispose });
      for (const line of lines) console.error('agenv hooks: ' + line);
      changed.clear();
      for (const root of retry) changed.add(root);
    } catch (error) {
      console.error(host.label + ' root repair - ' + error.message);
    }
  }
  scan(true);
  console.log('agenv hooks: watching ' + host.label + ' plugin roots');
  const periodic = setInterval(() => scan(), RESCAN_MS);
  return () => {
    stopped = true;
    clearInterval(periodic);
    clearTimeout(queued);
    watcher?.close();
  };
}

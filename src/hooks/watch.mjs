import { existsSync, watch } from 'node:fs';
import { join } from 'node:path';
import { watchPass } from './heal.mjs';

// Give the updater a quiet window after its last write, rename or deletion.
const SETTLE_MS = 200;
// Reconcile missing and emptied roots even if no notification arrives.
export const RESCAN_MS = 5_000;
// Retire copies less often than we check for deletions. This pass reads the process table.
const REAP_MS = 60_000;

export function watchRoots(host) {
  let watcher;
  let queued;
  let lastReap = 0;
  const changed = new Set();
  const retry = () => {
    clearTimeout(queued);
    queued = setTimeout(() => { queued = undefined; scan(); }, SETTLE_MS);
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
  function scan(starting = false) {
    try { connect(); } catch (error) { console.error(host.label + ' cache watch - ' + error.message); }
    try {
      const now = Date.now();
      const reap = now - lastReap >= REAP_MS;
      if (reap) lastReap = now;
      const { lines, retry } = watchPass(host, { starting, reap, changed });
      for (const line of lines) console.error('agenv hooks: ' + line);
      changed.clear();
      for (const root of retry) changed.add(root);
    } catch (error) {
      console.error(host.label + ' root repair - ' + error.message);
    }
  }
  scan(true);
  console.log('agenv hooks: watching ' + host.label + ' plugin roots');
  const periodic = setInterval(scan, RESCAN_MS);
  return () => {
    clearInterval(periodic);
    clearTimeout(queued);
    watcher?.close();
  };
}

// The task's pinned copy is the supervisor and fallback. Run each newer
// release in a fresh module graph, even when npm replaces it at the same path.
import { existsSync, readFileSync } from 'node:fs';
import { delimiter, isAbsolute, join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { compareVersions } from './stale.mjs';
import { RESCAN_MS } from './watch.mjs';

export const WATCH_INSTALL_FILE = 'watch-install.json';
const PACKAGE = 'show-me-the-env';

function readPackage(file) {
  try { return JSON.parse(readFileSync(file, 'utf8')); }
  catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR' || error instanceof SyntaxError) return null;
    throw error;
  }
}

export function readWatchInstall(file) {
  try { return JSON.parse(readFileSync(file, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

function newestWatcher(fallback, source) {
  // Windows npm places the global package beside its command shim. Never run
  // npx or search plugin caches here: neither is the installed CLI's update route.
  const prefixes = (process.env.PATH ?? '').split(delimiter)
    .filter((dir) => isAbsolute(dir) && !dir.split(/[\\/]/).includes('_npx') && existsSync(join(dir, 'agenv.cmd')));
  const roots = new Set([source, ...prefixes.map((dir) => join(dir, 'node_modules', PACKAGE))]);
  let newest = fallback;
  for (const root of roots) {
    if (!root || !isAbsolute(root)) continue;
    const pkg = readPackage(join(root, 'package.json'));
    if (pkg?.name !== PACKAGE || typeof pkg.version !== 'string' || compareVersions(pkg.version, newest.version) <= 0) continue;
    const cli = join(root, 'plugins', 'win-hooks', 'bin', 'win-hooks.mjs');
    if (existsSync(cli)) newest = { cli, version: pkg.version };
  }
  return newest;
}

export function followWatcher(fallbackCli, { source, version }, hostIds) {
  const fallback = { cli: fallbackCli, version };
  let active;
  function start(target) {
    const worker = new Worker(target.cli, { argv: ['watch', ...hostIds] });
    const run = { target, worker };
    active = run;
    worker.on('error', (error) => console.error('win-hooks: watcher ' + target.version + ' failed - ' + error.message));
    run.exited = new Promise((resolve) => worker.once('exit', (code) => {
      if (active === run) {
        active = undefined;
        console.error('win-hooks: watcher ' + target.version + ' exited with code ' + code);
        if (target !== fallback) start(fallback);
      }
      resolve();
    }));
  }

  async function tick() {
    try {
      const next = newestWatcher(fallback, source);
      if (active?.target.cli === next.cli && active.target.version === next.version) return;
      if (active) {
        const { worker, exited } = active;
        active = undefined;
        worker.postMessage('stop');
        // Let a scan finish before handing the cache to another worker.
        const deadline = setTimeout(() => { worker.terminate(); }, 20_000);
        try { await exited; } finally { clearTimeout(deadline); }
      }
      start(next);
    } catch (error) {
      console.error('win-hooks: could not refresh watcher - ' + error.message);
      if (!active) start(fallback);
    } finally {
      setTimeout(tick, RESCAN_MS);
    }
  }
  void tick();
}

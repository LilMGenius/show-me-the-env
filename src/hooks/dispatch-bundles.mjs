// The content hash of each plugin folder, kept current without reading the folder for every hook. Codex reads every file of a
// plugin before every hook run, which took 9 to 35 s per run on the founder's machine on 2026-12-25 and spent most hooks'
// whole limit. Here a folder is read once; a later session compares names, sizes and times (1.4 to 3 s), and a session that
// is open watches the folder and reads it again after any change.
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, renameSync, statSync, watch, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';
import { readJson } from './env.mjs';
import { contentHash } from './dispatch-trust.mjs';

const TASK = 'agenv-bundle-hash';

// Names, sizes and times of every file, so an unchanged folder is known without reading it.
function outline(root) {
  const hash = createHash('sha256');
  const pending = [root];
  while (pending.length) {
    const folder = pending.pop();
    for (const entry of readdirSync(folder, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const path = join(folder, entry.name);
      if (entry.isDirectory()) pending.push(path);
      const info = statSync(path);
      hash.update(path + '|' + info.size + '|' + info.mtimeMs + '|' + info.ctimeMs + '\n');
    }
  }
  return hash.digest('hex');
}

// In a worker, because reading a folder would hold up every other hook of the session. The outline is taken before and
// after the read, so a hash is never kept for files that moved under it.
if (!isMainThread && workerData?.task === TASK) {
  const { root, known } = workerData;
  const before = outline(root);
  if (known?.outline === before) parentPort.postMessage(known);
  else {
    const hash = contentHash(root);
    parentPort.postMessage({ hash, outline: outline(root) === before ? before : null });
  }
}

export function createBundles({ stateDir, workerUrl = new URL(import.meta.url) }) {
  const file = join(stateDir, 'verified-bundles.json');
  const current = new Map();
  const watchers = new Map();

  const remember = (root, result) => {
    const stored = readJson(file);
    const all = { ...(stored.ok ? stored.data : {}), [root]: result };
    const tmp = file + '.' + process.pid;
    mkdirSync(stateDir, { recursive: true });
    writeFileSync(tmp, JSON.stringify(all));
    renameSync(tmp, file);
  };
  // Which folder a path names now, so one that an update deleted and put back is told apart.
  const identity = (root) => { try { return statSync(root, { bigint: true }).ino; } catch { return null; } };
  // A folder that cannot be watched is read again for every event: slow, and never wrong.
  const follow = (root) => {
    if (watchers.has(root)) return true;
    try {
      const watched = identity(root);
      const drop = () => { watcher.close(); watchers.delete(root); current.delete(root); };
      const watcher = watch(root, { recursive: true }, () => {
        current.delete(root);
        // Windows repeats the last event of a deleted folder for ever, about 40,000 times a second, and Node reports no error.
        if (identity(root) !== watched) drop();
      });
      watcher.unref();
      watcher.on('error', drop);
      watchers.set(root, watcher);
      return true;
    } catch {
      return false;
    }
  };
  const read = (root) => new Promise((done, fail) => {
    const stored = readJson(file);
    const worker = new Worker(workerUrl, { workerData: { task: TASK, root, known: stored.ok ? stored.data[root] : undefined } });
    worker.unref();
    worker.once('message', done);
    worker.once('error', fail);
    worker.once('exit', (code) => fail(new Error('reading ' + root + ' ended with code ' + code)));
  });

  return {
    hash(root) {
      if (current.has(root)) return current.get(root);
      const watched = follow(root);
      const reading = read(root).then((result) => {
        if (result.outline) try { remember(root, result); } catch { /* the next session reads the folder again */ }
        return result.hash;
      });
      current.set(root, reading);
      const forget = () => { if (current.get(root) === reading) current.delete(root); };
      reading.then(() => { if (!watched) forget(); }, forget);
      return reading;
    },
    close() {
      for (const watcher of watchers.values()) watcher.close();
      watchers.clear();
    },
  };
}

// Which plugin roots need something done, decided from the cache, the records and the running sessions.
// src/hooks/stale.mjs carries it out.
import { basename, join, resolve } from 'node:path';
import { toPosix } from './env.mjs';
import { childNames, copiedVersion, installedFor, installedRoots, installsIn, isEmptied, isHostBackup, isRealDir, lstatOf } from './plugin-cache.mjs';
import { hostProcesses, namesRoot } from './processes.mjs';
import { isRetainedRoot, retiring, retiringBundles } from './retention.mjs';
import { placeOf, readGone, readRecords, RECORD_TTL_MS, rootKey, writeGone } from './root-records.mjs';
import { outranks } from './versions.mjs';

// Every root a live session may still run from that does not hold a working
// copy, plus the ones already restored. `state` is `missing` (removed whole,
// known from a record, or a junction the host refuses as a root), `emptied`
// (left on disk empty or holding only links, which the host refuses),
// `restored`, `outdated` (a copy of a version no longer installed), `lapsed` (a
// copy whose record expired), `backup` (a copy or an empty root at a host's
// temporary backup name, CASE-45) or `shadowing` (empty or links only, ranked above
// the installed version, and named by no record, so the host loads it in place
// of the install). Reads only: `status` reports from this.
export function staleRoots(host) {
  return rootPlan(host).findings;
}

// How long a host may take from placing a version to removing the others. Codex took 78 s over thirteen on a loaded machine
// (2026-12-24), so a version that was gone and is there again is judged once it has stood eight times that.
const INSTALL_SETTLES_MS = 10 * 60 * 1000;

export function rootPlan(host, { now, refresh = false, processes = hostProcesses } = {}) {
  // Read at each finding, never once for the scan: a scan can take most of a minute, and a session that started inside it could
  // still have loaded a root this scan finds gone.
  const clock = () => now ?? Date.now();
  const records = readRecords(host);
  const gone = readGone(host, clock());
  const found = new Map();
  let changed = false;
  // A record an earlier release wrote for a host backup is dropped with its retained bundle.
  const expiredBundles = [];
  for (const [key, record] of records) {
    if (!isHostBackup(record.path)) continue;
    records.delete(key);
    expiredBundles.push(record.path);
    changed = true;
  }
  const remember = (root, current) => {
    const path = toPosix(resolve(root));
    const at = clock();
    records.set(rootKey(path), { path, seen: at, retired: current ? at : NaN,
      shadowed: current?.same && outranks(host, basename(path), current.version) });
    changed = true;
  };
  const installedRootsNow = refresh ? installedRoots(host, gone) : [];
  let goneChanged = false;
  for (const root of installedRootsNow) {
    const record = records.get(rootKey(root));
    if (gone.delete(rootKey(root))) goneChanged = true;
    if (!record || Number.isFinite(record.retired) || clock() - record.seen >= RECORD_TTL_MS / 2) remember(root);
  }

  const installed = new Map();
  const currentFor = (place) => {
    if (!installed.has(place.base)) installed.set(place.base, installedFor(host, place, gone));
    return installed.get(place.base);
  };
  const installKeys = new Map();
  const isInstall = (root) => {
    const { base } = placeOf(host, root);
    if (!installKeys.has(base)) installKeys.set(base, new Set(installsIn(base, host, gone).map(rootKey)));
    return installKeys.get(base).has(rootKey(root));
  };
  const expired = new Set();
  const leftovers = [];
  let asked;
  const running = () => (asked ??= { answer: processes(host) }).answer;
  const hasProcess = (cutoff) => { const table = running(); return !table || (table.oldest <= cutoff && table.oldest !== Infinity); };
  // A process resolves a plugin's root once, when it starts, so what can hold a retired root is a host process that started before
  // the root was seen replaced, or any process whose command line names it. Once neither runs the root goes, with no time added:
  // a resumed session is a new process, and Codex hands it the skill list of the versions installed then (CASE-51).
  // An answer from before the root was replaced knows nothing of the sessions that started in between, so the root waits for the next.
  const inUse = ({ path, retired, shadowed }) => hasProcess(shadowed ? Infinity : retired) || running().at < retired || namesRoot(running().commands, path);
  const stillGone = (key, root, above) => {
    if (!gone.has(key)) return false;
    if (!above || !lstatOf(root)) return true;
    gone.delete(key);
    goneChanged = true;
    return false;
  };
  for (const [key, record] of records) {
    if (isInstall(record.path)) continue;
    if (!Number.isFinite(record.retired)) {
      record.retired = clock();
      changed = true;
    }
    const place = placeOf(host, record.path);
    const current = currentFor(place);
    const above = Boolean(current?.same) && outranks(host, place.version, current.version);
    // Gone once, nothing from before it was replaced was running, and nothing that started since can have loaded it. A flag the record
    // carries is not asked: a late repair sets it by whatever it takes for the install. Only one that stands above the install now can
    // be loaded by any session, so that one starts over.
    if (stillGone(key, record.path, above)) { expired.add(key); continue; }
    if (!record.shadowed && above) {
      record.shadowed = true;
      changed = true;
    }
    if (!inUse(record)) expired.add(key);
  }
  const add = (root, current, state, { original = false, unmarked = false } = {}) => {
    const place = placeOf(host, root);
    const key = rootKey(root);
    if (!place || found.has(key)) return;
    found.set(key, { ...place, root, current: current.dir, currentVersion: current.version, samePlugin: current.same, state, original, unmarked,
      retired: records.get(key)?.retired, found: Date.now() });
  };

  for (const marketplace of childNames(host.cacheDir)) {
    for (const plugin of childNames(join(host.cacheDir, marketplace))) {
      const base = join(host.cacheDir, marketplace, plugin);
      leftovers.push(...retiring(base), ...retiringBundles(host, base));
      for (const name of childNames(base).filter((n) => !n.startsWith('.'))) {
        const root = join(base, name);
        const current = currentFor(placeOf(host, root));
        if (isHostBackup(root)) {
          if (isEmptied(root, host) || isRetainedRoot(host, root) || (copiedVersion(root) !== null && isRealDir(root))) {
            add(root, current ?? { dir: null, version: null, same: false }, 'backup');
          }
          continue;
        }
        const key = rootKey(root);
        if (!current) {
          // The plugin was uninstalled: what a restore left goes with the last session that could run from it.
          if (expired.has(key) && (isEmptied(root, host) || copiedVersion(root) !== null || isRetainedRoot(host, root))) {
            add(root, { dir: null, version: null, same: false }, 'lapsed');
          }
          continue;
        }
        const isRecorded = records.has(key) && !expired.has(key);
        const isGone = stillGone(key, root, current.same && outranks(host, name, current.version));
        const exact = isRetainedRoot(host, root);
        const copied = copiedVersion(root);
        if (isEmptied(root, host)) {
          const shadows = current.same && outranks(host, name, current.version) && !isRecorded;
          add(root, current, shadows ? 'shadowing' : expired.has(key) || isGone ? 'lapsed' : 'emptied');
        } else if (exact || (copied !== null && isRealDir(root))) {
          // Missing state is not evidence that the copy has no users.
          const lapsed = expired.has(key) || isGone || (!isRecorded && !hasProcess(Infinity));
          if (!lapsed && !isRecorded) remember(root, current);
          add(root, current, lapsed ? 'lapsed' : exact || copied === current.version ? 'restored' : 'outdated', { original: exact });
        } else if (isGone && !isInstall(root) && clock() - (lstatOf(root)?.birthtimeMs ?? Infinity) > INSTALL_SETTLES_MS) {
          add(root, current, 'lapsed', { unmarked: true });
        } else if (isRecorded && lstatOf(root)?.isSymbolicLink()) add(root, current, 'missing');
      }
    }
  }

  // Only a version of a plugin still installed, or renamed to one, is
  // restored: an uninstall leaves nothing newer to run.
  for (const [key, { path: root }] of records) {
    if (lstatOf(root)) continue;
    if (expired.has(key)) {
      records.delete(key);
      expiredBundles.push(root);
      changed = true;
      continue;
    }
    const current = currentFor(placeOf(host, root));
    if (current) add(resolve(root), current, 'missing');
  }
  if (goneChanged) writeGone(host, gone);
  return { findings: [...found.values()], records, remember, changed, installedRootsNow, expiredBundles, leftovers, gone, clock };
}

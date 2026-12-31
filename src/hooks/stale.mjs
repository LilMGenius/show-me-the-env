// Version directories a live session still runs from (CASE-35, CASE-36).
//
// A host resolves the plugin root variable into a versioned cache path once,
// when a session loads its hooks, and never again. An upgrade run by any other
// process installs the next version beside it and deletes the old one, so
// every hook of every session already open fails from then on: Codex reports
// `hook exited with code 1` and shows nothing else (openai/codex#31383).
//
// Two shapes of the same gap. On Windows the deletion usually stops short of
// the directory itself, because a process the old session started still holds
// it, and that leftover empty directory is the one place those sessions look
// (CASE-35). When nothing held it the directory is gone whole, and its name
// survives only where hook repair wrote it down: every heal records the root it
// runs from, so the heal and patch that run next from the new version know
// which root to put back (CASE-36).
//
// The repair copies the newest installed version into the old root, real
// files and directories at every depth, so the old sessions run the new code
// until they end. Codex refuses any reparse point at or inside a plugin root:
// a junction root fails the hook with "plugin root is not a directory" and a
// junction inside one with "unsupported plugin entry type" (CASE-39). The copy
// carries the manifest, since Codex loads the highest version and a root
// ranked above the install must be a working plugin, and a .agenv-restored
// file (marked another way before the engine became agenv's own code, and still read) marks it as
// ours and names the version it copies: hook repair never reads
// it as an installed version, recopies it once another version is installed,
// and deletes it once its record lapses. Nothing real is touched: a directory
// holding any real file or directory and no mark is either a whole older
// version or an install in progress.

import { constants, cpSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { verifyBundle } from './bundle-tree.mjs';
import { toPosix } from './env.mjs';
import { childNames, copiedVersion, COPY_MARK, isEmptied, isRealDir, lstatOf } from './plugin-cache.mjs';
import { restoreBundles } from './restore-bundles.mjs';
import { captureBundles, forgetBundle, isRetainedRoot, retainedBundle, retiringName, stageSpare } from './retention.mjs';
import { bridgeEarlierLayouts } from './retired.mjs';
import { restoredLine } from './root-log.mjs';
import { fillEmptyRoot } from './root-placement.mjs';
import { rootPlan } from './root-plan.mjs';
import { rootKey, writeGone, writeRecords } from './root-records.mjs';
import { compareVersions, outranks } from './versions.mjs';

// Take away a root whatever is in it, without following a link out of it.
function clear(root) {
  const st = lstatOf(root);
  if (!st) return;
  if (st.isSymbolicLink()) unlinkSync(root);
  else rmSync(root, { recursive: true, force: true });
}

// Take away a root whole or not at all. Windows refuses to rename a folder while any process has a file or its working directory
// in it, so the rename asks what no process table answers, and a refusal leaves every file in place for that process.
function takeAway(root, dispose) {
  if (!lstatOf(root)?.isDirectory()) { clear(root); return true; }
  const aside = join(dirname(root), retiringName(basename(root)));
  try { renameSync(root, aside); } catch (e) {
    if (['EPERM', 'EACCES', 'EBUSY'].includes(e.code)) return false;
    throw e;
  }
  dispose(aside);
  return true;
}

// The roots this process has said it keeps for a holder, so a watcher says it once and not at every pass.
const saidHeld = new Set();

// A whole copy of the installed version with every link it holds followed, so
// no reparse point is left at any depth. A missing root is built beside its
// name and renamed into place, so a host never reads half of one; a directory
// still on disk may be held open by a process, so it is emptied and filled in
// place. The mark is written last.
function copyInto({ root, current, currentVersion }, host) {
  const st = lstatOf(root);
  if (!st || (st.isDirectory() && !readdirSync(root).length)) {
    return fillEmptyRoot(root, (target) => {
      for (const name of readdirSync(current)) {
        cpSync(join(current, name), join(target, name), {
          recursive: true, dereference: true, force: false, errorOnExist: true, mode: constants.COPYFILE_EXCL,
        });
      }
      verifyBundle(current, target);
      bridgeEarlierLayouts(target);
      writeFileSync(join(target, COPY_MARK), currentVersion + '\n', { flag: 'wx' });
    });
  }
  if (!st.isSymbolicLink()) {
    // Legacy alias migration only. An install may have finished since the scan.
    const copied = copiedVersion(root);
    if (copied === currentVersion || (copied === null && !isEmptied(root, host))) return false;
    for (const name of childNames(root)) clear(join(root, name));
    cpSync(current, root, { recursive: true, dereference: true });
    verifyBundle(current, root);
    bridgeEarlierLayouts(root);
    writeFileSync(join(root, COPY_MARK), currentVersion + '\n');
  } else {
    mkdirSync(dirname(root), { recursive: true });
    const tmp = mkdtempSync(join(dirname(root), '.agenv-hooks-'));
    try {
      const staged = join(tmp, 'copy');
      cpSync(current, staged, { recursive: true, dereference: true });
      verifyBundle(current, staged);
      bridgeEarlierLayouts(staged);
      writeFileSync(join(staged, COPY_MARK), currentVersion + '\n');
      if (st?.isSymbolicLink() && lstatOf(root)?.isSymbolicLink()) unlinkSync(root);
      if (lstatOf(root)) return false;
      renameSync(staged, root);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }
  return true;
}

// The root replaced most recently first: the sessions opened last run from it.
const recency = (s) => (Number.isFinite(s.retired) ? s.retired : -Infinity);
const isRemoval = (s) => s.state === 'shadowing' || s.state === 'lapsed' || s.state === 'backup';

// Restore every root staleRoots finds broken, and take away every one that
// shadows the installed version or outlived its record; returns one line per
// root, also handed to onLine as it happens.
//
// A session fails every hook while its root is vacant, so vacant roots go
// first: the ones a ready spare puts back by a rename, then the ones that need
// a copy. Copying anything else (a new capture, a new spare) waits for a scan
// that had nothing to restore, because an update removes its old versions one
// after another and the next may already be gone (CASE-43). The vacant roots
// with a ready spare are restored together, so the last of many an update
// emptied at once does not wait for every other one (CASE-47), and the thread
// that takes a root looks up its bundle and spare, so the first root does not
// wait for the lookups of all the others (CASE-48); the copies follow one after
// another.
// dispose deletes what a retired root or bundle was renamed to: at once here, and beside its scans in the watcher.
// progress, when set, is called between the longer steps of the scan, so a first scan can show it is
// still working (CASE-49).
export function restoreStaleRoots(host, { reap = true, now, processes, capture = false, changed = new Set(), onLine, progress, dispose = clear } = {}) {
  const plan = rootPlan(host, { now, refresh: true, processes: reap ? processes : () => null });
  progress?.();
  const lines = [];
  const say = (line) => { lines.push(line); onLine?.(line); };
  const jobs = plan.findings.filter((s) => s.state !== 'restored').map((s) => {
    const st = lstatOf(s.root);
    const vacant = !isRemoval(s) && (!st || (st.isDirectory() && !childNames(s.root).length));
    // A root ranked above the install goes back as a copy of the install, never as its own bundle.
    const retains = vacant && host.loadsHighestVersion && (!s.samePlugin || !outranks(host, s.version, s.currentVersion));
    return { s, vacant, retains, root: s.root };
  });
  const rank = ({ s, vacant }) => (isRemoval(s) ? 2 : !vacant ? 1 : 0);
  jobs.sort((a, b) => rank(a) - rank(b) || recency(b.s) - recency(a.s) || compareVersions(b.s.version, a.s.version));
  let restored = 0;
  const back = ({ s, vacant }, how, times) => {
    restored++;
    // Only discovery starts the grace period; a subsequent copy must not
    // move the retirement cutoff or make the root live another week.
    if (!plan.records.has(rootKey(s.root))) plan.remember(s.root, { version: s.currentVersion, same: s.samePlugin });
    say(restoredLine(s, { vacant, how, times }));
  };
  const failed = (s, message) => say('could not restore ' + s.plugin + '/' + s.version + ' - ' + message);
  // The roots with no retained bundle, or no ready spare, come back by the copies that follow.
  const later = new Set();
  const fromBundles = (group, copy) => {
    const unfinished = restoreBundles(host, group.map((job) => ({ ...job, copy })), (job, { how, error, later: noSpare, again, ...times }) => {
      // A root that changed while it was restored was taken back out before it is put back again (CASE-48).
      if (again) say('took back ' + job.s.plugin + '/' + job.s.version + ' (' + job.s.marketplace + ') - ' + again);
      if (error) failed(job.s, error.message);
      else if (noSpare) later.add(job.root);
      else if (how) back(job, how, times);
    });
    for (const job of unfinished) failed(job.s, 'its restore had not finished a minute after the last one landed');
  };
  // What goes for good is written down before it goes, so a repair already under way cannot bring it back for longer than one scan.
  const leaving = jobs.filter(({ s }) => s.state === 'lapsed').map(({ s }) => [rootKey(s.root), s, plan.records.get(rootKey(s.root))]);
  for (const [key, s, record] of leaving) {
    plan.gone.set(key, { path: toPosix(resolve(s.root)), retired: plan.gone.get(key)?.retired ?? record?.retired ?? plan.clock(), at: plan.clock() });
    plan.records.delete(key);
  }
  if (leaving.length) { writeGone(host, plan.gone); writeRecords(host, plan.records); }
  const stays = (s) => {
    const [key, , record] = leaving.find(([, one]) => one === s) ?? [];
    if (!key) return;
    plan.gone.delete(key);
    writeGone(host, plan.gone);
    if (record) plan.records.set(key, record);
    plan.changed = true;
  };
  fromBundles(jobs.filter((job) => job.retains), false);
  for (const job of jobs.filter((job) => !job.retains || later.has(job.root))) {
    const { s, vacant } = job;
    if (isRemoval(s)) {
      try {
        const placeholder = isEmptied(s.root, host) || (isRealDir(s.root) && copiedVersion(s.root) !== null) || isRetainedRoot(host, s.root) || s.unmarked;
        if (!placeholder) { stays(s); continue; }
        const aside = [];
        if (!takeAway(s.root, (dir) => aside.push(dir))) {
          stays(s);
          if (!saidHeld.has(s.root)) say('kept ' + s.plugin + '/' + s.version + ' (' + s.marketplace + '), since a process still has a file or its working directory in it');
          saidHeld.add(s.root);
          continue;
        }
        // Both names go before any file does, so nobody can put the root back from a bundle about to be forgotten.
        if (s.state !== 'shadowing') forgetBundle(host, s.root, dispose);
        aside.forEach(dispose);
      } catch (e) {
        if (lstatOf(s.root)) stays(s);
        say('could not remove ' + s.plugin + '/' + s.version + ' - ' + e.message);
        continue;
      }
      plan.records.delete(rootKey(s.root));
      say('removed ' + s.plugin + '/' + s.version + (s.state === 'lapsed'
        ? ', a retired root no running process could still use ('
        : s.state === 'backup'
          ? ', a copy at the name of a temporary backup the host makes while it swaps versions ('
          : ', which ranked above the installed ' + s.currentVersion + ' so the host loaded it instead (') + s.marketplace + ')');
      continue;
    }
    if (job.retains && retainedBundle(host, s.root)) {
      fromBundles([job], true);
      continue;
    }
    try {
      const started = Date.now();
      // copyInto says when it checked the copy, or true for a root that was not vacant.
      const checked = copyInto(s, host);
      if (checked) {
        // A copy of the install is checked before it goes in, so it is confirmed once it is placed.
        const placed = Date.now();
        back(job, null, { started, checked, placed, confirmed: placed });
      }
    } catch (e) {
      failed(s, e.message);
    }
  }
  if (reap) for (const dir of plan.leftovers) {
    try { dispose(dir); } catch (e) { say('could not finish removing ' + dir + ' - ' + e.message); }
  }
  for (const root of plan.expiredBundles) {
    try { forgetBundle(host, root, dispose); } catch (e) { say('could not remove retained ' + root + ' - ' + e.message); }
  }
  // A scan that does not capture hands the roots that changed to the next one.
  let retry = new Set(changed);
  if (capture && host.loadsHighestVersion && !restored) {
    const captured = captureBundles(host, plan.installedRootsNow.map((root) => [root, rootKey(root)]), { reap, changed, progress });
    captured.lines.forEach(say);
    retry = captured.retry;
    progress?.();
    stageNextSpare(host, plan, say);
  }
  if (plan.changed || lines.length) writeRecords(host, plan.records);
  return { lines, restored, retry };
}

// One spare per scan, since a spare is a whole copy: first for the newest
// install, which every session opened since it landed runs from and the next
// update removes, then for the original bundles restored most recently.
function stageNextSpare(host, plan, say) {
  const born = (root) => lstatOf(root)?.birthtimeMs ?? 0;
  const roots = [
    ...[...plan.installedRootsNow].sort((a, b) => born(b) - born(a)),
    ...plan.findings.filter((s) => s.state === 'restored' && s.original).sort((a, b) => recency(b) - recency(a)).map((s) => s.root),
  ];
  for (const root of roots) {
    try {
      if (stageSpare(host, root)) return;
    } catch (e) {
      say('could not stage a spare of ' + root + ' - ' + e.message);
      return;
    }
  }
}

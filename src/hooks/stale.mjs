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

import { constants, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { toPosix } from './env.mjs';
import { bridgeEarlierLayouts, readCopyMark, RETIRED_PLUGINS } from './retired.mjs';
import { hostProcesses, namesRoot } from './processes.mjs';
import { captureBundles, forgetBundle, isRetainedRoot, readySpare, retainedBundle, retiring, retiringBundles, retiringName, stageSpare } from './retention.mjs';
import { fillEmptyRoot } from './root-placement.mjs';
import { restoreBundles } from './restore-bundles.mjs';
import { verifyBundle } from './bundle-tree.mjs';

// How long skills.json keeps a skill folder no heal has listed since (CASE-37), and how long an earlier release keeps an entry of
// roots.json, so an installed root's entry is renewed well inside it. A retired root waits for no clock (CASE-51).
export const RECORD_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const RECORDS = 'roots.json';
const RETIRED = 'retired-roots.json';
// The roots taken away for good, each with when it was replaced. A repair that began before one went holds the earlier records in
// memory for as long as it runs, and puts the root and its record back; two that took 41 and 55 s did that to 17 roots on 2026-12-25.
// Kept as long as an earlier release keeps a record it wrote back.
const GONE = 'gone-roots.json';

// The file that marks a restored copy and names the installed version it copies.
export const COPY_MARK = '.agenv-restored';


// Plugins the engine shipped as under an earlier name, keyed <marketplace>/<plugin>: the plugin that
// carries it now, and the marketplace that plugin is in. A root of the earlier name is restored from
// the newest installed version of it once the host has removed the earlier plugin (CASE-38).
const MARKETPLACE = 'show-me-the-env';
const PLUGIN = 'agenv';
const RENAMED = Object.fromEntries(RETIRED_PLUGINS.map((p) => [p.marketplace + '/' + p.plugin, { plugin: PLUGIN, marketplace: MARKETPLACE }]));

const lstatOf = (path) => {
  try {
    return lstatSync(path);
  } catch {
    return null;
  }
};

const childNames = (dir) => {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
};

const isRealDir = (path) => {
  const st = lstatOf(path);
  return Boolean(st && st.isDirectory() && !st.isSymbolicLink());
};

const copiedVersion = (root) => readCopyMark(root, COPY_MARK);

// A host swapping in a new version may first rename the old one to
// <version>.backup-<ms> and delete it once the new one is in. No session loads
// from that name while it is there by design, so it is never an install, a
// root to record or a root to restore; a copy agenv once put there is taken
// away, since Codex would load it above the install (CASE-45).
const HOST_BACKUP = /\.backup-\d+$/;
const isHostBackup = (root) => HOST_BACKUP.test(basename(root));

// An installed version: a real directory whose manifest directory is real, and
// which is not a copy we restored.
const isInstalled = (root, host) => !isHostBackup(root) && isRealDir(root) && isRealDir(join(root, host.manifestDir))
  && existsSync(join(root, host.manifestDir, 'plugin.json')) && copiedVersion(root) === null && !isRetainedRoot(host, root);

// Empty, or holding nothing but links: what an upgrade, or an earlier release
// of this repair, left of a version.
const isEmptied = (root, host) => isRealDir(root) && !isInstalled(root, host)
  && childNames(root).every((name) => lstatOf(join(root, name))?.isSymbolicLink());

// The installed versions of one plugin. A version put back from its original bytes after its bundle was forgotten carries no mark, so
// one that was taken away for good counts as an install only when it is the only version there, as after the host installed it again.
function installsIn(base, host, gone) {
  const whole = childNames(base).filter((name) => !name.startsWith('.')).map((name) => join(base, name)).filter((root) => isInstalled(root, host));
  const real = whole.filter((root) => !gone.has(rootKey(root)));
  return real.length ? real : whole;
}

// The version a host installed last. Both hosts copy files with their source
// times, so the directory's own creation time is the install time.
function newestInstalled(base, host, gone) {
  return installsIn(base, host, gone)
    .map((root) => ({ root, born: lstatOf(root)?.birthtimeMs ?? 0 }))
    .sort((a, b) => b.born - a.born || compareVersions(basename(b.root), basename(a.root)))[0]?.root;
}

// Resolve the real agenv install for this host, never a copy that happens to
// be running an older session's hook (or an install from the other host).
export function installedEngine(host) {
  const root = newestInstalled(join(host.cacheDir, MARKETPLACE, PLUGIN), host, readGone(host));
  return root;
}

// What a root of this place runs once restored: the newest installed version
// of the same plugin, or of the plugin it was renamed to. `same` says which,
// since only a version of the same plugin ranks against it.
function installedFor(host, place, gone) {
  const current = newestInstalled(place.base, host, gone);
  if (current) return { dir: current, version: basename(current), same: true };
  const renamed = RENAMED[place.marketplace + '/' + place.plugin];
  const now = renamed && newestInstalled(join(host.cacheDir, renamed.marketplace ?? place.marketplace, renamed.plugin), host, gone);
  if (!now) return null;
  return { dir: now, version: renamed.plugin + '/' + basename(now), same: false };
}

// -- Which version a host loads ----------------------------------------

// Codex loads the highest version directory of a plugin, comparing names as
// semver when both parse and as plain strings otherwise, and one named `local`
// above all (active_plugin_version in openai/codex
// codex-rs/core-plugin-common/src/installed.rs). A root restored above the
// installed version is therefore the one it loads. That happens when a
// catalogue moves a plugin back - openai-curated-remote served visualize 1.0.89
// after 1.0.109 - so a links-only root there that no record names is taken
// away, and a recorded one is restored as a whole copy (CASE-36).
const SEMVER = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+([0-9A-Za-z.-]+))?$/;

const compareText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

// Dot-separated identifiers, as semver orders a pre-release: numbers by value,
// numbers below words, and a shorter list below a longer one it begins.
function compareIdentifiers(a, b) {
  const left = a.split('.');
  const right = b.split('.');
  for (let i = 0; i < Math.min(left.length, right.length); i++) {
    const [x, y] = [left[i], right[i]];
    const numeric = [/^\d+$/.test(x), /^\d+$/.test(y)];
    let order;
    if (numeric[0] && numeric[1]) order = Math.sign(Number(x) - Number(y));
    else if (numeric[0] !== numeric[1]) order = numeric[0] ? -1 : 1;
    else order = compareText(x, y);
    if (order) return order;
  }
  return Math.sign(left.length - right.length);
}

export function compareVersions(a, b) {
  const x = a.match(SEMVER);
  const y = b.match(SEMVER);
  if (!x || !y) return compareText(a, b);
  for (const i of [1, 2, 3]) {
    const order = Math.sign(Number(x[i]) - Number(y[i]));
    if (order) return order;
  }
  // A release ranks above its pre-releases; build metadata breaks the last tie.
  if (x[4] !== y[4]) return !x[4] ? 1 : !y[4] ? -1 : compareIdentifiers(x[4], y[4]);
  if (x[5] !== y[5]) return !x[5] ? -1 : !y[5] ? 1 : compareIdentifiers(x[5], y[5]);
  return 0;
}

// Would a directory named `version` be loaded instead of the installed one?
const outranks = (host, version, installed) => host.loadsHighestVersion
  && (version === 'local' || (installed !== 'local' && compareVersions(version, installed) > 0));

// Where a root sits in a host's cache: <marketplace>/<plugin>/<version>, or a
// folder inside one, whose version root is then `root`.
function placeOf(host, root) {
  if (!host.cacheDir) return null;
  const parts = toPosix(relative(host.cacheDir, root)).split('/');
  if (parts.length < 3 || parts.some((p) => !p || p === '..')) return null;
  const [marketplace, plugin, version] = parts;
  const base = join(resolve(host.cacheDir), marketplace, plugin);
  return { marketplace, plugin, version, base, root: join(base, version) };
}

// -- Records -----------------------------------------------------------

function recordEntries(host, name) {
  try {
    return Object.entries(JSON.parse(readFileSync(join(host.stateDir, name), 'utf8')));
  } catch {
    return [];
  }
}

function readRecords(host) {
  // Older sessions still write/prune roots.json. Keep its ISO-string format
  // and remember retirements separately, independent of those old writers.
  const roots = recordEntries(host, RECORDS).map(([root, seenAt]) => [root, { seenAt }]);
  return new Map([...roots, ...recordEntries(host, RETIRED)].flatMap(([root, value]) => {
    const seen = Date.parse(value?.seenAt);
    if (!Number.isFinite(seen) || !placeOf(host, root)) return [];
    const path = toPosix(resolve(root));
    return [[rootKey(path), { path, seen, retired: Date.parse(value?.retiredAt), shadowed: value?.shadowed === true }]];
  }));
}

// What is gone, as { path, retired, at } by key, an entry past its time left out.
function readGone(host, now = Date.now()) {
  return new Map(recordEntries(host, GONE).flatMap(([root, value]) => {
    const [retired, at] = [Date.parse(value?.retiredAt), Date.parse(value?.goneAt)], path = toPosix(resolve(root));
    return Number.isFinite(retired) && now - at < RECORD_TTL_MS ? [[rootKey(path), { path, retired, at }]] : [];
  }));
}

function writeGone(host, gone) {
  writeState(host, [[GONE, Object.fromEntries([...gone.values()].map(({ path, retired, at }) => [path, { retiredAt: new Date(retired).toISOString(), goneAt: new Date(at).toISOString() }]))]]);
}

// Records of roots another process took away meanwhile are not written back.
function writeRecords(host, records) {
  const roots = {}, retiredRoots = {}, gone = readGone(host);
  for (const [key, { path, seen, retired, shadowed }] of records) {
    if (gone.has(key)) continue;
    const seenAt = new Date(seen).toISOString();
    roots[path] = seenAt;
    if (Number.isFinite(retired)) retiredRoots[path] = { seenAt, retiredAt: new Date(retired).toISOString(), shadowed };
  }
  writeState(host, [[RETIRED, retiredRoots], [RECORDS, roots]]);
}

function writeState(host, files) {
  try {
    mkdirSync(host.stateDir, { recursive: true });
    for (const [name, data] of files) {
      const file = join(host.stateDir, name);
      if (!Object.keys(data).length && !existsSync(file)) continue;
      const text = JSON.stringify(data, null, 2) + '\n';
      try { if (readFileSync(file, 'utf8') === text) continue; } catch { /* first write */ }
      const tmp = file + '.' + process.pid;
      writeFileSync(tmp, text);
      renameSync(tmp, file);
    }
  } catch { /* a state write must not fail the session */ }
}

// Every version directory in the host's cache that is installed right now.
function installedRoots(host, gone) {
  const manifest = host.manifestDir;
  if (!host.cacheDir || !manifest) return [];
  const roots = [];
  for (const marketplace of childNames(host.cacheDir)) {
    for (const plugin of childNames(join(host.cacheDir, marketplace))) {
      roots.push(...installsIn(join(host.cacheDir, marketplace, plugin), host, gone));
    }
  }
  return roots;
}

// -- Finding and restoring ---------------------------------------------

// Every root a live session may still run from that does not hold a working
// copy, plus the ones already restored. `state` is `missing` (removed whole,
// known from a record, or a junction the host refuses as a root), `emptied`
// (left on disk empty or holding only links, which the host refuses),
// `restored`, `outdated` (a copy of a version no longer installed), `lapsed` (a
// copy whose record expired), `backup` (a copy or an empty root at a host's
// temporary backup name, CASE-45) or `shadowing` (empty or links only, ranked above
// the installed version, and named by no record, so the host loads it in place
// of the install). Reads only: `status` reports from this.
const rootKey = (path) => toPosix(resolve(path)).toLowerCase();

export function staleRoots(host) {
  return rootPlan(host).findings;
}

// How long a host may take from placing a version to removing the others. Codex took 78 s over thirteen on a loaded machine
// (2026-12-24), so a version that was gone and is there again is judged once it has stood eight times that.
const INSTALL_SETTLES_MS = 10 * 60 * 1000;

function rootPlan(host, { now, refresh = false, processes = hostProcesses } = {}) {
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

// How the restore of a vacant root ends its line in root-watch.log, before it says how the root
// came back when that was from a retained bundle; status reads the line back (CASE-46).
export const FOUND_GONE = ' ms after this scan found it gone';
export const RESTORED_BY = { spare: 'from its spare', copy: 'by a copy of its bundle' };
// Then the stages of that restore: when the scan found the root gone, and how many ms later the
// restore of the root started, the check of what goes in ended, the root was whole again and it was
// checked against its bundle, so the log tells where the time went (CASE-48) and placed minus
// started splits into checking and moving (CASE-49). Status reads these back too, and a line
// written before the check had its own stage still parses.
export const STAGES = '; found (\\S+Z), started \\+(\\d+) ms(?:, checked \\+(\\d+) ms)?, placed \\+(\\d+) ms, confirmed \\+(\\d+) ms';
const stages = (found, { started, checked, placed, confirmed }) => '; found ' + new Date(found).toISOString()
  + ', started +' + (started - found) + ' ms, checked +' + (checked - found) + ' ms, placed +' + (placed - found)
  + ' ms, confirmed +' + (confirmed - found) + ' ms';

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
    say((how
      ? 'restored original plugin bundle ' + s.plugin + '/' + s.version + ' (' + s.marketplace + ')'
      : (s.state === 'missing' ? 'restored removed root ' : 'recopied ') + s.plugin + '/' + s.version
        + ' as a copy of ' + s.currentVersion + ' for the sessions still running from it (' + s.marketplace + ')')
      + (vacant ? ', ' + (times.placed - s.found) + FOUND_GONE : '')
      + (how ? ', ' + RESTORED_BY[how] : '')
      + (vacant ? stages(s.found, times) : ''));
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

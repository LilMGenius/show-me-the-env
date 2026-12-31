// What stands in a host's plugin cache: which version folders are installs, which are copies hook repair
// made, which are only leftovers, and which install is the newest.
import { existsSync, lstatSync, readdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import { isRetainedRoot } from './retention.mjs';
import { readCopyMark, RETIRED_PLUGINS } from './retired.mjs';
import { readGone, rootKey } from './root-records.mjs';
import { compareVersions } from './versions.mjs';

// The file that marks a restored copy and names the installed version it copies.
export const COPY_MARK = '.agenv-restored';

// Plugins the engine shipped as under an earlier name, keyed <marketplace>/<plugin>: the plugin that
// carries it now, and the marketplace that plugin is in. A root of the earlier name is restored from
// the newest installed version of it once the host has removed the earlier plugin (CASE-38).
const MARKETPLACE = 'show-me-the-env';
const PLUGIN = 'agenv';
const RENAMED = Object.fromEntries(RETIRED_PLUGINS.map((p) => [p.marketplace + '/' + p.plugin, { plugin: PLUGIN, marketplace: MARKETPLACE }]));

export const lstatOf = (path) => {
  try {
    return lstatSync(path);
  } catch {
    return null;
  }
};

export const childNames = (dir) => {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
};

export const isRealDir = (path) => {
  const st = lstatOf(path);
  return Boolean(st && st.isDirectory() && !st.isSymbolicLink());
};

export const copiedVersion = (root) => readCopyMark(root, COPY_MARK);

// A host swapping in a new version may first rename the old one to
// <version>.backup-<ms> and delete it once the new one is in. No session loads
// from that name while it is there by design, so it is never an install, a
// root to record or a root to restore; a copy agenv once put there is taken
// away, since Codex would load it above the install (CASE-45).
const HOST_BACKUP = /\.backup-\d+$/;
export const isHostBackup = (root) => HOST_BACKUP.test(basename(root));

// An installed version: a real directory whose manifest directory is real, and
// which is not a copy we restored.
const isInstalled = (root, host) => !isHostBackup(root) && isRealDir(root) && isRealDir(join(root, host.manifestDir))
  && existsSync(join(root, host.manifestDir, 'plugin.json')) && copiedVersion(root) === null && !isRetainedRoot(host, root);

// Empty, or holding nothing but links: what an upgrade, or an earlier release
// of this repair, left of a version.
export const isEmptied = (root, host) => isRealDir(root) && !isInstalled(root, host)
  && childNames(root).every((name) => lstatOf(join(root, name))?.isSymbolicLink());

// The installed versions of one plugin. A version put back from its original bytes after its bundle was forgotten carries no mark, so
// one that was taken away for good counts as an install only when it is the only version there, as after the host installed it again.
export function installsIn(base, host, gone) {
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
export function installedFor(host, place, gone) {
  const current = newestInstalled(place.base, host, gone);
  if (current) return { dir: current, version: basename(current), same: true };
  const renamed = RENAMED[place.marketplace + '/' + place.plugin];
  const now = renamed && newestInstalled(join(host.cacheDir, renamed.marketplace ?? place.marketplace, renamed.plugin), host, gone);
  if (!now) return null;
  return { dir: now, version: renamed.plugin + '/' + basename(now), same: false };
}

// Every version directory in the host's cache that is installed right now.
export function installedRoots(host, gone) {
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

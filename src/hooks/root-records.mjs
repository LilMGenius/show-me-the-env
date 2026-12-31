// What hook repair remembers of the version roots it has seen, in the host's state folder: which there
// were, which were replaced and when, and which are gone for good.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { toPosix } from './env.mjs';

// How long skills.json keeps a skill folder no heal has listed since (CASE-37), and how long an earlier release keeps an entry of
// roots.json, so an installed root's entry is renewed well inside it. A retired root waits for no clock (CASE-51).
export const RECORD_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const RECORDS = 'roots.json';
const RETIRED = 'retired-roots.json';
// The roots taken away for good, each with when it was replaced. A repair that began before one went holds the earlier records in
// memory for as long as it runs, and puts the root and its record back; two that took 41 and 55 s did that to 17 roots on 2026-12-25.
// Kept as long as an earlier release keeps a record it wrote back.
const GONE = 'gone-roots.json';

// One root under every spelling of its path.
export const rootKey = (path) => toPosix(resolve(path)).toLowerCase();

// Where a root sits in a host's cache: <marketplace>/<plugin>/<version>, or a
// folder inside one, whose version root is then `root`.
export function placeOf(host, root) {
  if (!host.cacheDir) return null;
  const parts = toPosix(relative(host.cacheDir, root)).split('/');
  if (parts.length < 3 || parts.some((p) => !p || p === '..')) return null;
  const [marketplace, plugin, version] = parts;
  const base = join(resolve(host.cacheDir), marketplace, plugin);
  return { marketplace, plugin, version, base, root: join(base, version) };
}

function recordEntries(host, name) {
  try {
    return Object.entries(JSON.parse(readFileSync(join(host.stateDir, name), 'utf8')));
  } catch {
    return [];
  }
}

export function readRecords(host) {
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
export function readGone(host, now = Date.now()) {
  return new Map(recordEntries(host, GONE).flatMap(([root, value]) => {
    const [retired, at] = [Date.parse(value?.retiredAt), Date.parse(value?.goneAt)], path = toPosix(resolve(root));
    return Number.isFinite(retired) && now - at < RECORD_TTL_MS ? [[rootKey(path), { path, retired, at }]] : [];
  }));
}

export function writeGone(host, gone) {
  writeState(host, [[GONE, Object.fromEntries([...gone.values()].map(({ path, retired, at }) => [path, { retiredAt: new Date(retired).toISOString(), goneAt: new Date(at).toISOString() }]))]]);
}

// Records of roots another process took away meanwhile are not written back.
export function writeRecords(host, records) {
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

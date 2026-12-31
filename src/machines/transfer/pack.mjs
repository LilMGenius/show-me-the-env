import fs from 'node:fs';
import path from 'node:path';
import { rebuildable, rebuildableBelow } from '../../rebuildable.mjs';
import { FORMAT_VERSION, SESSION_FORMAT, PAYLOAD, RECORDS, RECEIPT, REPORTS, TransferError, checksum, contains, fileStreams, localFolder, nodeAt, place, sessionRoots, sessionSkip, skip, under } from './bundle.mjs';

async function sqliteSources(home, roots) {
  if (!roots.includes('.codex')) return new Map();
  const root = under(home, '.codex');
  const paths = fs.readdirSync(root).filter(name => /^(?:state|thread_history)_\d+\.sqlite$/.test(name)).sort();
  if (!paths.length) return new Map();
  const { DatabaseSync, backup } = await import('node:sqlite');
  if (typeof backup !== 'function') throw new TransferError('Codex session snapshots with SQLite require Node 22.16 or later.');
  const readers = new Map();
  try {
    for (const name of paths) {
      const rel = '.codex/' + name;
      const source = under(home, rel);
      if (!nodeAt(source)?.isFile()) throw new Error('Invalid session database.');
      const db = new DatabaseSync(source, { readOnly: true });
      const reader = { db, backup, version: null };
      readers.set(rel, reader);
      reader.version = db.prepare('PRAGMA data_version').get().data_version;
    }
    return readers;
  } catch (error) {
    for (const { db } of readers.values()) db.close();
    throw error;
  }
}

function selectFolders(home, folder, roots, { sessions, again }) {
  home = localFolder(home);
  const dir = localFolder(folder, true);
  if (!roots?.length) throw new TransferError('Select at least one folder with --root.');
  if (sessions) roots = roots.map(kind => {
    if (!Object.hasOwn(sessionRoots, kind)) throw new TransferError('Select codex or claude with --root.');
    return sessionRoots[kind];
  });
  const againBelow = rebuildableBelow(home, again);
  const selected = roots.map(rel => {
    const reason = sessions ? null : skip(rel) ?? againBelow(rel, true);
    if (reason) throw new TransferError('This folder is excluded from offline transfers (' + reason + ').');
    const src = under(home, rel);
    if (!nodeAt(src)?.isDirectory() || contains(src, dir)) throw new TransferError('Select an existing folder separate from the transfer.');
    return src;
  });
  if (selected.some((src, i) => selected.some((other, j) => i !== j && contains(src, other)))) throw new TransferError('Overlapping selections.');
  return { home, dir, roots };
}

function* entries(home, rel, { sessions, again }) {
  const src = path.join(home, rel);
  const source = fs.lstatSync(src);
  const directory = source.isDirectory();
  const reason = sessions ? sessionSkip(rel, directory) : (directory ? again(src) : null) ?? skip(rel);
  if (reason) {
    yield { rel, src, reason };
    return;
  }
  if (directory) {
    const children = fs.readdirSync(src).sort();
    if (!children.length) yield { rel, directory: true };
    for (const child of children) yield* entries(home, rel + '/' + child, { sessions, again });
  } else if (source.isFile() && source.nlink === 1) {
    yield { rel, src, source };
  } else {
    yield { reason: 'link or special file' };
  }
}

export function planPack(home, folder, roots, { env } = {}) {
  const again = rebuildable({ home, env });
  const selection = selectFolders(home, folder, roots, { again });
  const { bavail, bsize } = fs.statfsSync(path.dirname(selection.dir));
  const result = { roots: selection.roots, folder: selection.dir, availableBytes: bavail * bsize, files: 0, bytes: 0, largestFileBytes: 0,
    emptyDirectories: 0, excluded: 0, excludedByReason: {}, repositories: 0, linkedWorktrees: 0 };
  for (const root of selection.roots) {
    for (const row of entries(selection.home, root, { again })) {
      if (row.reason) {
        result.excluded++;
        result.excludedByReason[row.reason] = (result.excludedByReason[row.reason] ?? 0) + 1;
        if (row.rel && /(?:^|\/)\.git$/i.test(row.rel)) {
          const metadata = fs.lstatSync(row.src);
          if (metadata.isDirectory()) result.repositories++;
          if (metadata.isFile()) result.linkedWorktrees++;
        }
      } else if (row.directory) {
        result.emptyDirectories++;
      } else {
        result.files++;
        result.bytes += row.source.size;
        result.largestFileBytes = Math.max(result.largestFileBytes, row.source.size);
      }
    }
  }
  return result;
}

export async function pack(home, folder, roots, { sessions = false, env } = {}) {
  const again = rebuildable({ home, env });
  const selected = selectFolders(home, folder, roots, { sessions, again });
  const { dir } = selected;
  fs.mkdirSync(dir, { mode: 0o700 });
  const data = path.join(dir, PAYLOAD);
  const reports = path.join(dir, REPORTS);
  fs.mkdirSync(data);
  fs.mkdirSync(reports);
  const log = path.join(reports, RECORDS);
  const fd = fs.openSync(log, 'wx');
  const result = { format: sessions ? SESSION_FORMAT : FORMAT_VERSION, ...(sessions ? { kind: 'sessions' } : {}), files: 0, bytes: 0, copied: 0, same: 0, excluded: 0, excludedByReason: {}, errors: 0, conflicts: 0 };
  const streams = fileStreams(sessions);
  const record = row => fs.writeSync(fd, JSON.stringify(row) + '\n');
  function exclude(reason) {
    result.excluded++;
    result.excludedByReason[reason] = (result.excludedByReason[reason] ?? 0) + 1;
    record({ skip: reason });
  }
  const readers = new Map();
  async function copy({ rel, src, source, directory, reason }) {
    if (reason) return exclude(reason);
    if (directory) {
      fs.mkdirSync(under(data, rel, true));
      record({ rel, directory: true });
      return;
    }
    const snapshot = readers.get(rel);
    if (sessions && /^\.codex\/(?:state|thread_history)_\d+\.sqlite$/.test(rel) && !snapshot) {
      throw new Error('Session database appeared during transfer.');
    }
    const srcDigest = snapshot ? null : checksum(src, !sessions);
    if (!snapshot && !srcDigest) return exclude('private');
    const zoneSha = await streams.read(src);
    if (zoneSha === false) return exclude('private or unsupported stream');
    const dest = under(data, rel, true);
    if (snapshot) {
      // SQLite's online backup combines the database and WAL into a standalone database.
      fs.closeSync(fs.openSync(dest, 'wx'));
      await snapshot.backup(snapshot.db, dest);
    } else {
      await place(src, dest, { sha: srcDigest, zoneSha, mtime: source.mtimeMs }, streams);
      const after = nodeAt(src);
      if (after.size !== source.size || after.mtimeMs !== source.mtimeMs) throw new Error('Source changed during transfer.');
    }
    const size = fs.statSync(dest).size;
    result.files++;
    result.copied++;
    result.bytes += size;
    record({ rel, sha: srcDigest ?? checksum(dest), zoneSha, size, mtime: source.mtimeMs });
  }
  try {
    if (sessions) {
      for (const [rel, reader] of await sqliteSources(selected.home, selected.roots)) readers.set(rel, reader);
    }
    for (const rel of selected.roots) {
      for (const row of entries(selected.home, rel, { sessions, again })) await copy(row);
    }
    for (const { db, version } of readers.values()) {
      if (db.prepare('PRAGMA data_version').get().data_version !== version) throw new Error('Session database changed during transfer.');
    }
    fs.fsyncSync(fd);
  } finally {
    streams.close();
    fs.closeSync(fd);
    for (const { db } of readers.values()) db.close();
  }
  result.digest = checksum(log);
  fs.writeFileSync(path.join(reports, RECEIPT), JSON.stringify(result, null, 2) + '\n', { flag: 'wx' });
  return result;
}

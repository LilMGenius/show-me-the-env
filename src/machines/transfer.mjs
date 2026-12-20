// Offline format 1 keeps files and the reviewed inventory outside the profile.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createInterface } from 'node:readline';
import { looksSecret, secretNamed, secretPlaced } from '../redact.mjs';
import { UsageError } from '../commands/context.mjs';
import { EXIT } from '../exit-codes.mjs';

function checksum(file, screen = false) {
  const hash = createHash('sha256');
  const fd = fs.openSync(file, 'r');
  const buffer = Buffer.allocUnsafe(64 * 1024);
  let tail = '';
  try {
    for (let n; (n = fs.readSync(fd, buffer)) > 0;) {
      const chunk = buffer.subarray(0, n);
      if (screen) {
        const text = tail + chunk.toString('utf8');
        if (looksSecret(text)) return null;
        // Keep signatures that straddle a block, including the longest token prefix.
        tail = text.slice(-128);
      }
      hash.update(chunk);
    }
    return hash.digest('hex');
  } finally { fs.closeSync(fd); }
}

function parts(rel) {
  if (typeof rel !== 'string' || !rel || rel.includes('\\')) throw new UsageError('Select a relative path using forward slashes.');
  const names = rel.split('/');
  if (names.some(n => !n || /[:\x00-\x1f<>|"?*]|[ .]$|^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(n))) {
    throw new UsageError('Unsafe transfer path.');
  }
  return names;
}

function skip(rel) {
  const names = parts(rel);
  if (names.some(n => /^onedrive/i.test(n))) return 'cloud';
  if (names.some(n => secretNamed(n) || secretPlaced(n)
    || /^(?:\.ssh|\.gnupg|\.aws|\.azure|\.kube|\.docker|\.git|\.agenv|\.cli-proxy-api|\.opencodex|\.codex|\.claude|\.config|\.local|appdata|keychains|user data|\.mozilla|private-keys-v1\.d|\.pypirc|\.dockerconfigjson|local state|cookies(?:-journal)?|login data(?:-journal)?|web data|.*\.(?:kdbx|ppk|gpg|asc|pub|p8|jwk|keytab))$/i.test(n)
    || /(?:^|[-_. ])(?:auth(?:entication|orization)?|oauth2?|logins?|passwords?|tokens?|(?:api|private|public)?keys?|keyrings?)(?:$|[-_. ])/i.test(n))) return 'private';
  if (names.some(n => /^(?:node_modules|\.venv|__pycache__|\.pytest_cache|\.next|\.turbo|\.parcel-cache|\.gradle)$/i.test(n))) return 'rebuild';
  return null;
}

// Session bundles admit only known history files. Credentials and per-client settings stay outside the bundle.
const sessionRoots = { codex: '.codex', claude: '.claude' };

function sessionEntry(rel, directory) {
  const [root, store, ...tail] = parts(rel);
  const basename = tail.at(-1) ?? store;
  if (skip(tail.join('/') || 'entry')) return false;
  if (directory && !store) return Object.values(sessionRoots).includes(root);
  if (root === '.codex') {
    if (store === 'sessions' || store === 'archived_sessions') {
      return directory || /^rollout-.*\.jsonl(?:\.zst)?$/i.test(basename);
    }
    return !directory && !tail.length && /^(?:state_\d+\.sqlite|thread_history_\d+\.sqlite|session_index\.jsonl|history\.jsonl)$/.test(store);
  }
  if (root === '.claude') {
    if (store === 'projects' || store === 'transcripts') return directory || /\.jsonl(?:\.zst)?$/i.test(basename);
    return !directory && !tail.length && store === 'history.jsonl';
  }
  return false;
}

function sessionSkip(rel, directory) {
  return sessionEntry(rel, directory) ? null : 'outside selected session records';
}

async function sqliteSources(home, roots) {
  if (!roots.includes('.codex')) return new Map();
  const root = under(home, '.codex');
  const paths = fs.readdirSync(root).filter(name => /^(?:state|thread_history)_\d+\.sqlite$/.test(name)).sort();
  if (!paths.length) return new Map();
  const { DatabaseSync, backup } = await import('node:sqlite');
  if (typeof backup !== 'function') throw new UsageError('Codex session snapshots with SQLite require Node 22.16 or later.');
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

function nodeAt(file) {
  const st = fs.lstatSync(file, { throwIfNoEntry: false });
  if (st?.isSymbolicLink() || (st?.isFile() && st.nlink !== 1)) throw new UsageError('Links are not allowed in transfer paths.');
  return st;
}

function under(root, rel, create = false) {
  const names = parts(rel);
  let file = root;
  for (const [i, name] of names.entries()) {
    file = path.join(file, name);
    const st = nodeAt(file);
    if (i === names.length - 1) break;
    if (st && !st.isDirectory()) throw new UsageError('A transfer path has a non-directory parent.');
    if (!st && create) fs.mkdirSync(file, { mode: 0o700 });
  }
  return file;
}

function localFolder(input, fresh = false) {
  if (!input || /^[\\/]{2}|^[a-z]+:\/\//i.test(input)) throw new UsageError('Choose a local folder.');
  const folder = path.resolve(input);
  const root = path.parse(folder).root;
  if (/^[\\/]{2}/.test(root)) throw new UsageError('Choose a local folder.');
  const relative = path.relative(root, folder).split(path.sep).join('/');
  if (!relative || skip(relative.replace(/(^|\/)AppData\/Local\/Temp\//i, '$1Temp/'))) throw new UsageError('Choose a separate local folder.');
  under(root, relative);
  if (fresh ? nodeAt(folder) || !nodeAt(path.dirname(folder))?.isDirectory() : !nodeAt(folder)?.isDirectory()) {
    throw new UsageError(fresh ? 'Choose a new transfer folder under an existing directory.' : 'Choose an existing local folder.');
  }
  return folder;
}

function contains(root, file) {
  const rel = path.relative(root, file);
  return !path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep);
}

function place(src, dest, sha, mtime) {
  fs.copyFileSync(src, dest, fs.constants.COPYFILE_EXCL);
  if (checksum(dest) !== sha) throw new Error('Copy differs.');
  if (Number.isFinite(mtime)) fs.utimesSync(dest, new Date(), new Date(mtime));
}

async function pack(home, folder, roots, sessions = false) {
  home = localFolder(home);
  const dir = localFolder(folder, true);
  if (!roots?.length) throw new UsageError('Select at least one folder with --root.');
  if (sessions) roots = roots.map(kind => {
    if (!Object.hasOwn(sessionRoots, kind)) throw new UsageError('Select codex or claude with --root.');
    return sessionRoots[kind];
  });
  const selected = roots.map(rel => {
    if (!sessions && skip(rel)) throw new UsageError('This folder is excluded from offline transfers.');
    const src = under(home, rel);
    if (!nodeAt(src)?.isDirectory() || contains(src, dir)) throw new UsageError('Select an existing folder separate from the transfer.');
    return src;
  });
  if (selected.some((src, i) => selected.some((other, j) => i !== j && contains(src, other)))) throw new UsageError('Overlapping selections.');

  fs.mkdirSync(dir, { mode: 0o700 });
  const data = path.join(dir, '01-Files');
  const reports = path.join(dir, '02-Reports');
  fs.mkdirSync(data);
  fs.mkdirSync(reports);
  const log = path.join(reports, 'records.jsonl');
  const fd = fs.openSync(log, 'wx');
  const result = { format: 1, ...(sessions ? { kind: 'sessions' } : {}), files: 0, bytes: 0, copied: 0, same: 0, excluded: 0, errors: 0, conflicts: 0 };
  const record = row => fs.writeSync(fd, JSON.stringify(row) + '\n');
  function exclude(reason) {
    result.excluded++;
    record({ skip: reason });
  }
  const readers = new Map();
  async function visit(rel) {
    const src = path.join(home, rel);
    const st = sessions ? fs.lstatSync(src) : null;
    const reason = sessions ? sessionSkip(rel, st.isDirectory()) : skip(rel);
    if (reason) return exclude(reason);
    const source = st ?? fs.lstatSync(src);
    if (source.isDirectory()) {
      const children = fs.readdirSync(src).sort();
      if (!children.length) {
        fs.mkdirSync(under(data, rel, true));
        record({ rel, directory: true });
      }
      for (const child of children) await visit(rel + '/' + child);
      return;
    }
    if (!source.isFile() || source.nlink !== 1) return exclude('link or special file');
    const snapshot = readers.get(rel);
    if (sessions && /^\.codex\/(?:state|thread_history)_\d+\.sqlite$/.test(rel) && !snapshot) {
      throw new Error('Session database appeared during transfer.');
    }
    const srcDigest = snapshot ? null : checksum(src, !sessions);
    if (!snapshot && !srcDigest) return exclude('private');
    const dest = under(data, rel, true);
    if (snapshot) {
      // SQLite's online backup combines the database and WAL into a standalone database.
      fs.closeSync(fs.openSync(dest, 'wx'));
      await snapshot.backup(snapshot.db, dest);
    } else {
      place(src, dest, srcDigest, source.mtimeMs);
      const after = nodeAt(src);
      if (after.size !== source.size || after.mtimeMs !== source.mtimeMs) throw new Error('Source changed during transfer.');
    }
    const size = fs.statSync(dest).size;
    result.files++;
    result.copied++;
    result.bytes += size;
    record({ rel, sha: srcDigest ?? checksum(dest), size, mtime: source.mtimeMs });
  }
  try {
    if (sessions) {
      for (const [rel, reader] of await sqliteSources(home, roots)) readers.set(rel, reader);
    }
    for (const rel of roots) await visit(rel);
    for (const { db, version } of readers.values()) {
      if (db.prepare('PRAGMA data_version').get().data_version !== version) throw new Error('Session database changed during transfer.');
    }
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
    for (const { db } of readers.values()) db.close();
  }
  result.digest = checksum(log);
  fs.writeFileSync(path.join(reports, 'receipt.json'), JSON.stringify(result, null, 2) + '\n', { flag: 'wx' });
  return result;
}

async function check(folder, out, approve, retire) {
  const dir = localFolder(folder);
  const target = out && localFolder(out);
  if (target && (contains(dir, target) || contains(target, dir))) throw new UsageError('Restore outside the transfer folder.');
  const data = under(dir, '01-Files');
  const log = under(dir, '02-Reports/records.jsonl');
  const end = under(dir, '02-Reports/receipt.json');
  if (!nodeAt(data)?.isDirectory() || !nodeAt(log)?.isFile() || !nodeAt(end)?.isFile()) throw new Error('Incomplete transfer.');
  const receipt = JSON.parse(fs.readFileSync(end, 'utf8'));
  if (receipt.format !== 1 || receipt.errors !== 0 || receipt.conflicts !== 0 || checksum(log) !== receipt.digest) {
    throw new Error('Incomplete or changed inventory.');
  }
  if (receipt.kind !== undefined && receipt.kind !== 'sessions') throw new Error('Unknown transfer kind.');
  const sessions = receipt.kind === 'sessions';
  if (retire && sessions) throw new UsageError('Keep session bundles until the destination app and its history have been verified.');
  const result = { ...(sessions ? { kind: receipt.kind } : {}), files: 0, bytes: 0, same: 0, missing: 0, copied: 0, conflicts: 0, excluded: 0, digest: receipt.digest };
  const pending = [];
  const seen = new Set();
  const rows = createInterface({ input: fs.createReadStream(log), crlfDelay: Infinity });
  for await (const line of rows) {
    const row = JSON.parse(line);
    if (row.skip) { result.excluded++; continue; }
    const { rel, sha, size, directory } = row;
    if (sessions ? sessionSkip(rel, directory === true) : skip(rel)) throw new UsageError('Excluded path in transfer inventory.');
    const key = process.platform === 'win32' ? rel.toLowerCase() : rel;
    if (seen.has(key) || row.error || (directory !== undefined && directory !== true)) throw new Error('Invalid transfer record.');
    seen.add(key);
    const src = under(data, rel);
    const st = nodeAt(src);
    const alreadyRetired = retire && !directory && !st;
    if (directory ? !st?.isDirectory() : !sha || (!alreadyRetired && (!st?.isFile() || st.size !== size || checksum(src, !sessions) !== sha))) {
      throw new Error('Invalid transfer payload.');
    }
    if (!directory) { result.files++; result.bytes += size; }
    if (!target) continue;
    const dest = under(target, rel);
    const current = nodeAt(dest);
    const matches = directory ? current?.isDirectory() : current?.isFile() && current.size === size && checksum(dest) === sha;
    if (retire) {
      if (!matches) result.conflicts++;
      else if (!directory && !alreadyRetired) pending.push(row);
      else result.same++;
    } else if (!current) pending.push(row);
    else if (matches) result.same++;
    else result.conflicts++;
  }
  for (const k of ['files', 'bytes', 'excluded']) if (result[k] !== receipt[k]) throw new Error('Receipt mismatch.');
  if (checksum(log) !== receipt.digest) throw new Error('Transfer changed during verification.');
  if (!target) return result;
  if (retire) {
    if (result.conflicts) throw new UsageError('The destination has missing or different paths. No transfer files were removed.', EXIT.conflict);
    result.remaining = pending.length;
    result.removed = 0;
    const review = createHash('sha256').update(JSON.stringify(['retire', receipt.digest, dir, target]));
    for (const row of pending) review.update(JSON.stringify(row.rel) + '\n');
    result.approval = review.digest('hex');
    if (approve === undefined) return result;
    if (approve !== result.approval) throw new UsageError('Retirement preview changed. Review the destination again.', EXIT.conflict);
    for (const { rel, sha } of pending) {
      const src = under(data, rel);
      const dest = under(target, rel);
      if (checksum(src) !== sha || checksum(dest) !== sha) throw new UsageError('File changed during retirement. Preview again to resume.', EXIT.conflict);
      fs.unlinkSync(src);
      result.removed++;
      result.remaining--;
    }
    return result;
  }
  result.missing = pending.length;
  const review = createHash('sha256').update(JSON.stringify([receipt.digest, target]));
  for (const row of pending) review.update(JSON.stringify(row.rel) + '\n');
  result.approval = review.digest('hex');
  if (result.conflicts) throw new UsageError('Destination conflicts. Choose another folder. Nothing was restored.', EXIT.conflict);
  if (approve === undefined) return result;
  if (approve !== result.approval) throw new UsageError('Restore preview changed. Review the destination again.', EXIT.conflict);
  // Use only the paths and hashes checked above, even if the inventory is replaced.
  for (const row of pending) {
    const dest = under(target, row.rel, true);
    if (nodeAt(dest)) throw new UsageError('Destination changed during restore.', EXIT.conflict);
    if (row.directory) fs.mkdirSync(dest, { mode: 0o700 });
    else place(under(data, row.rel), dest, row.sha, row.mtime);
    result.copied++;
    result.missing--;
  }
  return result;
}

export async function transfer(values, home, [verb, folder, ...extra]) {
  const options = { pack: ['root'], 'pack-sessions': ['root'], verify: [], restore: ['out', 'approve'], retire: ['out', 'approve'] };
  if (!folder || extra.length || !Object.hasOwn(options, verb)
    || Object.keys(values).some(k => k !== 'json' && !options[verb].includes(k))
    || (['restore', 'retire'].includes(verb) && !values.out)) {
    throw new UsageError('Use machine transfer pack <folder> --root <relative folder>, pack-sessions <folder> --root <codex|claude>, verify <folder>, or restore/retire <folder> --out <destination> [--approve <digest>].');
  }
  let result;
  try {
    result = verb === 'pack' || verb === 'pack-sessions'
      ? await pack(home, folder, values.root, verb === 'pack-sessions') : await check(folder, values.out, values.approve, verb === 'retire');
  } catch (e) {
    if (e instanceof UsageError) throw e;
    throw new UsageError('Offline transfer failed. Check the source and inventory (' + (e.code ?? 'integrity check') + ').', EXIT.failure);
  }
  const review = (verb === 'restore' && result.missing > 0) || (verb === 'retire' && result.remaining > 0);
  const lines = [
    verb + ': ' + result.files + ' files, ' + result.bytes + ' bytes, ' + result.excluded + ' excluded',
    'Inventory SHA-256 ' + result.digest,
  ];
  if (verb === 'restore') lines.push(result.same + ' unchanged, ' + result.missing + ' missing, ' + result.copied + ' restored');
  if (verb === 'retire') lines.push(result.remaining + ' bundle files ready to remove, ' + result.removed + ' removed. The inventory and any unlisted files stay in place.');
  if (review) lines.push('Review the destination, then repeat with --approve ' + result.approval);
  return { status: review ? 'needs-approval' : verb === 'pack' || verb === 'pack-sessions' || result.copied || result.removed ? 'changed' : 'satisfied',
    exitCode: review ? EXIT.userAction : EXIT.ok, ...result, lines };
}

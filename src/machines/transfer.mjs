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

function pack(home, folder, roots) {
  home = localFolder(home);
  const dir = localFolder(folder, true);
  if (!roots?.length) throw new UsageError('Select at least one folder with --root.');
  const selected = roots.map(rel => {
    if (skip(rel)) throw new UsageError('This folder is excluded from offline transfers.');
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
  const result = { format: 1, files: 0, bytes: 0, copied: 0, same: 0, excluded: 0, errors: 0, conflicts: 0 };
  const record = row => fs.writeSync(fd, JSON.stringify(row) + '\n');
  function exclude(reason) {
    result.excluded++;
    record({ skip: reason });
  }
  function visit(rel) {
    const reason = skip(rel);
    if (reason) return exclude(reason);
    const src = path.join(home, rel);
    const st = fs.lstatSync(src);
    if (st.isDirectory()) {
      const children = fs.readdirSync(src).sort();
      if (!children.length) {
        fs.mkdirSync(under(data, rel, true));
        record({ rel, directory: true });
      }
      for (const child of children) visit(rel + '/' + child);
      return;
    }
    if (!st.isFile() || st.nlink !== 1) return exclude('link or special file');
    const sha = checksum(src, true);
    if (!sha) return exclude('private');
    place(src, under(data, rel, true), sha, st.mtimeMs);
    const after = nodeAt(src);
    if (after.size !== st.size || after.mtimeMs !== st.mtimeMs) throw new Error('Source changed during transfer.');
    result.files++;
    result.copied++;
    result.bytes += st.size;
    record({ rel, sha, size: st.size, mtime: st.mtimeMs });
  }
  try {
    for (const rel of roots) visit(rel);
    fs.fsyncSync(fd);
  } finally { fs.closeSync(fd); }
  result.digest = checksum(log);
  fs.writeFileSync(path.join(reports, 'receipt.json'), JSON.stringify(result, null, 2) + '\n', { flag: 'wx' });
  return result;
}

async function check(folder, out, approve) {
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
  const result = { files: 0, bytes: 0, same: 0, missing: 0, copied: 0, conflicts: 0, excluded: 0, digest: receipt.digest };
  const pending = [];
  const seen = new Set();
  const rows = createInterface({ input: fs.createReadStream(log), crlfDelay: Infinity });
  for await (const line of rows) {
    const row = JSON.parse(line);
    if (row.skip) { result.excluded++; continue; }
    const { rel, sha, size, directory } = row;
    if (skip(rel)) throw new UsageError('Excluded path in transfer inventory.');
    const key = process.platform === 'win32' ? rel.toLowerCase() : rel;
    if (seen.has(key) || row.error || (directory !== undefined && directory !== true)) throw new Error('Invalid transfer record.');
    seen.add(key);
    const src = under(data, rel);
    const st = nodeAt(src);
    if (directory ? !st?.isDirectory() : !st?.isFile() || st.size !== size || !sha || checksum(src, true) !== sha) {
      throw new Error('Invalid transfer payload.');
    }
    if (!directory) { result.files++; result.bytes += size; }
    if (!target) continue;
    const dest = under(target, rel);
    const current = nodeAt(dest);
    if (!current) pending.push(row);
    else if (directory ? current.isDirectory() : current.isFile() && current.size === size && checksum(dest) === sha) result.same++;
    else result.conflicts++;
  }
  for (const k of ['files', 'bytes', 'excluded']) if (result[k] !== receipt[k]) throw new Error('Receipt mismatch.');
  if (checksum(log) !== receipt.digest) throw new Error('Transfer changed during verification.');
  if (!target) return result;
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
  const options = { pack: ['root'], verify: [], restore: ['out', 'approve'] };
  if (!folder || extra.length || !Object.hasOwn(options, verb)
    || Object.keys(values).some(k => k !== 'json' && !options[verb].includes(k))
    || (verb === 'restore' && !values.out)) {
    throw new UsageError('Use machine transfer pack <folder> --root <relative folder>, verify <folder>, or restore <folder> --out <destination> [--approve <digest>].');
  }
  let result;
  try {
    result = verb === 'pack' ? pack(home, folder, values.root) : await check(folder, values.out, values.approve);
  } catch (e) {
    if (e instanceof UsageError) throw e;
    throw new UsageError('Offline transfer failed. Check the source and inventory (' + (e.code ?? 'integrity check') + ').', EXIT.failure);
  }
  const review = verb === 'restore' && result.missing > 0;
  const lines = [
    verb + ': ' + result.files + ' files, ' + result.bytes + ' bytes, ' + result.excluded + ' excluded',
    'Inventory SHA-256 ' + result.digest,
  ];
  if (verb === 'restore') lines.push(result.same + ' unchanged, ' + result.missing + ' missing, ' + result.copied + ' restored');
  if (review) lines.push('Review the destination, then repeat with --approve ' + result.approval);
  return { status: review ? 'needs-approval' : verb === 'pack' || result.copied ? 'changed' : 'satisfied',
    exitCode: review ? EXIT.userAction : EXIT.ok, ...result, lines };
}

import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createInterface } from 'node:readline';
import { looksSecret, secretNamed, secretPlaced } from '../../redact.mjs';
import { EXIT } from '../../exit-codes.mjs';

export const FORMAT_VERSION = 1;
export const PAYLOAD = '01-Files';
export const REPORTS = '02-Reports';
export const RECORDS = 'records.jsonl';
export const RECEIPT = 'receipt.json';

export function openBundle(dir) {
  const data = under(dir, PAYLOAD);
  const log = under(dir, REPORTS + '/' + RECORDS);
  const end = under(dir, REPORTS + '/' + RECEIPT);
  if (!nodeAt(data)?.isDirectory() || !nodeAt(log)?.isFile() || !nodeAt(end)?.isFile()) throw new Error('Incomplete transfer.');
  const receipt = JSON.parse(fs.readFileSync(end, 'utf8'));
  if (receipt.format !== FORMAT_VERSION || receipt.errors !== 0 || receipt.conflicts !== 0 || checksum(log) !== receipt.digest) {
    throw new Error('Incomplete or changed inventory.');
  }
  if (receipt.kind !== undefined && receipt.kind !== 'sessions') throw new Error('Unknown transfer kind.');
  return { data, log, receipt };
}

export async function* verifiedRecords(bundle, { allowMissingPayload = false } = {}) {
  const { data, log, receipt } = bundle;
  const sessions = receipt.kind === 'sessions';
  const count = { excluded: 0, files: 0, bytes: 0 };
  const seen = new Set();
  const rows = createInterface({ input: fs.createReadStream(log), crlfDelay: Infinity });
  for await (const line of rows) {
    const row = JSON.parse(line);
    if (row.skip) { count.excluded++; continue; }
    const { rel, sha, size, directory } = row;
    if (sessions ? sessionSkip(rel, directory === true) : skip(rel)) throw new TransferError('Excluded path in transfer inventory.');
    const key = process.platform === 'win32' ? rel.toLowerCase() : rel;
    if (seen.has(key) || row.error || (directory !== undefined && directory !== true)) throw new Error('Invalid transfer record.');
    seen.add(key);
    const src = under(data, rel);
    const st = nodeAt(src);
    const alreadyRetired = allowMissingPayload && !directory && !st;
    if (directory ? !st?.isDirectory() : !sha || (!alreadyRetired && (!st?.isFile() || st.size !== size || checksum(src, !sessions) !== sha))) {
      throw new Error('Invalid transfer payload.');
    }
    if (!directory) { count.files++; count.bytes += size; }
    yield { row, payloadPresent: Boolean(st) };
  }
  for (const k of ['files', 'bytes', 'excluded']) if (count[k] !== receipt[k]) throw new Error('Receipt mismatch.');
  if (checksum(log) !== receipt.digest) throw new Error('Transfer changed during verification.');
}

export class TransferError extends Error {
  constructor(message, exitCode = EXIT.invalidInput) {
    super(message);
    this.exitCode = exitCode;
  }
}

export function checksum(file, screen = false) {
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
  if (typeof rel !== 'string' || !rel || rel.includes('\\')) throw new TransferError('Select a relative path using forward slashes.');
  const names = rel.split('/');
  if (names.some(n => !n || /[:\x00-\x1f<>|"?*]|[ .]$|^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(n))) {
    throw new TransferError('Unsafe transfer path.');
  }
  return names;
}

export function skip(rel) {
  const names = parts(rel);
  if (names.some(n => /^onedrive/i.test(n))) return 'cloud';
  if (names.some(n => secretNamed(n) || secretPlaced(n)
    || /^(?:\.ssh|\.gnupg|\.aws|\.azure|\.kube|\.docker|\.git|\.agenv|\.cli-proxy-api|\.opencodex|\.codex|\.claude|\.config|\.local|appdata|keychains|user data|\.mozilla|private-keys-v1\.d|\.pypirc|\.dockerconfigjson|local state|cookies(?:-journal)?|login data(?:-journal)?|web data|.*\.(?:kdbx|ppk|gpg|asc|pub|p8|jwk|keytab))$/i.test(n)
    || /(?:^|[-_. ])(?:auth(?:entication|orization)?|oauth2?|logins?|passwords?|tokens?|(?:api|private|public)?keys?|keyrings?)(?:$|[-_. ])/i.test(n))) return 'private';
  if (names.some(n => /^(?:node_modules|\.venv|__pycache__|\.pytest_cache|\.next|\.turbo|\.parcel-cache|\.gradle)$/i.test(n))) return 'rebuild';
  return null;
}

// Session bundles admit only known history files. Credentials and per-client settings stay outside the bundle.
export const sessionRoots = { codex: '.codex', claude: '.claude' };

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

export function sessionSkip(rel, directory) {
  return sessionEntry(rel, directory) ? null : 'outside selected session records';
}

export function nodeAt(file) {
  const st = fs.lstatSync(file, { throwIfNoEntry: false });
  if (st?.isSymbolicLink() || (st?.isFile() && st.nlink !== 1)) throw new TransferError('Links are not allowed in transfer paths.');
  return st;
}

export function under(root, rel, create = false) {
  const names = parts(rel);
  let file = root;
  for (const [i, name] of names.entries()) {
    file = path.join(file, name);
    const st = nodeAt(file);
    if (i === names.length - 1) break;
    if (st && !st.isDirectory()) throw new TransferError('A transfer path has a non-directory parent.');
    if (!st && create) fs.mkdirSync(file, { mode: 0o700 });
  }
  return file;
}

export function localFolder(input, fresh = false) {
  if (!input || /^[\\/]{2}|^[a-z]+:\/\//i.test(input)) throw new TransferError('Choose a local folder.');
  const folder = path.resolve(input);
  const root = path.parse(folder).root;
  if (/^[\\/]{2}/.test(root)) throw new TransferError('Choose a local folder.');
  const relative = path.relative(root, folder).split(path.sep).join('/');
  if (!relative || skip(relative.replace(/(^|\/)AppData\/Local\/Temp\//i, '$1Temp/'))) throw new TransferError('Choose a separate local folder.');
  under(root, relative);
  if (fresh ? nodeAt(folder) || !nodeAt(path.dirname(folder))?.isDirectory() : !nodeAt(folder)?.isDirectory()) {
    throw new TransferError(fresh ? 'Choose a new transfer folder under an existing directory.' : 'Choose an existing local folder.');
  }
  return folder;
}

export function contains(root, file) {
  const rel = path.relative(root, file);
  return !path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep);
}

export function place(src, dest, sha, mtime) {
  fs.copyFileSync(src, dest, fs.constants.COPYFILE_EXCL);
  if (checksum(dest) !== sha) throw new Error('Copy differs.');
  if (Number.isFinite(mtime)) fs.utimesSync(dest, new Date(), new Date(mtime));
}

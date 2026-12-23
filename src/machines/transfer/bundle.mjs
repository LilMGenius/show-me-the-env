import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createInterface } from 'node:readline';
import { spawn } from 'node:child_process';
import { looksSecret, secretNamed, secretPlaced } from '../../redact.mjs';
import { EXIT } from '../../exit-codes.mjs';

export const FORMAT_VERSION = 2;
export const SESSION_FORMAT = 1;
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
  const legacy = receipt.kind === undefined && receipt.format === 1;
  const expected = receipt.kind === 'sessions' ? SESSION_FORMAT : FORMAT_VERSION;
  if ((!legacy && receipt.format !== expected) || receipt.errors !== 0 || receipt.conflicts !== 0 || checksum(log) !== receipt.digest) {
    throw new Error('Incomplete or changed inventory.');
  }
  if (receipt.kind !== undefined && receipt.kind !== 'sessions') throw new Error('Unknown transfer kind.');
  return { data, log, receipt, legacy };
}

export async function* verifiedRecords(bundle, { allowMissingPayload = false, streams }) {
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
    if (!directory && !sessions) {
      const observed = alreadyRetired ? undefined : await streams.read(src);
      if (bundle.legacy) {
        if (Object.hasOwn(row, 'zoneSha')) throw new TransferError('Unexpected stream record in a legacy transfer.', EXIT.failure);
        // Pin what survives for this copy only. It cannot prove what the original held.
        row.zoneSha = observed;
      }
      if (row.zoneSha !== null && (typeof row.zoneSha !== 'string' || !/^[a-f0-9]{64}$/.test(row.zoneSha))
        || (!alreadyRetired && observed !== row.zoneSha)) {
        throw new TransferError('Missing, changed or unsupported file streams. Keep the transfer and check it on Windows.', EXIT.failure);
      }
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

export function skip(rel, { knownDesktop = false } = {}) {
  const names = parts(rel);
  if (!knownDesktop && names.some(n => /^onedrive/i.test(n))) return 'cloud';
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

export function localFolder(input, fresh = false, { knownDesktop = false } = {}) {
  if (!input || /^[\\/]{2}|^[a-z]+:\/\//i.test(input)) throw new TransferError('Choose a local folder.');
  const folder = path.resolve(input);
  const root = path.parse(folder).root;
  if (/^[\\/]{2}/.test(root)) throw new TransferError('Choose a local folder.');
  const relative = path.relative(root, folder).split(path.sep).join('/');
  // A home-relative Desktop row may use the shell's own OneDrive redirection.
  if (!relative || skip(relative.replace(/(^|\/)AppData\/Local\/Temp\//i, '$1Temp/'), { knownDesktop })) {
    throw new TransferError('Choose a separate local folder.');
  }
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

// CopyFile on Windows includes named streams. Enumerate them before copying, even
// when Zone.Identifier is absent, so an unreviewed stream cannot travel with a file.
export function fileStreams(sessions) {
  if (sessions || process.platform !== 'win32') return { read: () => sessions ? undefined : null, close() {} };
  const command = String.raw`
    $ErrorActionPreference = 'Stop'
    while ($null -ne ($line = [Console]::ReadLine())) {
      $file = [Text.Encoding]::Unicode.GetString([Convert]::FromBase64String($line))
      $names = @(Get-Item -LiteralPath $file -Force -Stream * | ForEach-Object { $_.Stream })
      if ($names -cnotcontains ':$DATA') { throw 'Stream enumeration failed' }
      if ($names.Count -eq 1) { [Console]::WriteLine('none') }
      elseif ($names.Count -eq 2 -and $names -ccontains 'Zone.Identifier') { [Console]::WriteLine('zone') }
      else { [Console]::WriteLine('other') }
    }
  `;
  const exe = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const child = spawn(exe, ['-NoProfile', '-NonInteractive', '-Command', command], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const fail = error => child.stdout.destroy(error);
  child.on('error', fail);
  child.stdin.on('error', fail);
  return {
    async read(file) {
      child.stdin.write(Buffer.from(file, 'utf16le').toString('base64') + '\n');
      const { value } = await lines.next();
      if (value === 'none') return null;
      if (value === 'zone') return checksum(file + ':Zone.Identifier', true) ?? false;
      if (value === 'other') return false;
      throw new TransferError('Cannot enumerate file streams. Check Windows PowerShell and the file system.', EXIT.failure);
    },
    close() { child.stdin.end(); },
  };
}

export async function place(src, dest, row, streams) {
  const { sha, mtime, zoneSha } = row;
  if (await streams.read(src) !== zoneSha) throw new TransferError('Source file streams changed. Keep the source and preview again.', EXIT.failure);
  fs.copyFileSync(src, dest, fs.constants.COPYFILE_EXCL);
  if (checksum(dest) !== sha || await streams.read(dest) !== zoneSha) {
    throw new TransferError('Copied contents or file streams differ. Keep the source and use a drive that supports named streams.', EXIT.failure);
  }
  if (Number.isFinite(mtime)) fs.utimesSync(dest, new Date(), new Date(mtime));
}

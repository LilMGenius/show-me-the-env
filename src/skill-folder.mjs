// A skill folder as a load copies it: its files, its digest and the removal of a link that stood in its place.
import { readdirSync, readFileSync, rmdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { sha256 } from './canonical.mjs';

const byBytes = (a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b));

// The digest of a folder's files ({ path, size, sha256 } each, path relative and posix): sha256 over the
// lines "<sha256 of the file>  <relative posix path>", each ending in a newline, sorted in byte order.
export function digestOf(files) {
  const lines = files.map((f) => f.sha256 + '  ' + f.path + '\n').sort(byBytes);
  return { files, count: files.length, bytes: files.reduce((n, f) => n + f.size, 0), sha256: sha256(lines.join('')) };
}

// The files of a folder and its digest (digestOf). A .git entry is a checkout's own record and never part
// of a skill; a link inside the folder is refused, as scripts/skill-link-plan.mjs refuses it.
export function folderDigest(dir) {
  const files = [];
  const walk = (rel) => {
    for (const e of readdirSync(path.join(dir, rel), { withFileTypes: true })) {
      if (e.name === '.git') continue;
      const r = rel ? rel + '/' + e.name : e.name;
      if (e.isSymbolicLink()) throw new Error('a link inside ' + dir + ': ' + r);
      if (e.isDirectory()) walk(r);
      else if (e.isFile()) { const bytes = readFileSync(path.join(dir, r)); files.push({ path: r, size: bytes.length, sha256: sha256(bytes) }); }
    }
  };
  walk('');
  return digestOf(files);
}

// A link entry alone is removed; whatever it points at stays (removeLinkEntry in scripts/skill-link-apply.mjs).
export function removeLink(link) {
  try { rmSync(link); } catch (e) { if (['EISDIR', 'EPERM', 'ERR_FS_EISDIR'].includes(e.code)) rmdirSync(link); else throw e; }
}

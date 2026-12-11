// The entries of a .tar.gz (.tgz) or .zip archive, read into memory by this process alone, since the
// machine that takes the archive may have no unzip (a minimal Linux image) and GNU tar reads no zip. An
// archive is told by its first bytes, not its name. Each entry is { path, type, data }: path as the archive
// spells it with / between folders, type file, dir, link or other, and data the file's bytes. Every refusal
// is an Error naming what the archive holds; the caller decides what an entry may be.
import { gunzipSync, inflateRawSync } from 'node:zlib';

export function readArchive(bytes) {
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) return tarEntries(gunzipSync(bytes));
  if (bytes.readUInt32LE?.(0) === 0x04034b50 || bytes.readUInt32LE?.(0) === 0x06054b50) return zipEntries(bytes);
  throw new Error('it is neither a .tar.gz nor a .zip');
}

const text = (buf) => { const end = buf.indexOf(0); return buf.subarray(0, end < 0 ? buf.length : end).toString('utf8'); };
const octal = (buf) => { const s = text(buf).trim(); return s ? parseInt(s, 8) : 0; };

// A ustar archive with the GNU long-name and pax path records GNU tar and bsdtar write.
function tarEntries(buf) {
  const out = [];
  let long = null;
  for (let at = 0; at + 512 <= buf.length;) {
    const h = buf.subarray(at, at + 512);
    if (h.every((b) => b === 0)) break;
    if (h[124] & 0x80) throw new Error('it holds a file too large to read');
    const size = octal(h.subarray(124, 136));
    const sum = octal(h.subarray(148, 156));
    if (sum !== h.reduce((n, b, i) => n + (i >= 148 && i < 156 ? 32 : b), 0)) throw new Error('it is not a tar archive: a header checksum does not match');
    const type = String.fromCharCode(h[156] || 48);
    const prefix = text(h.subarray(257, 263)).startsWith('ustar') ? text(h.subarray(345, 500)) : '';
    const data = buf.subarray(at + 512, at + 512 + size);
    if (data.length !== size) throw new Error('it ends inside a file');
    at += 512 + Math.ceil(size / 512) * 512;
    if (type === 'L') { long = text(data); continue; }
    if (type === 'x') { const p = data.toString('utf8').match(/(?:^|\n)\d+ path=([^\n]*)\n/); if (p) long = p[1]; continue; }
    if (type === 'g') continue;
    const path = long ?? (prefix ? prefix + '/' : '') + text(h.subarray(0, 100));
    long = null;
    out.push({ path, type: type === '0' || type === '7' ? 'file' : type === '5' ? 'dir' : type === '1' || type === '2' ? 'link' : 'other', data });
  }
  return out;
}

// A zip's central directory, its entries stored or deflated; a link is told by the Unix mode a zip made on
// Linux or macOS records.
function zipEntries(buf) {
  let end = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65_557); i--) if (buf.readUInt32LE(i) === 0x06054b50) { end = i; break; }
  if (end < 0) throw new Error('it is not a zip archive: it has no central directory');
  const count = buf.readUInt16LE(end + 10);
  const out = [];
  for (let k = 0, at = buf.readUInt32LE(end + 16); k < count; k++) {
    if (buf.readUInt32LE(at) !== 0x02014b50) throw new Error('it is not a zip archive: its central directory is damaged');
    const madeBy = buf.readUInt16LE(at + 4) >> 8;
    const flags = buf.readUInt16LE(at + 8);
    const method = buf.readUInt16LE(at + 10);
    const packed = buf.readUInt32LE(at + 20);
    const size = buf.readUInt32LE(at + 24);
    const nameLength = buf.readUInt16LE(at + 28);
    const mode = madeBy === 3 ? buf.readUInt32LE(at + 38) >>> 16 : 0;
    const local = buf.readUInt32LE(at + 42);
    const path = buf.subarray(at + 46, at + 46 + nameLength).toString('utf8').replaceAll('\\', '/');
    at += 46 + nameLength + buf.readUInt16LE(at + 30) + buf.readUInt16LE(at + 32);
    if (packed === 0xffffffff || size === 0xffffffff || local === 0xffffffff) throw new Error('it is a zip64 archive, which agenv does not read');
    if (flags & 1) throw new Error('it holds an encrypted entry ' + path);
    const kind = mode & 0o170000;
    if (kind === 0o120000) { out.push({ path, type: 'link', data: null }); continue; }
    if (path.endsWith('/') || kind === 0o040000) { out.push({ path, type: 'dir', data: null }); continue; }
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const raw = buf.subarray(start, start + packed);
    if (method !== 0 && method !== 8) throw new Error('it holds ' + path + ' compressed in a way agenv does not read (method ' + method + ')');
    const data = method === 8 ? inflateRawSync(raw) : raw;
    if (data.length !== size) throw new Error('it holds ' + path + ', whose size does not match its record');
    out.push({ path, type: 'file', data });
  }
  return out;
}

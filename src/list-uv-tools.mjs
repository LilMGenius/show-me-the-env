// The uv tool list: what each item names, and where a tool came from by the receipt uv keeps for it.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { fromCommand, lines } from './list-program.mjs';
import { runManagedCommand } from './managed-command.mjs';

const uvToolList = fromCommand(['uv', 'tool', 'list', '--show-python'], (t) => lines(t).filter((l) => /^[A-Za-z0-9]/.test(l)).map((l) => { const py = l.match(/\[CPython (\d+\.\d+)/)?.[1]; return l.split(' ')[0] + (py ? ' python=' + py : ''); }));
// A Python package name as indexes compare it (PEP 503), which is also how extras compare (PEP 685).
export const pep503 = (name) => String(name).toLowerCase().replace(/[-_.]+/g, '-');

// A packageLists.uvTools item read as its parts: the name, the extras its first word names in brackets
// (<name>[a,b]; none for no brackets or []), and the words after it (from=<source>, python=X.Y).
export function uvItem(x) {
  const [first, ...rest] = String(x).split(' ');
  const m = first.match(/^([^[\]]*)\[([^[\]]*)\]$/);
  return { name: m ? m[1] : first, extras: m ? m[2].split(',').map((e) => e.trim()).filter(Boolean) : [], rest };
}
// Extras as save writes them: normalized as PEP 685 does, each once, sorted.
export const uvExtras = (extras) => [...new Set(extras.map(pep503))].sort();
// An item's first word with its extras, and no brackets when it names none.
export const uvFirst = (name, extras) => name + (extras.length ? '[' + extras.join(',') + ']' : '');

// The [tool] table's requirements array of the receipt uv keeps for each tool (uv-receipt.toml): inline
// tables of a requirement's name and where it comes from. Read without a TOML library, since that array
// holds only strings, arrays, inline tables, booleans and numbers.
function uvRequirements(text) {
  const start = text.search(/^requirements\s*=\s*\[/m);
  if (start < 0) throw new Error('it names no requirements');
  let i = text.indexOf('[', start);
  const fail = (what) => { throw new Error('it does not read as TOML at ' + JSON.stringify(text.slice(i, i + 24)) + ' (' + what + ')'); };
  const skip = () => { for (;;) { while (/\s/.test(text[i] ?? '')) i++; if (text[i] !== '#') return; while (i < text.length && text[i] !== '\n') i++; } };
  const ESC = { n: '\n', t: '\t', r: '\r', b: '\b', f: '\f', '"': '"', '\\': '\\' };
  const value = () => {
    skip();
    const c = text[i];
    if (c === '"') {
      let out = '';
      for (i++; text[i] !== '"'; i++) {
        if (i >= text.length) fail('a string');
        if (text[i] !== '\\') { out += text[i]; continue; }
        const e = text[++i];
        if (e === 'u' || e === 'U') { const n = e === 'u' ? 4 : 8; out += String.fromCodePoint(parseInt(text.slice(i + 1, i + 1 + n), 16)); i += n; }
        else if (ESC[e] !== undefined) out += ESC[e];
        else fail('an escape');
      }
      i++;
      return out;
    }
    if (c === "'") { const end = text.indexOf("'", i + 1); if (end < 0) fail('a string'); const out = text.slice(i + 1, end); i = end + 1; return out; }
    if (c === '[' || c === '{') {
      const table = c === '{';
      const out = table ? {} : [];
      for (i++; ;) {
        skip();
        if (text[i] === (table ? '}' : ']')) { i++; return out; }
        if (table) { const k = key(); skip(); if (text[i] !== '=') fail('a key'); i++; out[k] = value(); } else out.push(value());
        skip();
        if (text[i] === ',') i++;
        else if (text[i] !== (table ? '}' : ']')) fail(table ? 'a table' : 'an array');
      }
    }
    const m = text.slice(i).match(/^(true|false|[-+]?\d[\d_.eE+-]*)/);
    if (!m) fail('a value');
    i += m[0].length;
    return m[0] === 'true' ? true : m[0] === 'false' ? false : Number(m[0].replaceAll('_', ''));
  };
  const key = () => { skip(); if (text[i] === '"' || text[i] === "'") return value(); const m = text.slice(i).match(/^[A-Za-z0-9_-]+/); if (!m) fail('a key'); i += m[0].length; return m[0]; };
  return value();
}

// A git source as uv's receipt writes it (the repository address, ?rev=, ?tag= or ?branch=, ?subdirectory=,
// and a full commit after #) in the spelling uv tool install --from takes: git+<address>@<ref>, with
// #subdirectory=<folder>. A full commit is preferred to the reference it came from.
function gitFrom(git) {
  const hash = git.indexOf('#');
  const commit = hash >= 0 && /^[0-9a-f]{40}$/.test(git.slice(hash + 1)) ? git.slice(hash + 1) : null;
  const bare = hash >= 0 ? git.slice(0, hash) : git;
  const q = bare.indexOf('?');
  const query = new URLSearchParams(q >= 0 ? bare.slice(q + 1) : '');
  const address = q >= 0 ? bare.slice(0, q) : bare;
  const ref = commit ?? query.get('rev') ?? query.get('tag') ?? query.get('branch');
  const sub = query.get('subdirectory');
  return (address.startsWith('git+') ? '' : 'git+') + address + (ref ? '@' + ref : '') + (sub ? '#subdirectory=' + sub : '');
}

// Where a tool came from by its receipt: { from } for a git or URL source, { local } for a path on this
// machine, neither for an index such as PyPI, each with the extras that requirement names (uvExtras). The
// requirement that names the tool is the one it came from; the rest are what --with added, never saved.
function uvSource(text, name) {
  const requirements = uvRequirements(text);
  const own = Array.isArray(requirements) ? requirements.find((r) => r && typeof r === 'object' && pep503(r.name) === pep503(name)) : null;
  if (!own) throw new Error('no requirement there names ' + name);
  const extras = uvExtras(Array.isArray(own.extras) ? own.extras.filter((e) => typeof e === 'string') : []);
  if (typeof own.git === 'string') return { from: gitFrom(own.git), extras };
  if (typeof own.url === 'string') return { from: own.url + (own.subdirectory ? '#subdirectory=' + own.subdirectory : ''), extras };
  const local = own.path ?? own.directory ?? own.editable ?? own.virtual;
  return typeof local === 'string' ? { local, extras } : { extras };
}

// What save keeps of each uv tool: '<name> python=X.Y' as uv tool list --show-python reports it, with
// from=<source> before the Python when the tool's receipt in the folder uv tool dir names holds a git or URL
// source, and the extras that receipt's own requirement names in brackets after the name,
// '<name>[a,b] from=<source> python=X.Y'. A tool from an index with no extras keeps that spelling, so an
// unchanged machine saves an unchanged profile, and so does one whose receipt cannot be read; one whose
// receipt names a path only this machine has keeps its extras without its source. notes says which, and
// save prints them.
async function uvToolsWithSources(ctx) {
  const listed = await uvToolList(ctx);
  if (!listed.ok) return listed;
  const r = await runManagedCommand(ctx, ['uv', 'tool', 'dir'], { fresh: true, timeoutMs: 60_000 });
  const dir = r.status === 'satisfied' ? lines(r.text)[0] : null;
  if (!dir || !path.isAbsolute(dir)) return { ...listed, notes: [(r.reason ?? 'uv tool dir named no folder') + '; each uv tool is saved by name and Python, without the source it was installed from'] };
  const notes = [];
  const have = listed.have.map((entry) => {
    const [name, ...rest] = entry.split(' ');
    const file = path.join(dir, name, 'uv-receipt.toml');
    let source;
    try { source = uvSource(readFileSync(file, 'utf8'), name); }
    catch (e) { notes.push(name + ' is saved without the source it was installed from: ' + file + ' cannot be read (' + (e.code ?? e.message) + ')'); return entry; }
    if (source.local) notes.push(name + ' is saved without its source: it was installed from ' + source.local + ', a path on this machine');
    return [uvFirst(name, source.extras), ...(source.from ? ['from=' + source.from] : []), ...rest].join(' ');
  });
  return { ok: true, have, notes };
}

// The argv that installs a packageLists.uvTools item (entry.archive: the file --tool-archive brought for it,
// placed by src/tool-archive.mjs). An item without extras, given no file or a single wheel, keeps the argv
// it had before extras were saved.
function uvInstall(p, e) {
  const { name, extras, rest } = uvItem(p);
  const py = rest.find((x) => x.startsWith('python='))?.slice(7);
  const python = py ? ['--python', py] : [];
  const spec = uvFirst(name, extras);
  if (e?.archive?.wheels) return ['uv', 'tool', 'install', '--no-index', '--find-links', e.archive.path, spec, ...python];
  const from = e?.archive ? (extras.length ? pathToFileURL(e.archive.path).href : e.archive.path) : rest.find((x) => x.startsWith('from='))?.slice(5);
  if (!from) return ['uv', 'tool', 'install', spec, ...python];
  return ['uv', 'tool', 'install', '--from', extras.length ? spec + ' @ ' + from : from, name, ...python];
}

// A uv tool runs in an environment of one Python; it is saved as '<name> python=<major.minor>' from uv tool
// list --show-python and installed on that Python, since another one may have no wheel for its native
// dependencies (measured 2026-11-06 on the clean guest: graphifyy and rembg failed building tree-sitter and
// scikit-image without C++ tools). An entry saved before that, the name alone, is the tool by name.
// A tool installed from a git or URL source is saved as '<name> from=<source> python=<major.minor>' and
// installed with uv tool install --from <source>, since its name alone installs whatever PyPI holds
// under that name; given a wheel (--tool-archive uv:<name>=<wheel>, entry.archive) it installs from that
// file instead. A tool installed with extras is saved as '<name>[a,b] ...' and installed with them: from an
// index as uv tool install <name>[a,b], from a source or a wheel through the PEP 508 direct reference
// --from '<name>[a,b] @ <source or the wheel's file URL>' <name>. Given a wheelhouse (entry.archive.wheels,
// the folder it was unpacked into) it installs <name>[a,b] with --no-index --find-links <folder>, so uv
// asks no index. A tool still counts as there by its name, whatever extras it was installed with.
export const uvTools = { exe: 'uv', name: (x) => uvItem(x).name, read: uvToolList, saveRead: uvToolsWithSources, install: uvInstall };

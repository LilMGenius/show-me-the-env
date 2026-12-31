// A stand-in for fcp.exe: it reads the options agenv passes, copies or compares with Node and writes the log 5.12.1 writes, line by
// line as captured on 2026-12-31. locked files fail to open, as its own open log does; dead ends without a log and between runs before
// the log is closed.
import fs from 'node:fs';
import path from 'node:path';

export function fakeProgram(folder, [major, minor, patch], product = 'FastCopy') {
  const version = Buffer.alloc(16);
  version.writeUInt32LE(0xfeef04bd, 0);
  for (const [at, part] of [[10, major], [8, minor], [14, patch]]) version.writeUInt16LE(part, at);
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, 'fcp.exe'), Buffer.concat([Buffer.from('MZ'), Buffer.from(product, 'utf16le'), version]));
}

// FastCopy's filter as a pattern: * and ? stay within one name, [...] is one character of a set and [\[] a literal bracket.
function matchers(list = '') {
  return list.split(';').filter(Boolean).map((item) => {
    const folder = item.endsWith('\\');
    const body = item.replace(/\\$/, '').replace(/^\\/, '');
    const source = body.replace(/\[\\([[\]])\]|\[[^\]]+\]|[\\^$.*+?()[\]{}|]/g, (hit, bracket) => (bracket ? '\\' + bracket : hit.length > 1 ? hit : hit === '*' ? '[^\\\\]*' : hit === '?' ? '[^\\\\]' : '\\' + hit));
    return { folder, matches: new RegExp((item.startsWith('\\') ? '^' : '(?:^|\\\\)') + source + '$', 'i') };
  });
}

export function fakeFastCopy({ locked = [], dead = false, between = () => {} } = {}) {
  const calls = [];
  const run = async ({ args }) => {
    const option = (name) => args.find((arg) => arg.startsWith('/' + name + '='))?.slice(name.length + 2);
    const call = { mode: option('cmd'), source: args.at(-2), exclude: option('exclude') ?? '', include: option('include') ?? '' };
    calls.push(call);
    if (dead) return { exit: 3221226356, error: null };
    const log = option('filelog');
    fs.writeFileSync(log, '');
    const [exclude, include] = [matchers(call.exclude), matchers(call.include)];
    const hit = (list, folder, rel) => list.some((m) => m.folder === folder && m.matches.test(rel));
    const lines = ['=================================================', 'fcp(ver5.12.1) start at 2026/12/31 09:33:48', '<Source>  ' + call.source, '-------------------------------------------------'];
    let errors = 0;
    const enter = (from, to, rel) => {
      for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
        const [source, target, child] = [path.join(from, entry.name), path.join(to, entry.name), rel + entry.name];
        if (hit(exclude, entry.isDirectory() || entry.isSymbolicLink(), child)) continue;
        if (entry.isDirectory()) { enter(source, target, child + '\\'); continue; }
        if (hit(exclude, false, child) || (include.length && !hit(include, false, child))) continue;
        const st = fs.statSync(source);
        const there = fs.statSync(target, { throwIfNoEntry: false });
        const same = there?.size === st.size && there.mtimeMs === st.mtimeMs;
        const stamp = '   <20261231-093347 ' + st.size.toLocaleString('en-US') + ' xxh3=0a1c6d4cf41eb499911faba7321fe1a0>';
        if (call.mode === 'verify') {
          if (!same) lines.push(' Skip ' + source + '   <20261231-093347 ' + st.size + '>');
          else if (fs.readFileSync(source).equals(fs.readFileSync(target))) lines.push(' VerifyOK ' + target + stamp);
          else { errors++; lines.push('Verify Error src:5e63 dst:abcf  : ' + target, '  ' + target + ' !!'); }
        } else if (!same && (locked.includes(entry.name) || entry.name === path.basename(log))) { errors++; lines.push('OpenFile(in use by another process.32) : ' + source); }
        else if (!same) {
          fs.mkdirSync(to, { recursive: true });
          fs.copyFileSync(source, target);
          fs.utimesSync(target, st.atime, st.mtime);
          lines.push('+ ' + target + stamp);
        }
      }
    };
    enter(call.source, path.join(option('to'), path.basename(call.source)), '');
    between(call);
    lines.push('', 'TotalFiles = 1 (0)', '', 'Result : (ErrFiles : ' + errors + ' / ErrDirs : 0) at 2026/12/31 09:33:48', '');
    fs.writeFileSync(log, lines.join('\r\n'));
    return { exit: errors ? 4294967295 : 0, error: null };
  };
  return { run, calls };
}

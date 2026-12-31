// Stand-ins for robocopy.exe and rclone.exe: they read the options agenv passes, copy or compare with Node and write what the real
// ones write, as captured on 2026-12-31 from robocopy of Windows 11 build 26200 and rclone 1.76.1. locked files fail to open; dead names
// a tool that ends without doing anything; after runs when a tool has ended.
import fs from 'node:fs';
import path from 'node:path';

const pattern = (name) => new RegExp('^' + name.replace(/[\\^$.*+?()[\]{}|]/g, (c) => (c === '?' ? '.' : '\\' + c)) + '$', 'i');

function robocopy([source, target, ...args], locked) {
  const lists = { names: [], '/XD': [], '/XF': [] };
  let list = 'names';
  // An option is upper case, so a path of macOS or Linux, where these tests run too, is never one.
  for (const arg of args) if (/^\/[A-Z]+(?::|$)/.test(arg)) list = arg; else lists[list].push(arg);
  if (Object.values(lists).flat().some((arg) => arg.startsWith('-'))) return 16; // robocopy reads a dash as an option and does nothing
  const matches = (entries, file) => entries.some((entry) => (path.isAbsolute(entry) ? entry.toLowerCase() === file.toLowerCase() : pattern(entry).test(path.basename(file))));
  const errors = [];
  let copied = 0;
  const enter = (from, to) => {
    fs.mkdirSync(to, { recursive: true });
    for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
      const [file, copy] = [path.join(from, entry.name), path.join(to, entry.name)];
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) { if (args.includes('/E') && !matches(lists['/XD'], file)) enter(file, copy); continue; }
      if (matches(lists['/XF'], file) || (lists.names.length && !matches(lists.names, file))) continue;
      const [st, there] = [fs.statSync(file), fs.statSync(copy, { throwIfNoEntry: false })];
      if (there?.size === st.size && Math.abs(there.mtimeMs - st.mtimeMs) <= (args.includes('/FFT') ? 2000 : 0)) continue;
      if (locked.includes(entry.name)) { errors.push('2026/12/31 20:39:36 ERROR 32 (0x00000020) Copying File ' + file, 'The process cannot access the file because it is being used by another process.', ''); continue; }
      fs.copyFileSync(file, copy);
      fs.utimesSync(copy, st.atime, st.mtime);
      copied++;
    }
  };
  enter(source, target);
  fs.writeFileSync(args.find((arg) => arg.startsWith('/UNILOG:')).slice(8), '\ufeff' + errors.join('\r\n'), 'utf16le');
  return (copied ? 1 : 0) + (errors.length ? 8 : 0);
}

function rcloneCheck([source, target, ...args], env) {
  const option = (name) => args[args.indexOf(name) + 1];
  const lines = fs.readFileSync(option('--files-from-raw'), 'utf8').split('\n').filter(Boolean).flatMap((written) => {
    const files = [source, target].map((root) => path.join(root, written.replaceAll('\u201b\u201b', '\u201b')));
    let a, b;
    try { [a, b] = files.map((file) => (fs.existsSync(file) ? fs.readFileSync(file) : null)); } catch { return ['! ' + written]; }
    if (!a && !b) return [];
    const equal = a && b && (env.RCLONE_SIZE_ONLY ? a.length === b.length : a.equals(b));
    return [(equal ? '=' : !a ? '-' : !b ? '+' : '*') + ' ' + written];
  });
  fs.writeFileSync(option('--combined'), lines.join('\n') + '\n');
  return lines.every((line) => line.startsWith('=')) ? 0 : 1;
}

export function fakeBulkTools({ locked = [], dead, after = () => {} } = {}) {
  const calls = [];
  const run = async ({ executable, args, env }) => {
    const answer = (exit, text = '') => ({ exit, error: null, stdout: { text } });
    if (args[0] === 'version') return answer(0, 'rclone v1.76.1\n- os/version: invented\n');
    const tool = /robocopy\.exe$/.test(executable) ? 'robocopy' : 'rclone';
    const call = { tool, args };
    calls.push(call);
    if (dead === tool) return answer(3221226356);
    const exit = tool === 'robocopy' ? robocopy(args, locked) : rcloneCheck(args.slice(1), env);
    after(call);
    return answer(exit);
  };
  return { run, calls };
}

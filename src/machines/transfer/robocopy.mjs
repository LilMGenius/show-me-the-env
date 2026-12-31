// Windows' own copier, robocopy.exe, which the bulk copy and move run: what it is told and what its log says went wrong. It compares no
// contents, so contents.mjs proves its copies. Its options come from its help (robocopy /?); what the help leaves open was measured on
// Windows 11 build 26200 (2026-12-31) and says so.
import fs from 'node:fs';
import path from 'node:path';

// Windows takes a command line of 32,767 characters, and robocopy worked with 31,158 characters of exclusions. This leaves room for the
// two folders, the log and the options. A job file (/JOB) would hold any number, but robocopy reads it in the PC's own code page, which
// lacks many characters a file name can have.
const LONGEST_LIST = 28_000;
const length = (args) => args.reduce((sum, arg) => sum + arg.length + 3, 0); // two quotes and a space
const nameOf = (rel) => rel.slice(rel.lastIndexOf('/') + 1);
// A bare name that starts with a dash reads as an option, so ? stands for the dash. A sibling that differs only there is copied with it.
const bare = (name) => name.replace(/^-/, '?');

// The runs that together copy the wanted files of one tree and nothing named in out, as { dir, args }. One run covers the tree while its
// exclusions fit; past that each folder below gets its own. folders holds every folder that is kept: a left-out name none of them has is
// excluded once by name, any other by its path. An out entry is a folder (directory) or a file, or a link, which may be either.
export function robocopyRuns({ source, folders, files, out }) {
  const kept = new Set(folders.map((rel) => nameOf(rel).toLowerCase()));
  const full = ({ rel }) => path.join(source, rel);
  const excluding = (left) => {
    const directories = left.filter((entry) => entry.directory || entry.link).map((entry) => (kept.has(nameOf(entry.rel).toLowerCase()) || entry.link ? full(entry) : bare(nameOf(entry.rel))));
    const single = left.filter((entry) => !entry.directory).map(full);
    return [...(directories.length ? ['/XD', ...new Set(directories)] : []), ...(single.length ? ['/XF', ...single] : [])];
  };
  // The files directly in one folder: everything but the left-out ones, or the wanted ones by name when that list is too long.
  const level = (dir, wanted, left) => {
    const exclude = excluding(left.filter((entry) => !entry.directory));
    if (length(exclude) <= LONGEST_LIST) return [{ dir, args: ['/LEV:1', ...exclude] }];
    const runs = [];
    for (const { rel } of wanted) {
      const name = bare(nameOf(rel));
      if (runs.length && length(runs.at(-1).args) + length([name]) <= LONGEST_LIST) runs.at(-1).args.unshift(name);
      else runs.push({ dir, args: [name, '/LEV:1'] });
    }
    return runs;
  };
  const split = (dir, wanted, left) => {
    if (!wanted.length) return [];
    const exclude = excluding(left);
    if (length(exclude) <= LONGEST_LIST) return [{ dir, args: ['/E', ...exclude] }];
    const childOf = ({ rel }) => { const rest = rel.slice(dir ? dir.length + 1 : 0); return rest.slice(0, Math.max(rest.indexOf('/'), 0)); };
    const [wantedBelow, leftBelow] = [Map.groupBy(wanted, childOf), Map.groupBy(left, childOf)];
    return [...wantedBelow].flatMap(([child, inside]) => (child
      ? split(dir ? dir + '/' + child : child, inside, leftBelow.get(child) ?? [])
      : level(dir, inside, leftBelow.get('') ?? [])));
  };
  return split('', files, out);
}

export const keyOf = (file) => file.toLowerCase();

// Each path robocopy could not copy with Windows' words for why. An error line holds the time, a word in the language of Windows, the
// error number twice, what robocopy was doing and the path; the next line is Windows' own sentence. An error that names nothing below
// the two folders is kept against the source.
function readErrors(log, { source, target }) {
  const errors = new Map();
  if (!fs.existsSync(log)) return errors;
  const lines = fs.readFileSync(log, 'utf16le').replace(/^\ufeff/, '').split(/\r?\n/);
  for (const [i, line] of lines.entries()) {
    const code = line.match(/^\d{4}\/\d\d\/\d\d \d\d:\d\d:\d\d .*?(\d+) \(0x[0-9A-F]{8}\) /)?.[1];
    if (!code) continue;
    const at = Math.max(line.indexOf(source), line.indexOf(target));
    const file = at < 0 ? source : line.slice(at).replace(/[\\/]$/, '');
    errors.set(keyOf(file), { path: file, why: (lines[i + 1]?.trim() || 'robocopy could not copy it') + ' (error ' + code + ')' });
  }
  return errors;
}

// Sixteen files at once, the number every measured run used. One attempt, since a person can close the program that holds a file and run
// the command again. /XJ leaves out a link made after the preview.
const CHOICES = ['/MT:16', '/R:0', '/W:0', '/XJ', '/COPY:DAT', '/DCOPY:DAT', '/NP', '/NFL', '/NDL', '/NJH', '/NJS'];

// Copies what args name from the folder source into the folder target. coarse says that the destination keeps times to 2 seconds, as
// FAT and exFAT do. unbuffered (/J) writes past Windows' memory, so that whoever reads the copy next reads the drive. robocopy ends
// below 8 when it copied everything it was asked to, and a run that failed without naming a path is reported against the source itself.
export async function runRobocopy({ run, env }, { source, target, args, log, coarse, unbuffered }) {
  const executable = path.join(env.SystemRoot ?? env.SYSTEMROOT ?? 'C:\\Windows', 'System32', 'robocopy.exe');
  // A copy ends by itself and can take hours, so the deadline is the longest a timer holds.
  const { exit, error } = await run({ executable, args: [source, target, ...args, ...CHOICES, ...(coarse ? ['/FFT'] : []), ...(unbuffered ? ['/J'] : []), '/UNILOG:' + log], env, timeoutMs: 2 ** 31 - 1 });
  const errors = readErrors(log, { source, target });
  if (!(exit !== null && exit < 8) && !errors.size) errors.set(keyOf(source), { path: source, why: 'robocopy ended with ' + (error ?? 'exit ' + exit) });
  return errors;
}

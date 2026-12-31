// FastCopy's command line program, fcp.exe, which the bulk copy and move run on Windows: where it is, whether its version can be
// trusted, what it is told and what its log says it did. Its rules come from its help (https://fastcopy.jp/help/fastcopy_eng.htm); what
// the help leaves open was measured on 5.12.1 (2026-12-31) and says so.
import fs from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { whichAll } from '../../adapters.mjs';
import { EXIT } from '../../exit-codes.mjs';
import { windowsPowerShell } from '../../platform/desktop.mjs';
import { TransferError } from './bundle.mjs';

// FastCopy's history: 5.7.7 and 5.7.8 always took the source hash as 0 when a verified copy also carried alternate streams, which every
// copy here does.
const OLDEST = [5, 7, 9];
const INSTALL = 'winget install --id FastCopy.FastCopy --exact';
const LICENCE = 'It is free for a person at home and needs a paid Pro licence at a workplace (https://fastcopy.jp/pro/).';

// The version in the program's own version resource, or null when the file is absent or another program named fcp.
function versionOf(file) {
  if (!fs.existsSync(file)) return null;
  const bytes = fs.readFileSync(file);
  const at = bytes.indexOf(Buffer.from([0xbd, 0x04, 0xef, 0xfe])); // VS_FIXEDFILEINFO's signature
  if (at < 0 || !bytes.includes(Buffer.from('FastCopy', 'utf16le'))) return null;
  return [bytes.readUInt16LE(at + 10), bytes.readUInt16LE(at + 8), bytes.readUInt16LE(at + 14)];
}

// Where FastCopy's installer registered itself, for a folder a person chose.
async function registeredFolders(env) {
  const keys = ['HKCU:\\Software', 'HKLM:\\Software', 'HKLM:\\Software\\WOW6432Node'].map((root) => "'" + root + "\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\FastCopy'");
  const icons = await windowsPowerShell(env, '(Get-ItemProperty -Path ' + keys.join(',') + ' -ErrorAction SilentlyContinue).DisplayIcon; exit 0');
  return icons.split(/\r?\n/).filter(Boolean).map((icon) => path.win32.dirname(icon));
}

export async function findFastCopy({ env, home, registered = registeredFolders }) {
  const older = [];
  const pick = (files) => files.find((file) => {
    const version = versionOf(file);
    if (!version) return false;
    const differs = version.findIndex((part, i) => part !== OLDEST[i]);
    if (differs < 0 || version[differs] > OLDEST[differs]) return true;
    older.push(file + ' is ' + version.join('.'));
    return false;
  });
  const folders = [home, env.ProgramFiles, env['ProgramFiles(x86)']].filter(Boolean).map((base) => path.join(base, 'FastCopy'));
  const inFolders = (list) => list.map((folder) => path.join(folder, 'fcp.exe'));
  const exe = pick([...await whichAll('fcp', { env, platform: 'win32' }), ...inFolders(folders)]) ?? pick(inFolders(await registered(env)));
  if (exe) return { exe, version: versionOf(exe).join('.') };
  throw new TransferError((older.length
    ? 'FastCopy ' + OLDEST.join('.') + ' or newer is needed, and ' + older.join(', ') + '. Update it with ' + INSTALL + '.'
    : 'FastCopy (fcp.exe) is not on PATH or in an install folder. Install it with ' + INSTALL + ', or list FastCopy.FastCopy under packageLists.wingetPackages in the profile and run agenv load. ' + LICENCE)
    + ' Nothing was copied.', EXIT.failure);
}

// 5.12.1 took every filter up to 1,900 characters and crashed or stopped without a log at some from 1,924 on, however long the paths
// beside it were; 1,500 leaves room for a mix that was not tried.
const LONGEST_FILTER = 1500;
const nameOf = (rel) => rel.slice(rel.lastIndexOf('/') + 1);
// A name as FastCopy's filter reads it: brackets are escaped, and a semicolon, which it always takes as a separator, matches as any
// one character. A sibling that differs in that one character is then missed, and the run reports it as not copied.
const literal = (name) => name.replace(/[[\]]/g, '[\\$&]').replaceAll(';', '?');
const pattern = (dir, rel) => '\\' + rel.slice(dir ? dir.length + 1 : 0).split('/').map(literal).join('\\');

// The runs that together copy the wanted files of one tree and nothing named in out, as { dir, exclude, include }. One run covers the
// tree while its filter is short enough; past that each folder below gets its own. folders holds every folder that is kept: a left-out
// name none of them has is excluded once by name, any other by its path. An out entry is a folder (directory) or a file, or a link,
// which may be either.
export function fastCopyRuns({ folders, files, out }) {
  const kept = new Set(folders.map((rel) => nameOf(rel).toLowerCase()));
  const excluded = (dir, { rel, directory, link }) => {
    const folder = kept.has(nameOf(rel).toLowerCase()) ? pattern(dir, rel) + '\\' : literal(nameOf(rel)) + '\\';
    return directory ? [folder] : link ? [folder, pattern(dir, rel)] : [pattern(dir, rel)];
  };
  const own = (dir, wanted, left) => {
    const exclude = ['*\\', ...left.map(({ rel }) => pattern(dir, rel))].join(';');
    if (exclude.length <= LONGEST_FILTER) return wanted.length ? [{ dir, exclude }] : [];
    const runs = [];
    for (const { rel } of wanted) {
      const item = pattern(dir, rel);
      if (runs.length && runs.at(-1).include.length + 1 + item.length <= LONGEST_FILTER) runs.at(-1).include += ';' + item;
      else runs.push({ dir, exclude: '*\\', include: item });
    }
    return runs;
  };
  const split = (dir, wanted, left) => {
    if (!wanted.length) return [];
    const exclude = [...new Set(left.flatMap((entry) => excluded(dir, entry)))].join(';');
    if (exclude.length <= LONGEST_FILTER) return [{ dir, exclude }];
    const childOf = ({ rel }) => { const rest = rel.slice(dir ? dir.length + 1 : 0); return rest.slice(0, Math.max(rest.indexOf('/'), 0)); };
    const [wantedBelow, leftBelow] = [Map.groupBy(wanted, childOf), Map.groupBy(left, childOf)];
    return [...wantedBelow].flatMap(([child, inside]) => (child
      ? split(dir ? dir + '/' + child : child, inside, leftBelow.get(child) ?? [])
      : own(dir, inside, (leftBelow.get('') ?? []).filter((entry) => !entry.directory))));
  };
  return split('', files, out);
}

export const keyOf = (file) => file.toLowerCase();
const STAMP = String.raw` {3}<\d{8}-\d{6} [\d,]+ [\w-]+=[0-9a-f]+>$`;
const COPIED = new RegExp('^\\+ (.+)' + STAMP);
const COMPARED = new RegExp('^ VerifyOK (.+)' + STAMP);

// What one run's log proves: each destination file whose hash FastCopy verified, each path it reported an error for with its words, and
// whether it reached its result line without an error. The error text is in the language of Windows and ends in the error number.
async function readLog(log) {
  const report = { verified: new Set(), errors: new Map(), clean: false };
  if (!fs.existsSync(log)) return report;
  for await (const line of createInterface({ input: fs.createReadStream(log), crlfDelay: Infinity })) {
    const verified = line.match(COPIED) ?? line.match(COMPARED);
    const error = line.match(/^(?![+ <]|Result )(.+?)\s+: (\S.*)$/);
    if (verified) report.verified.add(keyOf(verified[1]));
    else if (error) report.errors.set(keyOf(error[2]), { path: error[2], why: error[1] });
    else if (line.startsWith('Result : ')) report.clean = /ErrFiles : 0 \/ ErrDirs : 0\)/.test(line);
  }
  return report;
}

// Every choice a run depends on is named, since fcp takes the rest from the settings a person made in FastCopy's window, where a
// finished copy can also shut the PC down (/postproc).
const CHOICES = ['/stream', '/acl=FALSE', '/verifyinfo=FALSE', '/linkdest=FALSE', '/recreate=FALSE', '/time_allow=0', '/dlsvt=none', '/error_stop=FALSE', '/no_ui', '/postproc=FALSE', '/log=FALSE'];

// Copies (diff) or compares (verify) the folder source below the folder into. A run that failed without naming a path is reported
// against the source itself.
export async function runFastCopy({ exe, run, env }, { mode, source, into, exclude, include, log }) {
  const args = ['/cmd=' + mode, ...(mode === 'diff' ? ['/verify'] : []), ...CHOICES, '/filelog=' + log,
    ...(exclude ? ['/exclude=' + exclude] : []), ...(include ? ['/include=' + include] : []), source, '/to=' + into + path.sep];
  // A copy ends by itself and can take hours, so the deadline is the longest a timer holds.
  const { exit, error } = await run({ executable: exe, args, env, timeoutMs: 2 ** 31 - 1 });
  const report = await readLog(log);
  if (!(exit === 0 && report.clean) && !report.errors.size) report.errors.set(keyOf(source), { path: source, why: 'FastCopy ended with ' + (error ?? 'exit ' + exit) + (report.clean ? '' : ' and no clean result in its log') });
  return report;
}

// rclone's check, which reads each source file and its copy and says whether their contents match (https://rclone.org/commands/rclone_check/).
// The bulk copy and move count a file as copied, and remove a source file, only on that answer.
import fs from 'node:fs';
import path from 'node:path';
import { whichAll } from '../../adapters.mjs';
import { EXIT } from '../../exit-codes.mjs';
import { TransferError } from './bundle.mjs';

// winget unpacks rclone here and adds the folder to PATH, which a terminal opened before the install does not see.
function wingetCopies({ LOCALAPPDATA }) {
  const below = (folder, start) => (fs.existsSync(folder) ? fs.readdirSync(folder) : []).filter((name) => name.startsWith(start)).map((name) => path.join(folder, name));
  return LOCALAPPDATA ? below(path.join(LOCALAPPDATA, 'Microsoft', 'WinGet', 'Packages'), 'Rclone.Rclone_').flatMap((folder) => below(folder, 'rclone-')).map((folder) => path.join(folder, 'rclone.exe')) : [];
}

export async function findRclone({ env, run }) {
  const [exe] = [...await whichAll('rclone', { env, platform: 'win32' }), ...wingetCopies(env)].filter((file) => /\.exe$/i.test(file));
  if (!exe) {
    throw new TransferError('rclone is not on this PC. robocopy compares no contents, so agenv copies nothing without rclone to prove the copies. Install it with winget install --id Rclone.Rclone --exact (free, MIT licence), or list Rclone.Rclone under packageLists.wingetPackages in the profile and run agenv load. Nothing was copied.', EXIT.failure);
  }
  const { stdout, exit, error } = await run({ executable: exe, args: ['version'], env });
  const version = stdout.text.match(/^rclone v(\S+)/)?.[1];
  if (!version) throw new TransferError(exe + ' did not say its version (' + (error ?? 'exit ' + exit) + '). Nothing was copied.', EXIT.failure);
  return { exe, version };
}

// A name as rclone 1.76.1 lists it with the Raw encoding, which leaves every name of the disk alone: characters rclone uses to stand for
// others, such as a full-width slash, are quoted with this mark, and so is the mark.
const written = (rel) => rel.replace(/[\u2400-\u241f\u2421\uff0f\u201b]/g, '\u201b$&');

// rclone's answer for each path it met on either side. Its list, answers and log are written beside each other under the path named.
async function check({ exe, run, env }, { source, target, paths, named }) {
  const [list, report] = [named + '-files.txt', named + '-answers.txt'];
  fs.writeFileSync(list, paths.map((rel) => written(rel) + '\n').join(''));
  // A setting of this account, such as RCLONE_SIZE_ONLY, would weaken the comparison, so rclone sees neither its variables nor its file.
  const plain = Object.fromEntries(Object.entries(env).filter(([name]) => !/^RCLONE_/i.test(name)));
  const { exit, error } = await run({ executable: exe, args: ['check', source, target, '--config', '', '--files-from-raw', list, '--combined', report, '--log-file', named + '.log', '--checkers', '16', '--local-encoding', 'Raw', '--no-unicode-normalization'], env: plain, timeoutMs: 2 ** 31 - 1 });
  const answers = new Map(fs.existsSync(report) ? fs.readFileSync(report, 'utf8').split('\n').map((line) => [line.slice(2), line[0]]) : []);
  // It ends with 0 when all is equal and 1 when something differs. A file it then leaves out was on neither side.
  const silent = exit === 0 || exit === 1 ? 'it was gone when rclone compared it' : 'rclone ended with ' + (error ?? 'exit ' + exit);
  return (rel) => answers.get(written(rel)) ?? silent;
}

const WHY = {
  '*': 'its contents differ from the copy',
  '+': 'it has no copy at the destination',
  '-': 'it is gone from the source',
  '!': 'rclone could not read it or its copy',
};

// Compares the files of source, given by their paths below it, with their copies below target and returns why each unproven one is
// unproven, by path. Only a file rclone reports as equal is left out of that map.
export async function unproven(tools, { source, target, files, named }) {
  const answer = await check(tools, { source, target, paths: files, named });
  // A copy that replaced a file whose name is spelled in other capitals keeps that spelling. Windows finds it and rclone's list, which
  // is exact, does not, so such a pair is asked about again under both spellings.
  const copies = files.filter((rel) => answer(rel) === '+' && fs.existsSync(path.join(target, rel)));
  const spelled = (rel) => path.relative(fs.realpathSync.native(target), fs.realpathSync.native(path.join(target, rel))).split(path.sep).join('/');
  const again = copies.length ? await check(tools, { source, target, paths: copies.flatMap((rel) => [rel, spelled(rel)]), named: named + '-spelling' }) : null;
  const last = new Map(copies.map((rel) => [rel, again(rel)]));
  return new Map(files.map((rel) => [rel, last.get(rel) ?? answer(rel)]).filter(([, said]) => said !== '=').map(([rel, said]) => [rel, WHY[said] ?? said]));
}

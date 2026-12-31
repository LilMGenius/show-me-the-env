// The private register of machines: one JSON file a person keeps, with a "machines" list holding a row per machine. This module
// adds or updates one row by its id and nothing else: other rows, other keys, the file's own indent and every key of the row a
// caller did not name stay as they were, and a row that would not change leaves the file unwritten. The file never lives in this
// repository; its place is an argument, and the tests here use a register of invented machines.
import { lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { findGit, gitIn } from '../git.mjs';

export const profileRegister = (dataRoot) => path.join(dataRoot, 'secrets', 'machines.json');

function readRegister(file) {
  let text = null;
  try { text = readFileSync(file, 'utf8'); }
  catch (e) {
    if (e.code === 'ENOENT') return { text, data: {}, machines: [] };
    throw e;
  }
  return parseRegister(file, text);
}

function parseRegister(file, text) {
  let data;
  try { data = JSON.parse(text); } catch { throw new Error(file + ' is not valid JSON, so it was left as it was.'); }
  if (data === null || typeof data !== 'object' || Array.isArray(data)) throw new Error(file + ' is not an object with a "machines" list, so it was left as it was.');
  const machines = data.machines ?? [];
  if (!Array.isArray(machines)) throw new Error(file + ' has "machines" that is not a list, so it was left as it was.');
  return { text, data, machines };
}

// Only load may consult the index. A sparse checkout must not turn a runner into an
// unregistered machine, and reading its role must not put the register on disk.
async function skippedRegister(dataRoot, file, env) {
  // git answers with the long path, which the native call gives for an 8.3 alias too.
  const root = realpathSync.native(dataRoot);
  if (!lstatSync(path.join(root, '.git'), { throwIfNoEntry: false })) return [];
  const clean = Object.fromEntries(Object.entries(env).filter(([key]) => !/^GIT_/i.test(key)));
  const git = await findGit(clean);
  const read = async (...args) => {
    const result = await gitIn(git, root, args, { ...clean, GIT_NO_LAZY_FETCH: '1', GIT_OPTIONAL_LOCKS: '0', GIT_NO_REPLACE_OBJECTS: '1' });
    if (!result.ok) throw new Error('Git could not read the profile machine register locally');
    return result.out;
  };
  const top = (await read('rev-parse', '--show-toplevel')).trimEnd();
  if (path.relative(root, realpathSync.native(top))) throw new Error('the profile is not the root of its Git checkout');
  const relative = path.relative(dataRoot, file).split(path.sep).join('/');
  const entry = await read('ls-files', '-t', '--stage', '-z', '--', relative);
  if (!entry) return [];
  const skipped = /^S 100(?:644|755) ([a-f0-9]+) 0\t([^\0]+)\0$/.exec(entry);
  if (!skipped || skipped[2] !== relative) throw new Error('the tracked machine register is missing or conflicted');
  return parseRegister(file, await read('cat-file', 'blob', skipped[1])).machines;
}

export async function localMachineRole(dataRoot, { host = hostname(), platform = process.platform, env = process.env } = {}) {
  const file = profileRegister(dataRoot);
  const register = readRegister(file);
  const machines = register.text === null ? await skippedRegister(dataRoot, file, env) : register.machines;
  const name = host.toLowerCase();
  const exact = machines.find((row) => row?.host?.toLowerCase?.() === name);
  // A Windows register may hold the longer name of a machine that reports its 15-character name.
  const short = platform === 'win32' && machines.find((row) => {
    const saved = row?.host?.toLowerCase?.() ?? '';
    return (saved.length === 15 && name.startsWith(saved)) || (name.length === 15 && saved.startsWith(name));
  });
  const row = exact || short || machines.find((row) => row?.reach?.ssh?.toLowerCase?.() === name);
  return typeof row?.role === 'string' ? row.role : null;
}

export function upsertMachine(file, row) {
  if (typeof row?.id !== 'string' || !row.id) throw new Error('A register row needs an id.');
  const { text, data, machines } = readRegister(file);
  const at = machines.findIndex((m) => m?.id === row.id);
  const merged = at < 0 ? row : { ...machines[at], ...row };
  if (at >= 0 && isDeepStrictEqual(machines[at], merged)) return { action: 'unchanged', changed: false, fields: [] };
  const fields = at < 0 ? Object.keys(row) : Object.keys(row).filter((k) => !isDeepStrictEqual(machines[at][k], row[k]));
  const list = at < 0 ? [...machines, merged] : machines.map((m, i) => (i === at ? merged : m));
  const indent = text?.match(/\n([ \t]+)"/)?.[1] ?? '  ';
  mkdirSync(path.dirname(file), { recursive: true });
  const temporary = file + '.tmp-' + process.pid;
  writeFileSync(temporary, JSON.stringify({ ...data, machines: list }, null, indent) + (text === null || text.endsWith('\n') ? '\n' : ''));
  renameSync(temporary, file);
  return { action: at < 0 ? 'added' : 'updated', changed: true, fields };
}

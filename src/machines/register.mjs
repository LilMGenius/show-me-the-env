// The private register of machines: one JSON file a person keeps, with a "machines" list holding a row per machine. This module
// adds or updates one row by its id and nothing else: other rows, other keys, the file's own indent and every key of the row a
// caller did not name stay as they were, and a row that would not change leaves the file unwritten. The file never lives in this
// repository; its place is an argument, and the tests here use a register of invented machines.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';

export const profileRegister = (dataRoot) => path.join(dataRoot, 'secrets', 'machines.json');

function readRegister(file) {
  let text = null;
  try { text = readFileSync(file, 'utf8'); }
  catch (e) {
    if (e.code === 'ENOENT') return { text, data: {}, machines: [] };
    throw e;
  }
  let data;
  try { data = JSON.parse(text); } catch { throw new Error(file + ' is not valid JSON, so it was left as it was.'); }
  if (data === null || typeof data !== 'object' || Array.isArray(data)) throw new Error(file + ' is not an object with a "machines" list, so it was left as it was.');
  const machines = data.machines ?? [];
  if (!Array.isArray(machines)) throw new Error(file + ' has "machines" that is not a list, so it was left as it was.');
  return { text, data, machines };
}

export function localMachineRole(dataRoot, { host = hostname(), platform = process.platform } = {}) {
  const { machines } = readRegister(profileRegister(dataRoot));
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

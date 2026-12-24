// One JSON line per hook event in a file per Seoul day: which hooks ran, how long each took and how it ended. The prompt, the
// command and the answers are never written. A closed day is compressed, and removed after two weeks, the window the
// founder's rules are judged over.
import { appendFileSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';

const DAY_MS = 24 * 60 * 60 * 1000;
const KEEP_DAYS = 14;
const seoulDay = (ms) => new Date(ms + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);

export const logDir = (stateDir) => join(stateDir, 'dispatch-log');

export function writeLog(stateDir, line, now = Date.now()) {
  mkdirSync(logDir(stateDir), { recursive: true });
  appendFileSync(join(logDir(stateDir), seoulDay(now) + '.jsonl'), JSON.stringify({ at: new Date(now).toISOString(), ...line }) + '\n');
}

export function tidyLogs(stateDir, now = Date.now()) {
  let names;
  try { names = readdirSync(logDir(stateDir)); } catch { return; }
  const today = seoulDay(now);
  const oldest = seoulDay(now - KEEP_DAYS * DAY_MS);
  for (const name of names) {
    const file = join(logDir(stateDir), name);
    const day = name.slice(0, 10);
    if (day < oldest) unlinkSync(file);
    else if (day < today && name.endsWith('.jsonl')) {
      const text = readFileSync(file);
      writeFileSync(file + '.gz', gzipSync(text));
      if (gunzipSync(readFileSync(file + '.gz')).equals(text)) unlinkSync(file);
    }
  }
}

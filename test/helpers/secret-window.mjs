// Opens the product's real Windows password window for each case and has window-person.ps1 answer it. test/secret-window.test.mjs starts
// this on a private desktop (hidden-desktop.ps1); started on any other, it stops before a window exists.
//   node secret-window.mjs <result file> [<folder for pictures>]
import { execFile, spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { askWindow, wordsFor } from '../../src/secret/ask.mjs';

const [out, pictures] = process.argv.slice(2);
// node --test also discovers this helper without the private desktop or its result file.
if (!out) process.exit(0);
const start = promisify(execFile);
const person = async (...args) => (await start('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(import.meta.dirname, 'window-person.ps1'), ...args], { windowsHide: true })).stdout.trim();

const desktop = await person('-Desktop');
if (!desktop.startsWith('agenv-test-')) {
  writeFileSync(out, JSON.stringify({ refused: desktop }));
  process.exit(3);
}
const request = { caller: 'Example Agent', what: 'the sign-in of example.invalid', why: 'to publish the example page tonight' };
const cases = [
  { id: 'hangul', locale: 'ko-KR', typed: 'invented 값 1', press: 'ok' },
  { id: 'refused', locale: 'en-US', typed: 'Invented-pass "1" \\ !', press: 'ok', error: 'wrong' },
  { id: 'closed', locale: 'en-US', typed: 'Invented', press: 'cancel' },
];
const results = [];
for (const c of cases) {
  const words = wordsFor(c.locale);
  const ctx = { platform: 'win32', env: process.env, words };
  const [got, seen] = await Promise.all([
    askWindow(ctx, { ...request, error: c.error && words[c.error] }),
    person('-Title', words.title, '-Typed64', Buffer.from(c.typed).toString('base64'), '-Press', words[c.press], ...(pictures ? ['-Picture', path.join(pictures, 'window-' + c.id + '.png')] : [])),
  ]);
  results.push({ id: c.id, ...JSON.parse(seen), closed: got === null, same: got?.toString('utf8') === c.typed });
}
// An agenv that is ended while its window waits: the window goes too.
const module = pathToFileURL(path.join(import.meta.dirname, '../../src/secret/ask.mjs')).href;
const asks = 'const { askWindow, wordsFor } = await import(' + JSON.stringify(module) + '); await askWindow({ platform: "win32", env: process.env, words: wordsFor("en-US") }, ' + JSON.stringify(request) + ');';
const asker = spawn(process.execPath, ['--input-type=module', '-e', asks], { windowsHide: true, stdio: 'ignore' });
const shows = async (count) => {
  for (let i = 0; i < 30; i++) {
    if ((await person('-Title', wordsFor('en-US').title, '-Count')) === String(count)) return true;
    await pause(300);
  }
  return false;
};
const opened = await shows(1);
asker.kill('SIGKILL');
writeFileSync(out, JSON.stringify({ desktop, results, orphan: { opened, closed: await shows(0) } }));

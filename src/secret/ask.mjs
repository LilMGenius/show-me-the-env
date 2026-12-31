// Asks a person for a secret in a window with a password box, never at a terminal prompt: a terminal leaves an input method on, and a
// passphrase typed under a Korean one arrived as Hangul (2026-12-30). A machine with no screen takes it from standard input instead.
// A window that asks for a password says who asks, whose password it is, why it is needed and where it is kept, since a person cannot tell
// a request that leaves one out from a stranger's; the caller gives the first three, and without them no window opens.
// Each window is asked once and closed; a refused entry opens it again with the reason in it (src/commands/secret.mjs).
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { whichAll } from '../adapters.mjs';
import { EXIT } from '../exit-codes.mjs';
import { run } from '../runtime.mjs';

export class AskError extends Error {
  constructor(message, exitCode = EXIT.failure) { super(message); this.exitCode = exitCode; }
}

// How long a window waits for a person: the 20 minutes scripts/provider-login.ps1 gives a sign-in someone approves by hand.
const PERSON_MS = 20 * 60_000;
const CLOSED = 10;
const WORDS = {
  en: {
    title: 'agenv: a password is needed', caller: 'Asked by', what: 'Password of', why: 'Needed because', where: 'Kept in',
    place: { win32: 'Windows data protection', darwin: 'the macOS keychain', linux: 'the Secret Service keyring' },
    locked: (place) => place + ' on this computer only, locked to the account you are signed in with',
    ascii: 'This holds characters other than English letters, digits and symbols. Check the keyboard language.',
    again: 'If those characters are right, type the same once more.',
    empty: 'Nothing was typed.', wrong: 'This is not the passphrase of that key.', show: 'Show what I type', ok: 'OK', cancel: 'Cancel',
  },
  ko: {
    title: 'agenv: 암호가 필요합니다', caller: '요청한 프로그램', what: '무엇의 암호', why: '필요한 이유', where: '보관하는 곳',
    place: { win32: 'Windows 데이터 보호', darwin: 'macOS 키체인', linux: 'Secret Service 키링' },
    locked: (place) => '이 컴퓨터의 ' + place + '. 지금 로그인한 계정으로만 열립니다',
    ascii: '영문, 숫자, 기호가 아닌 글자가 섞여 있습니다. 한/영 키를 확인해 주세요.',
    again: '그 글자가 맞으면 똑같이 한 번 더 넣어 주세요.',
    empty: '빈칸입니다.', wrong: '이 키의 암호가 아닙니다.', show: '글자 보기', ok: '확인', cancel: '취소',
  },
};
export const wordsFor = (locale = Intl.DateTimeFormat().resolvedOptions().locale) => (locale.startsWith('ko') ? WORDS.ko : WORDS.en);

// Every line of the window must be the caller's own words, so a missing, blank or several-line one stops before anything is shown.
export function checkRequest(request) {
  const missing = ['caller', 'what', 'why'].filter((k) => typeof request[k] !== 'string' || !request[k].trim());
  if (missing.length) throw new AskError('no window was opened: a password window names who asks (--caller), whose password it is (--what) and why it is needed (--why), and this request gives no ' + missing.map((k) => '--' + k).join(', '), EXIT.invalidInput);
  const broken = ['caller', 'what', 'why'].filter((k) => /[\x00-\x1f\x7f]/.test(request[k]) || request[k].length > 200);
  if (broken.length) throw new AskError('no window was opened: ' + broken.map((k) => '--' + k).join(', ') + ' takes one line of at most 200 characters', EXIT.invalidInput);
}

// What the window says for a request: { caller, what, why } in the caller's words, and error, the reason the last entry was refused.
export function windowText(request, { platform, words = wordsFor() }) {
  checkRequest(request);
  return {
    title: words.title, error: request.error ?? null, ascii: words.ascii, show: words.show, ok: words.ok, cancel: words.cancel,
    text: [[words.caller, request.caller], [words.what, request.what], [words.why, request.why], [words.where, words.locked(words.place[platform])]].map(([k, v]) => k + ': ' + v.trim()).join('\n'),
  };
}

const WINDOW = path.join(import.meta.dirname, 'ask.ps1');
const DIALOG = ['on run argv', 'return text returned of (display dialog (item 1 of argv) with title (item 2 of argv) buttons {item 3 of argv, item 4 of argv} default button 2 cancel button 1 default answer "" with hidden answer)', 'end run'];

// The program that shows the window on this system, or an error that names the way in without one.
async function windowOf(ctx, say) {
  const text = [say.error, say.text].filter(Boolean).join('\n\n');
  if (ctx.platform === 'win32') {
    const script = readFileSync(WINDOW, 'utf8').split(/\r?\n/).filter((l) => !/^\s*#/.test(l)).join('\n');
    const powershell = path.join(ctx.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    return { executable: powershell, args: ['-NoProfile', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], input: Buffer.from(JSON.stringify({ ...say, owner: process.pid })).toString('base64'), closed: CLOSED, read: (out) => Buffer.from(out, 'base64') };
  }
  const line = (out) => Buffer.from(out.replace(/\r?\n$/, ''));
  if (ctx.platform === 'darwin') return { executable: '/usr/bin/osascript', args: [...DIALOG.flatMap((l) => ['-e', l]), text, say.title, say.cancel, say.ok], closed: 1, closedText: /-128/, read: line };
  const find = async (command) => (await (ctx.which ?? whichAll)(command, ctx))[0];
  const zenity = await find('zenity');
  const kdialog = zenity ? null : await find('kdialog');
  if (!(ctx.env.DISPLAY || ctx.env.WAYLAND_DISPLAY) || !(zenity || kdialog)) throw new AskError('no window can be opened here (it needs a desktop session and zenity or kdialog); pass the value on standard input with --stdin');
  return zenity
    ? { executable: zenity, args: ['--entry', '--hide-text', '--title=' + say.title, '--text=' + text], closed: 1, read: line }
    : { executable: kdialog, args: ['--title', say.title, '--password', text], closed: 1, read: line };
}

// What the person typed, as bytes, or null when they closed the window.
export async function askWindow(ctx, request) {
  const { closed, closedText, read, ...program } = await windowOf(ctx, windowText(request, { platform: ctx.platform, words: ctx.words }));
  const r = await (ctx.exec ?? run)({ ...program, env: ctx.env, timeoutMs: PERSON_MS });
  if (r.status === 'satisfied') return read(r.stdout.text);
  if (r.exit === closed && (!closedText || closedText.test(r.stderr.text))) return null;
  if (r.timedOut) throw new AskError('nobody answered the window within ' + PERSON_MS / 60_000 + ' minutes', EXIT.userAction);
  throw new AskError('the password window failed' + (r.exit === null ? ' to start' : ' (exit ' + r.exit + ')') + '; pass the value on standard input with --stdin');
}

// Windows warns while a person types. The other dialogs can warn only when asking again.
export function checkEntry(value, { words, platform, signature, asksAgain }) {
  if (!value.length) return { refused: words.empty };
  const foreign = /[^\x20-\x7e]/.test(value.toString('utf8'));
  if (signature && !signature.ok) return { refused: [signature.wrong ? words.wrong : signature.reason, foreign && words.ascii].filter(Boolean).join(' ') };
  if (foreign && asksAgain && (!signature || platform !== 'win32')) return { refused: words.ascii + ' ' + words.again };
  if (signature) return { verified: true, notes: ['verified: it opened the key and signed'] };
  return { verified: false, notes: ['not verified: agenv has no way to try this value, only that it was kept and opens again', ...(foreign ? ['it holds characters outside ASCII'] : [])] };
}

// The value piped in, less the one line end a shell adds; at a terminal, one line that is not echoed.
export async function readInput(input = process.stdin) {
  if (input.isTTY) {
    const lines = createInterface({ input, output: new Writable({ write: (chunk, encoding, done) => done() }), terminal: true });
    process.stderr.write('type the value, which is not shown, then Enter: ');
    try { return Buffer.from(await lines.question('')); } finally { lines.close(); process.stderr.write('\n'); }
  }
  const chunks = [];
  for await (const chunk of input) chunks.push(chunk);
  return Buffer.from(Buffer.concat(chunks).toString('utf8').replace(/\r?\n$/, ''));
}

// The real Windows password window, opened on a private desktop so none ever appears on the screen of whoever runs the suite. Measured
// 2026-12-30: agenv starts programs hidden and the first form of such a program stayed invisible while it waited for an answer.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { wordsFor } from '../src/secret/ask.mjs';

const HELPERS = path.join(import.meta.dirname, 'helpers');

test('the password window shows who asks, for what, why and where it is kept, and returns what was typed', { skip: process.platform !== 'win32', timeout: 300_000 }, (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'agenv-window-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const out = path.join(dir, 'result.json');
  const line = [process.execPath, path.join(HELPERS, 'secret-window.mjs'), out, ...(process.env.AGENV_WINDOW_PICTURES ? [process.env.AGENV_WINDOW_PICTURES] : [])].map((a) => '"' + a + '"').join(' ');
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(HELPERS, 'hidden-desktop.ps1'), '-CommandLine', line, '-Seconds', '240'], { encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, r.stderr + (existsSync(out) ? readFileSync(out, 'utf8') : ''));
  const { results, orphan } = JSON.parse(readFileSync(out, 'utf8'));
  const [hangul, refused, closed] = results;
  for (const seen of results) {
    assert.match(seen.desktop, /^agenv-test-/);
    assert.equal(seen.dots, true, 'the box hides what is typed');
    for (const said of ['Example Agent', 'the sign-in of example.invalid', 'to publish the example page tonight']) assert.ok(seen.before.some((l) => l.includes(said)), said);
  }
  const ko = wordsFor('ko-KR');
  const en = wordsFor('en-US');
  assert.ok(hangul.before.some((l) => l.includes(ko.locked(ko.place.win32))), 'the window says where the value is kept');
  assert.ok(!hangul.before.includes(ko.ascii) && hangul.after.includes(ko.ascii), 'letters outside ASCII are named as they are typed');
  assert.ok(refused.before.includes(en.wrong), 'the reason the last entry was refused is in the window');
  assert.ok(!refused.after.includes(en.ascii));
  assert.deepEqual(results.map((x) => [x.id, x.closed, x.same]), [['hangul', false, true], ['refused', false, true], ['closed', true, false]]);
  assert.deepEqual(orphan, { opened: true, closed: true }, 'a window whose agenv ended closes itself');
});

test('the window helper refuses any desktop but the private one', { skip: process.platform !== 'win32', timeout: 60_000 }, () => {
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(HELPERS, 'window-person.ps1'), '-Title', 'x', '-Typed64', '', '-Press', 'OK'], { encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 3, r.stdout + r.stderr);
  assert.match(r.stderr, /refusing to act on the desktop/);
});

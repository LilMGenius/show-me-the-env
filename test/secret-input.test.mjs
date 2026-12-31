// The caller can see these errors. A retry on macOS or Linux also puts the diagnostic in the arguments of a window.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { askWindow, AskError, checkEntry, wordsFor } from '../src/secret/ask.mjs';
import { openKey } from '../src/secret/signing-key.mjs';

const value = 'Invented-input-with-a-second-half';
const fragment = value.slice(0, 14);
const refused = async () => ({ status: 'failed', exit: 2, stderr: { text: 'refused ' + value + '\nrepeated ' + fragment } });
const key = { gpg: 'gpg', key: 'example' };

test('a valid non-ASCII passphrase gets a warning even where a dialog cannot warn while typing', () => {
  const words = wordsFor('ko');
  const typed = Buffer.from('시험 입력');
  for (const platform of ['linux', 'darwin', 'win32']) {
    const entry = { platform, words, signature: { ok: true }, asksAgain: true };
    const first = checkEntry(typed, entry);
    if (platform === 'win32') assert.equal(first.verified, true, 'the password box already warned while typing');
    else assert.equal(first.refused, words.ascii + ' ' + words.again);
    assert.equal(checkEntry(typed, { ...entry, asksAgain: false }).verified, true);
    assert.equal(checkEntry(Buffer.from(value), entry).verified, true);
  }
});

test('a window that fails after input cannot repeat the value in a diagnostic', async () => {
  const request = { caller: 'Example', what: 'example login', why: 'to sign in' };
  for (const platform of ['win32', 'darwin', 'linux']) {
    const ctx = { platform, env: { DISPLAY: ':9' }, which: async () => ['/usr/bin/zenity'], exec: refused };
    await assert.rejects(askWindow(ctx, request), (e) => e instanceof AskError && e.exitCode === 5 && !e.message.includes(fragment));
  }
});

test('a gpg diagnostic cannot put part of the passphrase in a retry', async () => {
  const r = await openKey({ exec: refused }, key, Buffer.from(value));
  assert.equal(r.ok, false);
  assert.equal(r.reason.includes(fragment), false);
});

test('gpg reads one line so a second line or a null byte cannot count as verified', async () => {
  const exec = async () => assert.fail('gpg would try only part of the input');
  for (const separator of ['\n', '\r', '\0']) {
    const r = await openKey({ exec }, key, Buffer.from(value + separator + 'extra'));
    assert.equal(r.ok, false);
    assert.equal(r.reason.includes(fragment), false);
  }
});

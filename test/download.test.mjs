// Downloads an action makes: checked by digest, retried and ended.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { download } from '../src/download.mjs';
import { tmp } from './helpers/executor.mjs';

async function server(t, handler) {
  const s = http.createServer(handler);
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  t.after(() => s.close());
  return 'http://127.0.0.1:' + s.address().port;
}

test('a download is returned only when its sha256 matches', async (t) => {
  const body = Buffer.from('payload bytes '.repeat(1000));
  const good = createHash('sha256').update(body).digest('hex');
  const base = await server(t, (req, res) => { res.writeHead(200, { 'content-length': body.length }); res.end(body); });
  const cache = tmp(t, 'cache');
  const ok = await download({ url: base + '/a', sha256: good, cacheDir: cache });
  assert.equal(readFileSync(ok.path).equals(body), true);
  await assert.rejects(download({ url: base + '/a', sha256: 'f'.repeat(64), cacheDir: cache }), (e) => e.code === 'digest-mismatch');
  assert.deepEqual(readdirSync(cache), [good]);
  writeFileSync(ok.path, 'tampered');
  const again = await download({ url: base + '/a', sha256: good, cacheDir: cache });
  assert.equal(again.cached, false);
  assert.equal(readFileSync(again.path).equals(body), true);
  await assert.rejects(download({ url: base + '/a', cacheDir: cache }), (e) => e.code === 'missing-digest');
});

test('an interrupted download retries at most twice and leaves no partial file', async (t) => {
  const body = Buffer.alloc(200_000, 7);
  const good = createHash('sha256').update(body).digest('hex');
  let calls = 0;
  let healAfter = 2;
  const base = await server(t, (req, res) => {
    calls++;
    res.writeHead(200, { 'content-length': body.length });
    if (calls > healAfter) return res.end(body);
    res.write(body.subarray(0, 1000));
    setTimeout(() => res.destroy(), 20);
  });
  const cache = tmp(t, 'partial');
  const healed = await download({ url: base + '/x', sha256: good, cacheDir: cache });
  assert.deepEqual([healed.attempts, calls], [3, 3]);
  calls = 0;
  healAfter = 99;
  const cache2 = tmp(t, 'broken');
  await assert.rejects(download({ url: base + '/x', sha256: good, cacheDir: cache2 }), (e) => ['interrupted', 'truncated'].includes(e.code));
  assert.equal(calls, 3);
  assert.deepEqual(readdirSync(cache2), []);
});

// Measured 2026-11-04 on the clean Windows guest: the 338 MB Claude Code binary arrived at about
// 2 MB/s and was aborted after 250 MB, since the timeout bounded the whole transfer. A download
// that keeps sending is never cut off; one that stops sending for the timeout is.
test('a slow download that keeps sending completes, and one that stops sending is aborted', { timeout: 20_000 }, async (t) => {
  const body = Buffer.alloc(40_000, 3);
  const good = createHash('sha256').update(body).digest('hex');
  let stall = false;
  const base = await server(t, (req, res) => {
    res.writeHead(200, { 'content-length': body.length });
    let i = 0;
    const tick = setInterval(() => {
      if (stall && i >= 8) return;
      res.write(body.subarray(i * 2000, (i + 1) * 2000));
      if (++i === 20) { clearInterval(tick); res.end(); }
    }, 100);
    res.on('close', () => clearInterval(tick));
  });
  const slow = await download({ url: base + '/slow', sha256: good, cacheDir: tmp(t, 'slow'), timeoutMs: 600 });
  assert.equal(slow.sha256, good, 'two seconds of steady bytes outlast a 600 ms timeout');
  stall = true;
  const begun = Date.now();
  await assert.rejects(download({ url: base + '/stall', sha256: good, cacheDir: tmp(t, 'stall'), timeoutMs: 600, attempts: 1 }), (e) => e.code === 'interrupted');
  assert.ok(Date.now() - begun < 5000);
});

test('a gzip-encoded download is checked by its digest, not by the encoded content-length', async (t) => {
  const { gzipSync } = await import('node:zlib');
  const body = Buffer.from('#!/bin/sh\necho ' + 'x'.repeat(4000) + '\n');
  const sha = createHash('sha256').update(body).digest('hex');
  const packed = gzipSync(body);
  // fetch hands back the decoded body while content-length still counts the encoded bytes.
  const fetchImpl = async () => new Response(body, { status: 200, headers: { 'content-encoding': 'gzip', 'content-length': String(packed.length) } });
  const cache = mkdtempSync(path.join(os.tmpdir(), 'agenv-gz-'));
  t.after(() => rmSync(cache, { recursive: true, force: true }));
  const got = await download({ url: 'https://example.invalid/install.sh', sha256: sha, cacheDir: cache, fetchImpl });
  assert.equal(readFileSync(got.path).equals(body), true);
  const plain = async () => new Response(body.subarray(0, 100), { status: 200, headers: { 'content-length': String(body.length) } });
  await assert.rejects(download({ url: 'https://example.invalid/short', sha256: sha, cacheDir: path.join(cache, 'fresh'), fetchImpl: plain, attempts: 1 }), (e) => e.code === 'truncated', 'an unencoded short body is still truncated');
});

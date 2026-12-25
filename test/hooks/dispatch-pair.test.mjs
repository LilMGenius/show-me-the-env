import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { appendFileSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { watchServer } from '../../src/hooks/codex-upkeep.mjs';
import { askServer, ensureServing, serverAnswers, serverEntry } from '../../src/hooks/dispatch-serving.mjs';
import { declarationHash } from '../../src/hooks/dispatch-trust.mjs';

const BUILT = fileURLToPath(new URL('../../hook-dispatch/server.mjs', import.meta.url));
const wait = (ms) => new Promise((done) => setTimeout(done, ms));
async function until(what, ms = 30_000) {
  for (const end = Date.now() + ms; Date.now() < end; await wait(50)) { const value = await what(); if (value) return value; }
  throw new Error('waited ' + ms + ' ms for ' + what);
}
const freePort = () => new Promise((done) => { const probe = createServer().listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => done(port)); }); });

// A Codex home with one approved prompt hook, and the shipped server's two processes answering for it. The hook answers what it was
// asked, after the time the prompt names.
async function pair(t) {
  const codexHome = mkdtempSync(join(tmpdir(), 'agenv-pair-'));
  const put = (file, text) => { mkdirSync(join(codexHome, file, '..'), { recursive: true }); writeFileSync(join(codexHome, file), text); };
  put('own.mjs', 'import{appendFileSync}from"node:fs";let b="";for await(const c of process.stdin)b+=c;const{prompt}=JSON.parse(b);appendFileSync("started",prompt+"\\n");await new Promise((r)=>setTimeout(r,Number(prompt.split(" ")[1]??0)));console.log("said "+prompt)');
  const hook = { type: 'command', command: 'node "' + join(codexHome, 'own.mjs').replace(/\\/g, '/') + '"', timeout: 20 };
  const key = join(codexHome, 'hooks.json') + ':user_prompt_submit:0:0';
  put('hooks.json', JSON.stringify({ hooks: { UserPromptSubmit: [{ hooks: [hook] }] } }));
  put('config.toml', "[hooks.state.'" + key + "']\nenabled = false\ntrusted_hash = \"" + declarationHash('UserPromptSubmit', undefined, hook) + '"\n');
  put('agenv-hooks/dispatch.json', JSON.stringify({ switchedOff: [key] }));
  const serving = { port: await freePort(), key: 'k'.repeat(64) };
  put('agenv-hooks/server.json', JSON.stringify(serving));
  const file = join(codexHome, 'server.mjs');
  copyFileSync(BUILT, file);
  spawn(process.execPath, [file, codexHome, '--serve'], { detached: true, windowsHide: true, stdio: 'ignore' }).unref();
  const alive = () => askServer(serving);
  const both = () => until(async () => { const now = await alive(); return now?.keeping && now; });
  // A killed process closes its sockets for 2 to 3 ms more, and a connection it accepts meanwhile ends with it.
  const end = async (pid) => { try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ } await wait(50); };
  t.after(async () => {
    const { serving: one, keeping: two } = await both();
    // At once, or the one that is left starts the other again.
    for (const pid of [two, one]) try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ }
    await end(two); await end(one);
    rmSync(codexHome, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  const call = async (prompt) => {
    const { url, http_headers: headers } = serverEntry(serving);
    // A connection of its own for each call, as Codex opens one: fetch may reuse one that is just closing.
    const text = await new Promise((done, fail) => request(url, { agent: false, method: 'POST', headers: { ...headers, 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-06-18' } },
    async (response) => { let said = ''; for await (const more of response) said += more; done(said); }).on('error', fail)
      .end(JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'run_hooks', arguments: { hook_event_name: 'UserPromptSubmit', session_id: 's', cwd: codexHome, prompt } } })));
    const { result } = JSON.parse(text.match(/^data: (.+)$/m)?.[1] ?? text);
    return JSON.parse(result.content[0].text).hookSpecificOutput?.additionalContext;
  };
  const started = (prompt) => until(() => existsSync(join(codexHome, 'started')) && readFileSync(join(codexHome, 'started'), 'utf8').includes(prompt));
  return { codexHome, file, serving, both, end, call, started };
}

test('a call is answered after the server was killed between two calls, and one that was running then is answered too', async (t) => {
  const { both, end, call, started } = await pair(t);
  const first = await both();
  assert.equal(await call('one'), 'said one');
  await end(first.serving);
  assert.equal(await call('two'), 'said two');
  const second = await both();
  assert.notEqual(second.serving, first.serving);
  assert.equal(second.keeping, first.keeping);
  const running = call('three 1500');
  await started('three');
  await end(second.serving);
  assert.equal(await running, 'said three 1500');
});

test('a keeper that was killed is started again, and keeps', async (t) => {
  const { both, end, call, started } = await pair(t);
  const first = await both();
  const running = call('one 1500');
  await started('one');
  await end(first.keeping);
  const second = await until(async () => { const now = await both(); return now.keeping !== first.keeping && now; });
  assert.equal(second.serving, first.serving);
  await end(second.serving);
  assert.equal(await running, 'said one 1500');
  assert.equal(await call('two'), 'said two');
});

test('a new release replaces both processes and no call fails meanwhile', async (t) => {
  const { codexHome, file, both, call } = await pair(t);
  const first = await both();
  appendFileSync(file, '\n// a later release\n');
  let replaced = false;
  const slow = call('slow 2500');
  const calls = (async () => { const said = []; while (!replaced) said.push(await call('again')); return said; })();
  assert.ok(await ensureServing({ codexHome, serverFile: file }));
  replaced = true;
  assert.ok((await calls).every((said) => said === 'said again'));
  assert.equal(await slow, 'said slow 2500');
  const second = await both();
  assert.notEqual(second.serving, first.serving);
  assert.notEqual(second.keeping, first.keeping);
  assert.notEqual(second.build, first.build);
});

test('the watcher starts the server again when both processes are gone', { skip: process.platform !== 'win32' && 'the watch task runs on Windows' }, async (t) => {
  const { codexHome, file, both, call } = await pair(t);
  const lines = [];
  const stop = watchServer({ home: codexHome, file, log: (line) => lines.push(line) });
  t.after(stop);
  const first = await both();
  await wait(500);
  for (const pid of [first.keeping, first.serving]) process.kill(pid, 'SIGKILL');
  const second = await both();
  assert.notEqual(second.serving, first.serving);
  assert.equal(await call('one'), 'said one');
  assert.match(lines.join('\n'), /was gone and answers again/);
});

test('a call without the key, or from a web page, runs nothing', async (t) => {
  const { serving, both } = await pair(t);
  await both();
  assert.equal(await serverAnswers(serving), true);
  assert.equal(await serverAnswers({ ...serving, key: 'x'.repeat(64) }), false);
  const { url, http_headers: headers } = serverEntry(serving);
  assert.equal((await fetch(url, { method: 'POST', headers: { ...headers, origin: 'https://example.com' }, body: '{}' })).status, 403);
});
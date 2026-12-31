// The relay a runner's model calls go through, and the key it adds.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { once } from 'node:events';
import { cliProxyKey, startRelay } from '../src/machines/routes.mjs';
import { temp } from './helpers/routes.mjs';

// The routes agenv run --routes keeps (docs/MACHINES.md, the model routes). Every value is invented: the key, hosts, ports and folders.
const KEY = 'test-key-' + 'x'.repeat(24);

const logLines = (dir) => fs.readdirSync(dir).flatMap((f) => fs.readFileSync(path.join(dir, f), 'utf8').trim().split('\n')).map((l) => JSON.parse(l));

// A model proxy that records what reached it and answers with the given handler.
async function proxy(t, answer) {
  const seen = [];
  const server = http.createServer(async (req, res) => {
    for await (const part of req) void part;
    seen.push({ auth: req.headers.authorization ?? null, apiKey: req.headers['x-api-key'] ?? null });
    await answer(req, res);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  return { seen, url: 'http://127.0.0.1:' + server.address().port };
}

test('relay: the placeholder reaches the proxy as the key, the answer streams as it comes, any other token is refused first, and no log line holds the key', async (t) => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const up = await proxy(t, async (req, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write('event: one\ndata: {}\n\n');
    if (req.url.includes('stream')) await gate;
    res.end('event: two\ndata: {}\n\n');
  });
  const logDir = temp(t, 'relay-log-');
  const relay = await startRelay({ port: 0, upstream: up.url, key: KEY, logDir });
  t.after(() => relay.close());
  const at = 'http://127.0.0.1:' + relay.address().port;
  const refused = await fetch(at + '/v1/messages', { method: 'POST', headers: { authorization: 'Bearer ' + KEY }, body: '{}' });
  assert.equal(refused.status, 401);
  assert.equal(up.seen.length, 0);
  const res = await fetch(at + '/v1/messages?stream', { method: 'POST', headers: { authorization: 'Bearer relay', 'content-type': 'application/json' }, body: JSON.stringify({ model: 'model-a', stream: true }) });
  assert.equal(res.status, 200);
  const reader = res.body.getReader();
  assert.match(new TextDecoder().decode((await reader.read()).value), /event: one/);
  release();
  let rest = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    rest += new TextDecoder().decode(value);
  }
  assert.match(rest, /event: two/);
  await (await fetch(at + '/v1/messages', { method: 'POST', headers: { 'x-api-key': 'relay' }, body: '{}' })).text();
  assert.deepEqual(up.seen.map((s) => [s.auth, s.apiKey]), [['Bearer ' + KEY, null], [null, KEY]]);
  const lines = logLines(logDir);
  assert.deepEqual(lines.map((l) => l.status), [401, 200, 200]);
  assert.equal(lines[1].model, 'model-a');
  assert.ok(!JSON.stringify(lines).includes(KEY), 'no log line holds the key');
});

test('relay: a local connection failure and a forwarded 502 carry distinct receipts', async (t) => {
  const up = await proxy(t, (req, res) => {
    if (req.url === '/v1/reset') {
      req.socket.destroy();
      return;
    }
    res.writeHead(502, { 'content-type': 'application/json' }).end('{"error":"upstream failure"}');
  });
  const logDir = temp(t, 'relay-log-');
  const relay = await startRelay({ port: 0, upstream: up.url, logDir });
  t.after(() => { relay.closeAllConnections(); relay.close(); });
  const url = 'http://127.0.0.1:' + relay.address().port;
  const headers = { authorization: 'Bearer relay' };

  const local = await fetch(url + '/v1/reset', { headers });
  const forwarded = await fetch(url + '/v1/failure', { headers });
  assert.equal(local.status, 502);
  assert.equal((await local.json()).code, 'relay_upstream_connection_failed');
  assert.equal(forwarded.status, 502);
  assert.deepEqual(await forwarded.json(), { error: 'upstream failure' });
  assert.equal(up.seen.length, 2);
  assert.deepEqual(logLines(logDir).map(({ status, outcome, errorCode }) => [status, outcome, errorCode]), [
    [502, 'connection-failed', 'ECONNRESET'], [502, 'upstream-response', null],
  ]);
});

test('relay: a broken stream keeps its announced status and records a failed transfer once', async (t) => {
  let finish;
  const received = new Promise((resolve) => { finish = resolve; });
  const up = await proxy(t, async (_req, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write('event: first\ndata: {}\n\n');
    await received;
    res.destroy();
  });
  const logDir = temp(t, 'relay-log-');
  const relay = await startRelay({ port: 0, upstream: up.url, logDir });
  t.after(() => { finish(); relay.closeAllConnections(); relay.close(); });
  const url = 'http://127.0.0.1:' + relay.address().port + '/v1/stream';
  const response = await fetch(url, { headers: { authorization: 'Bearer relay' } });
  const reader = response.body.getReader();
  assert.equal(response.status, 200);
  const first = new TextDecoder().decode((await reader.read()).value);
  finish();
  assert.match(first, /event: first/);
  await assert.rejects(reader.read());
  assert.deepEqual(logLines(logDir).map(({ status, outcome }) => [status, outcome]), [[200, 'stream-interrupted']]);
});

test('relay: with no key the placeholder goes on to the proxy, and a port another process holds is taken the moment it is free', async (t) => {
  const up = await proxy(t, async (req, res) => res.end('ok'));
  const holder = net.createServer();
  holder.listen(0, '127.0.0.1');
  await once(holder, 'listening');
  t.after(() => { if (holder.listening) holder.close(); });
  const port = holder.address().port;
  let waits = 0;
  const starting = startRelay({ port, upstream: up.url, logDir: temp(t, 'relay-log-'), onWait: () => { waits += 1; } });
  await new Promise((r) => setTimeout(r, 700));
  assert.equal(waits, 1, 'the wait is noted once');
  holder.close();
  const relay = await starting;
  t.after(() => relay.close());
  assert.equal(relay.address().port, port);
  const res = await fetch('http://127.0.0.1:' + port + '/v1/models', { headers: { authorization: 'Bearer relay' } });
  assert.equal(await res.text(), 'ok');
  assert.deepEqual(up.seen.map((s) => s.auth), ['Bearer relay']);
});

test('key: a relay with key cli-proxy-api reads the first api-keys entry of the proxy config, and a config with none stops it', (t) => {
  const home = temp(t, 'proxy-home-');
  fs.writeFileSync(path.join(home, 'config.yaml'), 'port: 7200\napi-keys:\n  - "' + KEY + '"\n  - second-key\n');
  assert.equal(cliProxyKey(home), KEY);
  fs.writeFileSync(path.join(home, 'config.yaml'), 'port: 7200\n');
  assert.throws(() => cliProxyKey(home), /no api-keys entry/);
  assert.throws(() => cliProxyKey(undefined), /CLI_PROXY_API_HOME is not set/);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { readRouteSettings as readFleet } from '../src/machines/route-settings.mjs';
import { adoptTunnels, cliProxyKey, keepTunnels, routeIo, startRelay, tunnelArgs } from '../src/machines/routes.mjs';

// The routes agenv run --routes keeps (docs/MACHINES.md, the model routes). Every value is invented: the key, hosts, ports and folders.
const KEY = 'test-key-' + 'x'.repeat(24);
const temp = (t, prefix) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const logLines = (dir) => fs.readdirSync(dir).flatMap((f) => fs.readFileSync(path.join(dir, f), 'utf8').trim().split('\n')).map((l) => JSON.parse(l));
const settle = async (ok) => { for (let i = 0; i < 2000 && !ok(); i++) await new Promise((r) => setImmediate(r)); };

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

// Processes as the keeper sees them, on a clock that moves only when the keeper sleeps; startTunnel hands out ssh children whose end
// the test decides through ends (a list of { code, err } in start order, or null for one that keeps running).
function fakeIo({ procs = [], ends = [], listening = '' } = {}) {
  const io = { clock: 0, started: [], killed: [], children: [] };
  return Object.assign(io, {
    now: () => io.clock,
    sleep: async (ms) => { io.clock += ms; await new Promise((r) => setImmediate(r)); },
    alive: (pid) => !io.killed.includes(pid) && (procs.some((p) => p.pid === pid) || io.children.some((c) => c.pid === pid && !c.ended)),
    kill: (pid) => { io.killed.push(pid); io.children.find((c) => c.pid === pid)?.end({ code: 1, err: '' }); },
    processes: async () => procs,
    startTunnel: (args) => {
      const child = { pid: 900 + io.started.length, ended: false };
      child.exited = new Promise((resolve) => { child.end = (how) => { child.ended = true; resolve(how); }; });
      const end = ends[io.started.length];
      io.started.push(args);
      io.children.push(child);
      if (end) child.end(end);
      return child;
    },
    remote: async () => ({ ok: true, out: listening, err: '' }),
  });
}
const TUNNEL = { runner: 'RUNNER-A', host: 'runner-a.example', remote: 7001, local: 7101 };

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

test('tunnels: an ssh holding a tunnel is taken over by its command line, and an ssh for another port, another runner or without -N is not', () => {
  const other = { runner: 'RUNNER-B', host: 'runner-b.example', remote: 7001, local: 7101 };
  const ssh = (args) => '"/usr/bin/ssh" ' + args.join(' ');
  const procs = [
    { pid: 11, args: ssh(tunnelArgs(TUNNEL)) },
    { pid: 12, args: ssh(['-N', '-R', '127.0.0.1:7002:127.0.0.1:7101', 'runner-b.example']) },
    { pid: 13, args: ssh(['-R', '127.0.0.1:7001:127.0.0.1:7101', 'runner-b.example']) },
    { pid: 14, args: 'node keeper.mjs' },
  ];
  assert.deepEqual(adoptTunnels(procs, [TUNNEL, other]), { 'RUNNER-A 7001 to 7101': 11 });
});

test('tunnels: a live foreign listener survives refused binds and the same keeper takes the port after release', async () => {
  const owner = net.createServer().listen(0, '127.0.0.1');
  await once(owner, 'listening');
  const tunnel = { ...TUNNEL, remote: owner.address().port };
  const forward = net.createServer();
  const io = fakeIo();
  const { startTunnel, sleep } = io;
  const checkMs = 120_000;
  io.clearPort = () => owner.close(); // The old reclaim would evict the real listener before the second bind.
  // Stand in for the runner's sshd with a real loopback bind on each ssh attempt.
  io.startTunnel = (args) => {
    const child = startTunnel(args);
    forward.listen(tunnel.remote, '127.0.0.1');
    return child;
  };
  forward.on('error', (e) => {
    if (e.code !== 'EADDRINUSE') throw e;
    io.children.at(-1).end({ code: 255, err: 'Error: remote port forwarding failed for listen port ' + tunnel.remote });
  });
  const retries = [];
  io.sleep = (ms, signal) => {
    if (ms === checkMs) return once(signal, 'abort');
    retries.push({ ms, held: owner.listening });
    if (retries.length === 2) owner.close();
    return sleep(ms);
  };
  const lines = [];
  const stop = new AbortController();
  const keeping = keepTunnels({ tunnels: [tunnel], io, log: (l) => lines.push(l), signal: stop.signal, checkMs });
  try {
    await settle(() => forward.listening);
    assert.deepEqual(retries, [{ ms: 10_000, held: true }, { ms: 20_000, held: true }], 'the foreign listener must survive both attempts');
    assert.deepEqual(io.started, Array(3).fill(tunnelArgs(tunnel)));
    assert.equal(forward.address().port, tunnel.remote);
    assert.ok(lines.some((l) => l.includes('port contention on ' + tunnel.host)), lines.join('\n'));
    assert.deepEqual(io.killed, []);
  } finally {
    stop.abort();
    if (owner.listening) owner.close();
    if (forward.listening) forward.close();
    await keeping;
  }
});

test('tunnels: only the dropped ssh retries and abort cancels its next retry while the other route stays up', { timeout: 5000 }, async () => {
  const other = { ...TUNNEL, remote: 7002, local: 7102 };
  const io = fakeIo({ ends: [
    { code: 255, err: 'Connection reset by peer' },
    null,
    { code: 255, err: 'remote port forwarding failed for listen port 7001' },
  ] });
  const { sleep } = routeIo({});
  const delays = [];
  io.sleep = (ms, signal) => {
    if (ms === 60_000) return sleep(ms, signal);
    delays.push(ms);
    return delays.length === 1 ? Promise.resolve() : sleep(ms, signal);
  };
  const stop = new AbortController();
  const keeping = keepTunnels({ tunnels: [TUNNEL, other], io, log: () => {}, signal: stop.signal });
  await settle(() => delays.length === 2);
  stop.abort();
  await keeping;
  assert.deepEqual(delays, [10_000, 20_000]);
  assert.deepEqual(io.started, [tunnelArgs(TUNNEL), tunnelArgs(other), tunnelArgs(TUNNEL)]);
  assert.equal(io.children[1].ended, false);
  assert.deepEqual(io.killed, []);
});

test('tunnels: a port closed on its runner for two readings while its ssh runs gets that ssh restarted', async () => {
  const io = fakeIo({ procs: [{ pid: 50, args: 'ssh ' + tunnelArgs(TUNNEL).join(' ') }], listening: '' });
  const lines = [];
  const stop = new AbortController();
  const keeping = keepTunnels({ tunnels: [TUNNEL], io, log: (l) => lines.push(l), signal: stop.signal, checkMs: 60_000 });
  await settle(() => io.started.length === 1);
  stop.abort();
  await keeping;
  assert.match(lines[0], /RUNNER-A 7001 to 7101 \(ssh 50 taken over\)/);
  assert.equal(io.killed[0], 50);
  assert.ok(lines.some((l) => /does not listen on runner-a\.example while ssh 50 runs; restarting it/.test(l)), lines.join('\n'));
  assert.deepEqual(io.started[0], tunnelArgs(TUNNEL));
});

test('tunnels: a closed port never ends a process that took the number of a tunnel\'s ssh after it ended; a new ssh starts instead', async () => {
  const procs = [{ pid: 60, args: 'ssh ' + tunnelArgs(TUNNEL).join(' ') }];
  const io = fakeIo({ procs, listening: '' });
  const lines = [];
  const stop = new AbortController();
  const keeping = keepTunnels({ tunnels: [TUNNEL], io, log: (l) => lines.push(l), signal: stop.signal, checkMs: 60_000 });
  await settle(() => lines.length > 0);
  procs[0] = { pid: 60, args: 'C:/Program Files/editor/editor.exe notes.txt' };
  await settle(() => io.started.length === 1);
  stop.abort();
  await keeping;
  assert.deepEqual(io.killed, [], 'the process now holding number 60 is left alone');
  assert.deepEqual(io.started[0], tunnelArgs(TUNNEL));
});

test('settings: relays and tunnels come from the fleet file with their defaults, and a relay to another machine or a tunnel to an unknown runner is refused', (t) => {
  const dir = temp(t, 'fleet-');
  const file = path.join(dir, 'fleet.json');
  const base = { runners: [{ id: 'RUNNER-A', host: 'runner-a.example' }], runnerRoot: 'C:/runner', workspace: dir, agentCli: 'agents/cli/agent.exe', routes: { claude: 'http://127.0.0.1:7001' } };
  const write = (more) => fs.writeFileSync(file, JSON.stringify({ ...base, ...more }));
  write({ relays: [{ port: 7101, upstream: 'http://127.0.0.1:7200', key: 'cli-proxy-api' }, { port: 7102, upstream: 'http://127.0.0.1:7300', logDir: path.join(dir, 'gpt') }], tunnels: [{ runner: 'RUNNER-A', remote: 7001, local: 7101 }] });
  const fleet = readFleet(file);
  assert.deepEqual(fleet.relays, [
    { port: 7101, upstream: 'http://127.0.0.1:7200', key: 'cli-proxy-api', logDir: path.join(dir, 'relay-logs', '7101') },
    { port: 7102, upstream: 'http://127.0.0.1:7300', key: null, logDir: path.join(dir, 'gpt') },
  ]);
  assert.deepEqual(fleet.tunnels, [{ runner: 'RUNNER-A', host: 'runner-a.example', remote: 7001, local: 7101 }]);
  assert.equal(fleet.routesLog, path.join(dir, 'routes.log'));
  write({});
  assert.deepEqual([readFleet(file).relays, readFleet(file).tunnels], [[], []]);
  write({ relays: [{ port: 7101, upstream: 'http://proxy.example:7200', key: 'cli-proxy-api' }] });
  assert.throws(() => readFleet(file), /need relays/);
  write({ tunnels: [{ runner: 'RUNNER-Z', remote: 7001, local: 7101 }] });
  assert.throws(() => readFleet(file), /need tunnels/);
});

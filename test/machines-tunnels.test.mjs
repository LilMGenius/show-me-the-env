// The ssh tunnels that carry a relay to a runner.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { once } from 'node:events';
import { adoptTunnels, keepTunnels, routeIo, tunnelArgs } from '../src/machines/routes.mjs';

const settle = async (ok) => { for (let i = 0; i < 2000 && !ok(); i++) await new Promise((r) => setImmediate(r)); };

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

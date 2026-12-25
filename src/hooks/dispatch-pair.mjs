// The two processes that answer Codex's hook calls on 127.0.0.1. One serves and one keeps: the keeper holds a copy of the
// listening socket and of every connection whose call still runs, so when either is killed the other starts it again and the call in
// progress is answered on the connection Codex already has.
//
// Codex 0.180.0 on Windows cancels its own read of a stdio server's output about 10 s after a session goes quiet (os error 995) and
// does not start that server again within the turn. On 2026-12-25 that left more than ten sessions with every command refused
// (CASE-54). A call over HTTP opens its own connection, so there is none to lose.
import { fork } from 'node:child_process';
import { timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { goFirst } from './dispatch-run.mjs';

// A call that ended its server this often is answered with an error, so one bad call cannot stop the others.
const TRIES = 3;
// How long a server that is being replaced may finish its calls: what Codex gives one event.
const FINISH_MS = 120_000;
// A process that ended sooner than this after its start is started again more slowly each time, up to the longest wait.
const STEADY_MS = 10_000;
const LONGEST_WAIT_MS = 5_000;

const sameKey = (given, key) => typeof given === 'string' && given.length === key.length && timingSafeEqual(Buffer.from(given), Buffer.from(key));
// Detached, because Node ends a child that is not with its parent, and each of the two must outlive the other.
const start = (file, codexHome, role) => fork(file, [codexHome, role], { detached: true, windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
// The sender keeps its copy of the socket. A message to a process that just ended is lost, and its end is handled where it is watched.
const send = (to, message, socket) => { if (to?.connected) to.send(message, socket, { keepOpen: true }, () => {}); };

function pacer() {
  let started = 0;
  let quick = 0;
  return (run) => {
    quick = Date.now() - started < STEADY_MS ? quick + 1 : 0;
    setTimeout(() => { started = Date.now(); run(); }, quick ? Math.min(100 * 2 ** (quick - 1), LONGEST_WAIT_MS) : 0);
  };
}

function wholeAnswer({ status, type, body }) {
  const bytes = Buffer.from(body);
  return Buffer.concat([Buffer.from('HTTP/1.1 ' + status + ' \r\n' + (type ? 'content-type: ' + type + '\r\n' : '') + 'content-length: ' + bytes.length + '\r\nconnection: close\r\n\r\n'), bytes]);
}

// The process that serves. answer(request) is the MCP handler, key is what Codex's settings send with every call, and build names the
// file this process runs. A first server takes the port; one its keeper started gets the socket that is already listening.
export function serve({ file, codexHome, port, key, build, answer, listener, keeper }) {
  goFirst(process.pid);
  const open = new Map();
  const paced = pacer();
  let next = 1;
  let leaving = false;
  let other;
  // The keeper's process id once it holds the socket and the running calls, since until then this server's end would lose them.
  let kept;
  const stop = () => process.exit(0);

  async function run(id, { call, socket, reply }) {
    let said;
    if ((call.tries ?? 0) >= TRIES) said = { status: 500, body: 'this call ended the hook server ' + TRIES + ' times' };
    else {
      try {
        const response = await answer(new Request('http://127.0.0.1/mcp', { method: call.method, headers: call.headers, body: call.body || undefined }));
        said = { status: response.status, type: response.headers.get('content-type') ?? undefined, body: await response.text() };
      } catch (error) {
        said = { status: 500, body: String(error.message) };
      }
    }
    if (reply) reply(said); else socket.end(wholeAnswer(said));
    open.delete(id);
    send(other, { done: id });
    if (leaving && !open.size) setTimeout(stop, 200);
  }
  const take = (id, entry) => { open.set(id, entry); void run(id, entry); };

  const server = createServer((request, response) => {
    const { headers, method, socket, url } = request;
    const reply = ({ status, type, body }) => response.writeHead(status, { connection: 'close', ...(type && { 'content-type': type }) }).end(body);
    // A web page always names its origin and never has the key.
    if (headers.origin || !sameKey(headers['x-agenv-key'], key)) { reply({ status: 403, body: '' }); return; }
    let body = '';
    request.setEncoding('utf8').on('data', (more) => { body += more; }).on('end', () => {
      if (url === '/alive') { reply({ status: 200, type: 'application/json', body: JSON.stringify({ build, serving: process.pid, keeping: kept, running: open.size }) }); return; }
      if (url === '/replace') { reply({ status: 202, body: '' }); replaceBoth(); return; }
      const own = ['connection', 'content-length', 'host', 'transfer-encoding', 'x-agenv-key'];
      const call = { method, body, headers: Object.fromEntries(Object.entries(headers).filter(([name]) => !own.includes(name))) };
      const id = process.pid + '-' + next++;
      send(other, { open: id, call }, socket);
      take(id, { call, socket, reply });
    });
  });

  function follow(to) {
    other = to;
    to.on('message', (message, socket) => {
      if (message.resume) { socket.on('error', () => {}); take(message.resume, { call: message.call, socket }); }
      if (message.holds && other === to) kept = message.holds;
      if (message.leave) leave();
    });
    to.once('disconnect', () => { if (other === to) kept = undefined; if (other === to && !leaving) paced(startKeeper); });
  }
  // Starts a keeper and hands it the listening socket and the calls that are running.
  function startKeeper() {
    const to = start(file, codexHome, '--keep');
    to.on('error', () => {});
    follow(to);
    send(to, { listener: true }, server._handle);
    for (const [id, { call, socket }] of open) send(to, { open: id, call }, socket);
    send(to, { holds: true });
  }
  // A new release: a keeper of the new file starts a server of the new file, and tells this one to leave once that one listens.
  function replaceBoth() {
    const old = other;
    startKeeper();
    send(old, { stop: true });
    send(other, { replace: true });
  }
  function leave() {
    leaving = true;
    server.close();
    if (!open.size) setTimeout(stop, 200);
    setTimeout(stop, FINISH_MS);
  }

  server.on('error', (error) => {
    // Another pair already answers on this port.
    if (error.code === 'EADDRINUSE') process.exit(0);
    throw error;
  });
  if (keeper) { follow(keeper); server.listen(listener, () => send(keeper, { ready: true })); } else server.listen(port, '127.0.0.1', startKeeper);
  return server;
}

// The process that keeps, started by a server that hands it everything it holds. It answers nothing itself.
export function keepServing({ file, codexHome, ended = () => {} }) {
  goFirst(process.pid);
  const calls = new Map();
  const paced = pacer();
  let listener;
  let server;

  function follow(to, then) {
    to.on('message', (message, socket) => {
      if (message.listener) listener = socket;
      if (message.open) { socket?.on('error', () => {}); calls.set(message.open, { call: message.call, socket, by: to }); }
      if (message.done) { calls.get(message.done)?.socket?.destroy(); calls.delete(message.done); }
      if (message.holds) send(to, { holds: process.pid });
      if (message.ready) { send(to, { holds: process.pid }); then?.(); }
      if (message.replace) startServer(() => send(to, { leave: true }));
      if (message.stop) process.exit(0);
    });
    to.once('disconnect', () => {
      const left = [...calls].filter(([, { by }]) => by === to);
      if (to === server) { ended({ pid: to === process ? process.ppid : to.pid, code: to.exitCode ?? undefined, running: left.length }); paced(() => { startServer(); resume(left); }); } else resume(left);
    });
  }
  function startServer(then) {
    if (!listener) process.exit(1);
    server = start(file, codexHome, '--serve');
    server.on('error', () => {});
    follow(server, then);
    server.send({ listener: true }, listener, { keepOpen: true }, () => {});
  }
  // The calls a server left unanswered go to the one that serves now.
  function resume(left) {
    for (const [id, { call, socket }] of left) {
      const again = { ...call, tries: (call.tries ?? 0) + 1 };
      calls.set(id, { call: again, socket, by: server });
      send(server, { resume: id, call: again }, socket);
    }
  }
  server = process;
  follow(process);
}
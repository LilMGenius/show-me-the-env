// Talks to Codex's own app server, the program that owns the person's Codex settings: agenv asks it to list hooks and to write
// settings, and never edits that file itself.
import { spawn } from 'node:child_process';

// hooks/list reads every plugin folder whole, 9 to 35 s each on a loaded machine on 2026-12-25, so an answer gets three minutes.
const ANSWER_MS = 180_000;

// Starts a program that speaks JSON lines and returns { request, notify, close }.
export function connect(file, args, { env = process.env, answerMs = ANSWER_MS } = {}) {
  const child = spawn(file, args, { env, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
  const waiting = new Map();
  let next = 1;
  let text = '';
  const end = (error) => { for (const { fail } of waiting.values()) fail(error); waiting.clear(); };
  child.on('error', end);
  child.on('close', (code) => end(new Error(file + ' ended with code ' + code)));
  child.stdin.on('error', end);
  child.stdout.setEncoding('utf8').on('data', (more) => {
    text += more;
    for (let at = text.indexOf('\n'); at >= 0; at = text.indexOf('\n')) {
      const line = text.slice(0, at);
      text = text.slice(at + 1);
      let message;
      try { message = JSON.parse(line); } catch { continue; /* a line that is not a message */ }
      const call = waiting.get(message.id);
      if (!call) continue;
      waiting.delete(message.id);
      if (message.error) call.fail(new Error(message.error.message));
      else call.done(message.result);
    }
  });
  const send = (message) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
  return {
    request: (method, params) => new Promise((done, fail) => {
      const id = next++;
      const timer = setTimeout(() => { waiting.delete(id); fail(new Error(method + ' gave no answer in ' + answerMs / 1000 + ' s')); }, answerMs);
      waiting.set(id, { done: (value) => { clearTimeout(timer); done(value); }, fail: (error) => { clearTimeout(timer); fail(error); } });
      send({ id, method, params });
    }),
    notify: (method) => send({ method }),
    close: () => { child.stdin.end(); child.kill(); },
  };
}

export async function openCodex(codexHome) {
  // Through cmd.exe because `codex` on Windows is a .cmd shim, with a fixed command line.
  const codex = connect('cmd.exe', ['/d', '/s', '/c', 'codex app-server'], { env: { ...process.env, CODEX_HOME: codexHome } });
  await codex.request('initialize', { clientInfo: { name: 'agenv', title: 'agenv hooks', version: '1' }, capabilities: { experimentalApi: true } });
  codex.notify('initialized');
  return codex;
}

// Whether the installed hook server starts and answers a call, asked the way Codex asks it. No hook listens to this event.
export async function serverAnswers(serverFile, codexHome) {
  const server = connect(process.execPath, [serverFile, codexHome], { answerMs: 60_000 });
  try {
    await server.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'agenv', version: '1' } });
    server.notify('notifications/initialized');
    const result = await server.request('tools/call', { name: 'run_hooks', arguments: { hook_event_name: 'Probe', session_id: 'probe' } });
    return !result.isError && result.content?.[0]?.text === '{}';
  } catch {
    return false;
  } finally {
    server.close();
  }
}

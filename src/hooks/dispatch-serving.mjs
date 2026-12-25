// Keeps the hook server of a Codex home running and up to date, from outside it. Codex reaches it at one address that no release
// changes, with a key only this person's settings hold.
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { readJson } from './env.mjs';

// Below the ports Windows hands out for outgoing connections (49152 and up), so none of those can take it while no server runs.
const PORTS = Array.from({ length: 100 }, (_, i) => 47600 + i);
// A start took up to 9.2 s on a full processor (2026-12-25), and a replacement is two starts.
const START_MS = 60_000;

const servingFile = (codexHome) => join(codexHome, 'agenv-hooks/server.json');
const wait = (ms) => new Promise((done) => setTimeout(done, ms));
const isFree = (port) => new Promise((done) => {
  const probe = createServer().once('error', () => done(false)).listen(port, '127.0.0.1', () => probe.close(() => done(true)));
});

export function readServing(codexHome) {
  const read = readJson(servingFile(codexHome));
  return read.ok ? read.data : null;
}

export const serverEntry = ({ port, key }) => ({ url: 'http://127.0.0.1:' + port + '/mcp', http_headers: { 'x-agenv-key': key }, startup_timeout_sec: 120 });

// What the running server says of itself: { build, serving, keeping, running }, or null when none answers.
export async function askServer(serving, path = '/alive', answerMs = 10_000) {
  if (!serving) return null;
  try {
    const response = await fetch('http://127.0.0.1:' + serving.port + path, { headers: { 'x-agenv-key': serving.key }, signal: AbortSignal.timeout(answerMs) });
    return response.status === 200 ? await response.json() : null;
  } catch {
    return null;
  }
}

// Asks a real call the way Codex does. No hook listens to this event.
export async function serverAnswers(serving) {
  const { url, http_headers: headers } = serverEntry(serving);
  try {
    const response = await fetch(url, {
      method: 'POST', signal: AbortSignal.timeout(START_MS),
      headers: { ...headers, 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-06-18' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'run_hooks', arguments: { hook_event_name: 'Probe', session_id: 'probe' } } }),
    });
    const text = await response.text();
    const { result } = JSON.parse(text.match(/^data: (.+)$/m)?.[1] ?? text);
    return !result.isError && result.content?.[0]?.text === '{}';
  } catch {
    return false;
  }
}

// Codex and the task that watches end what they started when they end, so on Windows the system's own service starts the server.
function startServer(serverFile, codexHome) {
  if (process.platform !== 'win32') { spawn(process.execPath, [serverFile, codexHome, '--serve'], { detached: true, stdio: 'ignore' }).unref(); return; }
  const line = [process.execPath, serverFile, codexHome].map((part) => '"' + part + '"').join(' ') + ' --serve';
  execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    '$s = New-CimInstance -ClassName Win32_ProcessStartup -ClientOnly -Property @{ ShowWindow = [uint16]0 }; '
    + "$r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = '" + line.replaceAll("'", "''") + "'; ProcessStartupInformation = $s }; exit $r.ReturnValue"], { windowsHide: true, stdio: 'ignore' });
}

// Makes the server of this home run from serverFile, and returns its { port, key }, or null when it did not come up.
export async function ensureServing({ codexHome, serverFile }) {
  const build = createHash('sha256').update(readFileSync(serverFile)).digest('hex');
  let serving = readServing(codexHome);
  let alive = await askServer(serving);
  if (alive?.build === build) return serving;
  if (alive) await askServer(serving, '/replace');
  else {
    if (!serving || !(await isFree(serving.port))) {
      let port;
      for (const candidate of PORTS) if (await isFree(candidate)) { port = candidate; break; }
      if (!port) return null;
      serving = { port, key: serving?.key ?? randomBytes(32).toString('hex') };
      mkdirSync(join(codexHome, 'agenv-hooks'), { recursive: true });
      writeFileSync(servingFile(codexHome), JSON.stringify(serving) + '\n', { mode: 0o600 });
    }
    startServer(serverFile, codexHome);
  }
  for (const until = Date.now() + START_MS; Date.now() < until; await wait(200)) {
    alive = await askServer(serving);
    if (alive?.build === build) return serving;
  }
  return null;
}
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { parseRegistry } from '../../src/hooks/dispatch-env.mjs';
import { declarationHash } from '../../src/hooks/dispatch-trust.mjs';

const SERVER = new URL('../../hook-dispatch/server.mjs', import.meta.url);

// Speaks the handshake Codex 0.180.0 uses to the built server, the file that ships.
async function call(t, codexHome, input, meta) {
  const child = spawn(process.execPath, [SERVER.pathname.replace(/^\/(?=[A-Za-z]:)/, ''), codexHome], { stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true });
  t.after(() => child.kill());
  const waiting = new Map();
  let text = '';
  child.stdout.setEncoding('utf8').on('data', (more) => {
    text += more;
    for (let end = text.indexOf('\n'); end >= 0; end = text.indexOf('\n')) {
      const message = JSON.parse(text.slice(0, end));
      text = text.slice(end + 1);
      waiting.get(message.id)?.(message);
    }
  });
  const ask = (id, method, params) => new Promise((done) => { waiting.set(id, done); child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'); });
  await ask(1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'codex', version: '0.180.0' } });
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
  return (await ask(2, 'tools/call', { name: 'run_hooks', arguments: input, _meta: meta })).result;
}

function home(t, { enabled = false, command } = {}) {
  const codexHome = mkdtempSync(join(tmpdir(), 'agenv-server-'));
  t.after(() => rmSync(codexHome, { recursive: true, force: true, maxRetries: 5 }));
  writeFileSync(join(codexHome, 'own.mjs'), 'let b="";for await (const c of process.stdin) b+=c;console.log("said "+JSON.parse(b).prompt)');
  const hook = { type: 'command', command: command ?? 'node "' + join(codexHome, 'own.mjs').replace(/\\/g, '/') + '"', timeout: 20 };
  const file = join(codexHome, 'hooks.json');
  const key = file + ':user_prompt_submit:0:0';
  writeFileSync(file, JSON.stringify({ hooks: { UserPromptSubmit: [{ hooks: [hook] }] } }));
  writeFileSync(join(codexHome, 'config.toml'), "[hooks.state.'" + key + "']\nenabled = " + enabled + '\ntrusted_hash = "' + declarationHash('UserPromptSubmit', undefined, hook) + '"\n');
  mkdirSync(join(codexHome, 'agenv-hooks'));
  writeFileSync(join(codexHome, 'agenv-hooks/dispatch.json'), JSON.stringify({ switchedOff: [key] }));
  return codexHome;
}
const PROMPT = { hook_event_name: 'UserPromptSubmit', session_id: 's', prompt: 'hi' };

test('the shipped server runs an approved hook of the person\'s own hooks.json', async (t) => {
  const codexHome = home(t);
  const result = await call(t, codexHome, { ...PROMPT, cwd: codexHome });
  assert.equal(JSON.parse(result.content[0].text).hookSpecificOutput.additionalContext, 'said hi');
});

test('a hook that is on in Codex as well is never run twice', async (t) => {
  const codexHome = home(t, { enabled: true });
  assert.deepEqual(JSON.parse((await call(t, codexHome, { ...PROMPT, cwd: codexHome })).content[0].text), {});
});

test('settings the server cannot read are an error Codex sees, never an empty answer', async (t) => {
  const codexHome = home(t);
  rmSync(join(codexHome, 'config.toml'));
  const result = await call(t, codexHome, { ...PROMPT, cwd: codexHome });
  assert.equal(result.isError, true);
});

test('Windows variables are read with their values expanded', () => {
  const text = '\r\nHKEY_CURRENT_USER\\Environment\r\n    OMO_CODEX_AUTO_UPDATE_DISABLED    REG_SZ    1\r\n    GOPATH    REG_EXPAND_SZ    %USERPROFILE%\\go lib\r\n';
  assert.deepEqual(parseRegistry(text, { USERPROFILE: 'D:\\home' }), { OMO_CODEX_AUTO_UPDATE_DISABLED: '1', GOPATH: 'D:\\home\\go lib' });
});

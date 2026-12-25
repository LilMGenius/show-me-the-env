// The hook server: Codex calls its single tool for every hook event (an `mcp_tool` hook, which starts no process), and it runs the
// hooks agenv switched off in Codex. tools/release/hook-server.mjs builds this file with the MCP SDK into hook-dispatch/server.mjs,
// since agenv also runs from a plugin cache that has no node_modules.
//
//   node server.mjs <codex home> --serve | --keep   the two processes every session of that home calls (dispatch-pair.mjs)
//   node server.mjs <codex home>                    one session's own server on stdio, for a session opened before 0.139.5
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMainThread } from 'node:worker_threads';
import { createMcpHandler, McpServer } from '@modelcontextprotocol/server';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { z } from 'zod';
import { createBundles } from './dispatch-bundles.mjs';
import { hookEnvironment } from './dispatch-env.mjs';
import { tidyLogs, writeLog } from './dispatch-log.mjs';
import { keepServing, serve } from './dispatch-pair.mjs';
import { goFirst, runEvent } from './dispatch-run.mjs';
import { readServing } from './dispatch-serving.mjs';
import { readJson } from './env.mjs';

// Sessions whose plugins that wait for an approval were already named. A machine opens a few dozen a day.
const SESSIONS = 500;

function hookServer(codexHome) {
  const stateDir = join(codexHome, 'agenv-hooks');
  const bundles = createBundles({ stateDir });
  const told = new Map();
  let env = hookEnvironment();
  const toldIn = (session) => {
    if (!told.has(session)) told.set(session, new Set());
    if (told.size > SESSIONS) told.delete(told.keys().next().value);
    return told.get(session);
  };
  const tidy = () => { try { tidyLogs(stateDir); } catch (error) { console.error('agenv hooks: old logs stay - ' + error.message); } };
  tidy();

  async function runHooks(input, threadId) {
    const file = join(stateDir, 'dispatch.json');
    // Turned off while this session was open: its hooks are Codex's again.
    if (!existsSync(file)) return {};
    const record = readJson(file);
    if (!record.ok) throw new Error('cannot read dispatch.json, so no hook was run');
    // One server outlives many sessions, so what a session's own would have read at its start is read again for each.
    if (input.hook_event_name === 'SessionStart') { env = hookEnvironment(); tidy(); }
    return runEvent({ codexHome, stateDir, bundles, told: toldIn(input.session_id), env, input, threadId, switchedOff: new Set(record.data.switchedOff) });
  }

  return () => {
    const server = new McpServer({ name: 'agenv_hooks', version: '1' });
    server.registerTool('run_hooks', {
      title: 'Run plugin hooks',
      description: 'Codex calls this for its hook events. It is not for a model to call.',
      inputSchema: z.looseObject({ hook_event_name: z.string() }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    }, async (input, context) => ({ content: [{ type: 'text', text: JSON.stringify(await runHooks(input, context.mcpReq?._meta?.threadId)) }] }));
    return server;
  };
}

function start(codexHome, role) {
  const file = fileURLToPath(import.meta.url);
  const note = (line) => writeLog(join(codexHome, 'agenv-hooks'), { ...line, hooks: [], skipped: [] });
  // Nobody reads what these processes print, so the error that ends one goes to the log its hooks are in.
  if (role) process.on('uncaughtExceptionMonitor', (error) => note({ event: 'server error', role, pid: process.pid, error: String(error.stack) }));
  if (role === '--keep') keepServing({ file, codexHome, ended: (end) => note({ event: 'server ended', ...end }) });
  else if (role === '--serve') {
    const build = createHash('sha256').update(readFileSync(file)).digest('hex');
    const { fetch } = createMcpHandler(hookServer(codexHome));
    const serving = { file, codexHome, build, answer: fetch, ...readServing(codexHome) };
    if (process.connected) process.once('message', (message, listener) => serve({ ...serving, listener, keeper: process }));
    else serve(serving);
  } else {
    // A worker's session often runs below normal, and its server would then wait behind every render before it starts a hook.
    goFirst(process.pid);
    serveStdio(hookServer(codexHome));
  }
}

// The worker that reads plugin folders is this same built file.
if (isMainThread) start(process.argv[2], process.argv[3]);
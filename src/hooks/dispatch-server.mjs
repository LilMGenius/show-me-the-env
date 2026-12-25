// The one hook server of a Codex session: Codex calls its single tool for every hook event (an `mcp_tool` hook, which starts no
// process), and it runs the hooks agenv switched off in Codex. tools/release/hook-server.mjs builds this file with the MCP SDK
// into hook-dispatch/server.mjs, since agenv also runs from a plugin cache that has no node_modules.
import { join } from 'node:path';
import { isMainThread } from 'node:worker_threads';
import { McpServer } from '@modelcontextprotocol/server';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { z } from 'zod';
import { createBundles } from './dispatch-bundles.mjs';
import { hookEnvironment } from './dispatch-env.mjs';
import { tidyLogs } from './dispatch-log.mjs';
import { goFirst, runEvent } from './dispatch-run.mjs';
import { readJson } from './env.mjs';

function start(codexHome) {
  // A worker's session often runs below normal, and its server would then wait behind every render before it starts a hook.
  goFirst(process.pid);
  const stateDir = join(codexHome, 'agenv-hooks');
  const env = hookEnvironment();
  const bundles = createBundles({ stateDir });
  const told = new Set();
  try { tidyLogs(stateDir); } catch (error) { console.error('agenv hooks: old logs stay - ' + error.message); }
  serveStdio(() => {
    const server = new McpServer({ name: 'agenv_hooks', version: '1' });
    server.registerTool('run_hooks', {
      title: 'Run plugin hooks',
      description: 'Codex calls this for its hook events. It is not for a model to call.',
      inputSchema: z.looseObject({ hook_event_name: z.string() }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    }, async (input, context) => {
      const record = readJson(join(stateDir, 'dispatch.json'));
      if (!record.ok) throw new Error('cannot read dispatch.json, so no hook was run');
      const answer = await runEvent({ codexHome, stateDir, bundles, told, env, input, threadId: context.mcpReq?._meta?.threadId, switchedOff: new Set(record.data.switchedOff) });
      return { content: [{ type: 'text', text: JSON.stringify(answer) }] };
    });
    return server;
  });
}

// The worker that reads plugin folders is this same built file.
if (isMainThread) start(process.argv[2]);

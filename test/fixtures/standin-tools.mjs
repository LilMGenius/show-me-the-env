// Stand-ins for the tools a published environment names: installing one writes its version under the home it is given and
// nothing else, so the plan, the approval and the adoption record run for real on a disposable home. Installing a host
// (claude-code, codex) also puts that host's stand-in command in <home>/bin, where nothing finds it any earlier.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { lifecycleAdapter, route, unsupported } from '../../src/lifecycle.mjs';
import { command } from './fake-codex.mjs';
import { HOST } from './fake-hook-repair.mjs';

const SRC = 'https://example.invalid/standin';
const HOSTS = { 'claude-code': 'claude', codex: 'codex' };

export function standInTool(id) {
  const file = (ctx) => path.join(ctx.home, '.standins', id);
  const no = unsupported('fixture', SRC);
  const put = route({
    os: ['windows', 'macos', 'linux'], permissions: ['write-home'], source: SRC, plan: () => [],
    apply: async (ctx, { version }) => {
      mkdirSync(path.dirname(file(ctx)), { recursive: true });
      writeFileSync(file(ctx), version);
      if (HOSTS[id]) command(path.join(ctx.home, 'bin'), HOSTS[id], HOST(HOSTS[id]));
      return { records: [] };
    },
    verify: (after, { version }) => after.route?.version === version,
  });
  return lifecycleAdapter({
    id, commands: [HOSTS[id] ?? id], sources: [SRC],
    detect: async (ctx) => {
      const version = existsSync(file(ctx)) ? readFileSync(file(ctx), 'utf8') : null;
      return { id, installed: Boolean(version), executable: version ? true : null, reachable: null, authenticated: null, inferenceVerified: null, route: version ? { path: file(ctx), realPath: file(ctx), manager: 'standin', version } : null, candidates: [], ambiguities: [] };
    },
    operations: { install: put, update: put, configure: no, repair: no, auth: no, service: no, uninstall: no },
  });
}

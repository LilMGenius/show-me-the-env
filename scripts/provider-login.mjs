// The Windows task inherits the desktop's CLI and credentials. Only the exit code crosses sessions.
import { spawnSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import path from 'node:path';
import { authStatus as github } from '../adapters/gh/adapter.mjs';
import { authStatus as vercel } from '../adapters/vercel/adapter.mjs';
import { launchCommand, whichAll } from '../src/adapters.mjs';

const providers = new Map([
  ['gh', { probe: github, args: ['auth', 'login', '-h', 'github.com', '-p', 'https', '--web'] }],
  ['vercel', { probe: vercel, args: ['login'] }],
]);

export async function providerLogin(id, ctx, interactive) {
  const provider = providers.get(id);
  if (!provider) return 2;
  const [file] = await whichAll(id, ctx);
  if (!file || !path.isAbsolute(file)) return 3;
  const check = async () => (await provider.probe(ctx, file)).status;
  const before = await check();
  if (before === 'satisfied') return 0;
  if (before !== 'needs-auth') return 5;
  if (!interactive) return 4;
  const launch = await launchCommand(file, provider.args, ctx);
  if (launch.ambiguity) return 3;
  const login = spawnSync(launch.executable, launch.args, { env: ctx.env, stdio: 'inherit' });
  if (login.status !== 0) return 6;
  return (await check()) === 'satisfied' ? 0 : 7;
}

if (process.argv[1] && realpathSync(process.argv[1]) === import.meta.filename) {
  const [id, mode, ...extra] = process.argv.slice(2);
  const open = mode === '--open-login';
  if (extra.length || (!open && mode !== '--check') ||
      (open && (process.platform !== 'win32' || process.env.SSH_CONNECTION || !process.stdin.isTTY || !process.stdout.isTTY))) {
    process.exitCode = 2;
  } else {
    process.exitCode = await providerLogin(id, { platform: process.platform, env: process.env }, open);
  }
}

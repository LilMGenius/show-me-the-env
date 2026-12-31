import path from 'node:path';
import { codeLauncher } from '../adapters/vscode/adapter.mjs';
import { launchCommand, whichAll } from './adapters.mjs';
import { freshPath, freshWhich } from './fresh-launch.mjs';
import { isOwnHome } from './platform/own-user.mjs';
import { run } from './runtime.mjs';

export const pathKey = (env) => Object.keys(env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH';

// fresh: a command not on this process's PATH is looked up the way a new terminal would, which
// finds a manager an earlier action of the same load installed; only for a run on this user's home.
export async function locateManagedCommand(ctx, command, fresh) {
  const [file] = await whichAll(command, { env: ctx.env ?? process.env, platform: ctx.platform });
  if (file) return { file, fresh: false };
  if (!fresh || (!ctx.freshWhich && !isOwnHome(ctx.home))) return null;
  const f = await freshWhich(command, ctx).catch(() => null);
  return f ? { file: f, fresh: true } : null;
}

// The environment a located command runs in. A manager starts programs of its own (npx runs git, claude clones
// with git), so with fresh its PATH also holds every folder a new terminal would, for a program an earlier
// action of this load installed.
export async function managedEnv(ctx, at, fresh, extra = {}) {
  const env = { ...(ctx.env ?? process.env), ...extra };
  const k = pathKey(env);
  if (at.fresh) env[k] = path.dirname(at.file) + path.delimiter + (env[k] ?? '');
  if (fresh && (ctx.freshPath || isOwnHome(ctx.home))) {
    const more = await freshPath(ctx).catch(() => null);
    if (more) { const have = new Set(String(env[k] ?? '').split(path.delimiter).map((entry) => entry.toLowerCase())); env[k] = [env[k], ...more.split(path.delimiter).filter((d) => d && !have.has(d.toLowerCase()))].filter(Boolean).join(path.delimiter); }
  }
  return env;
}

export async function runManagedCommand(ctx, argv, { fresh = false, timeoutMs = 180_000, env = {} } = {}) {
  const at = await locateManagedCommand(ctx, argv[0], fresh);
  if (!at) return { missing: true, status: 'failed', reason: argv[0] + ' is not on PATH' };
  // VS Code's code.cmd starts Code.exe as Node on its CLI script, which the npm shim rules do not read.
  const l = (argv[0] === 'code' ? await codeLauncher(at.file, argv.slice(1)) : null) ?? (await launchCommand(at.file, argv.slice(1), ctx));
  if (l.ambiguity) return { status: 'failed', reason: argv[0] + ' resolves to a batch file agenv starts only through a known shim: ' + l.ambiguity.detail };
  const r = await run({ executable: l.executable, args: l.args, env: await managedEnv(ctx, at, fresh, { ...(l.env ?? {}), ...env }), timeoutMs });
  return { status: r.status, exit: r.exit, text: r.stdout.text, err: r.stderr.text, reason: r.status === 'satisfied' ? null : path.basename(argv[0]) + ' ' + argv.slice(1, 3).join(' ') + ' exited ' + (r.exit ?? r.error) + ': ' + (r.stderr.text || r.stdout.text).trim().slice(-300) };
}

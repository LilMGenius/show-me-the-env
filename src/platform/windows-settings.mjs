// Runs windows-settings.ps1: what this Windows machine holds of the windowsSettings list, read without
// administrator rights, and changes made in one elevated process, the WSL adapter's among them. ctx.windowsHost stands in for the machine in
// tests: read(features) answers the raw readings and apply(names) one { reason, restart } per change.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { run } from '../runtime.mjs';
import { isOwnHome } from './own-user.mjs';

export const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'windows-settings.ps1');
// An apply may take as long as the executor gives any action by default; DISM works through the features one by one.
export const APPLY_TIMEOUT_MS = 30 * 60_000;

async function script(ctx, mode, names, timeoutMs) {
  const env = ctx.env ?? process.env;
  const executable = path.join(env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const r = await run({ executable, args: ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', SCRIPT, '-Mode', mode, '-Names', names.join(',')], env, timeoutMs });
  if (r.status !== 'satisfied') throw new Error(r.stderr.text.trim().slice(-300) || 'Windows PowerShell ended with ' + (r.error ?? 'exit ' + r.exit));
  return JSON.parse(r.stdout.text);
}

export const windowsHost = (ctx) => ctx.windowsHost ?? {
  read: (features) => script(ctx, 'read', features, 60_000),
  async apply(names) {
    if (!isOwnHome(ctx.home)) throw new Error('refusing to change Windows settings for a run acting on another home: ' + ctx.home);
    const answer = await script(ctx, 'apply', names, APPLY_TIMEOUT_MS);
    if (answer.error) throw new Error(answer.error);
    return answer;
  },
};

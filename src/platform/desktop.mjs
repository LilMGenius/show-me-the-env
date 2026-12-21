import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { run } from '../runtime.mjs';
import { isOwnHome } from './own-user.mjs';

// Windows PowerShell reads the shell's known folders and shortcuts. Set UTF-8 so paths survive the process boundary.
export async function windowsPowerShell(env, script, vars = {}) {
  const exe = path.join(env.SystemRoot ?? env.SYSTEMROOT ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const r = await run({ executable: exe, args: ['-NoProfile', '-NonInteractive', '-Command', '[Console]::OutputEncoding = New-Object Text.UTF8Encoding $false; ' + script], env: { ...env, ...vars }, timeoutMs: 60_000 });
  if (r.status !== 'satisfied') throw new Error('Windows PowerShell ' + (r.timedOut ? 'gave no answer within 60 s' : 'exited ' + (r.exit ?? r.error)) + ': ' + (r.stderr.text || r.stdout.text).trim().slice(-300));
  return r.stdout.text.trim();
}

export async function desktopFolder({ home, platform, env }) {
  // A run acting for another home uses that home's Desktop, not the process owner's known folder.
  if (platform === 'win32') return isOwnHome(home) ? windowsPowerShell(env, "[Environment]::GetFolderPath('DesktopDirectory')") : path.join(home, 'Desktop');
  if (platform === 'linux') {
    const file = path.join(env.XDG_CONFIG_HOME && isOwnHome(home) ? env.XDG_CONFIG_HOME : path.join(home, '.config'), 'user-dirs.dirs');
    const value = existsSync(file) ? readFileSync(file, 'utf8').match(/^XDG_DESKTOP_DIR="([^"]*)"/m)?.[1] : undefined;
    if (value?.startsWith('$HOME/')) return path.join(home, value.slice('$HOME/'.length));
    if (value && path.isAbsolute(value)) return value;
  }
  return path.join(home, 'Desktop');
}

import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { run } from '../runtime.mjs';
import { isOwnHome } from './own-user.mjs';

// Windows PowerShell reads the shell's known folders and shortcuts. Set UTF-8 so paths survive the process boundary.
export async function windowsPowerShell(env, script, vars = {}, options = {}) {
  const exe = path.join(env.SystemRoot ?? env.SYSTEMROOT ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const timeoutMs = options.timeoutMs ?? 60_000;
  const r = await run({ executable: exe, args: ['-NoProfile', '-NonInteractive', '-Command', '[Console]::OutputEncoding = New-Object Text.UTF8Encoding $false; ' + script], env: { ...env, ...vars }, ...options, timeoutMs });
  if (r.status !== 'satisfied') throw new Error('Windows PowerShell ' + (r.timedOut ? 'gave no answer within ' + timeoutMs / 1000 + ' s' : 'exited ' + (r.exit ?? r.error)) + ': ' + (r.stderr.text || r.stdout.text).trim().slice(-300));
  if (r.stdout.truncated) throw new Error('Windows PowerShell answered with ' + r.stdout.bytes + ' bytes, more than this step reads');
  return r.stdout.text.trim();
}

export async function desktopFolder(ctx) {
  const { home, platform, env } = ctx;
  // A run acting for another home uses that home's Desktop, not the process owner's known folder.
  if (platform === 'win32') return windowsKnownFolder(ctx, 'Desktop');
  if (platform === 'linux') {
    const file = path.join(env.XDG_CONFIG_HOME && isOwnHome(home) ? env.XDG_CONFIG_HOME : path.join(home, '.config'), 'user-dirs.dirs');
    const value = existsSync(file) ? readFileSync(file, 'utf8').match(/^XDG_DESKTOP_DIR="([^"]*)"/m)?.[1] : undefined;
    if (value?.startsWith('$HOME/')) return path.join(home, value.slice('$HOME/'.length));
    if (value && path.isAbsolute(value)) return value;
  }
  return path.join(home, 'Desktop');
}

// KF_FLAG_DONT_VERIFY reads the configured location without creating it.
// https://learn.microsoft.com/windows/win32/shell/knownfolderid
const folderIds = {
  Desktop: 'B4BFCC3A-DB2C-424C-B029-7FE99A87C641',
  Documents: 'FDD39AD0-238F-46AF-ADB4-6C85480369C7',
  Pictures: '33E28130-4E1E-4676-835A-98395C3BC3BB',
  Music: '4BD8D571-6D19-48D3-BE97-422220080E43',
  Videos: '18989B1D-99B5-455B-841C-AB7C74E4DDFC',
  Downloads: '374DE290-123F-4565-9164-39C4925E467B',
};
export const personalFolders = Object.keys(folderIds);

// https://learn.microsoft.com/windows/win32/api/shlobj_core/nf-shlobj_core-shgetknownfolderpath
const knownFolderScript = [
  "$ErrorActionPreference = 'Stop'",
  "Add-Type -Namespace Agenv -Name Shell -MemberDefinition @'",
  '[DllImport("shell32.dll")] public static extern int SHGetKnownFolderPath(ref Guid id, uint flags, IntPtr token, out IntPtr path);',
  "'@",
  '$ids = $env:AGENV_KNOWN_FOLDER_IDS | ConvertFrom-Json',
  '$paths = @{}',
  'foreach ($property in $ids.PSObject.Properties) {',
  '  $id = [Guid]$property.Value',
  '  $ptr = [IntPtr]::Zero',
  '  try {',
  '    $hr = [Agenv.Shell]::SHGetKnownFolderPath([ref]$id, 0x4000, [IntPtr]::Zero, [ref]$ptr)',
  '    if ($hr -eq 0) { $paths[$property.Name] = [Runtime.InteropServices.Marshal]::PtrToStringUni($ptr) }',
  "    else { $paths[$property.Name] = 'SHGetKnownFolderPath: 0x' + $hr.ToString('X8') }",
  '  } finally { [Runtime.InteropServices.Marshal]::FreeCoTaskMem($ptr) }',
  '}',
  'ConvertTo-Json -InputObject $paths -Compress',
].join('\n');

export async function windowsKnownFolders(ctx, names = personalFolders) {
  if (ctx.platform !== 'win32' || !isOwnHome(ctx.home)) return null;
  const ids = Object.fromEntries(names.map((name) => [name, folderIds[name]]));
  const answer = await windowsPowerShell(ctx.env, knownFolderScript, { AGENV_KNOWN_FOLDER_IDS: JSON.stringify(ids) });
  return JSON.parse(answer);
}

export async function windowsKnownFolder(ctx, name) {
  const folders = await (ctx.knownFolders?.readFolders ?? windowsKnownFolders)(ctx, [name]);
  if (!folders) return path.join(ctx.home, name);
  const folder = folders[name];
  if (typeof folder !== 'string' || !path.win32.isAbsolute(folder) || /[\r\n]/.test(folder)) {
    throw new Error('Cannot resolve the Windows ' + name + ' folder: ' + String(folder));
  }
  return folder;
}

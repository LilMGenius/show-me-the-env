// The host keeps resolved hook paths in memory, not necessarily in open file
// handles. A session process older than the observed removal may still use
// them, and so may a process whose command line names the root.

import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { toPosix } from './env.mjs';

// Which processes can hold a plugin root in memory. Codex runs its sessions in a
// native executable, so neither the node launcher in front of it nor the helpers
// it ships beside it load a plugin: the sandbox service starts with Windows and
// never ends, and counted as a session it kept every retired version until the
// next restart (CASE-51). Claude Code runs as its own executable or as a node
// package, whose command line another user's process hides.
const HOST_PROCESS = {
  claude: { exe: /^claude.*\.exe$/i, package: /[\\/]@anthropic-ai[\\/]claude-code[\\/]/i },
  codex: { exe: /^codex(?!-(?:windows-sandbox|command-runner|code-mode-host)).*\.exe$/i },
};

function query(filter, fields) {
  const powershell = join(process.env.SystemRoot || 'C:/Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe');
  const script = '$ErrorActionPreference = "Stop"; [Console]::OutputEncoding = [Text.Encoding]::UTF8; '
    + 'Get-CimInstance Win32_Process -Filter "' + filter + '" | ForEach-Object { [pscustomobject]@{ ' + fields + ' } } | ConvertTo-Json -Compress';
  const r = spawnSync(powershell, ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8', windowsHide: true, timeout: 5000,
  });
  if (r.status !== 0) return null;
  try { return r.stdout.trim() ? [JSON.parse(r.stdout)].flat() : []; } catch { return null; }
}

// The start of the oldest of these rows that can be a session of the host: Infinity when none can.
export function oldestSession(rows, hostId) {
  const { exe, package: npm } = HOST_PROCESS[hostId];
  const sessions = rows.filter(({ name, command }) => exe.test(name)
    || (npm && /^node\.exe$/i.test(name) && (!command || npm.test(command))));
  return Math.min(...sessions.map(({ born }) => Date.parse(born) || -Infinity));
}

// The same from the process table, or -Infinity if we cannot tell.
export function oldestHostProcess(host) {
  const rows = query("Name LIKE 'claude%.exe' OR Name LIKE 'codex%.exe' OR Name = 'node.exe'", 'name = $_.Name; command = $_.CommandLine; '
    + 'born = if ($_.CreationDate) { $_.CreationDate.ToUniversalTime().ToString("o") }');
  return rows ? oldestSession(rows, host.id) : -Infinity;
}

// Does a command line name this root itself, not a version that only starts alike?
export function namesRoot(commands, root) {
  const path = toPosix(root).toLowerCase();
  return commands.some((command) => {
    const text = toPosix(command).toLowerCase();
    for (let at = text.indexOf(path); at >= 0; at = text.indexOf(path, at + 1)) if (!/[\w.+-]/.test(text[at + path.length] ?? '')) return true;
    return false;
  });
}

// Every command line that names a plugin cache, or null if we cannot tell.
export function cacheCommands() {
  return query("CommandLine LIKE '%plugins%cache%'", 'command = $_.CommandLine')?.map(({ command }) => command) ?? null;
}

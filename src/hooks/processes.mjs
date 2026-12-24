// The host keeps resolved hook paths in memory, not necessarily in open file
// handles. A session process older than the observed removal may still use
// them, and so may a process whose command line names the root.

import { execFile, spawnSync } from 'node:child_process';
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

// One question for the whole table: the programs that can be sessions, and every process whose command line names a plugin cache.
const QUERY = '$ErrorActionPreference = "Stop"; [Console]::OutputEncoding = [Text.Encoding]::UTF8; '
  + 'Get-CimInstance Win32_Process -Filter "Name LIKE \'claude%.exe\' OR Name LIKE \'codex%.exe\' OR Name = \'node.exe\' OR CommandLine LIKE \'%plugins%cache%\'" '
  + '| ForEach-Object { [pscustomobject]@{ name = $_.Name; command = $_.CommandLine; '
  + 'born = if ($_.CreationDate) { $_.CreationDate.ToUniversalTime().ToString("o") } } } | ConvertTo-Json -Compress';
const powershell = () => join(process.env.SystemRoot || 'C:/Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe');
const ARGS = ['-NoProfile', '-NonInteractive', '-Command', QUERY];
// What a pass asks before it retires anything: when the table was asked, the start of the host's oldest session in it and the command
// lines that could name a root. null when there was no answer, which holds every root.
function answer(host, at, stdout) {
  let rows;
  try { rows = stdout.trim() ? [JSON.parse(stdout)].flat() : []; } catch { return null; }
  return { at, oldest: oldestSession(rows, host.id), commands: rows.map(({ command }) => command).filter(Boolean) };
}

// For a pass a person or a session start waits on, which does without rather than wait long.
export function hostProcesses(host) {
  const at = Date.now();
  const r = spawnSync(powershell(), ARGS, { encoding: 'utf8', windowsHide: true, timeout: 5000 });
  return r.status === 0 ? answer(host, at, r.stdout) : null;
}

// For the watcher, which must keep putting roots back meanwhile. On a machine at full load the table took over 5 s on every try
// (2026-12-25), so a watcher that waited on it retired nothing there and restored nothing while it waited; asked beside its work, the
// question may take the whole minute until the next one.
export function askHostProcesses(host) {
  const at = Date.now();
  return new Promise((resolve) => {
    execFile(powershell(), ARGS, { encoding: 'utf8', windowsHide: true, timeout: 60_000, maxBuffer: 64 << 20 },
      (error, stdout) => resolve(error ? null : answer(host, at, stdout)));
  });
}

// The start of the oldest of these rows that can be a session of the host: Infinity when none can.
export function oldestSession(rows, hostId) {
  const { exe, package: npm } = HOST_PROCESS[hostId];
  const sessions = rows.filter(({ name, command }) => exe.test(name)
    || (npm && /^node\.exe$/i.test(name) && (!command || npm.test(command))));
  return Math.min(...sessions.map(({ born }) => Date.parse(born) || -Infinity));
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

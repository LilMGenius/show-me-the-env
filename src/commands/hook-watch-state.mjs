// What this account's root watcher is doing: its scheduled task, its processes, the version it runs and the
// lines it writes. Nothing here changes any of them; src/commands/hook-watch.mjs does.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { RETIRED_TASK_NAME, RETIRED_WATCHER, RETIRED_WATCH_DIR } from '../hooks/retired.mjs';
import { WATCH_LOG } from '../hooks/root-log.mjs';
import { WATCH_INSTALL_FILE } from '../hooks/watch-install.mjs';
import { realHome } from '../platform/own-user.mjs';
import { layout, shimText, windowsTaskAction } from '../platform/startup.mjs';
import { watcherVersion } from './hook-watch-version.mjs';

export const statusLog = (home, host) => join(home, '.' + host, 'agenv-hooks', WATCH_LOG);
const WATCHER_COMMAND = '*\\src\\hooks\\cli.mjs* watch*';
const WATCHER_SCRIPT = /\s+"([^"]+\\src\\hooks\\cli\.mjs)"\s+watch\s*$/i;
const WATCHER_REVISION = /^([0-9a-f]{64})\\src\\hooks\\cli\.mjs$/i;

// The scheduler and the process table answered no call within 10 s on a machine at full load (three installs in a row, 2026-12-25), and
// a person waits on this command, so each call gets a minute.
function run([file, ...args]) {
  const result = spawnSync(file, args, { windowsHide: true, timeout: 60_000 });
  if (result.error) throw result.error;
  const decode = (bytes) => (bytes.includes(0) ? bytes.toString('utf16le') : bytes.toString('utf8')).trim();
  return { code: result.status, out: decode(result.stdout), err: decode(result.stderr) };
}

export function requireSuccess(command) {
  const { code, out, err } = run(command);
  if (code !== 0) throw new Error(command.slice(0, 2).join(' ') + ' failed: ' + (err || out || code));
  return out;
}

export function readText(file) {
  try { return readFileSync(file, 'utf8'); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  return '';
}

function readWindowsState(script) {
  const exe = join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const prefix = "$ErrorActionPreference = 'Stop'; [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); ";
  const result = requireSuccess([exe, '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(prefix + script, 'utf16le').toString('base64')]);
  return result ? JSON.parse(result) : null;
}

export function readTask(name) {
  // Query the task folder so a missing task and a scheduler error are distinct.
  return readWindowsState("$task = Get-ScheduledTask -TaskPath '\\' | Where-Object TaskName -eq '" + name + "'; "
    + "if ($null -eq $task) { exit 0 }; $p = $task.Principal; $sid = $p.UserId; "
    + "if ($sid -notmatch '^S-1-') { $sid = ([Security.Principal.NTAccount] $sid).Translate([Security.Principal.SecurityIdentifier]).Value }; "
    + "[pscustomobject]@{sid=$sid; logon=$p.LogonType.ToString(); runLevel=[int]$p.RunLevel; running=$task.State -eq 'Running'; "
    + "atLogon=$task.Settings.Enabled -and @($task.Triggers | Where-Object { $_.Enabled -and $_.CimClass.CimClassName -eq 'MSFT_TaskLogonTrigger' }).Count -gt 0; "
    + "actions=@($task.Actions | ForEach-Object { @{execute=$_.Execute; arguments=$_.Arguments} })} | ConvertTo-Json -Depth 4 -Compress");
}

// Windows hides the command line of a process that runs with more rights than the reader: the task of
// the built-in Administrator account runs with full rights while a terminal of that account does not
// (2026-12-31: a watcher that had finished its first scan read as never started, and the install was
// undone). Such a node process is the watcher when it wrote its own receipt to root-watch.log after it
// started, and its version is the one the pointer named by then, which the task reads as it starts.
export function hiddenWatcher({ ProcessId, started }, { receipts, pointer }) {
  const wrote = receipts.some((line) => receiptPid(line) === ProcessId && Date.parse(line.split('\t')[0] + 'Z') >= started - 1000);
  return wrote ? [{ pid: ProcessId, revision: pointer.at <= started ? pointer.revision : null }] : [];
}

// The watchers whose command line names a version tree under paths.versionsDir: this release's by
// default, or an earlier release's by the three patterns that describe its command.
export function watcherProcesses(paths, { like = WATCHER_COMMAND, script = WATCHER_SCRIPT, revision = WATCHER_REVISION } = {}) {
  const rows = readWindowsState("$watchers = @(Get-CimInstance Win32_Process -Filter \"Name = 'node.exe'\" "
    + "| Where-Object { $null -eq $_.CommandLine -or $_.CommandLine -like '" + like + "' } "
    + "| ForEach-Object { [pscustomobject]@{ ProcessId=$_.ProcessId; CommandLine=$_.CommandLine; started=[DateTimeOffset]::new($_.CreationDate).ToUnixTimeMilliseconds() } }); ConvertTo-Json -InputObject $watchers -Compress");
  const known = paths.logs && { receipts: paths.logs.flatMap(readLog), pointer: { revision: readText(paths.pointer).trim(), at: statSync(paths.pointer, { throwIfNoEntry: false })?.mtimeMs ?? Infinity } };
  return rows.flatMap((row) => {
    const { ProcessId, CommandLine } = row;
    if (CommandLine === null) return known ? hiddenWatcher(row, known) : [];
    const file = CommandLine.match(script)?.[1];
    const found = file && relative(paths.versionsDir, file).match(revision)?.[1];
    return found ? [{ pid: ProcessId, revision: found }] : [];
  });
}

export const WATCHING = /\tpid=\d+\tstate=watching\b/;
export const readLog = (file) => readText(file).split('\n');

export function readiness(file) {
  return readLog(file).findLast((line) => WATCHING.test(line));
}

export const receiptPid = (receipt) => Number(receipt?.match(/\tpid=(\d+)\t/)?.[1]);

export function ownsTask(task, user, shim) {
  const action = windowsTaskAction(shim);
  return task.sid === user && task.logon === 'Interactive' && task.runLevel === 0
    && task.actions.length === 1 && task.actions[0].execute === action.execute
    && task.actions[0].arguments === action.arguments;
}

export function registration() {
  const home = realHome();
  const { tasks } = JSON.parse(readFileSync(new URL('../../manifest.json', import.meta.url), 'utf8'));
  const name = tasks.hookWatch.taskName;
  const whoami = join(process.env.SystemRoot, 'System32', 'whoami.exe');
  const user = requireSuccess([whoami, '/user', '/fo', 'csv', '/nh']).match(/S-1-(?:\d+-)*\d+/)?.[0];
  if (!user) throw new Error('could not resolve the Windows account SID');
  const paths = { ...layout({ root: join(home, '.local', 'share', 'show-me-the-env', 'hook-watch'), name, platform: 'win32' }), logs: ['claude', 'codex'].map((host) => statusLog(home, host)) };
  return { home, name, user, paths, existing: readTask(name) };
}

export function watchHealth({ task, revision, pointer, watchers, receipt, retired, intact = true }) {
  const running = Boolean(task?.running && WATCHING.test(receipt) && watchers.some((w) => w.pid === receiptPid(receipt)));
  const current = running && task.atLogon && intact && watchers.length === 1 && watchers[0].revision === revision && pointer === revision;
  return { running, current, retired, healthy: current && !retired };
}

export function selectedHosts(hosts = ['claude', 'codex']) {
  if (!Array.isArray(hosts) || !hosts.length || hosts.some((host) => !['claude', 'codex'].includes(host))) {
    throw new Error('the hook watcher needs claude or codex');
  }
  return [...new Set(hosts)].sort();
}

export function watchStatus(node, hosts) {
  const { home, paths, user, name, existing } = registration();
  const pointer = readText(paths.pointer).trim();
  const earlier = readTask(RETIRED_TASK_NAME);
  const older = join(dirname(paths.root), RETIRED_WATCH_DIR);
  const retired = Boolean(earlier || watcherProcesses({ versionsDir: join(older, 'versions') }, RETIRED_WATCHER).length);
  const installed = /^[a-f0-9]{64}$/.test(pointer) && readText(join(paths.versionsDir, pointer, WATCH_INSTALL_FILE));
  const selected = selectedHosts(hosts ?? (installed ? JSON.parse(installed).hosts : undefined));
  const { revision, files, target } = watcherVersion(paths, node, selected);
  const intact = readText(paths.shim) === shimText('win32', paths, name)
    && revision === pointer && files.every(([file, bytes]) => existsSync(join(target, file)) && readFileSync(join(target, file)).equals(bytes));
  const task = existing && ownsTask(existing, user, paths.shim) && existing;
  return watchHealth({ task, revision, pointer, intact, watchers: watcherProcesses(paths),
    receipt: readiness(statusLog(home, selected.at(-1))), retired });
}

export function watchCurrent(node, hosts) {
  return watchStatus(node, hosts).healthy;
}

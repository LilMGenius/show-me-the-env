import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import product from '../../manifest.json' with { type: 'json' };

const bundled = new URL('../../scripts/quota-guard.mjs', import.meta.url);
const run = promisify(execFile);
export const QUOTA_GUARD_MISMATCH = 'quota-guard 판 어긋남';

export function installedQuotaGuard(home) {
  return path.normalize(product.tasks.quotaGuard.runner.replace('{HOME}', () => home));
}

// Update an existing installation only; the watcher never registers the task or writes its observations.
export function syncQuotaGuard(file) {
  const failed = (detail) => `warning: ${QUOTA_GUARD_MISMATCH}: could not update the installed script (${detail})`;
  try {
    const installed = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!installed) return null;
    if (!installed.isFile()) return failed('not a regular file');
    const contents = fs.readFileSync(bundled);
    if (contents.equals(fs.readFileSync(file))) return null;

    const staging = fs.mkdtempSync(path.join(path.dirname(file), '.quota-guard-'));
    try {
      const next = path.join(staging, path.basename(file));
      fs.writeFileSync(next, contents, { mode: installed.mode & 0o777 });
      fs.renameSync(next, file);
    } finally {
      fs.rmSync(staging, { recursive: true, force: true });
    }
    return 'quota-guard: updated installed script; the next scheduled reading will use it';
  } catch (error) {
    if (!(error instanceof Error) || typeof error.code !== 'string') throw error;
    return failed(error.code);
  }
}

export async function refreshQuotaGuard(installed) {
  if (process.platform !== 'win32') return 'the quota guard task requires Windows';
  if (!installed || !fs.existsSync(installed)) return 'the quota guard is not installed';
  const { taskName, taskPath } = product.tasks.quotaGuard;
  // Use the scheduled task's action rather than reconstructing its profile-specific auth folder and keep list.
  const command = `
$ErrorActionPreference = 'Stop'
function Read-GuardTask { Get-ScheduledTask -TaskName '${taskName}' -TaskPath '${taskPath}' }
$task = Read-GuardTask
$previousRun = ($task | Get-ScheduledTaskInfo).LastRunTime
$active = $task.State -in 'Queued', 'Running'
if (!$active) { $task | Start-ScheduledTask }
do {
  Start-Sleep -Milliseconds 500
  $task = Read-GuardTask
  $info = $task | Get-ScheduledTaskInfo
} while ($task.State -in 'Queued', 'Running' -or (!$active -and $info.LastRunTime -eq $previousRun))
$info.LastTaskResult
`;
  try {
    const encoded = Buffer.from(command, 'utf16le').toString('base64');
    const { stdout } = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], { windowsHide: true, timeout: 135_000 });
    const result = stdout.trim();
    if (result === '0') return null;
    return /^\d+$/.test(result) ? `the quota guard task returned ${result}` : 'the quota guard task returned no result';
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    if (error.killed) return 'the quota guard task did not finish within 135 seconds';
    if (error.code === 'ENOENT') return 'Windows PowerShell is not available';
    // Do not put subprocess output, which may include profile paths or account names, in the queue log.
    return 'the registered quota guard task could not be started or read (' + (error.code ?? error.name) + ')';
  }
}

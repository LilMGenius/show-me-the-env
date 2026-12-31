// Ends a process tree on Windows, for the deadline src/runtime.mjs sets a run.
import { spawn } from 'node:child_process';
import path from 'node:path';

// The root is ended the moment the deadline fires, so the tree stops growing then; the
// sweep that reads the rest takes seconds to start on a loaded machine, and a root left running
// meanwhile kept starting children (measured 2026-11-06 on two cores: 14 to 56 s from deadline to
// the sweep's first read, the tree grown to 217 processes, the run past 60 s). Windows keeps a dead
// parent's id as its children's ParentProcessId, so the sweep still finds them through it, and
// re-reads and ends until a pass finds nothing alive. Each member is known by id and creation time,
// and an ended parent can only have started children before it ended, so an id reused by an
// unrelated process is never taken for a member or for a member's parent.
const KILL_TREE_PS = [
  'param([int]$Root, [long]$SinceFileTime, [long]$RootEndFileTime)',
  '$after = [DateTime]::FromFileTimeUtc($SinceFileTime).Ticks',
  // A creation time and an end time come from clocks of different grain, so an end bounds the
  // children it allows one second late.
  '$slack = [TimeSpan]::FromSeconds(1).Ticks',
  '$rootEnd = [DateTime]::FromFileTimeUtc($RootEndFileTime).Ticks + $slack',
  '$members = @{}; $byId = @{}; $quiet = 0',
  'for ($pass = 0; $pass -lt 100; $pass++) {',
  '  $all = @(Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,CreationDate | ForEach-Object { if (-not $_.CreationDate) { return }; $t = $_.CreationDate.ToUniversalTime().Ticks; if ($_.ProcessId -ne $PID -and $t -ge $after) { [pscustomobject]@{ Id = [int]$_.ProcessId; Parent = [int]$_.ParentProcessId; Born = $t } } })',
  '  $readAt = [DateTime]::UtcNow.Ticks + $slack',
  '  $present = @{}; foreach ($p in $all) { $present["$($p.Id)@$($p.Born)"] = $true }',
  // A member missing from this read ended before it, so every child it started is older than the read.
  '  foreach ($m in $members.Values) { if ($null -eq $m.Ended -and -not $present["$($m.Id)@$($m.Born)"]) { $m.Ended = $readAt } }',
  '  $grew = $false',
  '  do { $more = $false; foreach ($p in $all) {',
  '    $key = "$($p.Id)@$($p.Born)"; if ($members.ContainsKey($key)) { continue }',
  '    $ours = $p.Parent -eq $Root -and $p.Born -le $rootEnd',
  '    if (-not $ours -and $byId.ContainsKey($p.Parent)) { foreach ($q in $byId[$p.Parent]) { if ($q.Born -le $p.Born -and ($null -eq $q.Ended -or $p.Born -le $q.Ended)) { $ours = $true; break } } }',
  '    if (-not $ours) { continue }',
  '    $m = [pscustomobject]@{ Id = $p.Id; Born = $p.Born; Ended = $null }; $members[$key] = $m',
  '    if (-not $byId.ContainsKey($p.Id)) { $byId[$p.Id] = New-Object System.Collections.ArrayList }; [void]$byId[$p.Id].Add($m); $more = $true; $grew = $true',
  '  } } while ($more)',
  '  $alive = @($members.Values | Where-Object { $null -eq $_.Ended })',
  // The root is already ended, so a read with nothing alive and nothing new, twice in a row, is the
  // whole tree gone (each read is one snapshot of the process table).
  '  if (-not $alive.Count -and -not $grew) { $quiet++; if ($quiet -ge 2) { "gone $($members.Count)"; exit 0 }; Start-Sleep -Milliseconds 100; continue }',
  '  $quiet = 0',
  '  foreach ($m in $alive) { Stop-Process -Id $m.Id -Force -ErrorAction SilentlyContinue }',
  '  Start-Sleep -Milliseconds 100',
  '}',
  '"left"; exit 1',
].join('\n');

const finished = (exe, args, limitMs) => new Promise((resolve) => {
  const k = spawn(exe, args, { windowsHide: true, stdio: 'ignore' });
  const give = setTimeout(() => { k.kill('SIGKILL'); resolve(); }, limitMs);
  k.once('error', () => { clearTimeout(give); resolve(); });
  k.once('exit', () => { clearTimeout(give); resolve(); });
});

const fileTime = (ms) => BigInt(ms) * 10000n + 116444736000000000n;

export async function killTreeWindows(child, startedAt) {
  child.kill('SIGKILL');
  const rootEnded = Date.now();
  const sys = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32');
  const encoded = Buffer.from('& {\n' + KILL_TREE_PS + '\n} -Root ' + child.pid + ' -SinceFileTime ' + fileTime(startedAt - 2000) + ' -RootEndFileTime ' + fileTime(rootEnded), 'utf16le').toString('base64');
  await finished(path.join(sys, 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded], 60_000);
}

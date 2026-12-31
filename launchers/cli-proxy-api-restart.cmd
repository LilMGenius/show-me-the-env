@echo off
title cli-proxy-api-restart
rem Restarts the agenv-cli-proxy-api task. CPA keeps quota cooldowns in memory, so after a quota
rem reset its credentials stay "cooling down" until the process restarts. The PowerShell after the
rem marker line below runs from this file's own bytes, so a Desktop hardlink needs no second file.
set "PS=powershell"
where pwsh >nul 2>&1 && set "PS=pwsh"
%PS% -NoProfile -ExecutionPolicy Bypass -Command "$s = [IO.File]::ReadAllText('%~f0'); Invoke-Expression $s.Substring($s.LastIndexOf('#' + 'PS') + 3)"
set "status=%errorlevel%"
echo.
pause
exit /b %status%
#PS
$task = '\agenv-cli-proxy-api'
$cpaHome = [Environment]::GetEnvironmentVariable('CLI_PROXY_API_HOME', 'User')
if (-not $cpaHome) { $cpaHome = $env:CLI_PROXY_API_HOME }
# The task itself says who runs CPA (docs/UPDATES.md, CLIProxyAPI service). One that starts the adapter's
# shim runs the version the adapter's pointer names; any other runs the release CLI_PROXY_API_HOME names.
$adapterRoot = Join-Path $env:USERPROFILE '.local\share\agenv\tools\cli-proxy-api'
$versions = Join-Path $adapterRoot 'versions'
$shim = Join-Path $adapterRoot 'agenv-cli-proxy-api.cmd'
try { $entry = Get-ScheduledTask -ErrorAction Stop | Where-Object { $_.TaskPath -eq '\' -and $_.TaskName -eq 'agenv-cli-proxy-api' } }
catch { Write-Host ('Task Scheduler could not be read, so nothing was stopped: ' + $_.Exception.Message); exit 1 }
if (@($entry.Actions | Where-Object { ([string]$_.Arguments).IndexOf($shim, [StringComparison]::OrdinalIgnoreCase) -ge 0 }).Count) {
  $folder = Join-Path $versions ([string](Get-Content -LiteralPath (Join-Path $versions 'current') -TotalCount 1 -ErrorAction SilentlyContinue)).Trim()
  $exe = Join-Path $folder 'cli-proxy-api.exe'
  if (-not (Test-Path -LiteralPath $exe -PathType Leaf)) { Write-Host ('The version agenv selected has no program: ' + $exe + '. Run agenv update first; nothing was stopped.'); exit 1 }
  $config = [regex]::Match([string](Get-Content -LiteralPath (Join-Path $folder 'app.cmd') -Raw -ErrorAction SilentlyContinue), '-config "([^"]+)"').Groups[1].Value
} else {
  if (-not $cpaHome) { Write-Host 'CLI_PROXY_API_HOME is not set. Run the bootstrap first.'; exit 1 }
  $exe = Join-Path $cpaHome 'cli-proxy-api.exe'
  $config = Join-Path $cpaHome 'config.yaml'
}
$port = 8317
$text = if ($config -and (Test-Path -LiteralPath $config -PathType Leaf)) { [IO.File]::ReadAllText($config) } else { '' }
# A v8 config keeps the port under server:, an earlier one at the top level.
$line = [regex]::Match($text, '(?ms)^server:\s*$.*?^\s+port:\s*(\d+)')
if (-not $line.Success) { $line = [regex]::Match($text, '(?m)^port:\s*(\d+)') }
if ($line.Success) { $port = [int]$line.Groups[1].Value }
# Every version the adapter keeps and every release folder beside CLI_PROXY_API_HOME is ours: an update
# selects the new one before the restart, so the process to stop still runs from the previous one.
$releaseRoot = if ($cpaHome) { Split-Path -Parent $cpaHome }
function Test-OwnRelease([string]$Path) {
  if (-not $Path -or (Split-Path -Leaf $Path) -ine 'cli-proxy-api.exe') { return $false }
  $parent = Split-Path -Parent (Split-Path -Parent $Path)
  return $parent -ieq $versions -or ($releaseRoot -and $parent -ieq $releaseRoot -and (Split-Path -Leaf (Split-Path -Parent $Path)) -like 'CLIProxyAPI_*')
}
function Get-Holders { @(Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue | ForEach-Object { Get-CimInstance Win32_Process -Filter "ProcessId=$($_.OwningProcess)" }) }

# Only our own releases are stopped; another program on the port is reported.
$foreign = @(Get-Holders | Where-Object { -not (Test-OwnRelease $_.ExecutablePath) })
if ($foreign.Count) { Write-Host ('Port ' + $port + ' is held by ' + (($foreign | ForEach-Object { 'pid ' + $_.ProcessId + ' ' + $_.ExecutablePath }) -join ', ') + '; left running.'); exit 1 }

Write-Host 'Stopping cli-proxy-api...'
schtasks /End /TN $task 2>&1 | Out-Null
# Ending the task stops its wscript launcher; the proxy it started can outlive it.
Get-CimInstance Win32_Process -Filter "Name='cli-proxy-api.exe'" | Where-Object { Test-OwnRelease $_.ExecutablePath } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
# The OS releases a killed listener's port a moment later; 10 s covers it with margin.
for ($i = 0; $i -lt 40 -and (Get-Holders).Count; $i++) { Start-Sleep -Milliseconds 250 }
if ((Get-Holders).Count) { Write-Host ('Port ' + $port + ' is still held after 10 s.'); exit 1 }

Write-Host 'Starting the scheduled task...'
schtasks /Run /TN $task 2>&1 | Out-Null
if ($LASTEXITCODE) { Write-Host 'Failed to start the scheduled task.'; exit 1 }
# 30 s matches the start deadline the cli-proxy-api adapter's service operation uses.
for ($i = 0; $i -lt 60 -and -not (Get-Holders).Count; $i++) { Start-Sleep -Milliseconds 500 }
$now = @(Get-Holders | Where-Object { $_.ExecutablePath -ieq $exe })
if (-not $now.Count) { Write-Host ('cli-proxy-api did not listen on ' + $port + ' within 30 s.'); exit 1 }
Write-Host ('cli-proxy-api listens on ' + $port + ' again (pid ' + (($now | ForEach-Object ProcessId) -join ', ') + ').')
exit 0

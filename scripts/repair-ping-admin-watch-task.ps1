#!/usr/bin/env pwsh
<#
.SYNOPSIS
  Registers the hidden task that keeps the ping-admin watcher running on a runner.
.DESCRIPTION
  The watcher (scripts/ping-admin.ts of the ping checkout, command `watch`) polls the admin channel and appends each answer to a
  file. The task runs it hidden through conhost and pwsh at startup and at logon, as the current user without a stored password
  (S4U), with no time limit, restarting it every minute up to 999 times when it exits. The profile's pingAdmin section names
  the checkout (tree), the state folder (state) that holds answers.jsonl and watch.log, and optionally every (seconds, default
  the product's tasks.pingAdminWatch.every). The task is left alone when it already matches; a registration that changes
  it starts the watcher at once. A profile without the section needs no task, and an existing one is not removed.
  The watcher finds its token file itself: PING_ADMIN_SECRETS, else ~/.agenv/secrets/discord-ping.local.json. This script
  only tests that the file exists, by path; it never opens it, so nothing it prints or registers can carry the token.
  -Check verifies the task and its inputs without writing.
#>
[CmdletBinding()]
param([switch]$Check, [string]$DataRoot)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'common.ps1')
if ($DataRoot) { Set-DataRoot $DataRoot }
$manifest = Get-ProfileManifest
$spec = (Get-ProductManifest).tasks.pingAdminWatch
if (-not $IsWindows) { Write-Output 'the ping-admin watch task is a Windows scheduled task; on macOS and Linux run the watcher by hand'; return }
if (-not $Check -and -not (Test-UserEnvWrite)) { throw 'refusing to register a user task for another home or a temporary action' }
$section = $manifest.PSObject.Properties['pingAdmin']
if (-not $section) { Write-Output 'PASS: the profile names no ping-admin watcher, so no watch task is needed'; return }
$config = $section.Value
foreach ($field in 'tree', 'state') {
    if (-not $config.PSObject.Properties[$field] -or -not [string]$config.$field) { throw ('pingAdmin.' + $field + ' is not set in the profile manifest') }
}
# Forward slashes, as node and the hand-registered task spell them, so an identical task is recognised.
$tree = (Expand-Token ([string]$config.tree) $manifest).Replace('\', '/').TrimEnd('/')
$state = (Expand-Token ([string]$config.state) $manifest).Replace('\', '/').TrimEnd('/')
$every = if ($config.PSObject.Properties['every']) { [int]$config.every } else { [int]$spec.every }
if ($every -lt 1) { throw 'pingAdmin.every must be a whole number of seconds' }
if (-not $Check -and -not (Test-UserEnvWrite $state)) { throw 'refusing to register a user task for another home or a temporary action' }
$watcher = $tree + '/scripts/ping-admin.ts'
$secrets = if ($env:PING_ADMIN_SECRETS) { $env:PING_ADMIN_SECRETS } else { Join-Path (Get-LocalHome) '.agenv\secrets\discord-ping.local.json' }
# Existence by path only: the file is never opened here.
if (-not (Test-Path -LiteralPath $watcher -PathType Leaf)) { throw ('the watcher is not checked out: ' + $watcher) }
if (-not (Test-Path -LiteralPath $secrets -PathType Leaf)) { throw ('the watcher needs its token file, not found at ' + $secrets) }

$user = [Security.Principal.WindowsIdentity]::GetCurrent().Name
$conhost = Join-Path $env:WINDIR 'System32\conhost.exe'
$pwsh = Join-Path $PSHOME 'pwsh.exe'
$node = (Get-Command node -CommandType Application | Select-Object -First 1).Source
$command = '& ' + (ConvertTo-PowerShellLiteral $node) + ' ' + (ConvertTo-PowerShellLiteral $watcher) + ' watch --every ' + $every + ' --out ' + (ConvertTo-PowerShellLiteral ($state + '/answers.jsonl')) + ' *>> ' + (ConvertTo-PowerShellLiteral ($state + '/watch.log'))
$arguments = '--headless "' + $pwsh + '" -NoProfile -NonInteractive -Command "' + $command + '"'
$restartCount = [int]$spec.restartCount

# What differs from the contract, one phrase each; an empty list means the task matches.
function Get-PingAdminTaskDifferences($Task) {
    $found = @()
    $actions = @($Task.Actions)
    if ($actions.Count -ne 1 -or $actions[0].Execute -ne $conhost -or $actions[0].Arguments -ne $arguments) { $found += 'its action is not the hidden watcher command for this profile' }
    $tail = { param($name) ([string]$name).Split('\')[-1] }
    if ([string]$Task.Principal.LogonType -ne 'S4U' -or (& $tail $Task.Principal.UserId) -ine (& $tail $user)) { $found += 'it does not run as the current user with S4U' }
    $triggers = @($Task.Triggers)
    $boot = @($triggers | Where-Object { $_.CimClass.CimClassName -eq 'MSFT_TaskBootTrigger' })
    $logon = @($triggers | Where-Object { $_.CimClass.CimClassName -eq 'MSFT_TaskLogonTrigger' -and (& $tail $_.UserId) -ieq (& $tail $user) })
    if ($triggers.Count -ne 2 -or $boot.Count -ne 1 -or $logon.Count -ne 1) { $found += 'its triggers are not one at startup and one at logon of the current user' }
    $s = $Task.Settings
    if (-not $s.Hidden) { $found += 'it is not hidden' }
    if ($s.DisallowStartIfOnBatteries -or $s.StopIfGoingOnBatteries) { $found += 'it does not run on battery' }
    if ([string]$s.ExecutionTimeLimit -ne 'PT0S') { $found += 'it has a time limit' }
    if ([int]$s.RestartCount -ne $restartCount -or [string]$s.RestartInterval -ne 'PT1M') { $found += ('it does not restart ' + $restartCount + ' times every minute') }
    if ([string]$s.MultipleInstances -ne 'IgnoreNew') { $found += 'it starts a second copy beside a running one' }
    return $found
}

$task = Get-ScheduledTask -TaskName $spec.taskName -TaskPath $spec.taskPath -ErrorAction SilentlyContinue
if (-not $Check -and (-not $task -or @(Get-PingAdminTaskDifferences $task).Count -gt 0)) {
    # Runners held the watcher hand-registered as \daedal\ping-admin-watch before it took the product prefix; one copy runs.
    $legacy = Get-ScheduledTask -TaskName 'ping-admin-watch' -TaskPath '\daedal\' -ErrorAction SilentlyContinue
    if ($legacy) {
        Stop-ScheduledTask -TaskName 'ping-admin-watch' -TaskPath '\daedal\' -ErrorAction SilentlyContinue
        Unregister-ScheduledTask -TaskName 'ping-admin-watch' -TaskPath '\daedal\' -Confirm:$false
    }
    New-Item -ItemType Directory -Path $state -Force | Out-Null
    $principal = New-ScheduledTaskPrincipal -UserId $user -LogonType S4U -RunLevel Limited
    $triggers = @((New-ScheduledTaskTrigger -AtStartup), (New-ScheduledTaskTrigger -AtLogOn -User $user))
    $settings = New-ScheduledTaskSettingsSet -Hidden -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount $restartCount -RestartInterval (New-TimeSpan -Minutes 1) -MultipleInstances IgnoreNew
    $action = New-ScheduledTaskAction -Execute $conhost -Argument $arguments
    # A copy still running keeps the old command, and IgnoreNew would drop the start below.
    if ($task) { Stop-ScheduledTask -TaskName $spec.taskName -TaskPath $spec.taskPath -ErrorAction SilentlyContinue }
    Register-ScheduledTask -TaskName $spec.taskName -TaskPath $spec.taskPath -Action $action -Principal $principal -Trigger $triggers -Settings $settings -Force | Out-Null
    Start-ScheduledTask -TaskName $spec.taskName -TaskPath $spec.taskPath
}
$task = Get-ScheduledTask -TaskName $spec.taskName -TaskPath $spec.taskPath -ErrorAction SilentlyContinue
if (-not $task) { throw 'ping-admin watch task is not registered; run scripts/repair-ping-admin-watch-task.ps1' }
$differences = @(Get-PingAdminTaskDifferences $task)
if ($differences.Count -gt 0) { throw ('ping-admin watch task differs from its contract: ' + ($differences -join '; ') + '; run scripts/repair-ping-admin-watch-task.ps1') }
Write-Output 'PASS: ping-admin watch task (startup and logon, S4U, hidden, restarts every minute) and the watcher and token file it needs'

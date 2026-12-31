#!/usr/bin/env pwsh
<#
.SYNOPSIS
  Registers the hidden task that keeps the profile's ignored files (task ledgers first) the same on this machine's runners.
.DESCRIPTION
  The profile's ignoredSync section ({ roots, classes, runners: { root, hosts } }) names what agenv ignored collects here and which
  runners receive it. The task runs scripts/ignored-sync.mjs from an installed copy, hidden, hourly at the product manifest's minute:
  after the skill link task (minute 0) and the runner skill task (minute 5) have finished their own rounds to the same runners, so
  the three never hold ssh sessions to one runner at once. -Check verifies the task and the installed copy without writing.
#>
[CmdletBinding()]
param([switch]$Check, [string]$DataRoot)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'common.ps1')
if ($DataRoot) { Set-DataRoot $DataRoot }
$manifest = Get-ProfileManifest
$spec = (Get-ProductManifest).tasks.ignoredSync
if (-not $IsWindows) { Write-Output 'the ignored file sync task is a Windows scheduled task here; on macOS and Linux run ignored-sync.mjs by hand'; return }
$runner = Expand-Token $spec.runner $manifest
if (-not $Check -and -not (Test-UserEnvWrite $runner)) { throw 'refusing to register a user task for another home or a temporary action' }
$task = Get-ScheduledTask -TaskName $spec.taskName -TaskPath $spec.taskPath -ErrorAction SilentlyContinue
$sync = $manifest.PSObject.Properties.Match('ignoredSync') | Select-Object -ExpandProperty Value
if (-not $sync) {
    if ($task) {
        if ($Check) { throw 'ignored file sync task is registered but the profile has no ignoredSync section' }
        Unregister-ScheduledTask -TaskName $spec.taskName -TaskPath $spec.taskPath -Confirm:$false
    }
    Write-Output 'PASS: the profile has no ignoredSync section, so no ignored file sync task is needed'
    return
}
$log = Expand-Token $spec.log $manifest
$hostExe = Join-Path $env:WINDIR 'System32\wscript.exe'
$node = (Get-Command node -CommandType Application | Select-Object -First 1).Source
$command = "& $(ConvertTo-PowerShellLiteral $node) $(ConvertTo-PowerShellLiteral $runner) --data-root $(ConvertTo-PowerShellLiteral (Get-ScheduledDataRoot)) *> $(ConvertTo-PowerShellLiteral $log); exit `$LASTEXITCODE"
$arguments = New-HiddenPowerShellArguments $command $runner -Check:$Check
$source = Join-Path $PSScriptRoot 'ignored-sync.mjs'

function Test-IgnoredSyncTask($Task) {
    $actions = @($Task.Actions)
    $hourly = @(@($Task.Triggers) | Where-Object { $_.CimClass.CimClassName -eq 'MSFT_TaskTimeTrigger' -and $_.Repetition.Interval -eq 'PT1H' -and ([datetime]$_.StartBoundary).Minute -eq [int]$spec.minute }).Count -eq 1
    return ($actions.Count -eq 1 -and $actions[0].Execute -eq $hostExe -and $actions[0].Arguments -eq $arguments -and $hourly -and $Task.Settings.Hidden)
}

if (-not $Check) {
    New-Item -ItemType Directory -Path (Split-Path -Parent $runner) -Force | Out-Null
    $null = Copy-FileIfChanged -Source (Join-Path $PSScriptRoot 'runner-roots.mjs') -Destination (Join-Path (Split-Path -Parent $runner) 'runner-roots.mjs')
    $null = Copy-FileIfChanged -Source (Join-Path $PSScriptRoot 'checkouts.mjs') -Destination (Join-Path (Split-Path -Parent $runner) 'checkouts.mjs')
    $null = Copy-FileIfChanged -Source (Join-Path $PSScriptRoot 'task-alarms.mjs') -Destination (Join-Path (Split-Path -Parent $runner) 'task-alarms.mjs')
    $null = Copy-FileIfChanged -Source $source -Destination $runner
    if (-not $task -or -not (Test-IgnoredSyncTask $task)) {
        $principal = New-ScheduledTaskPrincipal -UserId ([Security.Principal.WindowsIdentity]::GetCurrent().Name) -LogonType Interactive -RunLevel Limited
        $now = Get-Date
        $start = $now.Date.AddHours($now.Hour).AddMinutes([int]$spec.minute)
        if ($start -le $now) { $start = $start.AddHours(1) }
        $trigger = New-ScheduledTaskTrigger -Once -At $start -RepetitionInterval (New-TimeSpan -Hours 1)
        $settings = New-ScheduledTaskSettingsSet -Hidden -MultipleInstances IgnoreNew -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Minutes 30)
        $action = New-ScheduledTaskAction -Execute $hostExe -Argument $arguments
        Register-ScheduledTask -TaskName $spec.taskName -TaskPath $spec.taskPath -Action $action -Principal $principal -Trigger $trigger -Settings $settings -Force | Out-Null
    }
}
$task = Get-ScheduledTask -TaskName $spec.taskName -TaskPath $spec.taskPath -ErrorAction SilentlyContinue
if (-not $task) { throw 'ignored file sync task is not registered; run scripts/repair-ignored-sync-task.ps1' }
if (-not (Test-IgnoredSyncTask $task)) { throw 'ignored file sync task differs from its contract (hidden, hourly at minute ' + $spec.minute + ', the installed script, this profile)' }
if (-not (Test-Path -LiteralPath $runner)) { throw 'ignored file sync script is not installed' }
if ((Get-FileHash -LiteralPath $runner).Hash -ne (Get-FileHash -LiteralPath $source).Hash) { throw 'installed ignored file sync script differs from scripts/ignored-sync.mjs' }
# Keep the detailed collect failure visible to a read-only check, including runs made by an older launcher.
# Each run replaces the log.
if ($Check -and (Test-Path -LiteralPath $log)) {
    $failedLines = @(Get-Content -LiteralPath $log | Where-Object { $_ -match '^\S+ \S+ FAIL\b' })
    if ($failedLines.Count) { throw ('the last ignored file sync run failed: ' + ($failedLines -join ' | ')) }
}
foreach ($name in 'runner-roots.mjs', 'checkouts.mjs', 'task-alarms.mjs') {
    $installed = Join-Path (Split-Path -Parent $runner) $name
    if (-not (Test-Path -LiteralPath $installed -PathType Leaf) -or (Get-FileHash -LiteralPath $installed).Hash -ne (Get-FileHash -LiteralPath (Join-Path $PSScriptRoot $name)).Hash) { throw ('an installed module of the ignored file sync differs from scripts/' + $name) }
}
Write-Output ('PASS: ignored file sync task, hourly at minute ' + $spec.minute + ', and the installed script')

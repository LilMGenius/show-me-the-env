#!/usr/bin/env pwsh
<#
.SYNOPSIS
  Registers the hidden task that keeps checkout skills junctioned into every agent home.
.DESCRIPTION
  A skill written in a checkout (any skills checkout) is only loadable once a junction
  under ~/.agents/skills and ~/.claude/skills names it, and a link made by hand for each new skill is
  forgotten: backprop shipped in paperthin-dev without one, and a retired skill's link dangled. The
  task runs scripts/link-skills.mjs at logon and at minute 0 of every hour, hidden, from an installed
  copy so a half-edited checkout never runs. With skillLinks.discover in the profile it runs the
  profile pass (--data-root <profile> --status <file> --apply): scripts/skill-sources.mjs, installed
  beside it, finds the sources at each run, so no source is baked into the command line and a new or
  renamed checkout needs no registration, and the status lands beside the log (the product manifest's
  tasks.skillLinks.status). A profile that still lists skillLinks.sources gets the junction pass over
  that list with --link-mode junction --prune --apply, as before. A run with nothing to change writes
  nothing. -Check verifies the task and the installed files without writing.
#>
[CmdletBinding()]
param([switch]$Check, [string]$DataRoot)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'common.ps1')
if ($DataRoot) { Set-DataRoot $DataRoot }
$manifest = Get-ProfileManifest
$spec = (Get-ProductManifest).tasks.skillLinks
if (-not $IsWindows) { Write-Output 'skill links are Windows junctions here; on macOS and Linux run link-skills.mjs by hand'; return }
$runner = Expand-Token $spec.runner $manifest
if (-not $Check -and -not (Test-UserEnvWrite $runner)) { throw 'refusing to register a user task for another home or a temporary action' }
$task = Get-RegisteredTask $spec.taskName $spec.taskPath
$links = $manifest.PSObject.Properties.Match('skillLinks') | Select-Object -ExpandProperty Value
$discover = if ($links) { $links.PSObject.Properties.Match('discover') | Select-Object -ExpandProperty Value }
# Each file the installed runner needs, by where it is installed, with the checkout file it must equal.
$installs = [ordered]@{}
foreach ($name in 'skill-link-plan.mjs', 'skill-link-plugins.mjs', 'skill-link-apply.mjs', 'skill-link-status.mjs', 'plugin-skills.mjs', 'checkouts.mjs', 'task-alarms.mjs') { $installs[(Join-Path (Split-Path -Parent $runner) $name)] = Join-Path $PSScriptRoot $name }
if ($discover) {
    $installs[(Join-Path (Split-Path -Parent $runner) 'runner-roots.mjs')] = Join-Path $PSScriptRoot 'runner-roots.mjs'
    $installs[(Join-Path (Split-Path -Parent $runner) 'skill-sources.mjs')] = Join-Path $PSScriptRoot 'skill-sources.mjs'
    $passArgs = '--data-root ' + (ConvertTo-PowerShellLiteral (Get-ScheduledDataRoot)) + ' --status ' + (ConvertTo-PowerShellLiteral (Expand-Token $spec.status $manifest)) + ' --apply'
    $what = 'the profile pass'
} else {
    $sources = @(Get-SkillLinkSources $manifest | Where-Object { Test-Path -LiteralPath $_ })
    if (-not $sources.Count) {
        if ($task) {
            if ($Check) { throw 'skill link task is registered but the profile has no available skill sources' }
            Unregister-ScheduledTask -TaskName $spec.taskName -TaskPath $spec.taskPath -Confirm:$false -ErrorAction Stop
        }
        Write-Output 'PASS: no available profile skill sources; no skill link task needed'
        return
    }
    $passArgs = (($sources | ForEach-Object { '--source ' + (ConvertTo-PowerShellLiteral $_) }) -join ' ') + ' --link-mode junction --prune --apply'
    $what = 'manifest sources'
}
foreach ($name in 'src/runtime.mjs', 'src/platform/desktop.mjs', 'src/platform/known-folders.mjs', 'src/platform/own-user.mjs', 'src/platform/posix-process-tree.mjs', 'src/platform/windows-process-tree.mjs') {
    $installs[(Join-Path (Split-Path -Parent $runner) $name)] = Join-Path (Split-Path -Parent $PSScriptRoot) $name
}
$passArgs += ' --known-folders'
# Last, so a run that starts while the files are being replaced finds what it imports.
$installs[$runner] = Join-Path $PSScriptRoot 'link-skills.mjs'
$log = Expand-Token $spec.log $manifest
$hostExe = Join-Path $env:WINDIR 'System32\wscript.exe'
$node = (Get-Command node -CommandType Application | Select-Object -First 1).Source
# The encoded command keeps profile paths out of shell parsing.
$command = "& $(ConvertTo-PowerShellLiteral $node) $(ConvertTo-PowerShellLiteral $runner) $passArgs *> $(ConvertTo-PowerShellLiteral $log); exit `$LASTEXITCODE"
$arguments = New-HiddenPowerShellArguments $command $runner -Check:$Check
# The pass gets 15 minutes: it walks every Desktop checkout, took 4 min on the 16:00 run of 2026-12-14 and passed the old
# 5-minute limit at 17:00 and 18:00 while the other :00 tasks loaded the leader (Task Scheduler event 329), and a killed
# conhost left node writing the status after the kill. Three times the limit it outgrew keeps a slow hour from ending it.
$timeLimit = New-TimeSpan -Minutes 15

function Test-SkillLinkTask($Task) {
    $actions = @($Task.Actions)
    $triggers = @($Task.Triggers)
    $logon = @($triggers | Where-Object { $_.CimClass.CimClassName -eq 'MSFT_TaskLogonTrigger' }).Count -eq 1
    $hourly = @($triggers | Where-Object { $_.CimClass.CimClassName -eq 'MSFT_TaskTimeTrigger' -and $_.Repetition.Interval -eq 'PT1H' -and ([datetime]$_.StartBoundary).Minute -eq 0 }).Count -eq 1
    return ((Test-TaskEnabled $Task) -and $actions.Count -eq 1 -and $actions[0].Execute -eq $hostExe -and $actions[0].Arguments -eq $arguments -and $logon -and $hourly -and $Task.Settings.Hidden -and $Task.Settings.ExecutionTimeLimit -eq [System.Xml.XmlConvert]::ToString($timeLimit))
}

if (-not $Check) {
    New-Item -ItemType Directory -Path (Split-Path -Parent $runner) -Force | Out-Null
    foreach ($installed in $installs.Keys) {
        $parent = Split-Path -Parent $installed
        if (-not (Test-Path -LiteralPath $parent -PathType Container)) { New-Item -ItemType Directory -Path $parent -Force | Out-Null }
        $null = Copy-FileIfChanged -Source $installs[$installed] -Destination $installed
    }
    if (-not $task -or -not (Test-SkillLinkTask $task)) {
        $principal = New-ScheduledTaskPrincipal -UserId ([Security.Principal.WindowsIdentity]::GetCurrent().Name) -LogonType Interactive -RunLevel Limited
        $hour = (Get-Date).Date.AddHours((Get-Date).Hour + 1)
        $triggers = @(
            (New-ScheduledTaskTrigger -AtLogOn -User $principal.UserId),
            (New-ScheduledTaskTrigger -Once -At $hour -RepetitionInterval (New-TimeSpan -Hours 1))
        )
        $settings = New-ScheduledTaskSettingsSet -Hidden -MultipleInstances IgnoreNew -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit $timeLimit
        $action = New-ScheduledTaskAction -Execute $hostExe -Argument $arguments
        Register-ScheduledTask -TaskName $spec.taskName -TaskPath $spec.taskPath -Action $action -Principal $principal -Trigger $triggers -Settings $settings -Force | Out-Null
    }
}
$task = Get-RegisteredTask $spec.taskName $spec.taskPath
if (-not $task) { throw 'skill link task is not registered; run scripts/repair-skill-links-task.ps1' }
if (-not (Test-SkillLinkTask $task)) { throw ('skill link task differs from its contract (switched on, hidden, logon and hourly at minute 0, a 15-minute limit, installed runner, ' + $what + ')') }
foreach ($installed in $installs.Keys) {
    $from = Split-Path -Leaf $installs[$installed]
    if (-not (Test-Path -LiteralPath $installed)) { throw ('skill link runner is not installed: ' + $installed) }
    if ((Get-FileHash -LiteralPath $installed).Hash -ne (Get-FileHash -LiteralPath $installs[$installed]).Hash) { throw ('installed skill link runner differs from scripts/' + $from + ': ' + $installed) }
}
Write-Output ('PASS: skill link task, triggers, ' + $what + ' and installed runner')

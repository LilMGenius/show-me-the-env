#!/usr/bin/env pwsh
<#
.SYNOPSIS
  Registers the hidden task that keeps every runner's skill folders linked to this machine's skill sources.
.DESCRIPTION
  A runner holds no sign-in, so it never clones a private skill checkout and the skill link task never reaches it: a session
  started there that names a skill runs without it. The task runs scripts/runner-skills.mjs for the runners skillLinks.runners
  names, hidden, from an installed copy, hourly at minute 5: five minutes after the skill link task refreshes this machine's links
  at minute 0, so each runner follows the same commits within the hour. With skillLinks.discover it passes the data root, and the
  installed script finds the sources at each run with scripts/skill-sources.mjs installed beside it; a profile that still lists
  skillLinks.sources passes that list. An npm global install or update of the package brings the installed copies to its scripts
  (scripts/task-copies.mjs, the package's postinstall), so a release reaches the task without a second repair. -Check verifies the
  task and the installed copies without writing.
#>
[CmdletBinding()]
param([switch]$Check, [string]$DataRoot)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'common.ps1')
if ($DataRoot) { Set-DataRoot $DataRoot }
$manifest = Get-ProfileManifest
$spec = (Get-ProductManifest).tasks.runnerSkills
if (-not $IsWindows) { Write-Output 'runner skill links are Windows junctions here; on macOS and Linux run runner-skills.mjs by hand'; return }
$runner = Expand-Token $spec.runner $manifest
if (-not $Check -and -not (Test-UserEnvWrite $runner)) { throw 'refusing to register a user task for another home or a temporary action' }
$task = Get-ScheduledTask -TaskName $spec.taskName -TaskPath $spec.taskPath -ErrorAction SilentlyContinue
$links = $manifest.PSObject.Properties.Match('skillLinks') | Select-Object -ExpandProperty Value
$runners = if ($links) { $links.PSObject.Properties.Match('runners') | Select-Object -ExpandProperty Value }
$hosts = @(if ($runners) { $runners.PSObject.Properties.Match('hosts') | Select-Object -ExpandProperty Value | Where-Object { $_ } })
if (-not $hosts.Count) {
    if ($task) {
        if ($Check) { throw 'runner skill task is registered but the profile names no runner' }
        Unregister-ScheduledTask -TaskName $spec.taskName -TaskPath $spec.taskPath -Confirm:$false
    }
    Write-Output 'PASS: the profile names no runner under skillLinks.runners, so no runner skill task is needed'
    return
}
$log = Expand-Token $spec.log $manifest
$hostExe = Join-Path $env:WINDIR 'System32\wscript.exe'
$node = (Get-Command node -CommandType Application | Select-Object -First 1).Source
$rootSetting = $runners.PSObject.Properties.Match('root') | Select-Object -ExpandProperty Value
$runnerArgs = @($hosts | ForEach-Object { '--host ' + (ConvertTo-PowerShellLiteral $_) })
if ($rootSetting -is [string]) { $runnerArgs += '--root ' + (ConvertTo-PowerShellLiteral $rootSetting) }
foreach ($name in 'exclude', 'plugins', 'install') {
    $flag = switch ($name) { 'plugins' { '--plugin ' } 'install' { '--install ' } default { '--exclude ' } }
    $runnerArgs += @($runners.PSObject.Properties.Match($name) | Select-Object -ExpandProperty Value | Where-Object { $_ } | ForEach-Object { $flag + (ConvertTo-PowerShellLiteral $_) })
}
$discover = $links.PSObject.Properties.Match('discover') | Select-Object -ExpandProperty Value
if ($discover -or $rootSetting -isnot [string]) {
    $runnerArgs += '--data-root ' + (ConvertTo-PowerShellLiteral (Get-ScheduledDataRoot))
}
if (-not $discover) {
    $sources = @(Get-SkillLinkSources $manifest)
    $runnerArgs += if ($sources.Count) { $sources | ForEach-Object { '--source ' + (ConvertTo-PowerShellLiteral $_) } } else { '--no-sources' }
}
$command = "[Console]::OutputEncoding = [Text.Encoding]::UTF8; & $(ConvertTo-PowerShellLiteral $node) $(ConvertTo-PowerShellLiteral $runner) $($runnerArgs -join ' ') *> $(ConvertTo-PowerShellLiteral $log); exit `$LASTEXITCODE"
$arguments = New-HiddenPowerShellArguments $command $runner -Check:$Check
$source = Join-Path $PSScriptRoot 'runner-skills.mjs'
$linker = Join-Path (Split-Path -Parent $runner) 'link-skills.mjs'
$discovery = Join-Path (Split-Path -Parent $runner) 'skill-sources.mjs'

function Test-RunnerSkillTask($Task) {
    $actions = @($Task.Actions)
    $hourly = @(@($Task.Triggers) | Where-Object { $_.CimClass.CimClassName -eq 'MSFT_TaskTimeTrigger' -and $_.Repetition.Interval -eq 'PT1H' -and ([datetime]$_.StartBoundary).Minute -eq [int]$spec.minute }).Count -eq 1
    return ($actions.Count -eq 1 -and $actions[0].Execute -eq $hostExe -and $actions[0].Arguments -eq $arguments -and $hourly -and $Task.Settings.Hidden)
}

if (-not $Check) {
    New-Item -ItemType Directory -Path (Split-Path -Parent $runner) -Force | Out-Null
    $null = Copy-FileIfChanged -Source (Join-Path $PSScriptRoot 'runner-roots.mjs') -Destination (Join-Path (Split-Path -Parent $runner) 'runner-roots.mjs')
    $null = Copy-FileIfChanged -Source $source -Destination $runner
    $null = Copy-FileIfChanged -Source (Join-Path $PSScriptRoot 'link-skills.mjs') -Destination $linker
    if ($discover) { $null = Copy-FileIfChanged -Source (Join-Path $PSScriptRoot 'skill-sources.mjs') -Destination $discovery }
    if (-not $task -or -not (Test-RunnerSkillTask $task)) {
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
if (-not $task) { throw 'runner skill task is not registered; run scripts/repair-runner-skills-task.ps1' }
if (-not (Test-RunnerSkillTask $task)) { throw 'runner skill task differs from its contract (hidden, hourly at minute ' + $spec.minute + ', installed runner, the profile runners)' }
if (-not (Test-Path -LiteralPath $runner)) { throw 'runner skill script is not installed' }
if ((Get-FileHash -LiteralPath $runner).Hash -ne (Get-FileHash -LiteralPath $source).Hash) { throw 'installed runner skill script differs from scripts/runner-skills.mjs' }
if ($discover -and (-not (Test-Path -LiteralPath $discovery) -or (Get-FileHash -LiteralPath $discovery).Hash -ne (Get-FileHash -LiteralPath (Join-Path $PSScriptRoot 'skill-sources.mjs')).Hash)) { throw 'installed skill discovery module differs from scripts/skill-sources.mjs' }
$runnerRoots = Join-Path (Split-Path -Parent $runner) 'runner-roots.mjs'
if (-not (Test-Path -LiteralPath $runnerRoots -PathType Leaf) -or (Get-FileHash -LiteralPath $runnerRoots).Hash -ne (Get-FileHash -LiteralPath (Join-Path $PSScriptRoot 'runner-roots.mjs')).Hash) { throw 'installed runner path resolver differs from scripts/runner-roots.mjs' }
Write-Output 'PASS: runner skill task, its hourly minute, the profile runners and the installed script'


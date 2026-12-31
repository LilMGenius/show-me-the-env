#!/usr/bin/env pwsh
[CmdletBinding()]
param([switch]$Check, [switch]$Start, [string]$DataRoot)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'common.ps1')
. (Join-Path $PSScriptRoot 'cli-proxy-service.ps1')
. (Join-Path $PSScriptRoot 'user-env.ps1')
if ($DataRoot) { Set-DataRoot $DataRoot }
$manifest = Get-ProfileManifest
$service = (Get-ProductManifest).tasks.cliProxyApi
# The launcher is product code the package ships; the profile only supplies the release path and config.
$launcherSource = Join-Path (Get-ApplicationRoot) $service.launcherSource
$installHome = Get-CliProxyHome $manifest
# The adapter repairs an entry of its own on every platform; the launcher task below is for a release folder.
$state = Invoke-CpaService 'state' $manifest
if ($state.owner -eq 'adapter') {
    if (-not $Check) {
        if (-not (Test-UserEnvWrite)) { throw 'refusing to register a user task for another home or a temporary action' }
        $null = Invoke-CpaService $(if ($Start) { 'start' } else { 'repair' }) $manifest
        $state = Invoke-CpaService 'state' $manifest
    }
    if ($state.problems.Count) { throw ('the cli-proxy-api adapter runs this service, and ' + ($state.problems -join '; ')) }
    Write-Output ('PASS: the cli-proxy-api adapter runs this service; its startup entry starts version ' + $state.version + ' at the next sign-in')
    return
}
if (-not $IsWindows) {
    throw 'Scheduled-task repair is Windows-specific. Use the platform service manager for POSIX services.'
}
$launcher = Expand-Token $service.launcher $manifest
$executable = Join-Path $env:WINDIR 'System32/wscript.exe'
$arguments = '/b /nologo "' + $launcher + '"'
if (-not (Test-Path -LiteralPath (Join-Path $installHome 'cli-proxy-api.exe'))) { throw 'Manifest executable is missing' }
if (-not (Test-Path -LiteralPath (Join-Path $installHome 'config.yaml'))) { throw 'Live config is missing; restore or supply it before service repair' }
$task = Get-RegisteredTask $service.taskName $service.taskPath
if (-not $Check) {
    if (-not (Test-UserEnvWrite $launcher) -or -not (Test-UserEnvWrite $installHome)) { throw 'refusing to register a user task for another home or a temporary action' }
    New-Item -ItemType Directory -Path (Split-Path -Parent $launcher) -Force | Out-Null
    $null = Copy-FileIfChanged -Source $launcherSource -Destination $launcher
    # Microsoft ScheduledTasks API: https://learn.microsoft.com/powershell/module/scheduledtasks/set-scheduledtask
    # Updating only Action preserves existing principal, triggers and user settings,
    # and a task whose one action already matches is not touched at all.
    $action = New-ScheduledTaskAction -Execute $executable -Argument $arguments
    if ($task) {
        if ([string]$task.State -eq 'Disabled') { Enable-ScheduledTask -TaskName $service.taskName -TaskPath $service.taskPath -ErrorAction Stop | Out-Null }
        $current = @($task.Actions)
        if ($current.Count -ne 1 -or $current[0].Execute -ne $executable -or $current[0].Arguments -ne $arguments) {
            Set-ScheduledTask -TaskName $service.taskName -TaskPath $service.taskPath -Action $action | Out-Null
        }
        # The cmdlet defaults stop the proxy when a laptop unplugs and kill it after 72 hours.
        if (-not (Test-ServicePower $task.Settings $service)) {
            $live = $task.Settings
            $live.DisallowStartIfOnBatteries = -not $service.runOnBattery
            $live.StopIfGoingOnBatteries = -not $service.runOnBattery
            $live.ExecutionTimeLimit = $service.executionTimeLimit
            Set-ScheduledTask -TaskName $service.taskName -TaskPath $service.taskPath -Settings $live | Out-Null
        }
    } else {
        $principal = New-ScheduledTaskPrincipal -UserId ([Security.Principal.WindowsIdentity]::GetCurrent().Name) -LogonType Interactive -RunLevel Limited
        $trigger = New-ScheduledTaskTrigger -AtLogOn -User $principal.UserId
        $settings = New-ScheduledTaskSettingsSet -Hidden:$service.hidden -RestartCount $service.restartCount -RestartInterval ([Xml.XmlConvert]::ToTimeSpan($service.restartInterval)) -MultipleInstances IgnoreNew -StartWhenAvailable -AllowStartIfOnBatteries:$service.runOnBattery -DontStopIfGoingOnBatteries:$service.runOnBattery -ExecutionTimeLimit ([Xml.XmlConvert]::ToTimeSpan($service.executionTimeLimit))
        Register-ScheduledTask -TaskName $service.taskName -TaskPath $service.taskPath -Action $action -Principal $principal -Trigger $trigger -Settings $settings | Out-Null
    }
    Set-UserEnv -Name 'CLI_PROXY_API_HOME' -Value $installHome
    Add-PathEntries $manifest | Out-Null
}
$task = Get-RegisteredTask $service.taskName $service.taskPath
if (-not $task) { throw 'Scheduled task is not registered; run scripts/repair-service.ps1' }
if (-not (Test-TaskEnabled $task)) { throw 'Scheduled task or its trigger is switched off' }
if (@($task.Actions).Count -ne 1 -or $task.Actions[0].Execute -ne $executable -or $task.Actions[0].Arguments -ne $arguments) { throw 'Scheduled action does not match stable launcher' }
if (-not (Test-ServicePower $task.Settings $service)) { throw 'Scheduled task stops on battery or after a time limit' }
if (-not (Test-Path -LiteralPath $launcher)) { throw 'Scheduled launcher does not exist' }
if ((Get-FileHash -LiteralPath $launcher).Hash -ne (Get-FileHash -LiteralPath $launcherSource).Hash) { throw 'Scheduled launcher content differs' }
if ([Environment]::GetEnvironmentVariable('CLI_PROXY_API_HOME', 'User') -ne $installHome) { throw 'User environment differs from manifest' }
$userEntries = @([Environment]::GetEnvironmentVariable('Path', 'User') -split ';' | ForEach-Object { $_.TrimEnd('\', '/') })
if ($userEntries -notcontains $installHome.TrimEnd('\', '/')) { throw 'Selected release is absent from user PATH' }
if (@($userEntries | Where-Object { $_ -match '[\\/]CLIProxyAPI_[0-9.]+_windows_(amd64|aarch64)$' -and $_ -ne $installHome.TrimEnd('\', '/') }).Count) { throw 'Retired release remains on user PATH' }
if ($Start) {
    $port = [int]($manifest.cliProxyApi.listen.Split(':')[-1])
    $listeners = @(Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue)
    if ($listeners.Count -gt 0) { throw 'Port already occupied; do not launch a duplicate. Arrange a controlled restart.' }
    Start-ScheduledTask -TaskName $service.taskName -TaskPath $service.taskPath
}
Write-Output 'PASS: stable task action, launcher bytes, executable, config and user environment'

#!/usr/bin/env pwsh
[CmdletBinding()]
param(
    [ValidateSet('Audit', 'Apply')][string]$Mode = 'Audit',
    [string]$Scope = 'All',
    [string]$DataRoot,
    # The person agreed to end the processes that hold what an update replaces, agent sessions included
    # (the desktop launcher asks before it passes this). Without it a package such a process holds is
    # left as it is and reported.
    [switch]$StopHolders,
    # Where Apply writes each winget package it cannot replace because the package holds the PowerShell
    # running this script, one "<id><tab><source><tab><folder><tab><verb>" line, for the caller to update once
    # this script has exited. Without it such a package is reported with the command to run.
    [string]$HandOff
)

$ErrorActionPreference = 'Stop'
if ($IsWindows) { [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false) }
$scopes = @('All', 'Winget', 'Tools', 'Npm', 'Packages', 'Plugins', 'OmoShims', 'CliProxyApi', 'OpenCodex', 'PackageManagers')
if ($Scope -notin $scopes) {
    [Console]::Error.WriteLine("Unknown update scope '$Scope'. Choose " + ($scopes -join ', ') + '.')
    exit 2
}
. (Join-Path $PSScriptRoot 'common.ps1')
foreach ($part in 'selection', 'holders', 'winget', 'tools', 'package-managers', 'npm', 'plugins', 'cli-proxy-api') { . (Join-Path $PSScriptRoot ('maintain/' + $part + '.ps1')) }
if ($DataRoot) { Set-DataRoot $DataRoot }
# Shim repair reads no profile. Every other scope reads the profile's lists, holds and settings, and
# never writes it: this script installs, and agenv save records the versions that now run.
if ($Scope -ne 'OmoShims') { $manifest = Get-ProfileManifest }
$failedScopes = [Collections.Generic.List[string]]::new()

# Each scope runs on its own, so one that fails stops only itself, and the run fails at the end naming
# each scope that did.
function Invoke-Scope([string]$ScopeName, [scriptblock]$ScopeBody) {
    if ($Scope -ne $ScopeName -and $Scope -ne 'All' -and -not ($Scope -eq 'PackageManagers' -and $ScopeName -eq 'Npm')) { return }
    try { & $ScopeBody }
    catch {
        $failedScopes.Add($ScopeName)
        Write-Output ('FAILED ' + $ScopeName + ': ' + $_.Exception.Message)
    }
}

Invoke-Scope 'Winget' { Update-WingetPackages -Mode $Mode -StopHolders:$StopHolders -HandOff $HandOff }
Invoke-Scope 'Tools' { Update-RoutedTools -Mode $Mode }
if ($Scope -eq 'PackageManagers') { Invoke-Scope 'PackageManagers' { Update-PackageManagers -Mode $Mode } }
Invoke-Scope 'Npm' { Update-NpmPackages -Mode $Mode -StopHolders:$StopHolders -Manifest $manifest }
if ($Scope -eq 'PackageManagers') { Invoke-Scope 'PackageManagers' { Update-BunGlobals -Mode $Mode } }

Invoke-Scope 'Packages' {
    if (-not (Get-ProfileValue 'packageLists')) { return }
    & node (Join-Path $PSScriptRoot 'maintain-packages.mjs') $Mode (Get-DataRoot)
    if ($LASTEXITCODE -ne 0) { throw 'package maintenance failed; see the list errors above' }
}

Invoke-Scope 'Plugins' { Update-Plugins -Mode $Mode -Manifest $manifest }

Invoke-Scope 'OmoShims' {
    . (Join-Path $PSScriptRoot 'omo-shims.ps1')
    Repair-OmoShims -Mode $Mode
}

Invoke-Scope 'OpenCodex' {
    $openCodex = Get-ProfileValue 'opencodex'
    if (-not $openCodex) { Write-Output 'opencodex: the profile does not select it'; return }
    . (Join-Path $PSScriptRoot 'opencodex-startup.ps1')
    Repair-OpenCodexStartup -Mode $Mode -Port $openCodex.port -DesktopExecutable $openCodex.desktopExecutable -DesktopOwnsRuntime:([bool]$openCodex.desktopOwnsRuntime)
}

Invoke-Scope 'CliProxyApi' { Update-CliProxyApi -Mode $Mode -Manifest $manifest }

# Whatever scope ended a task's process and stopped before it could start the task again, the task starts here.
$taskFailures = @(Restart-HolderTasks)
if ($taskFailures.Count) {
    Write-Output ('FAILED agenv tasks: could not start again ' + ($taskFailures -join '; '))
    $failedScopes.Add('agenv tasks')
}
if ($failedScopes.Count) {
    Write-Output ('maintain.ps1 -Mode ' + $Mode + ' failed in ' + ($failedScopes -join ', '))
    exit 1
}
exit 0

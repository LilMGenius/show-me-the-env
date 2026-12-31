Set-StrictMode -Version Latest

# Two roots, never one. The application root holds what the product ships (scripts,
# launchers, skills, schemas and the product manifest) and is found from this file's
# location. The data root holds one person's profile (their manifest, configs and
# secrets) and is named by the caller, through -DataRoot or the variable the product
# manifest declares; nothing reads a profile from the application root or by guessing.
$script:ApplicationRoot = Split-Path -Parent $PSScriptRoot
if (-not (Get-Variable -Name AgenvDataRoot -Scope Script -ErrorAction SilentlyContinue)) { $script:AgenvDataRoot = $null }

function Get-ApplicationRoot { $script:ApplicationRoot }

function Get-ProductManifest {
    Get-Content (Join-Path $script:ApplicationRoot 'manifest.json') -Raw -Encoding UTF8 | ConvertFrom-Json
}

# Child scripts run in their own scope, so the selection is also exported to the
# process environment they inherit.
function Set-DataRoot {
    param([Parameter(Mandatory)][string]$Path)
    $full = [IO.Path]::GetFullPath($Path, (Get-Location).ProviderPath)
    if (-not (Test-Path -LiteralPath (Join-Path $full 'manifest.json') -PathType Leaf)) { throw ('no profile manifest.json in data root: ' + $full) }
    $script:AgenvDataRoot = $full
    [Environment]::SetEnvironmentVariable((Get-ProductManifest).dataRootVariable, $full, 'Process')
}

function Test-DataRoot {
    return [bool]($script:AgenvDataRoot -or [Environment]::GetEnvironmentVariable((Get-ProductManifest).dataRootVariable))
}

function Get-DataRoot {
    if ($script:AgenvDataRoot) { return $script:AgenvDataRoot }
    $variable = (Get-ProductManifest).dataRootVariable
    $named = [Environment]::GetEnvironmentVariable($variable)
    if (-not $named) { throw ('no profile data root: pass -DataRoot or set ' + $variable + ' to the checkout holding your profile manifest.json') }
    if (-not [IO.Path]::IsPathFullyQualified($named)) { throw ($variable + ' must be an absolute path: ' + $named) }
    Set-DataRoot $named
    return $script:AgenvDataRoot
}

# A one-off restore can run from a staging profile. Its lifetime must not become the lifetime of a recurring task.
function Get-ScheduledDataRoot {
    $root = Get-DataRoot
    if ($root -match '(?:^|[\\/])[^\\/]+\.local(?:[\\/]|$)' -or -not (Test-UserEnvWrite $root)) {
        throw 'A recurring task needs a durable profile. Run the task repair with -DataRoot pointing to the installed profile.'
    }
    return $root
}

function Get-ProfileManifest {
    Get-Content (Join-Path (Get-DataRoot) 'manifest.json') -Raw -Encoding UTF8 | ConvertFrom-Json
}

# The skill sources a profile still lists, which both skill tasks read with the same token rules; a profile with
# skillLinks.discover passes its data root instead, and the tasks find the sources through scripts/skill-sources.mjs.
function Get-SkillLinkSources($Manifest) {
    $links = $Manifest.PSObject.Properties.Match('skillLinks') | Select-Object -ExpandProperty Value
    if ($links) {
        $links.PSObject.Properties.Match('sources') | Select-Object -ExpandProperty Value | ForEach-Object { Expand-Token $_ $Manifest }
    }
}

# conhost --headless discards the child exit status. Use the existing hidden launcher with zero restarts.
function New-HiddenPowerShellArguments([string]$Command, [string]$Runner, [switch]$Check) {
    $source = Join-Path (Get-ApplicationRoot) (Get-ProductManifest).tasks.keepRunning.launcherSource
    $launcher = Join-Path (Split-Path -Parent $Runner) 'keep-running.vbs'
    if (-not $Check) {
        New-Item -ItemType Directory -Path (Split-Path -Parent $Runner) -Force | Out-Null
        $null = Copy-FileIfChanged -Source $source -Destination $launcher
    }
    if (-not (Test-Path -LiteralPath $launcher -PathType Leaf) -or (Get-FileHash -LiteralPath $source).Hash -ne (Get-FileHash -LiteralPath $launcher).Hash) {
        throw 'hidden sync launcher is missing or differs from the installed package'
    }
    $encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes(('$ErrorActionPreference = ''Stop''; ' + $Command)))
    return '/b /nologo "' + $launcher + '" 0 0 "' + (Join-Path $PSHOME 'pwsh.exe') + '" -NoProfile -NonInteractive -EncodedCommand ' + $encoded
}

function ConvertTo-PowerShellLiteral([string]$Value) {
    return "'" + ($Value -replace "(['‘’‚‛])", '$1$1') + "'"
}

function Get-LocalHome {
    if ($env:USERPROFILE) { return $env:USERPROFILE.TrimEnd('\', '/') }
    return $env:HOME.TrimEnd('\', '/')
}

function Expand-Token {
    param([string]$Path, [object]$Manifest)
    $h = Get-LocalHome
    $out = $Path.Replace('{HOME}', $h)
    if ($out -like '*{CLI_PROXY_API_HOME}*') {
        $cp = Get-CliProxyHome $Manifest
        $out = $out.Replace('{CLI_PROXY_API_HOME}', $cp)
    }
    if ($IsWindows) { $out = $out.Replace('/', '\') }
    return $out
}

function Get-CliProxyHome {
    param([object]$Manifest)
    # The manifest owns the release path. A stale user environment variable is
    # an input bootstrap repairs, not an override that can redirect the restore.
    return (Get-ManifestEnvValue $Manifest 'CLI_PROXY_API_HOME')
}

# A manifest env value shaped for one platform declares its counterpart under
# the same name plus _POSIX. Resolving the pair here keeps every call site free
# of an OS branch, so adding a platform-specific variable costs one manifest key.
# Posix defaults to the running host and is a parameter because $IsWindows is a
# read-only automatic: without it the branch cannot be exercised from the other
# platform, and an unmeasurable branch is where the missing sibling hid.
function Get-ManifestEnvValue {
    param([object]$Manifest, [string]$Name, [Nullable[bool]]$Posix = $null)
    if ($null -eq $Posix) { $Posix = -not $IsWindows }
    $values = $Manifest.PSObject.Properties['env']
    if (-not $values -or -not $values.Value) { return '' }
    $sibling = $Name + '_POSIX'
    $key = if ($Posix -and $values.Value.PSObject.Properties[$sibling]) { $sibling } else { $Name }
    $entry = $values.Value.PSObject.Properties[$key]
    if (-not $entry -or -not $entry.Value) { return '' }
    return (Expand-Token $entry.Value $Manifest)
}

# The _POSIX entries are alternates of a canonical name, not variables of their
# own, so restoring iterates the canonical names only.
function Get-ManifestEnvNames {
    param([object]$Manifest)
    return @($Manifest.env.PSObject.Properties.Name | Where-Object { $_ -notmatch '_POSIX\z' })
}

function Get-UserTempRoots {
    $profileDir = [Environment]::GetFolderPath('UserProfile')
    $key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment')
    if (-not $key) { throw 'user environment registry key is missing' }
    try {
        $temps = @((Join-Path $profileDir 'AppData\Local\Temp'), (Join-Path ([Environment]::GetFolderPath('Windows')) 'Temp'), [IO.Path]::GetTempPath())
        $temps += @('TEMP', 'TMP' | ForEach-Object { [string]$key.GetValue($_, '', [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames) } | Where-Object { $_ } | ForEach-Object { $_ -ireplace '%USERPROFILE%', $profileDir })
        return @($temps | ForEach-Object { [IO.Path]::GetFullPath([Environment]::ExpandEnvironmentVariables($_)).TrimEnd('\', '/') + '\' } | Select-Object -Unique)
    } finally { $key.Close() }
}

function Test-UserEnvWrite {
    param([string]$Path)
    if (-not $IsWindows) { return $true }
    $profile = [Environment]::GetFolderPath('UserProfile')
    if (-not $profile -or -not $env:USERPROFILE -or [IO.Path]::GetFullPath($env:USERPROFILE).TrimEnd('\', '/') -ine [IO.Path]::GetFullPath($profile).TrimEnd('\', '/')) {
        Write-Host 'left user environment unchanged: USERPROFILE differs from the running user profile'
        return $false
    }
    if ($Path) {
        $full = [IO.Path]::GetFullPath($Path).TrimEnd('\', '/') + '\'
        foreach ($root in Get-UserTempRoots) {
            if ($full.StartsWith($root, [StringComparison]::OrdinalIgnoreCase)) {
                Write-Host ('left user PATH unchanged: ' + $Path + ' is inside the temp folder')
                return $false
            }
        }
    }
    return $true
}

# Every write in these scripts goes through the two functions below, which leave a
# file alone when it already holds the bytes (global rule changeOnlyWhatChanged): a
# rerun then changes nothing, timestamps stay put and a restore reports what it
# really changed. Each returns $true only when it wrote.
function Set-FileBytes {
    param([string]$Path, [byte[]]$Bytes)
    if ((Test-Path -LiteralPath $Path -PathType Leaf) -and [System.Linq.Enumerable]::SequenceEqual([byte[]][System.IO.File]::ReadAllBytes($Path), $Bytes)) { return $false }
    [System.IO.File]::WriteAllBytes($Path, $Bytes)
    return $true
}

function Copy-FileIfChanged {
    param([string]$Source, [string]$Destination)
    return Set-FileBytes -Path $Destination -Bytes ([System.IO.File]::ReadAllBytes($Source))
}

# Codex prints one row per plugin, "<name>@<marketplace>  installed, enabled  ...";
# the ids installed for the signed-in account are what verify compares
# with manifest.codexPlugins.remote. Returns $null when codex is not on PATH.
function Get-CodexInstalledPlugins {
    if (-not (Get-Command 'codex' -ErrorAction SilentlyContinue)) { return $null }
    $list = & codex plugin list 2>&1 | Out-String
    return ,@([regex]::Matches($list, '(?m)^(\S+@\S+)\s+installed') | ForEach-Object { $_.Groups[1].Value })
}

# The registered task, or nothing once Task Scheduler answers that it has none by that name. A refused or
# failed read is thrown, since it says nothing about the task. The ScheduledTasks functions do not inherit
# a script's error preference, so each call names Stop.
function Get-RegisteredTask([string]$TaskName, [string]$TaskPath) {
    try { return Get-ScheduledTask -TaskName $TaskName -TaskPath $TaskPath -ErrorAction Stop }
    catch {
        if ($_.FullyQualifiedErrorId -like 'CmdletizationQuery_NotFound*') { return }
        throw ('Task Scheduler did not say whether ' + $TaskName + ' is registered: ' + $_.Exception.Message)
    }
}

# A task that is switched off, or has a trigger that is, keeps its definition and does not start.
function Test-TaskEnabled($Task) {
    return [string]$Task.State -ne 'Disabled' -and -not @($Task.Triggers | Where-Object { $_.Enabled -eq $false }).Count
}

function Write-Info { param([string]$m) Write-Host ('  ' + $m) }
function Write-Ok   { param([string]$m) Write-Host ('[ OK ] ' + $m) -ForegroundColor Green }
function Write-Fail { param([string]$m) Write-Host ('[FAIL] ' + $m) -ForegroundColor Red }
function Write-Skip { param([string]$m) Write-Host ('[SKIP] ' + $m) -ForegroundColor DarkGray }
function Write-Step { param([string]$m) Write-Host (''); Write-Host ('=== ' + $m) -ForegroundColor Cyan }

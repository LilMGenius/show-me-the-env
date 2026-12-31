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

function Get-UserEnvironmentValue([string]$Name) { [Environment]::GetEnvironmentVariable($Name, 'User') }
function Set-UserEnvironmentValue([string]$Name, [string]$Value) { [Environment]::SetEnvironmentVariable($Name, $Value, 'User') }

# PATH persistence is the one restore step with no mechanism shared by the three
# platforms: Windows keeps a User environment scope, POSIX keeps it in a shell rc
# file. Both shapes live here so bootstrap makes one call and manifest.pathEntries
# stays the only list. Returns the expanded entries so a caller can report them.
function Add-PathEntries {
    param([object]$Manifest)
    $entries = @($Manifest.pathEntries | ForEach-Object { Expand-Token $_ $Manifest })
    if ($IsWindows -and (Test-UserEnvWrite)) {
        foreach ($entry in $entries) { if (-not (Test-UserEnvWrite -Path $entry)) { return $entries } }
        $current = @(((Get-UserEnvironmentValue 'Path') -split ';') | Where-Object { $_ })
        # Only retire release directories belonging to this installer, never unrelated PATH entries.
        $proxyHome = Get-CliProxyHome $Manifest
        $storedProxyHome = Get-UserEnvironmentValue 'CLI_PROXY_API_HOME'
        $retired = @($current | Where-Object { $storedProxyHome -and $storedProxyHome.TrimEnd('\', '/') -ieq $proxyHome.TrimEnd('\', '/') -and $_.TrimEnd('\', '/') -match '[\\/]CLIProxyAPI_[0-9.]+_windows_(amd64|aarch64)$' -and $_.TrimEnd('\', '/') -ne $proxyHome.TrimEnd('\', '/') })
        $current = @($current | Where-Object { $retired -notcontains $_ })
        $normalized = @($current | ForEach-Object { $_.TrimEnd('\', '/') })
        $add = @($entries | Where-Object { $normalized -notcontains $_.TrimEnd('\', '/') -and (Test-UserEnvWrite -Path $_) })
        if ($add.Count -gt 0 -or $retired.Count -gt 0) {
            Set-UserEnvironmentValue 'Path' (($add + $current) -join ';')
        }
    } elseif (-not $IsWindows) {
        # One marker line makes the append idempotent without parsing the rc file.
        $marker = '# ' + (Get-ProductManifest).name + ' path entries'
        $block = @('', $marker) + @($entries | ForEach-Object { 'export PATH="' + $_ + ':$PATH"' })
        foreach ($rc in @('.zshrc', '.bashrc')) {
            $rcPath = Join-Path (Get-LocalHome) $rc
            if (-not (Test-Path $rcPath)) { continue }
            if ((Get-Content -LiteralPath $rcPath -Raw -Encoding UTF8) -like ('*' + $marker + '*')) { continue }
            Add-Content -LiteralPath $rcPath -Value ($block -join "`n") -Encoding UTF8
        }
    }
    $sep = [IO.Path]::PathSeparator
    foreach ($e in $entries) {
        if (($env:PATH -split $sep) -notcontains $e) { $env:PATH = $e + $sep + $env:PATH }
    }
    return $entries
}

# A home path is spelled many ways across config formats: JSON escapes the
# separator once (\\) and shell-in-JSON escapes it twice (\\\\), posix tools use /,
# some writers emit //, and casing varies (Codex lowercases project keys, VS Code
# lowercases only the drive letter). Enumerating those spellings by hand is what
# leaked the username before, so every spelling is DERIVED from this machine's
# home instead: {separator} x {casing}. Add a machine, get its spellings free.
$script:HomeSeparators = @(
    @{ Id = 'BS4'; Sep = '\\\\' },   # "\\\\" - a backslash inside a JSON-encoded shell string
    @{ Id = 'BS2'; Sep = '\\' },     # "\\"   - a backslash inside JSON
    @{ Id = 'FS2'; Sep = '//' },   # "//"   - doubled forward slash
    @{ Id = 'BS';  Sep = '\' },     # "\"    - native Windows
    @{ Id = 'FS';  Sep = '/' }     # "/"    - posix / URI style
)

# Lower-drive keeps the path body intact and lowercases only a leading "X:".
function ConvertTo-LowerDrive {
    param([string]$Path)
    if ($Path -match '^[A-Za-z]:') { return $Path.Substring(0, 2).ToLower() + $Path.Substring(2) }
    return $Path
}

$script:HomeCasings = @(
    @{ Id = '';    Apply = { param($s) $s } },
    @{ Id = 'LC';  Apply = { param($s) $s.ToLower() } },
    @{ Id = 'LCD'; Apply = { param($s) ConvertTo-LowerDrive $s } }
)

# Every (separator, casing) pair, longest spelling first so that a longer variant
# is never shadowed by a prefix of itself. Keep every token for restore even
# when two spellings collapse to the same string on the destination.
function Get-HomeTokenMap {
    $h = Get-LocalHome
    $canonical = if ($h -match '\\') { '\' } else { '/' }
    $map = @()
    foreach ($sep in $script:HomeSeparators) {
        foreach ($case in $script:HomeCasings) {
            $value = & $case.Apply ($h.Replace($canonical, $sep.Sep))
            $suffix = @($sep.Id, $case.Id) | Where-Object { $_ }
            $map += @{ Token = '{{HOME' + (($suffix | ForEach-Object { '_' + $_ }) -join '') + '}}'; Value = $value }
        }
    }
    return @($map | Sort-Object { - $_.Value.Length })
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

# SetEnvironmentVariable at User scope broadcasts a settings change to every window
# and takes seconds, so it runs only when the stored value differs.
function Set-UserEnv {
    param([string]$Name, [string]$Value)
    if ($IsWindows -and (Test-UserEnvWrite) -and (Get-UserEnvironmentValue $Name) -ne $Value) { Set-UserEnvironmentValue $Name $Value }
    Set-Item -Path ('Env:' + $Name) -Value $Value
}

# Codex prints one row per plugin, "<name>@<marketplace>  installed, enabled  ...";
# the ids installed for the signed-in account are what verify compares
# with manifest.codexPlugins.remote. Returns $null when codex is not on PATH.
function Get-CodexInstalledPlugins {
    if (-not (Get-Command 'codex' -ErrorAction SilentlyContinue)) { return $null }
    $list = & codex plugin list 2>&1 | Out-String
    return ,@([regex]::Matches($list, '(?m)^(\S+@\S+)\s+installed') | ForEach-Object { $_.Groups[1].Value })
}

# Turns the portable {{HOME*}} tokens a profile holds back into this machine's home paths.
function ConvertFrom-Portable {
    param([string]$Text)
    $sb = [System.Text.StringBuilder]::new($Text)
    foreach ($e in Get-HomeTokenMap) { [void]$sb.Replace($e.Token, $e.Value) }
    return $sb.ToString()
}

# A cli-proxy-api payload override that sets max_tokens exists to lift the
# Responses->Claude translator default its match names. A value at or below that
# default caps every reply instead: a verification run once left max_tokens 24
# there, and every Codex turn on the routed Claude models, a bare hello included,
# ended incomplete/max_output_tokens. Returns one message per offending cap.
function Get-CpaOutputCapViolations {
    param([string]$Yaml)
    $section = [regex]::Match($Yaml, '(?ms)^payload:[^\n]*\n(.*?)(?=^\S|\z)')
    if (-not $section.Success) { return @() }
    $defaults = @([regex]::Matches($section.Groups[1].Value, '"max_tokens"\s*:\s*(\d+)') | ForEach-Object { [long]$_.Groups[1].Value })
    if ($defaults.Count -eq 0) { return @() }
    $floor = ($defaults | Measure-Object -Maximum).Maximum
    return @([regex]::Matches($section.Groups[1].Value, '(?m)^\s+max_tokens:\s*(\d+)\s*$') |
        ForEach-Object { [long]$_.Groups[1].Value } |
        Where-Object { $_ -le $floor } |
        ForEach-Object { 'payload override max_tokens ' + $_ + ' does not exceed the matched default ' + $floor })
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

# Asks the cli-proxy-api adapter about the service it may run here (scripts/cli-proxy-service.mjs), with
# the home the profile names, since that is where the adapter finds the config and a release folder.
function Invoke-CpaService([string]$Action, $Manifest) {
    $had = $env:CLI_PROXY_API_HOME
    $named = Get-CliProxyHome $Manifest
    try {
        if ($named) { $env:CLI_PROXY_API_HOME = $named }
        $answer = (& node (Join-Path $PSScriptRoot 'cli-proxy-service.mjs') $Action | Out-String).Trim()
        $code = $LASTEXITCODE
    } finally { $env:CLI_PROXY_API_HOME = $had }
    if (-not $answer) { throw ('the cli-proxy-api adapter did not answer ' + $Action + ' (exit ' + $code + ')') }
    $answer = $answer | ConvertFrom-Json
    if ($code -ne 0) { throw ('cli-proxy-api ' + $Action + ' failed: ' + $answer.error) }
    return $answer
}

# The profile text with its cli-proxy-api pin at Version and every other byte kept.
function Set-CpaPin([string]$Text, [string]$Version) {
    $pin = [regex]::Match($Text, '("id":\s*"cli-proxy-api",\s*"version":\s*)"([^"]+)"')
    if (-not $pin.Success) { throw 'The profile has no cli-proxy-api pin to move' }
    return $Text.Remove($pin.Index, $pin.Length).Insert($pin.Index, $pin.Groups[1].Value + (ConvertTo-Json $Version))
}

# A proxy every client routes through must survive unplugging and run without a time limit.
function Test-ServicePower {
    param($Settings, $Service)
    return ($Settings.DisallowStartIfOnBatteries -eq (-not $Service.runOnBattery) -and $Settings.StopIfGoingOnBatteries -eq (-not $Service.runOnBattery) -and $Settings.ExecutionTimeLimit -eq $Service.executionTimeLimit)
}
# A command resolves to the first copy on PATH, so a global npm package whose command another install
# answers first is a copy nothing runs: updating it reports success while the running copy stays old
# (2026-12-06: `codex` ran the standalone installer's 0.174.0 while npm kept @openai/codex 0.169.0).
# Returns one row per declared command whose first resolution is neither the npm prefix's shim nor a
# folder in $UpdatedDirs, the installs the same update run keeps current (bun's global bin, the
# OpenCodex Desktop runtime).
function Get-ShadowedNpmCommands {
    param([string[]]$Names, [string[]]$UpdatedDirs = @())
    $norm = { param($p) [IO.Path]::GetFullPath($p).TrimEnd('\', '/') }
    $prefix = (& npm prefix -g).Trim()
    $modules = Join-Path $prefix 'node_modules'
    $kept = @(& $norm $(if ($IsWindows) { $prefix } else { Join-Path $prefix 'bin' })) + @($UpdatedDirs | Where-Object { $_ } | ForEach-Object { & $norm $_ })
    foreach ($name in $Names) {
        $pkgJson = Join-Path $modules (Join-Path $name 'package.json')
        if (-not (Test-Path -LiteralPath $pkgJson)) { continue }
        $bin = (Get-Content -LiteralPath $pkgJson -Raw | ConvertFrom-Json).PSObject.Properties['bin']
        $cmds = if (-not $bin) { @() } elseif ($bin.Value -is [string]) { @(($name -split '/')[-1]) } else { @($bin.Value.PSObject.Properties.Name) }
        foreach ($cmd in $cmds) {
            $first = Get-Command $cmd -CommandType Application, ExternalScript -All -ErrorAction SilentlyContinue | Select-Object -First 1
            if (-not $first) { continue }
            $dir = & $norm (Split-Path -Parent $first.Source)
            if ($kept -inotcontains $dir) { [pscustomobject]@{ Package = $name; Command = $cmd; Runs = $first.Source } }
        }
    }
}

# Install folders an npm update run keeps current besides npm's own prefix: when the profile gives
# the OpenCodex runtime to the desktop app, its folder.
function Get-UpdatedInstallDirs {
    param($Manifest)
    $desktopOcx = if ($IsWindows) { Join-Path $env:ProgramFiles 'OpenCodex\ocx.exe' }
    $openCodex = $Manifest.PSObject.Properties['opencodex']
    if ($openCodex -and $openCodex.Value.desktopOwnsRuntime -and $desktopOcx -and (Test-Path -LiteralPath $desktopOcx)) { Split-Path -Parent $desktopOcx }
}

function Write-Info { param([string]$m) Write-Host ('  ' + $m) }
function Write-Ok   { param([string]$m) Write-Host ('[ OK ] ' + $m) -ForegroundColor Green }
function Write-Fail { param([string]$m) Write-Host ('[FAIL] ' + $m) -ForegroundColor Red }
function Write-Skip { param([string]$m) Write-Host ('[SKIP] ' + $m) -ForegroundColor DarkGray }
function Write-Step { param([string]$m) Write-Host (''); Write-Host ('=== ' + $m) -ForegroundColor Cyan }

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

# Which update route reaches each tool the profile pins, and the folder each adapter's winget package
# installs into, read from the tool adapters by update-routes.mjs and kept for the run. The release the
# CliProxyApi scope updates is passed as covered.
function Get-UpdateRoutes {
    if ($script:updateRoutes) { return $script:updateRoutes }
    $json = & node (Join-Path $PSScriptRoot 'update-routes.mjs') --data-root (Get-DataRoot) --covered 'cli-proxy-api' | Out-String
    if ($LASTEXITCODE -ne 0) { throw 'update-routes.mjs could not read the tool adapters' }
    $script:updateRoutes = $json | ConvertFrom-Json
    return $script:updateRoutes
}
$script:updateRoutes = $null

# Sparse profiles are valid. Read optional profile lists through their properties so StrictMode
# cannot turn an omitted section into a failed maintenance scope.
function Get-ProfileValue([string]$Name) {
    $property = $manifest.PSObject.Properties[$Name]
    if ($property) { return $property.Value }
    return $null
}

function Get-ProfileItems([string]$Name) {
    $value = Get-ProfileValue $Name
    if ($null -eq $value) { return @() }
    return @($value)
}

# This script's process and every process that started it, which no holder stop may end.
function Get-OwnProcessIds {
    $parents = @{}
    Get-CimInstance Win32_Process | ForEach-Object { $parents[[int]$_.ProcessId] = [int]$_.ParentProcessId }
    $own = [Collections.Generic.List[int]]::new()
    $id = [int]$PID
    while ($parents.ContainsKey($id) -and -not $own.Contains($id)) { $own.Add($id); $id = $parents[$id] }
    return , $own.ToArray()
}

function Get-FolderHolders([string]$Folder) {
    $prefix = $Folder.TrimEnd('\') + '\'
    @(Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith($prefix, 'OrdinalIgnoreCase') })
}

# The agenv tasks a holder belongs to, kept so each is started again once the update that ended it is
# done: a task whose only trigger is logon otherwise stays down (measured 2026-12-10: ending every process
# under the Node folder ended agenv-hook-watch, and an hour later a plugin upgrade removed the versions
# open Codex sessions ran, with nothing left to restore them). A holder belongs to a task when it is the
# process Task Scheduler started for a running task named with the product's prefix, or one that process
# started (Schedule.Service GetRunningTasks, hidden tasks included, names each task's process).
$script:stoppedTasks = [Collections.Generic.List[string]]::new()
function Register-HolderTasks($Holders) {
    if (-not $IsWindows -or -not @($Holders).Count) { return }
    $prefix = (Get-ProductManifest).taskPrefix
    $service = New-Object -ComObject Schedule.Service
    $service.Connect()
    $engines = @{}
    foreach ($t in @($service.GetRunningTasks(1))) { if ($t.Name -like ($prefix + '*')) { $engines[[int]$t.EnginePID] = [string]$t.Path } }
    if (-not $engines.Count) { return }
    $parents = @{}
    Get-CimInstance Win32_Process | ForEach-Object { $parents[[int]$_.ProcessId] = [int]$_.ParentProcessId }
    foreach ($h in @($Holders)) {
        $seen = [Collections.Generic.HashSet[int]]::new()
        for ($id = [int]$h.ProcessId; $seen.Add($id); $id = $parents[$id]) {
            if ($engines.ContainsKey($id) -and -not $script:stoppedTasks.Contains($engines[$id])) { $script:stoppedTasks.Add($engines[$id]) }
            if (-not $parents.ContainsKey($id)) { break }
        }
    }
}

# Starts each kept task that is not running now; returns the tasks it could not start, with the cause.
function Restart-HolderTasks {
    $failed = @()
    foreach ($path in @($script:stoppedTasks)) {
        $name = Split-Path -Leaf $path
        $folder = $path.Substring(0, $path.Length - $name.Length)
        $task = Get-ScheduledTask -TaskPath $folder -TaskName $name -ErrorAction SilentlyContinue
        if (-not ($task -and $task.State -eq 'Running')) {
            try { Start-ScheduledTask -TaskPath $folder -TaskName $name; Write-Host "  started $path again" }
            catch { $failed += $path + ': ' + $_.Exception.Message; continue }
        }
        $null = $script:stoppedTasks.Remove($path)
    }
    return $failed
}

# Windows frees an ended process's files a moment later; the 10 s the CPA restart launcher gives an
# ended listener covers it here too.
function Stop-FolderHolders($Holders, [string]$Folder, [int[]]$Own) {
    Register-HolderTasks $Holders
    foreach ($h in $Holders) {
        Write-Output "  ending PID $($h.ProcessId) $($h.ExecutablePath)"
        Stop-Process -Id $h.ProcessId -Force -ErrorAction SilentlyContinue
    }
    for ($i = 0; $i -lt 40 -and @(Get-FolderHolders $Folder | Where-Object { $Own -notcontains [int]$_.ProcessId }).Count; $i++) { Start-Sleep -Milliseconds 250 }
}

# The packages winget would upgrade from one source, read from its table. The line of dashes opens the
# table; ids and versions hold no spaces, so each row is read from its end (id, installed version, which
# a < or > word may lead, available version) whatever language the header is in. What a carriage
# return overwrote is dropped, and a line that is not a row comes back as a note.
function Read-WingetUpgrades([string]$Source) {
    $lines = @(& winget upgrade --source $Source --accept-source-agreements --disable-interactivity 2>&1 | ForEach-Object { ("$_" -split [char]13)[-1].Trim() })
    if ($LASTEXITCODE -ne 0) { throw ('winget upgrade --source ' + $Source + ' exited ' + $LASTEXITCODE + ': ' + @($lines | Where-Object { $_ })[-1]) }
    $rows = [Collections.Generic.List[object]]::new()
    $notes = [Collections.Generic.List[string]]::new()
    $table = $false
    foreach ($line in $lines) {
        if ($line -match '^-{8,}$') { $table = $true; continue }
        if (-not $table -or -not $line) { continue }
        $words = @($line -split '\s+')
        $at = $words.Count - 2
        if ($at -ge 2 -and $words[$at - 1] -match '^[<>]$') { $at-- }
        $id = if ($at -ge 1) { $words[$at - 1] } else { '' }
        if ($words.Count -ge 3 -and $words[-1] -match '\d' -and $id -match '^[A-Za-z0-9][\w.+-]*\.[\w.+-]+$') {
            $rows.Add([pscustomobject]@{ Id = $id; Version = ($words[$at..($words.Count - 2)] -join ' '); Available = $words[-1]; Source = $Source; Tool = $null })
        } else { $notes.Add($line) }
    }
    return [pscustomobject]@{ Rows = $rows.ToArray(); Notes = $notes.ToArray() }
}

# Whether winget lists the package as installed, as agenv load asks before it counts a winget entry
# present (src/profiles/lists.mjs).
function Test-WingetTracks([string]$Id, [string]$Source) {
    $text = & winget list --id $Id --exact --source $Source --accept-source-agreements --disable-interactivity 2>&1 | Out-String
    return $LASTEXITCODE -eq 0 -and $text -match ('(?m)(^|\s)' + [regex]::Escape($Id) + '(\s|$)')
}

# Every profile-selected package winget tracks, upgraded one at a time, so processes holding
# a package's install folder are ended right before its own installer runs: an installer that finds its
# files held aborts (measured 2026-12-10, Git.Git 2.56.1.2: "Please terminate those processes and
# retry", after the holders ended at the start of the run had come back). The folder of a package comes
# from the adapter whose route names it, so a package no adapter names is upgraded without that check.
# A version winget cannot read is not compared, since updating it would reinstall it on every run; its
# count is in winget's own note. A pinned tool whose route is a winget package winget does not track (a
# vendor installer run by hand, which winget upgrade --all never sees) gets that package installed over
# it. What winget still lists afterwards is what this run did not upgrade, whatever an installer's exit
# code said, so each such package fails the scope by name.
Invoke-Scope 'Winget' {
    if (-not $IsWindows) { return }
    $packageLists = Get-ProfileValue 'packageLists'
    $wingetList = if ($packageLists) { $packageLists.PSObject.Properties['wingetPackages'] } else { $null }
    $toolPins = @(Get-ProfileItems 'tools')
    if (-not $wingetList -and -not $toolPins.Count) { Write-Output 'winget: no packages selected by this profile'; return }
    $routes = Get-UpdateRoutes
    $folders = @{}
    $adapters = @{}
    foreach ($p in @($routes.packages)) {
        $sourceProperty = $p.PSObject.Properties['source']
        $packageSource = if ($sourceProperty -and $sourceProperty.Value) { [string]$sourceProperty.Value } else { 'winget' }
        $key = $packageSource + ':' + [string]$p.package
        $adapters[$key] = $p.adapter
        if ($p.root) { $folders[$key] = $p.root }
    }
    # Installed software is not an update target by itself. The profile's winget list and
    # tool adapters' selected routes are the only owners that authorize an update here.
    $selected = [Collections.Generic.List[object]]::new()
    $selectedKeys = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    foreach ($spec in $(if ($wingetList) { @($wingetList.Value) } else { @() })) {
        $value = [string]$spec
        $colon = $value.IndexOf(':')
        $source = if ($colon -gt 0) { $value.Substring(0, $colon) } else { 'winget' }
        $id = if ($colon -gt 0) { $value.Substring($colon + 1) } else { $value }
        if ($id -and $selectedKeys.Add($source + ':' + $id)) { $selected.Add([pscustomobject]@{ Id = $id; Source = $source; Tool = $null }) }
    }
    foreach ($t in @($routes.tools | Where-Object { $_.route -eq 'winget' })) {
        if (-not $t.package) { continue }
        $source = if ($t.source) { [string]$t.source } else { 'winget' }
        if ($selectedKeys.Add($source + ':' + [string]$t.package)) { $selected.Add([pscustomobject]@{ Id = [string]$t.package; Source = $source; Tool = $t.id }) }
    }
    if (-not $selected.Count) { Write-Output 'winget: no packages selected by this profile'; return }
    if (-not (Get-Command winget -ErrorAction SilentlyContinue)) { throw 'winget is not on PATH; it comes with App Installer from the Microsoft Store' }
    $sources = @($selected | ForEach-Object Source | Select-Object -Unique)
    $pending = [Collections.Generic.List[object]]::new()
    $available = [Collections.Generic.List[object]]::new()
    foreach ($source in $sources) {
        $listing = Read-WingetUpgrades $source
        foreach ($row in $listing.Rows) {
            $available.Add($row)
            if ($selectedKeys.Contains([string]$row.Source + ':' + [string]$row.Id)) { $pending.Add($row) }
        }
    }
    foreach ($t in @($routes.tools | Where-Object { $_.route -eq 'winget' })) {
        $source = if ($t.source) { [string]$t.source } else { 'winget' }
        if (@($pending | Where-Object { $_.Id -eq $t.package -and $_.Source -eq $source }).Count -or (Test-WingetTracks $t.package $source)) { continue }
        $alternate = @($available | Where-Object { $adapters[[string]$_.Source + ':' + [string]$_.Id] -eq $t.id -and $t.root -and $folders[[string]$_.Source + ':' + [string]$_.Id] -eq $t.root })
        if ($alternate.Count) {
            Write-Output "$($t.package): $($alternate.Id -join ', ') already owns the detected $($t.id) installation; updating that package"
            foreach ($row in $alternate) {
                $null = $selectedKeys.Add([string]$row.Source + ':' + [string]$row.Id)
                if (-not @($pending | Where-Object { $_.Id -eq $row.Id -and $_.Source -eq $row.Source }).Count) { $pending.Add($row) }
            }
            continue
        }
        $pending.Add([pscustomobject]@{ Id = $t.package; Version = $t.version; Available = 'newest'; Source = $source; Tool = $t.id })
        if ($t.root) { $folders[$source + ':' + [string]$t.package] = $t.root }
    }
    if (-not $pending.Count) { Write-Output 'winget: no selected packages have an available update'; return }
    . (Join-Path $PSScriptRoot 'winget-operation.ps1')
    $own = Get-OwnProcessIds
    $failed = [Collections.Generic.List[string]]::new()
    $handedOff = [Collections.Generic.List[string]]::new()
    $attempts = @{}
    $changed = $false
    foreach ($item in $pending) {
        $verb = if ($item.Tool) { 'install' } else { 'upgrade' }
        Write-Output ("$($item.Id) installed=$($item.Version) available=$($item.Available) source=$($item.Source)" + $(if ($item.Tool) { " ($($item.Tool) runs a copy winget does not track; Apply installs the package over it)" } else { '' }))
        $folder = $folders[[string]$item.Source + ':' + [string]$item.Id]
        $holders = if ($folder) { @(Get-FolderHolders $folder) } else { @() }
        $mine = @($holders | Where-Object { $own -contains [int]$_.ProcessId })
        $others = @($holders | Where-Object { $own -notcontains [int]$_.ProcessId })
        foreach ($h in $others) { Write-Output "  held by PID $($h.ProcessId) $($h.ExecutablePath)" }
        if ($mine.Count) { Write-Output "  its folder $folder holds the PowerShell running this script" }
        if ($Mode -ne 'Apply') { continue }
        if ($mine.Count) {
            if ($HandOff) {
                Add-Content -LiteralPath $HandOff -Value (@($item.Id, $item.Source, $folder, $verb) -join [char]9) -Encoding utf8
                Write-Output "  handed to the caller for winget $verb once this PowerShell has exited"
                $handedOff.Add($item.Id)
            } else {
                $failed.Add("$($item.Id): its folder holds the PowerShell running maintain.ps1; once no PowerShell 7 runs, run winget $verb --id $($item.Id) --exact --source $($item.Source) from Windows PowerShell or cmd")
            }
            continue
        }
        if ($others.Count) {
            if ($folder -match '\\WindowsApps\\') { Write-Output '  an MSIX package: its processes are left running, since the terminal this run prints to can be one of them' }
            elseif ($StopHolders) { Stop-FolderHolders $others $folder $own }
            else { $failed.Add("$($item.Id): held by PID $(($others | ForEach-Object { $_.ProcessId }) -join ', '); close them, or rerun with -StopHolders"); continue }
        }
        $result = Invoke-WingetOperation $verb $item.Id $item.Source
        $attempts[$item.Id] = 'winget ' + $verb + ' exited ' + $result.ExitCode + $(if ($result.LastLine) { ': ' + $result.LastLine } else { '' })
        if ($result.Retried -and $result.ExitCode -ne 0) { $failed.Add("$($item.Id): " + $result.LastLine) }
        $changed = $true
        # A task ended for this package starts again on what it just installed.
        foreach ($f in @(Restart-HolderTasks)) { $failed.Add('agenv task ' + $f) }
    }
    if ($changed) {
        # A new terminal reads PATH from the registry; an installer above may have changed it, and the scopes after this one start what it installed.
        $env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User')
        $script:updateRoutes = $null
        $still = @(foreach ($source in $sources) { (Read-WingetUpgrades $source).Rows | Where-Object { $selectedKeys.Contains([string]$_.Source + ':' + [string]$_.Id) } })
        foreach ($item in $pending) {
            if ($handedOff.Contains($item.Id) -or @($failed | Where-Object { $_.StartsWith($item.Id + ':') }).Count) { continue }
            $attempt = if ($attempts.ContainsKey($item.Id)) { ' (' + $attempts[$item.Id] + ')' } else { '' }
            if ($item.Tool) {
                if (-not (Test-WingetTracks $item.Id $item.Source)) { $failed.Add("$($item.Id): installed over $($item.Tool), but winget still does not list it" + $attempt) }
            } elseif (@($still | Where-Object { $_.Id -eq $item.Id -and $_.Source -eq $item.Source }).Count) {
                $failed.Add("$($item.Id): winget still lists $($item.Version) with $($item.Available) available" + $attempt)
            }
        }
    }
    if ($failed.Count) { throw ($failed -join '; ') }
}

# Every tool the profile pins and the route that updates it (update-routes.mjs). A route whose manager
# updates in place to what it offers (Homebrew, apt, snap) runs here; winget, npm and plugin routes run in
# their scopes. Missing tools are reported for load. Detection failures and installed tools that need
# an update without an available route fail the scope.
Invoke-Scope 'Tools' {
    $routes = Get-UpdateRoutes
    $failed = [Collections.Generic.List[string]]::new()
    foreach ($f in @($routes.failures)) { if (-not @($routes.tools | Where-Object { $_.id -eq $f.id }).Count) { Write-Output ($f.id + ': ' + $f.message); $failed.Add($f.id) } }
    foreach ($t in @($routes.tools)) {
        $line = $t.id + ' ' + $(if ($t.version) { $t.version } else { '-' }) + ' pin=' + $t.pin + ' route=' + $t.route
        switch ($t.route) {
            'winget' { Write-Output ($line + ' (' + $t.package + ', Winget scope)') }
            'npm' { Write-Output ($line + ' (Npm scope)') }
            'plugin' { Write-Output ($line + ' (Plugins scope)') }
            'covered' { Write-Output ($line + ' (its own scope)') }
            'self' { Write-Output ($line + ': ' + $t.reason) }
            'absent' {
                $detectionFailures = @($routes.failures | Where-Object id -eq $t.id)
                if ($detectionFailures.Count) {
                    foreach ($failure in $detectionFailures) { Write-Output ($t.id + ': ' + $failure.message) }
                    $failed.Add($t.id)
                } else {
                    Write-Output ($line + ': ' + $t.reason)
                }
            }
            'command' {
                Write-Output ($line + ': ' + (@($t.steps | ForEach-Object { $_.run -join ' ' }) -join '; '))
                if ($Mode -ne 'Apply') { break }
                foreach ($s in @($t.steps)) {
                    $saved = @{}
                    if ($s.env) { foreach ($p in $s.env.PSObject.Properties) { $saved[$p.Name] = [Environment]::GetEnvironmentVariable($p.Name); [Environment]::SetEnvironmentVariable($p.Name, [string]$p.Value) } }
                    $rest = @($s.run | Select-Object -Skip 1)
                    & $s.run[0] @rest
                    $code = $LASTEXITCODE
                    foreach ($k in $saved.Keys) { [Environment]::SetEnvironmentVariable($k, $saved[$k]) }
                    if ($code -ne 0) { $failed.Add($t.id + ': ' + ($s.run -join ' ') + ' exited ' + $code); break }
                }
            }
            default {
                Write-Output ($line + ': ' + $t.reason)
                $have = $null
                $pin = $null
                if ($t.route -ne 'none' -or
                    -not [version]::TryParse($t.version, [ref]$have) -or
                    -not [version]::TryParse($t.pin, [ref]$pin) -or
                    $have -lt $pin -or
                    @($routes.failures | Where-Object id -eq $t.id).Count) { $failed.Add($t.id) }
                else { Write-Output '  the detected version already meets the profile pin' }
            }
        }
    }
    if ($failed.Count) { throw ('no route here updates ' + ($failed -join ', ') + '; each reason is above') }
}

if ($Scope -eq 'PackageManagers') {
    Invoke-Scope 'PackageManagers' {
        $ocx = if ($IsWindows) { Join-Path $env:ProgramFiles 'OpenCodex\ocx.exe' }
        if ($ocx -and (Test-Path -LiteralPath $ocx -PathType Leaf)) {
            $check = & $ocx update --desktop --check --json | ConvertFrom-Json
            if ($LASTEXITCODE -ne 0) { throw 'OpenCodex desktop update check failed' }
            if ($Mode -eq 'Apply' -and $check.outcome -ne 'up-to-date') {
                $update = Start-Process $ocx -ArgumentList 'update', '--desktop' -Verb RunAs -WindowStyle Hidden -Wait -PassThru
                if ($update.ExitCode -ne 0) { throw 'OpenCodex desktop update failed' }
                $check = & $ocx update --desktop --check --json | ConvertFrom-Json
                if ($LASTEXITCODE -ne 0 -or $check.outcome -ne 'up-to-date') { throw 'OpenCodex desktop did not reach the publisher version' }
            }
            Write-Output "opencodex desktop: $($check.installedVersion) ($($check.outcome))"
        }
        $npmLatest = & npm view npm version
        if ($LASTEXITCODE -ne 0 -or $npmLatest -notmatch '^\d+\.\d+\.\d+$') { throw 'Cannot resolve npm latest' }
        $npmVersion = & npm --version
        if ($LASTEXITCODE -ne 0) { throw 'Cannot read npm version' }
        Write-Output "npm installed=$npmVersion latest=$npmLatest"
        if ($Mode -eq 'Apply' -and $npmVersion -ne $npmLatest) {
            $node = (Get-Command node -CommandType Application | Select-Object -First 1).Source
            $nodeDir = Split-Path $node
            if ($IsWindows) {
                $npmCli = Join-Path $nodeDir 'node_modules/npm/bin/npm-cli.js'
                $update = Start-Process $node -ArgumentList ('"{0}" install -g npm@{1} --ignore-scripts --prefix "{2}"' -f $npmCli, $npmLatest, $nodeDir) -Verb RunAs -WindowStyle Hidden -Wait -PassThru
                if ($update.ExitCode -ne 0) { throw 'Bundled npm update failed' }
            } else {
                & npm install -g "npm@$npmLatest" --ignore-scripts --prefix (Split-Path $nodeDir)
                if ($LASTEXITCODE -ne 0) { throw 'Bundled npm update failed' }
            }
            if ((& npm --version) -ne $npmLatest -or $LASTEXITCODE -ne 0) { throw 'npm did not reach the publisher version on PATH' }
        }
        if (Get-Command bun -ErrorAction SilentlyContinue) {
            if ($Mode -eq 'Apply') {
                & bun upgrade
                if ($LASTEXITCODE -ne 0) { throw 'bun upgrade failed; on Windows a Bun older than 1.5.0 cannot update itself from PowerShell 7 (oven-sh/bun#49334), so install 1.5.0 or later once with Bun''s own install script' }
            }
            Write-Output "bun: $(& bun --version)"
            if ($LASTEXITCODE -ne 0) { throw 'Cannot read Bun version' }
        }
    }
}

Invoke-Scope 'Npm' {
    $npmSpecs = @(Get-ProfileItems 'npmGlobals')
    $routes = Get-UpdateRoutes
    $toolNpmNames = [Collections.Generic.List[string]]::new()
    $toolNpmMap = @{}
    $npmRouteRows = $routes.PSObject.Properties['npmPackages']
    if ($npmRouteRows) {
        foreach ($t in @($routes.tools | Where-Object { $_.route -eq 'npm' })) {
            foreach ($owned in @($npmRouteRows.Value | Where-Object { $_.tool -eq $t.id })) {
                if ($owned.package -and -not $toolNpmMap.ContainsKey([string]$owned.package)) {
                    $toolNpmMap[[string]$owned.package] = $t.id
                    $toolNpmNames.Add([string]$owned.package)
                }
            }
        }
    }
    if (-not $npmSpecs.Count -and -not $toolNpmNames.Count) { Write-Output 'npm: no global packages selected by this profile'; return }
    # npm owns discovery and installation: https://docs.npmjs.com/cli/commands/npm-view
    $installedJson = & npm ls -g --depth=0 --json 2>$null | Out-String
    if ($LASTEXITCODE -ne 0) { throw 'npm inventory failed' }
    $installed = ($installedJson | ConvertFrom-Json).dependencies
    $modules = & npm root -g
    if ($LASTEXITCODE -ne 0 -or -not $modules) { throw 'npm global root lookup failed' }
    $npmVersion = & npm --version
    if ($LASTEXITCODE -ne 0) { throw 'Cannot read npm version' }
    # Windows cannot replace an executable a process holds: one held binary failed a whole `npm update -g`
    # with EBUSY (2026-11-22, a language server's daemon). Holders are stopped, except a CLI hosting live
    # agent sessions, whose update waits for the person to close them.
    $sessionHosts = @('@openai/codex', 'opencode-ai')
    $processes = if ($IsWindows) { @(Get-CimInstance Win32_Process | Where-Object ExecutablePath) } else { @() }
    function Get-Holders([string]$Dir) { @($processes | Where-Object { $_.ExecutablePath.StartsWith("$Dir\", 'OrdinalIgnoreCase') }) }
    # When the desktop app owns the OpenCodex runtime, its npm copy follows the desktop version, not npm latest;
    # an `ocx update` on a desktop install only prints advice, so the copy drifted (2.100.6 against 2.100.8).
    $desktopVersion = $null
    $desktopOcx = if ($IsWindows) { Join-Path $env:ProgramFiles 'OpenCodex\ocx.exe' }
    $openCodex = Get-ProfileValue 'opencodex'
    if ($openCodex -and $openCodex.desktopOwnsRuntime -and $desktopOcx -and (Test-Path -LiteralPath $desktopOcx)) {
        $desktopVersion = (& $desktopOcx update --desktop --check --json | ConvertFrom-Json).installedVersion
    }
    # Only top-level packages named by this profile are maintained; transitive and unrelated
    # global installs remain the package manager's concern.
    $listed = @($npmSpecs | ForEach-Object { $spec = [string]$_; $at = $spec.LastIndexOf('@'); if ($at -gt 0) { $spec.Substring(0, $at) } else { $spec } } | Select-Object -Unique)
    $names = @($listed) + @($toolNpmNames | Where-Object { $listed -notcontains $_ } | Select-Object -Unique)
    $failed = @()
    # A package whose command another install answers first is never updated here: the update would
    # report success on a copy nothing runs. The run fails naming both copies, since which one stays
    # is a person's call.
    $shadowed = @(Get-ShadowedNpmCommands -Names $names -UpdatedDirs @(Get-UpdatedInstallDirs $manifest))
    foreach ($row in $shadowed) {
        Write-Output "$($row.Package): command '$($row.Command)' runs $($row.Runs), not this npm copy; keep one copy (npm uninstall -g $($row.Package), or remove the other install)"
    }
    $shadowedNames = @($shadowed | ForEach-Object Package | Select-Object -Unique)
    $failed += $shadowedNames
    foreach ($name in $names) {
        if ($shadowedNames -contains $name) { continue }
        $spec = $npmSpecs | Where-Object { $candidate = [string]$_; $at = $candidate.LastIndexOf('@'); $at -gt 0 -and $candidate.Substring(0, $at) -eq $name } | Select-Object -First 1
        $entry = $installed.PSObject.Properties[$name]
        if (-not $entry) {
            Write-Output "$name missing from this npm tree; review the profile with agenv load"
            $failed += $name
            continue
        }
        $dependency = $entry.Value
        $latest = (& npm view $name dist-tags.latest --json --fetch-retries=0 --fetch-timeout=15000 | ConvertFrom-Json)
        if ($LASTEXITCODE -ne 0 -or $latest -notmatch '^\d+\.\d+\.\d+([+-].+)?$') { throw "Cannot resolve publisher version: $name" }
        # A profile can hold a package on one major when a consumer needs it there; the hold names its reason.
        $npmHolds = Get-ProfileValue 'npmHolds'
        $hold = if ($npmHolds) { $npmHolds.PSObject.Properties[$name] } else { $null }
        $target = if ($openCodex -and $name -eq $openCodex.package -and $desktopVersion) { $desktopVersion }
            elseif ($hold) { @(& npm view "$name@$($hold.Value.major)" version --json --fetch-retries=0 --fetch-timeout=15000 | ConvertFrom-Json)[-1] }
            else { $latest }
        $linked = $dependency.PSObject.Properties['resolved'] -and $dependency.resolved -like 'file:*'
        $profileSelected = [bool]$spec -or $toolNpmMap.ContainsKey($name)
        Write-Output "$name installed=$($dependency.version) latest=$latest target=$target sourceLinked=$([bool]$linked) listed=$profileSelected"
        if (-not $linked -and $dependency.version -ne $target) { Get-Holders (Join-Path $modules $name) | ForEach-Object { Write-Output "  held by PID $($_.ProcessId) $($_.ExecutablePath)" } }
        if ($Mode -eq 'Apply' -and -not $linked) {
            if ($dependency.version -ne $target) {
                $holders = @(Get-Holders (Join-Path $modules $name))
                if ($holders.Count -and $sessionHosts -contains $name -and -not $StopHolders) { Write-Output "$name held by session PID $($holders.ProcessId -join ', '); close them and rerun"; $failed += $name; continue }
                Register-HolderTasks $holders
                $holders | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
                $scriptPolicyArgs = @($npmVersion, "$name@$target")
                if ($name -eq 'show-me-the-env' -and $npmVersion -match '^(\d+)\.' -and [int]$Matches[1] -ge 12) {
                    $configured = & npm config get --global allow-scripts
                    if ($LASTEXITCODE -eq 0) { $scriptPolicyArgs += ($configured -join ',') }
                }
                $scriptPolicy = @(& node (Join-Path $PSScriptRoot 'npm-install.mjs') @scriptPolicyArgs)
                if ($LASTEXITCODE -ne 0) { throw 'Cannot resolve npm lifecycle policy' }
                & npm install -g "$name@$target" @scriptPolicy --fetch-retries=0 --fetch-timeout=30000
                if ($LASTEXITCODE -ne 0) { $failed += $name; continue }
                $actual = (& npm ls -g $name --depth=0 --json | ConvertFrom-Json).dependencies.$name.version
                if ($LASTEXITCODE -ne 0 -or $actual -ne $target) { Write-Output "Installed version mismatch: $name"; $failed += $name; continue }
            }
        }
    }
    # npm moves a package folder it cannot delete to .<name>-<random> and leaves it, with the held binary inside.
    # Windows keeps reporting a moved executable under the path it started from, so the holders are found
    # by the package folder the retired one came from.
    $retired = @(Get-ChildItem -LiteralPath $modules -Directory -Force -Filter '.*-*') + @(Get-ChildItem -LiteralPath $modules -Directory -Filter '@*' | ForEach-Object { Get-ChildItem -LiteralPath $_.FullName -Directory -Force -Filter '.*-*' })
    if ($Mode -eq 'Apply' -and $IsWindows) { $processes = @(Get-CimInstance Win32_Process | Where-Object ExecutablePath) }
    foreach ($folder in $retired) {
        if ($folder.Attributes -band [IO.FileAttributes]::ReparsePoint) { continue }
        if ($folder.Name -notmatch '^\.(.+)-[A-Za-z0-9]{8}$') { continue }
        $name = $Matches[1]
        $package = if ($folder.Parent.Name.StartsWith('@')) { "$($folder.Parent.Name)/$name" } else { $name }
        $retiredMeta = Join-Path $folder.FullName 'package.json'
        if (-not (Test-Path -LiteralPath $retiredMeta -PathType Leaf)) { continue }
        $metadata = Get-Content -LiteralPath $retiredMeta -Raw -Encoding UTF8 | ConvertFrom-Json -AsHashtable
        if ($names -notcontains $package -or $metadata['name'] -cne $package -or -not $installed.PSObject.Properties[$package]) { continue }
        Write-Output "retired npm folder: $($folder.FullName)"
        if ($Mode -ne 'Apply') { continue }
        $origin = Join-Path $folder.Parent.FullName $name
        $holders = @(Get-Holders $origin) + @(Get-Holders $folder.FullName)
        if ($holders.Count) {
            Write-Output "  cleanup pending while PID $($holders.ProcessId -join ', ') is still running; retry after it closes"
            $failed += $folder.Name
            continue
        }
        Remove-Item -LiteralPath $folder.FullName -Recurse -Force -ErrorAction SilentlyContinue
        if (Test-Path -LiteralPath $folder.FullName) { $failed += $folder.Name }
    }
    if ($failed) { throw "npm update failed: $($failed -join ', ')" }
}

if ($Scope -eq 'PackageManagers') {
    Invoke-Scope 'PackageManagers' {
        & node (Join-Path $PSScriptRoot 'maintain-packages.mjs') $Mode (Get-DataRoot) 'bunGlobals'
        if ($LASTEXITCODE -ne 0) { throw 'Bun global maintenance failed' }
        if (Get-Command bun -ErrorAction SilentlyContinue) {
            $rows = @(& bun pm -g untrusted 2>&1)
            if ($LASTEXITCODE -ne 0) { throw 'Cannot read Bun global lifecycle status' }
            $blocked = @($rows | Where-Object { "$_" -match '\[(preinstall|install|postinstall|prepare)\]' })
            Write-Output "bun blockedScripts=$($blocked.Count)"
            if ($Mode -eq 'Apply' -and $blocked.Count) {
                $blocked | Write-Output
                throw 'Bun has blocked lifecycle scripts; review trust in its global tree'
            }
        }
    }
}

Invoke-Scope 'Packages' {
    if (-not (Get-ProfileValue 'packageLists')) { return }
    & node (Join-Path $PSScriptRoot 'maintain-packages.mjs') $Mode (Get-DataRoot)
    if ($LASTEXITCODE -ne 0) { throw 'package maintenance failed; see the list errors above' }
}

# The plugins and skill packages the profile names, through each host's own commands. Claude Code
# refreshes the profile's marketplaces and updates each enabled plugin installed from one. Codex refreshes
# each Git marketplace the profile follows (codexPlugins.followBranch) and adds its enabled plugins again,
# the refresh docs/MAINTENANCE.md describes; any other Git marketplace stays where its pin keeps it. Skill
# packages update through the profile's own skillInstall.update command.
Invoke-Scope 'Plugins' {
    $failed = [Collections.Generic.List[string]]::new()
    $claude = $manifest.PSObject.Properties['claudePlugins']
    if ($claude -and $claude.Value.PSObject.Properties['marketplaces']) {
        $markets = @($claude.Value.marketplaces.PSObject.Properties | ForEach-Object { $_.Name })
        $listed = if ($claude.Value.PSObject.Properties['enabled']) { @($claude.Value.enabled) } else { @() }
        $enabled = @($listed | Where-Object { $markets -contains ($_ -split '@')[-1] })
        if ($markets.Count -and -not (Get-Command claude -ErrorAction SilentlyContinue)) { $failed.Add('claudePlugins: claude is not on PATH') }
        elseif ($markets.Count) {
            $marketJson = & claude plugin marketplace list --json | Out-String
            if ($LASTEXITCODE -ne 0) { throw 'claude plugin marketplace list --json failed' }
            $registered = @($marketJson | ConvertFrom-Json | ForEach-Object name)
            $installedJson = & claude plugin list --json | Out-String
            if ($LASTEXITCODE -ne 0) { throw 'claude plugin list --json failed' }
            $installed = @($installedJson | ConvertFrom-Json)
            foreach ($m in $markets) {
                if ($registered -notcontains $m) { $failed.Add("claude marketplace ${m}: registration is missing; review agenv load"); continue }
                Write-Output ('claude marketplace ' + $m + ': claude plugin marketplace update ' + $m)
                if ($Mode -ne 'Apply') { continue }
                & claude plugin marketplace update $m
                if ($LASTEXITCODE -ne 0) { $failed.Add('claude marketplace ' + $m + ': claude plugin marketplace update exited ' + $LASTEXITCODE) }
            }
            foreach ($id in $enabled) {
                $have = @($installed | Where-Object { $_.id -eq $id })
                if (-not $have.Count) { $failed.Add("claude plugin ${id}: not installed; review agenv load"); continue }
                Write-Output ('claude plugin ' + $id + ' ' + $have[0].version + ': claude plugin update ' + $id)
                if ($Mode -ne 'Apply') { continue }
                & claude plugin update $id
                if ($LASTEXITCODE -ne 0) { $failed.Add('claude plugin ' + $id + ': claude plugin update exited ' + $LASTEXITCODE) }
            }
        }
    }
    $lazyCodexJson = & node (Join-Path $PSScriptRoot 'maintain-lazycodex.mjs') $Mode (Get-DataRoot) | Out-String
    if ($LASTEXITCODE -ne 0) { throw 'Could not read LazyCodex maintenance state' }
    $lazyCodex = $lazyCodexJson | ConvertFrom-Json -AsHashtable
    $lazyCodex['lines'] | Write-Output
    if ($lazyCodex['failed']) { $failed.Add('LazyCodex: refresh failed (see the detail above)') }

    $codex = $manifest.PSObject.Properties['codexPlugins']
    if ($codex -and $codex.Value.PSObject.Properties['marketplaces']) {
        $follow = if ($codex.Value.PSObject.Properties['followBranch']) { @($codex.Value.followBranch.PSObject.Properties | ForEach-Object { $_.Name }) } else { @() }
        $listed = if ($codex.Value.PSObject.Properties['enabled']) { @($codex.Value.enabled) } else { @() }
        # A Git marketplace is one the profile names by a repository address; a bundled or built-in one comes with Codex.
        $git = @($codex.Value.marketplaces.PSObject.Properties | Where-Object { [string]$_.Value -match '^(https?|ssh|git)://|^git@|\.git$' })
        if ($git.Count -and -not (Get-Command codex -ErrorAction SilentlyContinue)) { $failed.Add('codexPlugins: codex is not on PATH') }
        else {
            $codexHome = if ($env:CODEX_HOME) { $env:CODEX_HOME } else { Join-Path (Get-LocalHome) '.codex' }
            $configPath = Join-Path $codexHome 'config.toml'
            $config = if (Test-Path -LiteralPath $configPath -PathType Leaf) { Get-Content -LiteralPath $configPath -Raw -Encoding UTF8 } else { '' }
            $marketTypes = @{}
            foreach ($block in [regex]::Matches($config, '(?ms)^\s*\[marketplaces\."?([^"\]]+)"?\][^\S\r\n]*\r?\n((?:(?!^\s*\[).)*)')) {
                $type = [regex]::Match($block.Groups[2].Value, '(?m)^\s*source_type\s*=\s*["'']([^"'']+)["'']')
                $marketTypes[$block.Groups[1].Value] = $type.Groups[1].Value
            }
            foreach ($m in $git) {
                if ($m.Name -eq $lazyCodex['marketplace']) { continue }
                if ($follow -notcontains $m.Name) { Write-Output ('codex marketplace ' + $m.Name + ': not in codexPlugins.followBranch, so its pin decides its version'); continue }
                if ($marketTypes[$m.Name] -ne 'git') {
                    $found = if ($marketTypes.ContainsKey($m.Name)) { "registered as $($marketTypes[$m.Name])" } else { 'registration is missing' }
                    $failed.Add("codex marketplace $($m.Name): $found; review agenv load before updating")
                    continue
                }
                $plugins = @($listed | Where-Object { $_.EndsWith('@' + $m.Name) })
                Write-Output ('codex marketplace ' + $m.Name + ': codex plugin marketplace upgrade ' + $m.Name + $(if ($plugins.Count) { ', then codex plugin add ' + ($plugins -join ', ') } else { '' }))
                if ($Mode -ne 'Apply') { continue }
                & codex plugin marketplace upgrade $m.Name
                if ($LASTEXITCODE -ne 0) { $failed.Add('codex marketplace ' + $m.Name + ': codex plugin marketplace upgrade exited ' + $LASTEXITCODE); continue }
                foreach ($p in $plugins) {
                    & codex plugin add $p
                    if ($LASTEXITCODE -ne 0) { $failed.Add('codex plugin ' + $p + ': codex plugin add exited ' + $LASTEXITCODE) }
                }
            }
        }
    }
    $skills = $manifest.PSObject.Properties['skillPackages']
    if ($skills -and @($skills.Value).Count) {
        $label = 'skillPackages (' + @($skills.Value).Count + ' listed)'
        $install = $manifest.PSObject.Properties['skillInstall']
        $command = if ($install -and $install.Value.PSObject.Properties['update']) { [string]$install.Value.update } else { '' }
        if (-not $command) { $failed.Add($label + ': the profile names no skillInstall.update command') }
        else {
            Write-Output ($label + ': ' + $command)
            $lock = Join-Path (Get-LocalHome) '.agents/.skill-lock.json'
            $tracked = if (Test-Path -LiteralPath $lock -PathType Leaf) { (Get-Content -LiteralPath $lock -Raw -Encoding UTF8 | ConvertFrom-Json -AsHashtable)['skills'] }
            if (-not $tracked -or -not $tracked.Count) { $failed.Add($label + ': no packages in the global skills lock; review agenv load') }
            elseif ($Mode -eq 'Apply') {
                $words = @($command -split '\s+' | Where-Object { $_ })
                $rest = @($words | Select-Object -Skip 1)
                & $words[0] @rest
                if ($LASTEXITCODE -ne 0) { $failed.Add($label + ': ' + $command + ' exited ' + $LASTEXITCODE) }
            }
        }
    }
    if ($failed.Count) { throw ($failed -join '; ') }
}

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

Invoke-Scope 'CliProxyApi' {
    $proxy = $manifest.PSObject.Properties['cliProxyApi']
    if (-not $proxy -or -not $proxy.Value) { Write-Output 'cli-proxy-api: the profile does not select it'; return }
    # A service the adapter runs is updated in the adapter's own folder; the release folder and the
    # launcher below belong to a machine whose entry starts that launcher.
    $state = Invoke-CpaService 'state' $manifest
    if ($state.owner -eq 'adapter') {
        if ($Mode -eq 'Audit') {
            Write-Output "cli-proxy-api latest=$((Invoke-CpaService 'latest' $manifest).version) selected=$($state.version), run by its adapter"
            $state.problems | ForEach-Object { Write-Output ('  ' + $_ + '; Apply repairs it') }
            return
        }
        $updated = Invoke-CpaService 'update' $manifest
        $manifestPath = Join-Path (Get-DataRoot) 'manifest.json'
        $text = [IO.File]::ReadAllText($manifestPath)
        $moved = Set-CpaPin $text $updated.version
        if ($moved -ne $text) { [IO.File]::WriteAllText($manifestPath, $moved) }
        & (Join-Path $PSScriptRoot 'repair-service.ps1')
        Write-Output ('cli-proxy-api ' + $updated.version + ' starts at the next sign-in or restart; the running process keeps its version until then.')
        return
    }
    $activeHome = Get-CliProxyHome $manifest
    $activeConfig = if ($activeHome) { Join-Path $activeHome 'config.yaml' }
    $hasActiveConfig = $activeConfig -and (Test-Path -LiteralPath $activeConfig -PathType Leaf)
    $os = if ($IsWindows) { 'windows' } elseif ($IsMacOS) { 'darwin' } else { 'linux' }
    $arch = switch ([Runtime.InteropServices.RuntimeInformation]::OSArchitecture) { 'X64' { 'amd64' } 'Arm64' { 'aarch64' } default { throw 'Unsupported architecture' } }
    $localHome = Get-LocalHome
    if (-not $hasActiveConfig) {
        # A configuration can also be provisioned directly in the destination release.
        $preconfigured = Get-ChildItem -LiteralPath $localHome -Directory -Filter "CLIProxyAPI_*_${os}_$arch" |
            Where-Object { Test-Path -LiteralPath (Join-Path $_.FullName 'config.yaml') -PathType Leaf } |
            Select-Object -First 1
        if (-not $preconfigured) { return }
    }
    # GitHub Releases API owns platform assets and SHA256 digest; never accept a missing digest.
    # https://docs.github.com/rest/releases/assets
    $repo = ([uri]$manifest.cliProxyApi.repo).AbsolutePath.Trim('/')
    # An anonymous read shares GitHub's 60-an-hour address limit with every other tool on the machine, so a
    # signed-in gh (or a token in the environment) reads it under the account's limit instead (measured
    # 2026-12-13: 403 rate limit exceeded with 0 of 60 left while gh had 4,839 of 5,000).
    $token = @($env:GH_TOKEN, $env:GITHUB_TOKEN) | Where-Object { $_ } | Select-Object -First 1
    if (-not $token -and (Get-Command gh -ErrorAction SilentlyContinue)) { $token = @(& gh auth token 2>$null) | Where-Object { $_ -match '^\S+$' } | Select-Object -First 1 }
    $headers = if ($token) { @{ Authorization = "Bearer $token" } } else { @{} }
    $release = Invoke-RestMethod -Uri "https://api.github.com/repos/$repo/releases/latest" -Headers $headers -TimeoutSec 20
    $version = $release.tag_name -replace '^v', ''
    if ($version -notmatch '^\d+\.\d+\.\d+$') { throw 'Unexpected stable release tag' }
    $destination = Join-Path $localHome "CLIProxyAPI_${version}_${os}_${arch}"
    $config = Join-Path $destination 'config.yaml'
    if (-not $hasActiveConfig -and -not (Test-Path -LiteralPath $config -PathType Leaf)) { return }
    $extension = if ($IsWindows) { 'zip' } else { 'tar.gz' }
    $name = "CLIProxyAPI_${version}_${os}_${arch}.$extension"
    $asset = @($release.assets | Where-Object name -eq $name)
    if ($asset.Count -ne 1 -or $asset[0].digest -notmatch '^sha256:[a-fA-F0-9]{64}$') { throw 'Require one platform asset with publisher SHA256 digest' }
    $binaryName = if ($IsWindows) { 'cli-proxy-api.exe' } else { 'cli-proxy-api' }
    Write-Output "cli-proxy-api latest=$version activeHome=$activeHome pin=$(@($manifest.tools | Where-Object id -eq 'cli-proxy-api')[0].version)"
    if ($Mode -eq 'Audit') {
        $service = (Get-ProductManifest).tasks.cliProxyApi
        if ($IsWindows) {
            $task = Get-ScheduledTask -TaskPath $service.taskPath | Where-Object TaskName -eq $service.taskName
            if ($task) { $task.Actions | Select-Object Execute, Arguments }
            else { Write-Output ('CLIProxyAPI task is missing: ' + $service.taskName + '; Apply runs the service repair after updating.') }
        }
        return
    }
    $binary = Join-Path $destination $binaryName
    & {
        $stage = Join-Path ([IO.Path]::GetTempPath()) ('agenv-' + [guid]::NewGuid())
        New-Item -ItemType Directory -Path $stage | Out-Null
        $archive = Join-Path $stage $name
        Invoke-WebRequest -Uri $asset[0].browser_download_url -OutFile $archive -TimeoutSec 60
        if ((Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash -ine $asset[0].digest.Substring(7)) { throw 'Release SHA256 mismatch' }
        $unpacked = Join-Path $stage 'unpacked'
        New-Item -ItemType Directory -Path $unpacked | Out-Null
        if ($IsWindows) { Expand-Archive -LiteralPath $archive -DestinationPath $unpacked }
        else { & tar -xzf $archive -C $unpacked; if ($LASTEXITCODE -ne 0) { throw 'Archive extraction failed' } }
        $publishedBinary = Join-Path $unpacked $binaryName
        if (Test-Path -LiteralPath $binary) {
            if ((Get-FileHash -LiteralPath $binary).Hash -ne (Get-FileHash -LiteralPath $publishedBinary).Hash) { throw 'Existing executable differs from verified publisher archive' }
        } else {
            New-Item -ItemType Directory -Path $destination -Force | Out-Null
            Copy-Item -LiteralPath $publishedBinary -Destination $binary
            if (-not $IsWindows) { & chmod +x $binary; if ($LASTEXITCODE -ne 0) { throw 'Executable permission failed' } }
        }
        Write-Output 'PASS: archive publisher SHA256 and installed executable bytes'
    }
    $banner = (& $binary -h 2>&1 | Out-String)
    if ($banner -notmatch ('Version:\s*' + [regex]::Escape($version) + '\b')) { throw 'Executable version differs from release' }
    if (-not (Test-Path -LiteralPath $config)) {
        Copy-Item -LiteralPath $activeConfig -Destination $config
    }
    # Keep the active process until the user can release requests; replacing a path is not a restart.
    # repair-service.ps1 starts the task from the profile's CLI_PROXY_API_HOME, which names the release
    # folder, so this scope still moves that home and the pin together; both writes leave once the
    # release folder gives way to the adapter's version pointer.
    $manifestPath = Join-Path (Get-DataRoot) 'manifest.json'
    $text = [IO.File]::ReadAllText($manifestPath)
    $homeKey = if ($IsWindows) { 'CLI_PROXY_API_HOME' } else { 'CLI_PROXY_API_HOME_POSIX' }
    $homeWas = [regex]::Match($text, '("' + $homeKey + '":\s*)"([^"]+)"')
    if (-not $homeWas.Success) { throw 'The profile has no cli-proxy-api home to move' }
    $text = Set-CpaPin $text $version
    $homeWas = [regex]::Match($text, '("' + $homeKey + '":\s*)"([^"]+)"')
    $text = $text.Remove($homeWas.Index, $homeWas.Length).Insert($homeWas.Index, $homeWas.Groups[1].Value + (ConvertTo-Json ('{HOME}/' + (Split-Path -Leaf $destination))))
    if (-not $IsWindows) { $text = [regex]::Replace($text, '("CLI_PROXY_API_HOME":\s*"[^"]*CLIProxyAPI_)[0-9.]+(_)', '${1}' + $version + '${2}') }
    # In-place write keeps a hardlinked manifest linked.
    if ($text -ne [IO.File]::ReadAllText($manifestPath)) { [IO.File]::WriteAllText($manifestPath, $text) }
    if ($IsWindows) { & (Join-Path $PSScriptRoot 'repair-service.ps1') }
    else {
        $env:CLI_PROXY_API_HOME = $destination
        Write-Output "Activation pending: persist CLI_PROXY_API_HOME=$destination in the login environment and reconcile the platform service manager before restarting."
    }
    Write-Output 'Installation reconciled. Existing processes retain their binary until a controlled restart; old releases are retained for rollback.'
}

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

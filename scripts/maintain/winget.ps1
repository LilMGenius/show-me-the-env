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
# present (src/list-winget.mjs).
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
function Update-WingetPackages([string]$Mode, [switch]$StopHolders, [string]$HandOff) {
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
    . (Join-Path $PSScriptRoot '../winget-operation.ps1')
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
        Clear-UpdateRoutes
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

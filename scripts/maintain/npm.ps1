# The global npm packages this profile names and those its pinned tools own, one at a time.
. (Join-Path $PSScriptRoot '../npm-globals.ps1')

function Update-NpmPackages([string]$Mode, [switch]$StopHolders, $Manifest) {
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
                $scriptPolicy = @(& node (Join-Path $PSScriptRoot '../npm-install.mjs') @scriptPolicyArgs)
                if ($LASTEXITCODE -ne 0) { throw 'Cannot resolve npm lifecycle policy' }
                & npm install -g "$name@$target" @scriptPolicy --fetch-retries=0 --fetch-timeout=30000
                if ($LASTEXITCODE -ne 0) { $failed += $name; continue }
                $actual = (& npm ls -g $name --depth=0 --json | ConvertFrom-Json).dependencies.$name.version
                if ($LASTEXITCODE -ne 0 -or $actual -ne $target) { Write-Output "Installed version mismatch: $name"; $failed += $name; continue }
            }
        }
    }
    # A retired folder keeps the held binary inside. Windows keeps reporting a moved executable under the path it started from, so the holders are found
    # by the package folder the retired one came from.
    $retired = @(Get-RetiredNpmFolders $modules)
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

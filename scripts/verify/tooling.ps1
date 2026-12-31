# The tools a new shell on this machine reaches: PATH, Node, the global npm packages, the route to opencodex and VS Code.
. (Join-Path $PSScriptRoot '../npm-globals.ps1')

function Get-TempPathEntries([string]$PathValue, [string[]]$TempRoots) {
    @($PathValue -split ';' | Where-Object { $_.Trim() } | Where-Object {
        $entry = [IO.Path]::GetFullPath([Environment]::ExpandEnvironmentVariables($_.Trim())).TrimEnd('\') + '\'
        @($TempRoots | Where-Object { $entry.StartsWith($_, [StringComparison]::OrdinalIgnoreCase) }).Count -gt 0
    })
}

function Test-ToolCommands([string[]]$ToolIds) {
    Write-Step 'Live tooling'
    if ($IsWindows) {
        # A folder in the temp directory on the user PATH is a test or sandbox run that wrote the
        # real registry; it outlives the folder and can shadow a real install (measured 2026-11-09:
        # nine such entries, one putting an old claude.exe ahead of the upgraded one). The temp
        # folder is the profile's and the registry's, which an overridden TEMP or USERPROFILE cannot move.
        $profileDir = [Environment]::GetFolderPath('UserProfile')
        $envKey = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment')
        $raw = { param($n) [string]$envKey.GetValue($n, '', [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames) -ireplace '%USERPROFILE%', $profileDir }
        $tempRoots = @(Get-UserTempRoots)
        $tempEntries = @(Get-TempPathEntries (& $raw 'Path') $tempRoots)
        $envKey.Close()
        Test-Check ($tempEntries.Count -eq 0) ('user PATH holds no temp folder (' + ($tempRoots -join ', ') + '); repair: remove each entry named below from HKCU\Environment Path')
        $tempEntries | ForEach-Object { Write-Info $_ }
    }
    foreach ($command in @{ codex = 'codex'; 'claude-code' = 'claude'; opencodex = 'ocx'; git = 'git' }.GetEnumerator() | Sort-Object Key) {
        if ($toolIds -contains $command.Key) {
            Test-Check ([bool](Get-Command $command.Value -ErrorAction SilentlyContinue)) ('on PATH: ' + $command.Value)
        }
    }
    $nodeRuns = $false
    if (Get-Command node -ErrorAction SilentlyContinue) {
        $nodeVersion = & node --version 2>$null
        $nodeRuns = $LASTEXITCODE -eq 0 -and "$nodeVersion" -match '^v\d+\.\d+\.\d+$'
    }
    Test-Check $nodeRuns 'Node executes from the verification runtime (local MCP prerequisite)'
}

function Test-NpmGlobals($Manifest) {
    $openCodex = ($Manifest.PSObject.Properties['opencodex'])?.Value
    Write-Step 'Live npm globals'
    $installed = @{}
    if (Get-Command npm -ErrorAction SilentlyContinue) {
        $deps = (npm ls -g --depth=0 --json 2>$null | ConvertFrom-Json).dependencies
        if ($deps) { $deps.PSObject.Properties | ForEach-Object { $installed[$_.Name] = $_.Value.version } }
    }
    foreach ($pkg in $manifest.npmGlobals) {
        $name = $pkg.Substring(0, $pkg.LastIndexOf('@'))
        $want = $pkg.Substring($pkg.LastIndexOf('@') + 1)
        Test-Check ($installed.ContainsKey($name) -and $installed[$name] -eq $want) ('npm -g version: ' + $name + '@' + $want)
    }
    # OpenCodex reads an unmarked route as a foreign gateway and never verifies Windows Start at Login,
    # so the reboot path it reports as at risk is checked here (scripts/opencodex-startup.ps1).
    if ($openCodex) {
        Write-Step 'Live opencodex reboot path'
        . (Join-Path $PSScriptRoot '../opencodex-startup.ps1')
        $ocxConfig = Get-OpenCodexConfigPath
        if (Test-Path -LiteralPath $ocxConfig) {
            $ocxText = [IO.File]::ReadAllText($ocxConfig)
            Test-Check ((Restore-OpenCodexRouteMarker -Text $ocxText -Port $openCodex.port) -ceq $ocxText) 'Codex route to opencodex carries its marker, so ocx credits its reboot protection; repair: maintain.ps1 -Scope OpenCodex -Mode Apply'
        }
        if ($IsWindows -and $openCodex.desktopOwnsRuntime) {
            $ocxLogin = Get-OpenCodexDesktopLogin -Executable $openCodex.desktopExecutable
            Test-Check ($ocxLogin.Registered -and $ocxLogin.TargetExists -and $ocxLogin.Enabled) 'OpenCodex Desktop starts at login and runs the proxy after a reboot; repair: Start at Login in the OpenCodex menu'
        }
    }
    # A second install of one tool drifts unseen: the command resolves to one copy while updates land in the other.
    if ($installed.Count) {
        $desktopOcx = if ($IsWindows) { Join-Path $env:ProgramFiles 'OpenCodex\ocx.exe' }
        if ($openCodex -and $openCodex.desktopOwnsRuntime -and $installed.ContainsKey($openCodex.package) -and $desktopOcx -and (Test-Path -LiteralPath $desktopOcx)) {
            $desktopVersion = ((& $desktopOcx --version) -split ' ')[-1]
            Test-Check ($installed[$openCodex.package] -eq $desktopVersion) ('opencodex npm copy matches the desktop runtime ' + $desktopVersion + '; repair: maintain.ps1 -Scope Npm -Mode Apply')
        }
        $shadowed = @(Get-ShadowedNpmCommands -Names @($installed.Keys) -UpdatedDirs @(Get-UpdatedInstallDirs $manifest))
        Test-Check ($shadowed.Count -eq 0) 'every command a global npm package declares runs that npm copy, or an install the same update keeps current; repair: keep one copy'
        $shadowed | ForEach-Object { Write-Info ('shadowed: ' + $_.Command + ' (' + $_.Package + ') runs ' + $_.Runs) }
        $modules = Join-Path (& npm prefix -g) 'node_modules'
        $retired = @(Get-RetiredNpmFolders $modules)
        Test-Check ($retired.Count -eq 0) 'no retired npm folder holding a stopped update; repair: maintain.ps1 -Scope Npm -Mode Apply'
        $retired | ForEach-Object { Write-Info ('retired: ' + $_.FullName) }
        # Two packages can publish one command name; uninstalling either deletes the shared shim
        # (2026-11-22: removing pyright deleted pyright-langserver, which basedpyright also ships).
        $binDir = if ($IsWindows) { & npm prefix -g } else { Join-Path (& npm prefix -g) 'bin' }
        $missingBins = @(foreach ($name in $installed.Keys) {
            $pkgJson = Join-Path $modules (Join-Path $name 'package.json')
            if (-not (Test-Path -LiteralPath $pkgJson)) { continue }
            $bin = (Get-Content -LiteralPath $pkgJson -Raw | ConvertFrom-Json).bin
            $cmds = if ($bin -is [string]) { @(($name -split '/')[-1]) } elseif ($bin) { @($bin.PSObject.Properties.Name) } else { @() }
            foreach ($cmd in $cmds) { if (-not (Test-Path -LiteralPath (Join-Path $binDir $cmd))) { "$name -> $cmd" } }
        })
        Test-Check ($missingBins.Count -eq 0) 'every command a global npm package declares has its shim; repair: npm install -g <package> again'
        $missingBins | ForEach-Object { Write-Info ('missing: ' + $_) }
    }
}

function Test-VSCodeExtensions($Manifest) {
    Write-Step 'Live VS Code extensions'
    if (Get-Command code -ErrorAction SilentlyContinue) {
        $haveExtensions = @(& code --list-extensions 2>$null | ForEach-Object { $_.ToLowerInvariant() })
        $missingExtensions = @($manifest.vscodeExtensions | Where-Object { $haveExtensions -notcontains $_ })
        $unlistedExtensions = @($haveExtensions | Where-Object { $manifest.vscodeExtensions -notcontains $_ })
        Test-Check ($missingExtensions.Count -eq 0) ('every listed VS Code extension is installed (' + @($manifest.vscodeExtensions).Count + ')')
        $missingExtensions | ForEach-Object { Write-Info ('missing: ' + $_) }
        Test-Check ($unlistedExtensions.Count -eq 0) 'every installed VS Code extension is listed in vscodeExtensions; repair: agenv save'
        $unlistedExtensions | ForEach-Object { Write-Info ('unlisted: ' + $_) }
    } else { Write-Skip 'VS Code extensions (VS Code not installed)' }
}

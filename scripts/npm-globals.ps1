# Copies of a global npm package that nothing runs, which an update has to report and verify has to find.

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

# npm moves a package folder it cannot delete to .<name>-<random> and leaves it.
function Get-RetiredNpmFolders([string]$Modules) {
    @(Get-ChildItem -LiteralPath $Modules -Directory -Force -Filter '.*-*') + @(Get-ChildItem -LiteralPath $Modules -Directory -Filter '@*' | ForEach-Object { Get-ChildItem -LiteralPath $_.FullName -Directory -Force -Filter '.*-*' })
}

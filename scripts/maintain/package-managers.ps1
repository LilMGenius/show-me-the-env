# The package managers themselves: the OpenCodex desktop app, npm and Bun, and then what Bun installed.

function Update-PackageManagers([string]$Mode) {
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

function Update-BunGlobals([string]$Mode) {
    & node (Join-Path $PSScriptRoot '../maintain-packages.mjs') $Mode (Get-DataRoot) 'bunGlobals'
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

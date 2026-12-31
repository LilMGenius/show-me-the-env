# cli-proxy-api at its latest release: in the adapter's own folder where the adapter runs it, else in a release folder of its own
# beside the one the profile names.
. (Join-Path $PSScriptRoot '../cli-proxy-service.ps1')

function Update-CliProxyApi([string]$Mode, $Manifest) {
    $proxy = $manifest.PSObject.Properties['cliProxyApi']
    if (-not $proxy -or -not $proxy.Value) { Write-Output 'cli-proxy-api: the profile does not select it'; return }
    # A service the adapter runs is updated in the adapter's own folder; the release folder and the
    # launcher below belong to a machine whose entry starts that launcher.
    $state = Invoke-CpaService 'state' $manifest
    if ($state.owner -eq 'adapter') { Update-AdapterCliProxyApi $Mode $Manifest $state; return }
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
    $release = Get-CpaLatestRelease $manifest.cliProxyApi.repo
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
            # Every task is listed and filtered: asked for one folder, Get-ScheduledTask answers a folder that holds no task with
            # an error, which would read as a scheduler that failed (src/commands/hook-watch-state.mjs).
            $task = Get-ScheduledTask -ErrorAction Stop | Where-Object { $_.TaskPath -eq $service.taskPath -and $_.TaskName -eq $service.taskName }
            if ($task) { $task.Actions | ForEach-Object { Write-Output ('  ' + $service.taskName + ' starts ' + $_.Execute + ' ' + $_.Arguments) } }
            else { Write-Output ('CLIProxyAPI task is missing: ' + $service.taskName + '; Apply runs the service repair after updating.') }
        }
        return
    }
    $binary = Join-Path $destination $binaryName
    Install-CpaRelease $asset[0] $binary
    $banner = (& $binary -h 2>&1 | Out-String)
    if ($banner -notmatch ('Version:\s*' + [regex]::Escape($version) + '\b')) { throw 'Executable version differs from release' }
    if (-not (Test-Path -LiteralPath $config)) {
        Copy-Item -LiteralPath $activeConfig -Destination $config
    }
    # Keep the active process until the user can release requests; replacing a path is not a restart.
    Move-CpaReleaseHome $version $destination
    if ($IsWindows) { & (Join-Path $PSScriptRoot '../repair-service.ps1') }
    else {
        $env:CLI_PROXY_API_HOME = $destination
        Write-Output "Activation pending: persist CLI_PROXY_API_HOME=$destination in the login environment and reconcile the platform service manager before restarting."
    }
    Write-Output 'Installation reconciled. Existing processes retain their binary until a controlled restart; old releases are retained for rollback.'
}

function Update-AdapterCliProxyApi([string]$Mode, $Manifest, $State) {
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
    & (Join-Path $PSScriptRoot '../repair-service.ps1')
    Write-Output ('cli-proxy-api ' + $updated.version + ' starts at the next sign-in or restart; the running process keeps its version until then.')
}

# GitHub Releases API owns platform assets and SHA256 digest; never accept a missing digest.
# https://docs.github.com/rest/releases/assets
function Get-CpaLatestRelease([string]$Url) {
    $repo = ([uri]$Url).AbsolutePath.Trim('/')
    # An anonymous read shares GitHub's 60-an-hour address limit with every other tool on the machine, so a
    # signed-in gh (or a token in the environment) reads it under the account's limit instead (measured
    # 2026-12-13: 403 rate limit exceeded with 0 of 60 left while gh had 4,839 of 5,000).
    $token = @($env:GH_TOKEN, $env:GITHUB_TOKEN) | Where-Object { $_ } | Select-Object -First 1
    if (-not $token -and (Get-Command gh -ErrorAction SilentlyContinue)) { $token = @(& gh auth token 2>$null) | Where-Object { $_ -match '^\S+$' } | Select-Object -First 1 }
    $headers = if ($token) { @{ Authorization = "Bearer $token" } } else { @{} }
    return Invoke-RestMethod -Uri "https://api.github.com/repos/$repo/releases/latest" -Headers $headers -TimeoutSec 20
}

function Install-CpaRelease($Asset, [string]$Binary) {
    $stage = Join-Path ([IO.Path]::GetTempPath()) ('agenv-' + [guid]::NewGuid())
    New-Item -ItemType Directory -Path $stage | Out-Null
    $archive = Join-Path $stage $asset.name
    Invoke-WebRequest -Uri $asset.browser_download_url -OutFile $archive -TimeoutSec 60
    if ((Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash -ine $asset.digest.Substring(7)) { throw 'Release SHA256 mismatch' }
    $unpacked = Join-Path $stage 'unpacked'
    New-Item -ItemType Directory -Path $unpacked | Out-Null
    if ($IsWindows) { Expand-Archive -LiteralPath $archive -DestinationPath $unpacked }
    else { & tar -xzf $archive -C $unpacked; if ($LASTEXITCODE -ne 0) { throw 'Archive extraction failed' } }
    $publishedBinary = Join-Path $unpacked (Split-Path -Leaf $binary)
    if (Test-Path -LiteralPath $binary) {
        if ((Get-FileHash -LiteralPath $binary).Hash -ne (Get-FileHash -LiteralPath $publishedBinary).Hash) { throw 'Existing executable differs from verified publisher archive' }
    } else {
        New-Item -ItemType Directory -Path (Split-Path -Parent $binary) -Force | Out-Null
        Copy-Item -LiteralPath $publishedBinary -Destination $binary
        if (-not $IsWindows) { & chmod +x $binary; if ($LASTEXITCODE -ne 0) { throw 'Executable permission failed' } }
    }
    Write-Output 'PASS: archive publisher SHA256 and installed executable bytes'
}

# repair-service.ps1 starts the task from the profile's CLI_PROXY_API_HOME, which names the release
# folder, so this scope still moves that home and the pin together; both writes leave once the
# release folder gives way to the adapter's version pointer.
function Move-CpaReleaseHome([string]$Version, [string]$Destination) {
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
}

# The profile text with its cli-proxy-api pin at Version and every other byte kept.
function Set-CpaPin([string]$Text, [string]$Version) {
    $pin = [regex]::Match($Text, '("id":\s*"cli-proxy-api",\s*"version":\s*)"([^"]+)"')
    if (-not $pin.Success) { throw 'The profile has no cli-proxy-api pin to move' }
    return $Text.Remove($pin.Index, $pin.Length).Insert($pin.Index, $pin.Groups[1].Value + (ConvertTo-Json $Version))
}

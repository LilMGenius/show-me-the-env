# Writes to the user's own environment, each refused by Test-UserEnvWrite (common.ps1) for another home or a temporary folder.

function Get-UserEnvironmentValue([string]$Name) { [Environment]::GetEnvironmentVariable($Name, 'User') }
function Set-UserEnvironmentValue([string]$Name, [string]$Value) { [Environment]::SetEnvironmentVariable($Name, $Value, 'User') }

# PATH persistence is the one restore step with no mechanism shared by the three
# platforms: Windows keeps a User environment scope, POSIX keeps it in a shell rc
# file. Both shapes live here so repair-service.ps1 makes one call and manifest.pathEntries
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

# SetEnvironmentVariable at User scope broadcasts a settings change to every window
# and takes seconds, so it runs only when the stored value differs.
function Set-UserEnv {
    param([string]$Name, [string]$Value)
    if ($IsWindows -and (Test-UserEnvWrite) -and (Get-UserEnvironmentValue $Name) -ne $Value) { Set-UserEnvironmentValue $Name $Value }
    Set-Item -Path ('Env:' + $Name) -Value $Value
}

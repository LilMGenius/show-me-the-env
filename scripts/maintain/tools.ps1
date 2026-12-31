# Every tool the profile pins and the route that updates it (update-routes.mjs). A route whose manager
# updates in place to what it offers (Homebrew, apt, snap) runs here; winget, npm and plugin routes run in
# their scopes. Missing tools are reported for load. Detection failures and installed tools that need
# an update without an available route fail the scope.
function Update-RoutedTools([string]$Mode) {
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

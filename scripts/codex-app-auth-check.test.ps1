$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'common.ps1')
. (Join-Path $PSScriptRoot 'codex-app-auth-check.ps1')

$plugin = 'example@openai-curated-remote'
$cases = @(
    @{ Name = 'successful read passes'; Reply = @{ AppId = 'example-app'; Succeeded = $true }; States = 'Pass' },
    @{ Name = 'UNAUTHORIZED asks to reconnect'; Reply = @{ AppId = 'example-app'; ErrorCode = 'UNAUTHORIZED' }; States = 'Reconnect' },
    @{ Name = 'tool HTTP 401 asks to reconnect'; Reply = @{ AppId = 'example-app'; StatusCode = 401 }; States = 'Reconnect' },
    @{ Name = 'a reauthentication request asks to reconnect'; Reply = @{ AppId = 'example-app'; ErrorMessage = 'Re-authentication is required.' }; States = 'Reconnect' },
    @{ Name = 'timeout is unverified even with a partial auth error'; Reply = @{ AppId = 'example-app'; TimedOut = $true; ErrorCode = 'UNAUTHORIZED' }; States = 'Unverified' },
    @{ Name = 'generic provider failure is not an auth diagnosis'; Reply = @{ AppId = 'example-app'; ErrorCode = 'SERVICE_UNAVAILABLE'; ErrorMessage = 'synthetic-private-diagnostic' }; States = 'Unverified' },
    @{ Name = 'an absent response is not proof of no apps'; Reply = $null; States = 'Unverified' },
    @{ Name = 'confirmed plugin without apps is skipped'; Reply = @{ NoApps = $true }; States = 'Skip' },
    @{ Name = 'a timeout cannot confirm there are no apps'; Reply = @{ NoApps = $true; TimedOut = $true }; States = 'Unverified' },
    @{ Name = 'a string cannot attest to a successful read'; Reply = @{ AppId = 'example-app'; Succeeded = 'true' }; States = 'Unverified' },
    @{ Name = 'each app gets its own result'; Reply = @(
        @{ AppId = 'example-app'; Succeeded = $true },
        @{ AppId = 'other-app'; ErrorCode = 'UNAUTHORIZED' }
    ); States = 'Pass,Reconnect' }
)

foreach ($case in $cases) {
    $results = @(Get-CodexAppAuthChecks -PluginId $plugin -Probe {
        param($id)
        if ($id -ne $plugin) { throw 'Unexpected plugin id' }
        $case.Reply
    })
    $actual = $results.State -join ','
    if ($actual -ne $case.States) { throw "$($case.Name): expected $($case.States), got $actual" }
    foreach ($result in $results) {
        if (($result.State -eq 'Reconnect') -ne ($result.Label -match '\breconnect\b')) {
            throw "$($case.Name): only explicit auth rejection should give reconnect guidance"
        }
        if ($result.Label -match 'synthetic-private-diagnostic') { throw 'Probe diagnostics must not be printed' }
    }
    if ($actual -eq 'Pass,Reconnect' -and ($results[0].Label -notmatch '\bexample-app\b' -or $results[1].Label -notmatch '\bother-app\b')) {
        throw 'The two app outcomes must identify the apps separately'
    }
    Write-Output ('PASS: ' + $case.Name)
}

$missing = Get-CodexAppAuthChecks -PluginId $plugin
if ($missing.State -ne 'Skip' -or $missing.Label -notmatch 'not verified') { throw 'No probe must be reported as unverified, not authenticated' }
Write-Output 'PASS: no probe is explicitly unverified and skipped'

$failed = Get-CodexAppAuthChecks -PluginId $plugin -Probe { throw 'synthetic-private-diagnostic' }
if ($failed.State -ne 'Unverified' -or $failed.Label -match 'synthetic-private-diagnostic') { throw 'A failed probe must be unverified without repeating the exception' }
Write-Output 'PASS: a probe error produces a redacted unverified result'

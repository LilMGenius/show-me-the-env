# A caller-supplied read-only probe takes an installed remote plugin ID. It owns app
# discovery, the deadline and extraction of tool-level evidence (not model/API login
# errors). Emit one dictionary per app with AppId and Succeeded, StatusCode, ErrorCode,
# ErrorMessage and/or TimedOut; omit fields that do not apply. Emit only @{ NoApps =
# $true } if discovery confirms there are no apps. Never return tool payloads.
function Get-CodexAppAuthChecks {
    param([Parameter(Mandatory)][string]$PluginId, [scriptblock]$Probe)

    $label = "codex app auth ($PluginId)"
    if (-not $Probe) {
        return [pscustomobject]@{ State = 'Skip'; Label = "${label}: not verified; no read-only probe configured" }
    }

    try {
        $ErrorActionPreference = 'Stop'
        $responses = @(& $Probe $PluginId 3>$null 4>$null 5>$null 6>$null)
    } catch {
        return [pscustomobject]@{ State = 'Unverified'; Label = "${label}: could not verify; read-only probe failed" }
    }
    if ($responses.Count -eq 0) {
        return [pscustomobject]@{ State = 'Unverified'; Label = "${label}: could not verify; read-only probe returned no evidence" }
    }
    if ($responses.Count -eq 1 -and $responses[0] -is [System.Collections.IDictionary] -and
        $responses[0].Count -eq 1 -and $true.Equals($responses[0]['NoApps'])) {
        return [pscustomobject]@{ State = 'Skip'; Label = "${label}: plugin has no apps" }
    }

    foreach ($response in $responses) {
        if ($response -isnot [System.Collections.IDictionary] -or $response['AppId'] -isnot [string] -or
            $response['AppId'] -notmatch '\A[A-Za-z0-9][A-Za-z0-9._:-]{0,127}\z' -or $response['NoApps']) {
            [pscustomobject]@{ State = 'Unverified'; Label = "${label}: could not verify; invalid read-only probe response" }
            continue
        }
        $appLabel = "$label / $($response['AppId'])"
        $code = [string]$response['ErrorCode']
        $message = [string]$response['ErrorMessage']
        $status = [string]$response['StatusCode']
        if ($true.Equals($response['TimedOut'])) {
            [pscustomobject]@{ State = 'Unverified'; Label = "${appLabel}: could not verify; read-only probe timed out" }
        } elseif ($status -eq '401' -or $code -in @('UNAUTHORIZED', 'REAUTH_REQUIRED', 'REAUTHENTICATION_REQUIRED') -or
            $message -match '^\s*(?:(?:please\s+)?re[- ]?authenticate\b|(?:re[- ]?authentication|authentication update) (?:is )?required\b|(?:this app )?requires? re[- ]?authentication\b)') {
            [pscustomobject]@{ State = 'Reconnect'; Label = "${appLabel}: authorization rejected; reconnect the app in ChatGPT settings and retry" }
        } elseif ($true.Equals($response['Succeeded']) -and -not ($code -or $message) -and (!$status -or $status -match '\A2[0-9]{2}\z')) {
            [pscustomobject]@{ State = 'Pass'; Label = "${appLabel}: read-only app call succeeded" }
        } else {
            [pscustomobject]@{ State = 'Unverified'; Label = "${appLabel}: could not verify; read-only call did not succeed or report an auth rejection" }
        }
    }
}

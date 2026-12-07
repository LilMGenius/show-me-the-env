# `codex plugin list` reports a remote plugin as installed after its app authorization at the
# provider has expired (measured 2026-11-19: Vercel was listed while ChatGPT's plugin screen
# asked for an authorization update), so the install check in verify.ps1 cannot see it. The only
# witness is a read-only tool call to the app. This file keeps the two halves apart:
# Invoke-CodexAppProbe collects one response per app (the only part that needs the account),
# and Get-CodexAppAuthVerdict / Get-CodexAppAuthFindings judge a response, so the judgement is
# testable with injected responses (codex-app-auth-check.test.ps1) and needs no account.
#
# A response carries Confirmed (a matching MCP tool returned successfully), Text (only an
# attributable tool error), ExitCode and TimedOut. Model prose and tool result data are not errors.
# Verdicts: pass, reconnect (the provider refused authorization), or unknown (no usable result).

$script:CodexAppReconnectPattern = '(?i)\bUNAUTHORI[SZ]ED\b|\b401\b|re-?auth(?:enticat|ori[sz])\w*|(?:authentication|authorization|auth)\s+(?:update\s+)?(?:is\s+)?(?:required|needed|expired)|(?:token|session|credential|authorization)s?\s+(?:has\s+|have\s+)?expired|needs?\s+(?:to\s+)?(?:re-?)?(?:connect|authenticate|sign\s*in)|sign\s*in\s+again|(?:re-?)?connect\s+(?:the\s+)?(?:app|plugin|account)'

function Get-CodexAppAuthVerdict {
    param([Parameter(Mandatory)] $Response)
    if ($Response.TimedOut) { return [pscustomobject]@{ Status = 'unknown'; Detail = 'no answer before the time limit' } }
    $text = ([string]$Response.Text).Trim()
    # A refusal is judged before the exit code: a client that fails on 401 still names the cause.
    if ($text -match $script:CodexAppReconnectPattern) { return [pscustomobject]@{ Status = 'reconnect'; Detail = $Matches[0] } }
    if ($Response.ExitCode -ne 0) { return [pscustomobject]@{ Status = 'unknown'; Detail = ('exit ' + $Response.ExitCode + ' without an authorization message') } }
    if ($Response.Confirmed) { return [pscustomobject]@{ Status = 'pass'; Detail = '' } }
    [pscustomobject]@{ Status = 'unknown'; Detail = 'no confirmed result from the requested app' }
}

function ConvertFrom-CodexAppProbeEvents {
    param([string]$PluginId, [string]$JsonLines, [int]$ExitCode)
    $app = [regex]::Escape(($PluginId -split '@', 2)[0].Replace('-', '_'))
    $calls = @(
        foreach ($line in ($JsonLines -split '\r?\n')) {
            if (-not $line.Trim()) { continue }
            try { $event = ConvertFrom-Json -InputObject $line -AsHashtable -ErrorAction Stop } catch { continue }
            if ($event.type -eq 'item.completed' -and $event.item.type -eq 'mcp_tool_call') { $event.item }
        }
    )
    $confirmed = $false
    $errorText = ''
    if ($calls.Count -eq 1 -and $calls[0].server -eq 'codex_apps' -and $calls[0].tool -match ('^' + $app + '_')) {
        $call = $calls[0]
        $errorText = [string]$call.error.message
        if ($call.result.isError -eq $true) {
            $errorText = @($call.result.content | Where-Object { $_.type -eq 'text' } | ForEach-Object { $_.text }) -join "`n"
        }
        $confirmed = $call.status -eq 'completed' -and $null -ne $call.result -and -not $call.error -and $call.result.isError -ne $true
    }
    [pscustomobject]@{ Text = $errorText; Confirmed = $confirmed; ExitCode = $ExitCode; TimedOut = $false }
}

# Responses maps a plugin id to its response. Returns one record per id: Id, Status, Detail, Guidance.
function Get-CodexAppAuthFindings {
    param([Parameter(Mandatory)] [System.Collections.IDictionary]$Responses)
    foreach ($id in $Responses.Keys) {
        $v = Get-CodexAppAuthVerdict -Response $Responses[$id]
        $guide = switch ($v.Status) {
            'reconnect' { 'authorization expired at the provider; reconnect it in the ChatGPT settings plugin screen (Update authorization / Reconnect), then run verify again' }
            'unknown' { 'could not be checked (' + $v.Detail + '); run verify again before trusting this app' }
            default { '' }
        }
        [pscustomobject]@{ Id = $id; Status = $v.Status; Detail = $v.Detail; Guidance = $guide }
    }
}

# Collects the response of one read-only call to the app behind a remote plugin. It runs a model
# through `codex exec`, so verify.ps1 asks for it only with -ProbeCodexApps. Never throws.
function Invoke-CodexAppProbe {
    param([Parameter(Mandatory)] [string]$PluginId, [int]$TimeoutSeconds = 120)
    $name = ($PluginId -split '@', 2)[0]
    if ($name -notmatch '^[a-zA-Z0-9_-]+$') { return [pscustomobject]@{ Confirmed = $false; ExitCode = 1; TimedOut = $false } }
    $prompt = "Call exactly one read-only tool of the $name app that only reads the signed-in identity or lists projects, never one that changes anything. Do not repeat any results."
    $out = $null
    try {
        $out = [System.IO.Path]::GetTempFileName()
        $p = Start-Process -FilePath 'codex' -ArgumentList @('exec', '--json', '--ephemeral', '--sandbox', 'read-only', '--skip-git-repo-check', ('"' + $prompt + '"')) -RedirectStandardOutput $out -RedirectStandardError ($out + '.err') -NoNewWindow -PassThru -ErrorAction Stop
        if (-not $p.WaitForExit($TimeoutSeconds * 1000)) {
            try { Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue } catch { $null = $_ }
            return [pscustomobject]@{ Confirmed = $false; ExitCode = $null; TimedOut = $true }
        }
        ConvertFrom-CodexAppProbeEvents -PluginId $PluginId -JsonLines (Get-Content -LiteralPath $out -Raw) -ExitCode $p.ExitCode
    } catch {
        [pscustomobject]@{ Confirmed = $false; ExitCode = 1; TimedOut = $false }
    } finally {
        if ($out) { Remove-Item -LiteralPath $out, ($out + '.err') -Force -ErrorAction SilentlyContinue }
    }
}

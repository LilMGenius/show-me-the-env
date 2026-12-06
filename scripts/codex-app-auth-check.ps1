# `codex plugin list` reports a remote plugin as installed after its app authorization at the
# provider has expired (measured 2026-11-19: Vercel was listed while ChatGPT's plugin screen
# asked for an authorization update), so the install check in verify.ps1 cannot see it. The only
# witness is a read-only tool call to the app. This file keeps the two halves apart:
# Invoke-CodexAppProbe collects one response per app (the only part that needs the account),
# and Get-CodexAppAuthVerdict / Get-CodexAppAuthFindings judge a response, so the judgement is
# testable with injected responses (codex-app-auth-check.test.ps1) and needs no account.
#
# A response is an object with Text (what the call printed), ExitCode and TimedOut.
# Verdicts: pass, reconnect (the provider refused the stored authorization), unknown (no answer
# to judge: a timeout, a crash, empty output). unknown never reads as pass and never as reconnect.

$script:CodexAppReconnectPattern = '(?i)\bUNAUTHORI[SZ]ED\b|\b401\b|re-?auth(?:enticat|ori[sz])\w*|(?:authentication|authorization|auth)\s+(?:update\s+)?(?:is\s+)?(?:required|needed|expired)|(?:token|session|credential|authorization)s?\s+(?:has\s+|have\s+)?expired|needs?\s+(?:to\s+)?(?:re-?)?(?:connect|authenticate|sign\s*in)|sign\s*in\s+again|(?:re-?)?connect\s+(?:the\s+)?(?:app|plugin|account)'

function Get-CodexAppAuthVerdict {
    param([Parameter(Mandatory)] $Response)
    if ($Response.TimedOut) { return [pscustomobject]@{ Status = 'unknown'; Detail = 'no answer before the time limit' } }
    $text = ([string]$Response.Text).Trim()
    # A refusal is judged before the exit code: a client that fails on 401 still names the cause.
    if ($text -match $script:CodexAppReconnectPattern) { return [pscustomobject]@{ Status = 'reconnect'; Detail = $Matches[0] } }
    if ($Response.ExitCode -ne 0) { return [pscustomobject]@{ Status = 'unknown'; Detail = ('exit ' + $Response.ExitCode + ' without an authorization message') } }
    if (-not $text) { return [pscustomobject]@{ Status = 'unknown'; Detail = 'empty answer' } }
    [pscustomobject]@{ Status = 'pass'; Detail = '' }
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
    $name = ($PluginId -split '@')[0]
    $prompt = "Call exactly one read-only tool of the $name app that only reads the signed-in identity or lists projects, never one that changes anything. Print the tool's raw reply, or its raw error text if it fails. Do nothing else."
    $out = [System.IO.Path]::GetTempFileName()
    try {
        $p = Start-Process -FilePath 'codex' -ArgumentList @('exec', '--sandbox', 'read-only', '--skip-git-repo-check', $prompt) -RedirectStandardOutput $out -RedirectStandardError ($out + '.err') -NoNewWindow -PassThru
        if (-not $p.WaitForExit($TimeoutSeconds * 1000)) {
            try { Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue } catch { $null = $_ }
            return [pscustomobject]@{ Text = ''; ExitCode = $null; TimedOut = $true }
        }
        $text = (Get-Content -LiteralPath $out -Raw -ErrorAction SilentlyContinue) + (Get-Content -LiteralPath ($out + '.err') -Raw -ErrorAction SilentlyContinue)
        [pscustomobject]@{ Text = [string]$text; ExitCode = $p.ExitCode; TimedOut = $false }
    } catch {
        [pscustomobject]@{ Text = $_.Exception.Message; ExitCode = 1; TimedOut = $false }
    } finally {
        Remove-Item -LiteralPath $out, ($out + '.err') -Force -ErrorAction SilentlyContinue
    }
}

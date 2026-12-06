# Injected app responses: each planted refusal must read as reconnect with guidance, a clean answer
# as pass, and a timeout, crash or empty answer as unknown, so the Live check cannot pass an app whose
# authorization expired and cannot fail one it merely failed to reach. No account is touched.
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'codex-app-auth-check.ps1')
function New-Resp([string]$Text, $Exit = 0, [bool]$Timed = $false) { [pscustomobject]@{ Text = $Text; ExitCode = $Exit; TimedOut = $Timed } }
$cases = @(
    @{ Name = 'healthy'; Response = (New-Resp '{"teams":[{"slug":"example-team"}]}'); Want = 'pass' },
    @{ Name = 'UNAUTHORIZED'; Response = (New-Resp 'tool error: UNAUTHORIZED'); Want = 'reconnect' },
    @{ Name = 'UNAUTHORIZED with exit 1'; Response = (New-Resp 'HTTP 401 Unauthorized' 1); Want = 'reconnect' },
    @{ Name = 'reauthentication request'; Response = (New-Resp 'Authentication update required. Reconnect the app in settings.'); Want = 'reconnect' },
    @{ Name = 'token expired'; Response = (New-Resp 'The access token has expired'); Want = 'reconnect' },
    @{ Name = 'sign in again'; Response = (New-Resp 'Please sign in again to continue'); Want = 'reconnect' },
    @{ Name = 'timeout'; Response = (New-Resp '' $null $true); Want = 'unknown' },
    @{ Name = 'timeout with partial refusal text'; Response = (New-Resp 'UNAUTHORIZED' $null $true); Want = 'unknown' },
    @{ Name = 'crash without message'; Response = (New-Resp 'segfault' 139); Want = 'unknown' },
    @{ Name = 'empty answer'; Response = (New-Resp '  '); Want = 'unknown' },
    @{ Name = 'digits inside data'; Response = (New-Resp '{"project":"a4010b","count":12}'); Want = 'pass' }
)
$failed = 0
foreach ($c in $cases) {
    $f = @(Get-CodexAppAuthFindings -Responses ([ordered]@{ 'app@openai-curated-remote' = $c.Response }))
    $ok = $f.Count -eq 1 -and $f[0].Status -eq $c.Want -and (($c.Want -eq 'pass') -eq ($f[0].Guidance -eq ''))
    if (-not $ok) { $failed++; Write-Output ('FAIL: {0}: {1} (want {2})' -f $c.Name, $f[0].Status, $c.Want) } else { Write-Output ('PASS: ' + $c.Name) }
}
# One expired app among healthy ones is named by id and the others keep their own verdict.
$set = @(Get-CodexAppAuthFindings -Responses ([ordered]@{ 'a@openai-curated-remote' = (New-Resp 'ok'); 'b@openai-curated-remote' = (New-Resp 'UNAUTHORIZED'); 'c@openai-curated-remote' = (New-Resp '' $null $true) }))
$byId = @{}; $set | ForEach-Object { $byId[$_.Id] = $_ }
if ($byId['a@openai-curated-remote'].Status -eq 'pass' -and $byId['b@openai-curated-remote'].Status -eq 'reconnect' -and $byId['c@openai-curated-remote'].Status -eq 'unknown' -and $byId['b@openai-curated-remote'].Guidance -match 'reconnect') { Write-Output 'PASS: mixed set names each app' }
else { $failed++; Write-Output 'FAIL: mixed set names each app' }
if ($failed) { exit 1 }

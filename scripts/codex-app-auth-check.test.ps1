# Injected app responses: each planted refusal must read as reconnect with guidance, a clean answer
# as pass, and a timeout, crash or empty answer as unknown, so the Live check cannot pass an app whose
# authorization expired and cannot fail one it merely failed to reach. No account is touched.
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'codex-app-auth-check.ps1')
function New-Resp([string]$Text, $Exit = 0, [bool]$Timed = $false, [bool]$Confirmed = $false) { [pscustomobject]@{ Text = $Text; ExitCode = $Exit; TimedOut = $Timed; Confirmed = $Confirmed } }
$cases = @(
    @{ Name = 'healthy'; Response = (New-Resp '' 0 $false $true); Want = 'pass' },
    @{ Name = 'UNAUTHORIZED'; Response = (New-Resp 'tool error: UNAUTHORIZED'); Want = 'reconnect' },
    @{ Name = 'UNAUTHORIZED with exit 1'; Response = (New-Resp 'HTTP 401 Unauthorized' 1); Want = 'reconnect' },
    @{ Name = 'reauthentication request'; Response = (New-Resp 'Authentication update required. Reconnect the app in settings.'); Want = 'reconnect' },
    @{ Name = 'token expired'; Response = (New-Resp 'The access token has expired'); Want = 'reconnect' },
    @{ Name = 'sign in again'; Response = (New-Resp 'Please sign in again to continue'); Want = 'reconnect' },
    @{ Name = 'timeout'; Response = (New-Resp '' $null $true); Want = 'unknown' },
    @{ Name = 'timeout with partial refusal text'; Response = (New-Resp 'UNAUTHORIZED' $null $true); Want = 'unknown' },
    @{ Name = 'crash without message'; Response = (New-Resp 'segfault' 139); Want = 'unknown' },
    @{ Name = 'empty answer'; Response = (New-Resp '  '); Want = 'unknown' },
    @{ Name = 'nonempty output without a tool confirmation'; Response = (New-Resp '{"project":"a4010b","count":12}'); Want = 'unknown' }
)
$failed = 0
foreach ($c in $cases) {
    $f = @(Get-CodexAppAuthFindings -Responses ([ordered]@{ 'app@openai-curated-remote' = $c.Response }))
    $ok = $f.Count -eq 1 -and $f[0].Status -eq $c.Want -and (($c.Want -eq 'pass') -eq ($f[0].Guidance -eq ''))
    if (-not $ok) { $failed++; Write-Output ('FAIL: {0}: {1} (want {2})' -f $c.Name, $f[0].Status, $c.Want) } else { Write-Output ('PASS: ' + $c.Name) }
}
# One expired app among healthy ones is named by id and the others keep their own verdict.
$set = @(Get-CodexAppAuthFindings -Responses ([ordered]@{ 'a@openai-curated-remote' = (New-Resp '' 0 $false $true); 'b@openai-curated-remote' = (New-Resp 'UNAUTHORIZED'); 'c@openai-curated-remote' = (New-Resp '' $null $true) }))
$byId = @{}; $set | ForEach-Object { $byId[$_.Id] = $_ }
if ($byId['a@openai-curated-remote'].Status -eq 'pass' -and $byId['b@openai-curated-remote'].Status -eq 'reconnect' -and $byId['c@openai-curated-remote'].Status -eq 'unknown' -and $byId['b@openai-curated-remote'].Guidance -match 'reconnect') { Write-Output 'PASS: mixed set names each app' }
else { $failed++; Write-Output 'FAIL: mixed set names each app' }
function New-Event([string]$Server, [string]$Tool, [string]$Status, $Result, $ToolError = $null) {
    @{ type = 'item.completed'; item = @{ type = 'mcp_tool_call'; server = $Server; tool = $Tool; status = $Status; result = $Result; error = $ToolError } } | ConvertTo-Json -Depth 8 -Compress
}
$reply = @{ content = @(@{ type = 'text'; text = '{"count":401,"label":"reconnect the app"}' }) }
$assistant = '{"type":"item.completed","item":{"type":"agent_message","text":"I could not find the tool; try to reconnect the app"}}'
$execCases = @(
    @{ Name = 'matching tool result with data that resembles an auth error'; Json = (New-Event 'codex_apps' 'vercel_list_projects' 'completed' $reply); Want = 'pass' },
    @{ Name = 'matching tool returns 401'; Json = (New-Event 'codex_apps' 'vercel_list_projects' 'failed' $null @{message = 'HTTP 401 Unauthorized'}); Want = 'reconnect' },
    @{ Name = 'assistant prose without a tool result'; Json = $assistant; Want = 'unknown' },
    @{ Name = 'different app answered'; Json = (New-Event 'codex_apps' 'github_list_repos' 'completed' $reply); Want = 'unknown' },
    @{ Name = 'different app was unauthorized'; Json = (New-Event 'codex_apps' 'github_list_repos' 'failed' $null @{message = 'HTTP 401 Unauthorized'}); Want = 'unknown' },
    @{ Name = 'failed tool without a usable response'; Json = (New-Event 'vercel' 'list_projects' 'failed' $null); Want = 'unknown' }
)
foreach ($c in $execCases) {
    $r = ConvertFrom-CodexAppProbeEvents -PluginId 'vercel@openai-curated-remote' -JsonLines $c.Json -ExitCode 0
    $v = Get-CodexAppAuthVerdict -Response $r
    if ($v.Status -ne $c.Want) { $failed++; Write-Output ('FAIL: {0}: {1} (want {2})' -f $c.Name, $v.Status, $c.Want) }
    else { Write-Output ('PASS: ' + $c.Name) }
}
if ($failed) { exit 1 }

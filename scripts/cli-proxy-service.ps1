# The cli-proxy-api service as the PowerShell scripts that maintain, repair and verify it see it.

# Asks the cli-proxy-api adapter about the service it may run here (scripts/cli-proxy-service.mjs), with
# the home the profile names, since that is where the adapter finds the config and a release folder.
function Invoke-CpaService([string]$Action, $Manifest) {
    $had = $env:CLI_PROXY_API_HOME
    $named = Get-CliProxyHome $Manifest
    try {
        if ($named) { $env:CLI_PROXY_API_HOME = $named }
        $answer = (& node (Join-Path $PSScriptRoot 'cli-proxy-service.mjs') $Action | Out-String).Trim()
        $code = $LASTEXITCODE
    } finally { $env:CLI_PROXY_API_HOME = $had }
    if (-not $answer) { throw ('the cli-proxy-api adapter did not answer ' + $Action + ' (exit ' + $code + ')') }
    $answer = $answer | ConvertFrom-Json
    if ($code -ne 0) { throw ('cli-proxy-api ' + $Action + ' failed: ' + $answer.error) }
    return $answer
}

# A proxy every client routes through must survive unplugging and run without a time limit.
function Test-ServicePower {
    param($Settings, $Service)
    return ($Settings.DisallowStartIfOnBatteries -eq (-not $Service.runOnBattery) -and $Settings.StopIfGoingOnBatteries -eq (-not $Service.runOnBattery) -and $Settings.ExecutionTimeLimit -eq $Service.executionTimeLimit)
}

# A cli-proxy-api payload override that sets max_tokens exists to lift the
# Responses->Claude translator default its match names. A value at or below that
# default caps every reply instead: a verification run once left max_tokens 24
# there, and every Codex turn on the routed Claude models, a bare hello included,
# ended incomplete/max_output_tokens. Returns one message per offending cap.
function Get-CpaOutputCapViolations {
    param([string]$Yaml)
    $section = [regex]::Match($Yaml, '(?ms)^payload:[^\n]*\n(.*?)(?=^\S|\z)')
    if (-not $section.Success) { return @() }
    $defaults = @([regex]::Matches($section.Groups[1].Value, '"max_tokens"\s*:\s*(\d+)') | ForEach-Object { [long]$_.Groups[1].Value })
    if ($defaults.Count -eq 0) { return @() }
    $floor = ($defaults | Measure-Object -Maximum).Maximum
    return @([regex]::Matches($section.Groups[1].Value, '(?m)^\s+max_tokens:\s*(\d+)\s*$') |
        ForEach-Object { [long]$_.Groups[1].Value } |
        Where-Object { $_ -le $floor } |
        ForEach-Object { 'payload override max_tokens ' + $_ + ' does not exceed the matched default ' + $floor })
}

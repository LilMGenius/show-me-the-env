# Every configured language must turn a known error into a blocking diagnostic through the same
# hook Codex runs after an edit, and a file without an extension must stay silent. A server that
# is missing, hangs in initialize, ships without its LSP, or reports only a first empty publish
# still reads as installed in lsp status; only the roundtrip tells them apart.
function Test-LanguageServers($Manifest) {
    Write-Step 'Live language servers (post-edit hook roundtrip)'
    $lspHook = Get-ChildItem -LiteralPath (Expand-Token '{HOME}/.codex/plugins/cache/sisyphuslabs/omo' $manifest) -Directory -ErrorAction SilentlyContinue |
        Sort-Object LastWriteTime -Descending |
        ForEach-Object { Join-Path $_.FullName 'components/lsp/dist/cli.js' } |
        Where-Object { Test-Path $_ } |
        Select-Object -First 1
    if (-not $lspHook) {
        Test-Check $false 'omo post-edit LSP hook is installed'
    } else {
        $probes = @(
            @{ File = 'probe.ts'; Source = 'typescript'; Text = "const n: number = 'x';`nexport { n };`n" }
            @{ File = 'probe.py'; Source = 'basedpyright'; Text = "x: int = 'x'`n" }
            @{ File = 'main.go'; Source = 'compiler'; Text = "package main`n`nfunc main() {`n`tvar n int = `"three`"`n`t_ = n`n}`n" }
            @{ File = 'Dockerfile'; Source = 'dockerfile-utils'; Text = "FROMM ubuntu:24.04`n" }
            @{ File = 'probe.astro'; Source = 'ts'; Text = "---`nconst count: number = 'three';`n---`n<p>{count}</p>`n" }
            @{ File = 'probe.toml'; Source = 'Even Better TOML'; Text = "name = `n" }
            @{ File = 'probe.ps1'; Source = 'PowerShell'; Text = "function Test-Probe {`n    Write-Output 'x'`n" }
            @{ File = 'probe.sh'; Source = 'shellcheck'; Text = "if [ 1 ]; then`n  echo x`n" }
            @{ File = 'probe.yaml'; Source = 'YAML'; Text = "a: [1, 2`n" }
            @{ File = 'probe.json'; Source = 'biome'; Text = "{ `"a`": 1,, }`n" }
            @{ File = '.gitignore'; Source = $null; Text = "node_modules/`n" }
        )
        # One fixed workspace: the daemon keeps each server running in its root for minutes, so a
        # fresh directory per run stays locked past the run and piles up, while this one is reused warm.
        $probeDir = Join-Path ([IO.Path]::GetTempPath()) 'agenv-lsp-probe'
        $probeSession = 'agenv-lsp-probe-' + [guid]::NewGuid().ToString('N')
        New-Item -ItemType Directory -Force -Path $probeDir | Out-Null
        [IO.File]::WriteAllText((Join-Path $probeDir 'go.mod'), "module probe`n`ngo 1.22`n")
        foreach ($p in $probes) { [IO.File]::WriteAllText((Join-Path $probeDir $p.File), $p.Text) }
        $blocks = @{}
        $runHook = {
            param([object[]]$Batch)
            $patch = "*** Begin Patch`n" + (($Batch | ForEach-Object { '*** Update File: ' + (Join-Path $probeDir $_.File) + "`n@@`n+probe`n" }) -join '') + "*** End Patch`n"
            $payload = @{ session_id = $probeSession; hook_event_name = 'PostToolUse'; tool_name = 'apply_patch'; tool_input = @{ command = $patch }; tool_response = 'Success.' } | ConvertTo-Json -Depth 4 -Compress
            Push-Location -LiteralPath $probeDir
            try { $raw = ($payload | & node $lspHook hook post-tool-use) -join "`n" } finally { Pop-Location }
            if ([string]::IsNullOrWhiteSpace($raw)) { return }
            $reason = ($raw | ConvertFrom-Json).reason
            foreach ($m in [regex]::Matches($reason, '(?s)LSP diagnostics after editing (?<path>[^\r\n]+?):\r?\n\r?\n(?<body>.*?)(?=\r?\n\r?\nLSP diagnostics after editing |\z)')) {
                $blocks[[IO.Path]::GetFileName($m.Groups['path'].Value)] = $m.Groups['body'].Value
            }
        }
        $reports = { param($p) $blocks[$p.File] -match ('error\[' + [regex]::Escape($p.Source) + '\]') }
        & $runHook $probes
        # A server still indexing its workspace can miss the freshness window once, so only a probe
        # that fails a second call counts.
        $retry = @($probes | Where-Object { $_.Source -and -not (& $reports $_) })
        if ($retry.Count -gt 0) { & $runHook $retry }
        foreach ($p in $probes) {
            if ($p.Source) {
                $ok = & $reports $p
                Test-Check $ok ('lsp: ' + $p.File + ' reports its error through ' + $p.Source)
                if (-not $ok) { Write-Info ($blocks[$p.File] ?? 'no diagnostics returned') }
            } else {
                Test-Check (-not $blocks.ContainsKey($p.File)) ('lsp: ' + $p.File + ' without an extension stays silent')
                if ($blocks.ContainsKey($p.File)) { Write-Info $blocks[$p.File] }
            }
        }
        Remove-Item -LiteralPath (Join-Path $HOME ('.codex/codex-lsp/sessions/' + $probeSession + '.json')) -Force -ErrorAction SilentlyContinue
    }
}

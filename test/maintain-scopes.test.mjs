// The other scopes of maintain.ps1: npm, the package managers, tools, plugins and OpenCodex.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lines, maintainRun } from './helpers/maintain.mjs';

test('Npm updates only profile-listed globals and a sparse profile is a no-op', (t) => {
  const fakes = lines(
    '$global:versions = @{ selected = "1.0.0"; "machine-only" = "1.0.0"; "tool-owned" = "1.0.0" }',
    'function npm {',
    '  $global:LASTEXITCODE = 0',
    '  $joined = $args -join " "',
    '  if ($joined -eq "ls -g --depth=0 --json") { @{ dependencies = @{ selected = @{ version = $global:versions.selected }; "machine-only" = @{ version = $global:versions["machine-only"] }; "tool-owned" = @{ version = $global:versions["tool-owned"] } } } | ConvertTo-Json -Compress; return }',
    '  if ($args[0] -eq "ls" -and $args -contains "--depth=0") { $name = $args[2]; @{ dependencies = @{ $name = @{ version = $global:versions[$name] } } } | ConvertTo-Json -Compress; return }',
    '  if ($joined -eq "root -g") { $modules = Join-Path $PSScriptRoot "node_modules"; New-Item -ItemType Directory -Path $modules -Force | Out-Null; $modules; return }',
    '  if ($joined -eq "prefix -g") { $PSScriptRoot; return }',
    '  if ($joined -eq "--version") { "12.2.3"; return }',
    '  if ($args[0] -eq "view") { Record ("npm view " + ($args -join " ")); ConvertTo-Json -InputObject "2.0.0" -Compress; return }',
    '  if ($args[0] -eq "install") { $spec = [string]$args[2]; $at = $spec.LastIndexOf("@"); $global:versions[$spec.Substring(0, $at)] = $spec.Substring($at + 1) }',
    '  Record ("npm " + ($args -join " "))',
    '}',
  );
  const routes = { tools: [{ id: 'managed-tool', route: 'npm' }], npmPackages: [{ package: 'tool-owned', tool: 'managed-tool' }] };
  const profile = { npmGlobals: ['selected@1.0.0'], tools: [{ id: 'managed-tool', version: '1.0.0' }] };
  const selected = maintainRun(t, { profile, routes, fakes, args: '-Scope Npm -Mode Apply' });
  assert.equal(selected.status, 0, selected.out);
  assert.ok(selected.calls.some((c) => c.includes('selected@2.0.0')), selected.calls.join('\n'));
  assert.ok(selected.calls.some((c) => c.includes('selected@2.0.0 --dangerously-allow-all-scripts=false')), selected.calls.join('\n'));
  assert.ok(selected.calls.some((c) => c.includes('tool-owned@2.0.0')), selected.calls.join('\n'));
  assert.ok(!selected.calls.some((c) => c.includes('machine-only')), selected.calls.join('\n'));
  const empty = maintainRun(t, { profile: {}, fakes, args: '-Scope Npm -Mode Apply' });
  assert.equal(empty.status, 0, empty.out);
  assert.match(empty.out, /npm: no global packages selected by this profile/);
  assert.deepEqual(empty.calls, []);
});

test('PackageManagers audits or applies the npmupg sequence and reports a blocked Bun lifecycle', (t) => {
  const fakes = lines(
    '$env:ProgramFiles = $PSScriptRoot',
    'function npm { $global:LASTEXITCODE = 0; Record ("npm " + ($args -join " ")); "12.2.3" }',
    'function bun {',
    '  $global:LASTEXITCODE = 0; Record ("bun " + ($args -join " "))',
    '  if ($args[0] -eq "--version") { "1.5.0" }',
    '  if ($args[0] -eq "pm") { "example [postinstall]" }',
    '}',
  );
  const audit = maintainRun(t, { fakes, args: '-Scope PackageManagers -Mode Audit' });
  assert.equal(audit.status, 0, audit.out);
  assert.match(audit.out, /package maintenance Audit bunGlobals/);
  assert.ok(!audit.calls.includes('bun upgrade'));
  const apply = maintainRun(t, { fakes, args: '-Scope PackageManagers -Mode Apply' });
  assert.equal(apply.status, 1, apply.out);
  assert.match(apply.out, /package maintenance Apply bunGlobals/);
  assert.match(apply.out, /bun blockedScripts=1/);
  assert.ok(apply.calls.indexOf('npm --version') < apply.calls.indexOf('bun upgrade'));
  assert.ok(apply.calls.indexOf('bun upgrade') < apply.calls.indexOf('bun pm -g untrusted'));
  assert.ok(!apply.calls.some((call) => call.includes('trust --all')));
});

test('OpenCodex scope accepts a sparse profile without an optional opencodex section', (t) => {
  const r = maintainRun(t, { profile: {}, args: '-Scope OpenCodex -Mode Audit' });
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /opencodex: the profile does not select it/);
});

test('Tools runs a manager route in place and fails naming each pinned tool no route reaches', (t) => {
  const row = (id, route, extra = {}) => ({ id, pin: '1.0.0', version: '1.0.0', path: '/opt/' + id, owner: null, route, package: null, source: null, root: null, steps: null, reason: null, ...extra });
  const routes = { tools: [row('winget-tool', 'winget', { package: 'Example.W', source: 'winget' }), row('npm-tool', 'npm'), row('brew-tool', 'command', { steps: [{ run: ['fakebrew', 'upgrade', 'brew-tool'], env: { AGENV_FAKE_STEP: 'set' } }] }), row('kept-tool', 'none', { pin: '2.0.0', reason: 'standalone owns this copy' }), row('current-tool', 'none', { version: '2.0.0', reason: 'the existing installer owns updates' }), row('app-tool', 'self', { reason: 'the app updates itself' })] };
  const fakes = 'function fakebrew { Record ("fakebrew " + ($args -join " ") + " env=" + $env:AGENV_FAKE_STEP); $global:LASTEXITCODE = 0 }';
  const audit = maintainRun(t, { routes, fakes, args: '-Scope Tools -Mode Audit' });
  assert.equal(audit.status, 1, audit.out);
  assert.deepEqual(audit.calls, []);
  const apply = maintainRun(t, { routes, fakes, args: '-Scope Tools -Mode Apply' });
  assert.equal(apply.status, 1, apply.out);
  assert.deepEqual(apply.calls, ['fakebrew upgrade brew-tool env=set']);
  assert.match(apply.out, /kept-tool 1\.0\.0 pin=2\.0\.0 route=none: standalone owns this copy/);
  assert.match(apply.out, /current-tool 2\.0\.0 pin=1\.0\.0 route=none:[^\r\n]+\s+the detected version already meets the profile pin/);
  assert.match(apply.out, /FAILED Tools: no route here updates kept-tool; each reason is above/);
  assert.match(apply.out, /app-tool 1\.0\.0 pin=1\.0\.0 route=self: the app updates itself/);
});

test('Tools reports absent tools for load and still fails a broken detection', (t) => {
  const tools = [{ id: 'missing-tool', pin: '1.0.0', version: null, route: 'absent', reason: 'not installed here; agenv load installs it at its pin' }];
  for (const mode of ['Audit', 'Apply']) {
    const result = maintainRun(t, { routes: { tools, failures: [] }, args: `-Scope Tools -Mode ${mode}` });
    assert.equal(result.status, 0, result.out);
    assert.match(result.out, /missing-tool - pin=1\.0\.0 route=absent: not installed here; agenv load installs it at its pin/);
    assert.deepEqual(result.calls, []);
  }

  const failures = [{ id: 'missing-tool', message: 'detection failed: fixture could not read the installed version' }];
  const result = maintainRun(t, { routes: { tools, failures }, args: '-Scope Tools -Mode Audit' });
  assert.equal(result.status, 1, result.out);
  assert.match(result.out, /missing-tool: detection failed: fixture could not read the installed version/);
  assert.doesNotMatch(result.out, /not installed here/);
  assert.deepEqual(result.calls, []);
});

test('Plugins refreshes marketplaces and updates what the profile enables, leaving pinned and built-in ones', (t) => {
  const profile = {
    claudePlugins: { marketplaces: { 'market-one': 'github:example/market-one' }, enabled: ['alpha@market-one', 'beta@market-one', 'gamma@builtin'] },
    codexPlugins: { marketplaces: { 'follow-me': 'https://example.net/follow-me.git', 'local-copy': 'https://example.net/local-copy.git', pinned: 'https://example.net/pinned.git', 'bundled-one': 'bundled' }, followBranch: { 'follow-me': 'fixture', 'local-copy': 'fixture' }, enabled: ['delta@follow-me', 'epsilon@pinned', 'zeta@bundled-one'] },
    skillPackages: [{ source: 'https://example.net/skills' }],
    skillInstall: { update: 'fakeskills update --global --yes' },
  };
  const fakes = lines(
    '$env:USERPROFILE = $env:HOME = $env:CODEX_HOME = $PSScriptRoot',
    'Set-Content -LiteralPath (Join-Path $PSScriptRoot "config.toml") -Value @(\'[marketplaces.follow-me]\', \'source_type = "git"\', \'[marketplaces.local-copy]\', \'source_type = "local"\')',
    'New-Item -Path (Join-Path $PSScriptRoot ".agents") -ItemType Directory | Out-Null',
    'Set-Content -LiteralPath (Join-Path $PSScriptRoot ".agents/.skill-lock.json") -Value \'{"skills":{"fixture":{"sourceUrl":"https://example.net/skills"}}}\'',
    'function claude { $global:LASTEXITCODE = 0; switch ($args -join " ") { "plugin marketplace list --json" { "[{""name"":""market-one""}]" }; "plugin list --json" { "[{""id"":""alpha@market-one"",""version"":""1.0.0""}]" }; default { Record ("claude " + ($args -join " ")) } } }',
    'function codex { Record ("codex " + ($args -join " ")); $global:LASTEXITCODE = 0 }',
    'function fakeskills { Record ("fakeskills " + ($args -join " ")); $global:LASTEXITCODE = 0 }',
  );
  const audit = maintainRun(t, { profile, fakes, args: '-Scope Plugins -Mode Audit' });
  assert.equal(audit.status, 1, audit.out);
  assert.deepEqual(audit.calls, []);
  const r = maintainRun(t, { profile, fakes, args: '-Scope Plugins -Mode Apply' });
  assert.equal(r.status, 1, r.out);
  assert.deepEqual(r.calls, ['claude plugin marketplace update market-one', 'claude plugin update alpha@market-one', 'codex plugin marketplace upgrade follow-me', 'codex plugin add delta@follow-me', 'fakeskills update --global --yes']);
  assert.match(r.out, /claude plugin beta@market-one: not installed/);
  assert.match(r.out, /codex marketplace local-copy: registered as local/);
  assert.match(r.out, /codex marketplace pinned: not in codexPlugins\.followBranch, so its pin decides its version/);
});

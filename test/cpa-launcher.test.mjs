import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const app = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => JSON.parse(readFileSync(path.join(app, p), 'utf8'));

// The scheduled CPA task runs a launcher that repair-service.ps1 copies into place and verify.ps1
// checks. It is product code: a profile never carries it (adapters/profile-files.json classes the
// old profile path derived, so agenv save skips it), so a source inside the profile leaves a fresh
// machine with nothing to copy. The source must be a file this package ships.
test('the CPA service launcher source is a file the product package ships, not a profile path', () => {
  const source = read('manifest.json').tasks.cliProxyApi.launcherSource;
  assert.doesNotMatch(source, /^(configs|secrets)\//, 'launcherSource names a profile path: ' + source);
  assert.ok(existsSync(path.join(app, source)), 'launcherSource is missing from the product: ' + source);
  const shipped = read('packaging/allowlist.json').include;
  assert.ok(shipped.some((p) => (p.endsWith('/') ? source.startsWith(p) : source === p)), source + ' is outside packaging/allowlist.json');
});

test('the Windows CPA service launcher runs from the release home, reads its config, and returns the process exit', { skip: process.platform !== 'win32' }, (t) => {
  const system = process.env.SystemRoot;
  const pwsh = path.join(system, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const checkHome = execFileSync(pwsh, ['-NoProfile', '-NonInteractive', '-Command',
    '[bool][Environment]::GetEnvironmentVariable("CLI_PROXY_API_HOME", "User")'],
  { encoding: 'utf8', windowsHide: true, timeout: 15_000 }).trim();
  if (checkHome === 'True') return t.skip('a persisted CPA home takes precedence; do not launch the installed service');
  assert.equal(checkHome, 'False', 'could not establish isolation from the installed service');
  // A hosted runner's TEMP is an 8.3 short path (RUNNER~1); the fixture compares the working
  // directory with its own long-name base directory, so the home is passed in its long form.
  const home = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'agenv CPA launcher ')));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const source = path.join(home, 'fixture.cs');
  writeFileSync(source, `using System;
using System.IO;
class Fixture {
    static int Main(string[] args) {
        if (args.Length != 2 || args[0] != "-config") return 81;
        if (Environment.CurrentDirectory != AppDomain.CurrentDomain.BaseDirectory.TrimEnd(Path.DirectorySeparatorChar)) return 82;
        if (!Path.IsPathRooted(args[1]) || !File.Exists(args[1]) || File.ReadAllText(args[1]) != "fixture config") return 83;
        return 37;
    }
}`);
  writeFileSync(path.join(home, 'config.yaml'), 'fixture config');
  const compiler = path.join(system, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
  execFileSync(compiler, ['/nologo', '/out:' + path.join(home, 'cli-proxy-api.exe'), source], { windowsHide: true, timeout: 30_000 });
  const launcher = path.join(app, read('manifest.json').tasks.cliProxyApi.launcherSource);
  const result = spawnSync(path.join(system, 'System32', 'cscript.exe'), ['//nologo', launcher], {
    cwd: os.tmpdir(), env: { ...process.env, CLI_PROXY_API_HOME: home }, windowsHide: true, encoding: 'utf8', timeout: 30_000,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 37, result.stderr);
});

// The restart launcher runs the PowerShell after its #PS marker from its own bytes, so a Desktop
// hardlink works without a second file. It may stop only the release folders beside CLI_PROXY_API_HOME and
// must start CPA again through the agenv task, never the binary directly.
test('the CPA restart launcher stops only its own releases and starts it through the agenv task', () => {
  const pairs = read('manifest.json').desktopLaunchers;
  const pair = pairs.find((p) => p.windows.endsWith('cli-proxy-api-restart.cmd'));
  assert.ok(pair, 'manifest.json desktopLaunchers lacks the restart launcher');
  for (const p of pairs.flatMap((x) => [x.windows, x.posix])) assert.ok(existsSync(path.join(app, p)), 'desktop launcher missing: ' + p);
  const text = readFileSync(path.join(app, pair.windows), 'utf8');
  const ps = text.slice(text.lastIndexOf('#PS') + 3);
  assert.match(text, /LastIndexOf\('#' \+ 'PS'\)/, 'the cmd half must locate the #PS marker without containing it literally');
  assert.equal(text.split('#PS').length, 2, 'exactly one #PS marker');
  assert.ok(ps.includes(String.raw`'\agenv-cli-proxy-api'`), 'the restart targets the agenv task');
  assert.match(ps, /schtasks \/End[\s\S]*Stop-Process[\s\S]*schtasks \/Run/);
  assert.match(ps, /Where-Object \{ Test-OwnRelease \$_\.ExecutablePath \} \| ForEach-Object \{ Stop-Process/, 'Stop-Process must be filtered to our release executables');
  assert.match(ps, /-like 'CLIProxyAPI_\*'/, 'an own release is a CLIProxyAPI_* folder beside the home');
  assert.match(ps, /\$now = @\(Get-Holders \| Where-Object \{ \$_\.ExecutablePath -ieq \$exe \}\)/, 'the restarted process must run the current release');
  assert.doesNotMatch(ps, /Start-Process|& \$exe/, 'the proxy starts only through the scheduled task');
});

// The quota launcher only reads: it sends each auth file's token to Anthropic's usage endpoint and
// token count (which generates nothing) and prints limits, reset tickets and an account hold, so it
// must never print a token, write a file, stop or start CPA, or send any other POST.
test('the CPA quota launcher only reads and never prints a token', () => {
  const pair = read('manifest.json').desktopLaunchers.find((p) => p.windows.endsWith('cli-proxy-api-quota.cmd'));
  assert.ok(pair, 'manifest.json desktopLaunchers lacks the quota launcher');
  for (const file of [pair.windows, pair.posix]) {
    const text = readFileSync(path.join(app, file), 'utf8');
    assert.match(text, /api\/oauth\/usage\?cedar_ember=1/, file + ' must read the usage endpoint with reset grants');
    assert.doesNotMatch(text, /(Write-Host|console\.(log|table))\([^)\n]*access_token/, file + ' prints a token');
    const reads = text.replace(/-Method Post -Uri 'https:\/\/api\.anthropic\.com\/v1\/messages\/count_tokens'/, '');
    assert.doesNotMatch(reads, /Stop-Process|schtasks|Set-Content|Out-File|writeFileSync|\bkill\b|-Method\s+Post|method:\s*'POST'/i, file + ' must only read');
  }
});

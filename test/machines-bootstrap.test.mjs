import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { whichAll } from '../src/adapters.mjs';
import { run } from '../src/runtime.mjs';
import { addKeySnippet, bootstrapScript, doubleClickFile, installServerSnippet, passwordsOffSnippet, serverRelease } from '../src/machines/bootstrap-script.mjs';

// The script a new machine runs is generated from arguments. Its text is checked here for what must never be in it, and its two
// file-editing steps run in real PowerShell against temporary files, since a step that mangles sshd_config locks a person out.
const KEY = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIEXAMPLEEXAMPLEEXAMPLEEXAMPLEEXAMPLEEXAMPLE0000 agenv-runner';
const windowsOnly = { skip: process.platform !== 'win32' && 'the steps edit Windows OpenSSH files in PowerShell' };
const [POWERSHELL] = process.platform === 'win32' ? await whichAll('powershell') : [];

const powershell = async (script) => {
  const r = await run({ executable: POWERSHELL, args: ['-NoProfile', '-NonInteractive', '-Command', '-'], input: script, timeoutMs: 60_000 });
  assert.equal(r.exit, 0, r.stderr.text);
  return r.stdout.text;
};
const scratch = (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'agenv-bootstrap-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  return dir;
};

test('the script limits the SSH rule to the local subnet, names it with the agenv- prefix and carries the one public key', () => {
  const text = bootstrapScript({ publicKey: KEY });
  assert.match(text, /New-NetFirewallRule -Name 'agenv-runner-ssh'.*-RemoteAddress LocalSubnet( |$)/m);
  assert.ok(text.includes(KEY));
  assert.match(text, /OpenSSH\.Server/);
  assert.match(text, /standby-timeout-ac 0/);
  // A release's version number in its download address reads like an address, so the release addresses are set aside first.
  assert.ok(!/(?:^|[^\d.])(?:10|172|192)\.\d+\.\d+\.\d+/.test(text.replace(/https:\/\/github\.com\/[^'\s]+/g, '')), 'no address of anyone is written into the script');
  assert.ok(!/PRIVATE KEY/i.test(text));
  const more = bootstrapScript({ publicKey: KEY, alsoAllow: ['100.64.0.0/10'], ruleName: 'agenv-box-ssh' });
  assert.match(more, /-Name 'agenv-box-ssh'.*-RemoteAddress LocalSubnet,100\.64\.0\.0\/10/);
});

test('a private key, a key line that could break out of its quotes, a rule without the prefix and a loose network are refused', () => {
  // Built from pieces so this file itself is not shaped like a secret.
  const header = '-----BEGIN ' + 'OPENSSH PRIVATE KEY-----';
  assert.throws(() => bootstrapScript({ publicKey: header + '\nAAAA\n' + header.replace('BEGIN', 'END') }), /public key/i);
  assert.throws(() => bootstrapScript({ publicKey: "ssh-ed25519 AAAAC3Nza' ; Remove-Item C:/x ; '" }), /public key/i);
  assert.throws(() => bootstrapScript({ publicKey: KEY + '\nssh-ed25519 AAAAC3NzaSECOND' }), /public key/i);
  assert.throws(() => bootstrapScript({ publicKey: KEY, ruleName: 'open-ssh' }), /agenv-/);
  assert.throws(() => bootstrapScript({ publicKey: KEY, ruleName: "agenv-x'; calc" }), /agenv-/);
  assert.throws(() => bootstrapScript({ publicKey: KEY, alsoAllow: ['0.0.0.0/0'] }), /whole internet|network/i);
  assert.throws(() => bootstrapScript({ publicKey: KEY, alsoAllow: ['Any'] }), /network/i);
});

test('the generated script parses as PowerShell', windowsOnly, async (t) => {
  assert.ok(bootstrapScript({ publicKey: KEY }).includes(serverRelease().windows.AMD64.sha256));
  for (const file of Object.values(serverRelease().windows)) {
    assert.match(file.url, /^https:\/\/github\.com\/PowerShell\/Win32-OpenSSH\/releases\/download\/[^']+\.msi$/);
    assert.match(file.sha256, /^[0-9a-f]{64}$/);
  }
  const dir = scratch(t);
  const file = path.join(dir, 'bootstrap.ps1');
  writeFileSync(file, bootstrapScript({ publicKey: KEY, alsoAllow: ['100.64.0.0/10'] }));
  const out = await powershell("$e = $null; $t = $null; [void][System.Management.Automation.Language.Parser]::ParseFile('" + file + "', [ref]$t, [ref]$e); 'errors=' + @($e).Count");
  assert.match(out, /errors=0/);
});

test('turning passwords off puts one setting before the first Match block, drops the commented default and changes nothing the second time', windowsOnly, async (t) => {
  const dir = scratch(t);
  const cfg = path.join(dir, 'sshd_config');
  const original = '#Port 22\r\n#PasswordAuthentication yes\r\nSubsystem sftp sftp-server.exe\r\n\r\nMatch Group administrators\r\n       AuthorizedKeysFile __PROGRAMDATA__/ssh/administrators_authorized_keys\r\n';
  writeFileSync(cfg, original);
  const first = await powershell("$cfg = '" + cfg + "'\n" + passwordsOffSnippet() + "\n'changed=' + $changed");
  assert.match(first, /changed=True/);
  const lines = readFileSync(cfg, 'utf8').split(/\r?\n/);
  const at = lines.indexOf('PasswordAuthentication no');
  assert.ok(at > 0 && at < lines.findIndex((l) => /^Match\b/.test(l)), 'set before the Match block');
  assert.equal(lines.filter((l) => /PasswordAuthentication/.test(l)).length, 1);
  assert.ok(lines.includes('Subsystem sftp sftp-server.exe') && lines.includes('Match Group administrators'));
  const stamp = statSync(cfg).mtimeMs;
  const second = await powershell("$cfg = '" + cfg + "'\n" + passwordsOffSnippet() + "\n'changed=' + $changed");
  assert.match(second, /changed=False/);
  assert.equal(statSync(cfg).mtimeMs, stamp, 'the file is not rewritten when nothing differs');
});

test('adding the key keeps the keys already there and adds nothing the second time', windowsOnly, async (t) => {
  const dir = scratch(t);
  const file = path.join(dir, 'administrators_authorized_keys');
  const other = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOTHEROTHEROTHEROTHEROTHEROTHEROTHER0000 other';
  writeFileSync(file, other + '\r\n');
  const script = "$f = '" + file + "'\n$key = '" + KEY + "'\n" + addKeySnippet() + "\n'changed=' + $changed";
  assert.match(await powershell(script), /changed=True/);
  assert.deepEqual(readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean), [other, KEY]);
  assert.match(await powershell(script), /changed=False/);
  assert.equal(readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean).length, 2);
});

// The install step run in PowerShell with the machine's cmdlets replaced by stand-ins: Windows refuses its optional feature, and
// the download and the installer only record that they were called.
const installRun = async (t, { digest, present = false }) => {
  const dir = scratch(t);
  const file = path.join(dir, 'install.ps1');
  writeFileSync(file, [
    "$ErrorActionPreference = 'Stop'",
    "$env:TEMP = '" + dir + "'",
    "$env:PROCESSOR_ARCHITECTURE = 'AMD64'",
    "$release = @{ AMD64 = @{ url = 'https://example.invalid/server.msi'; sha256 = '" + digest + "' } }",
    "$global:ran = @()",
    "function Get-Service { if (" + (present ? '$true' : "$global:ran -contains 'installer'") + ") { 'sshd' } }",
    "function Add-WindowsCapability { throw 'the source files could not be found' }",
    "function Invoke-WebRequest { param($Uri, $OutFile, [switch]$UseBasicParsing) [IO.File]::WriteAllText($OutFile, 'stand-in installer'); $global:ran += 'download' }",
    "function Start-Process { param($FilePath, $ArgumentList, $WindowStyle, [switch]$Wait, [switch]$PassThru) $global:ran += 'installer'; [pscustomobject]@{ ExitCode = 0 } }",
    "try {",
    installServerSnippet(),
    "} catch { 'error=' + $_.Exception.Message }",
    "'ran=' + ($global:ran -join ',')",
    "'by=' + $installedBy",
  ].join('\n'));
  const r = await run({ executable: POWERSHELL, args: ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', file], timeoutMs: 60_000 });
  assert.equal(r.exit, 0, r.stderr.text);
  return r.stdout.text;
};
const DIGEST = createHash('sha256').update('stand-in installer').digest('hex');

test('when Windows cannot supply its SSH server the pinned release is installed', windowsOnly, async (t) => {
  const out = await installRun(t, { digest: DIGEST });
  assert.match(out, /Windows could not supply its OpenSSH server: the source files could not be found/);
  assert.match(out, /ran=download,installer/);
  assert.match(out, /by=the Microsoft release/);
  assert.doesNotMatch(out, /error=/);
});

test('a downloaded installer with another digest is never run', windowsOnly, async (t) => {
  const out = await installRun(t, { digest: '0'.repeat(64) });
  assert.match(out, /error=The downloaded OpenSSH installer is not the file this script names/);
  assert.match(out, /ran=download\r?\n/);
});

test('a machine that already has the server downloads and installs nothing', windowsOnly, async (t) => {
  const out = await installRun(t, { digest: DIGEST, present: true });
  assert.match(out, /ran=\r?\n/);
  assert.match(out, /by=already on this computer/);
});

test('the file to double-click asks for elevation itself and carries the script after its marker', windowsOnly, async (t) => {
  const script = bootstrapScript({ publicKey: KEY });
  const cmd = doubleClickFile(script);
  assert.ok(cmd.startsWith('@echo off\r\n') && !/[^\r]\n/.test(cmd), 'CRLF line ends, as cmd.exe reads them');
  assert.match(cmd, /Start-Process -FilePath \$env:AGENV_SELF -Verb RunAs/);
  assert.match(cmd, /set "PSModulePath="/);
  const body = cmd.slice(cmd.indexOf('\r\n#BEGIN#\r\n') + 2);
  assert.equal(body.replace(/\r\n/g, '\n').trimEnd(), '#BEGIN#\n' + script.trimEnd());
  const file = path.join(scratch(t), 'body.ps1');
  writeFileSync(file, body);
  const out = await powershell("$e = $null; $t = $null; [void][System.Management.Automation.Language.Parser]::ParseFile('" + file + "', [ref]$t, [ref]$e); 'errors=' + @($e).Count");
  assert.match(out, /errors=0/);
});

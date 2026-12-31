import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { fakeScheduler } from './helpers/scheduler.mjs';

const script = fileURLToPath(new URL('../scripts/opencodex-startup.ps1', import.meta.url));
const marker = '# Auto-injected by opencodex (undo: ocx restore)';

// Runs Repair-OpenCodexStartup against a synthetic CODEX_HOME; the desktop login check is off, so
// only the route marker is exercised and no registry is read.
function repair(t, config, mode) {
  const home = mkdtempSync(path.join(os.tmpdir(), 'agenv ocx marker '));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const file = path.join(home, 'config.toml');
  writeFileSync(file, config);
  let failed = null;
  try {
    execFileSync('pwsh', ['-NoProfile', '-Command', `. '${script.replace(/'/g, "''")}'; Repair-OpenCodexStartup -Mode ${mode} -Port 10100 -DesktopExecutable x.exe`], {
      env: { ...process.env, CODEX_HOME: home }, encoding: 'utf8', stdio: 'pipe', windowsHide: true,
    });
  } catch (e) { failed = String(e.stderr) + String(e.stdout); }
  return { after: readFileSync(file, 'utf8'), failed };
}

const unmarked = 'model = "m"\r\nopenai_base_url = "http://127.0.0.1:10100/v1"\r\n\r\n[mcp_servers.x]\r\nurl = "u"\r\n';

// An audit of a machine whose desktop app starts at login, with these tasks in its scheduler.
function desktopAudit(t, tasks) {
  const home = mkdtempSync(path.join(os.tmpdir(), 'agenv ocx tasks '));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const command = [
    "$ErrorActionPreference = 'Stop'",
    ". '" + script.replaceAll("'", "''") + "'",
    "function Get-OpenCodexDesktopLogin { @{ Registered = $true; TargetExists = $true; Enabled = $true; Command = 'Desktop' } }",
    fakeScheduler(tasks),
    'Repair-OpenCodexStartup -Mode Audit -Port 10100 -DesktopExecutable x.exe -DesktopOwnsRuntime',
  ].join('\n');
  return execFileSync('pwsh', ['-NoProfile', '-Command', command], { encoding: 'utf8', windowsHide: true, stdio: 'pipe', env: { ...process.env, CODEX_HOME: home } });
}
const legacy = (folder) => "[pscustomobject]@{ TaskName = 'opencodex-proxy'; TaskPath = '" + folder + "'; Actions = @(@{ Execute = 'wscript.exe'; Arguments = 'opencodex-service-launcher.vbs' }) }";
const windowsOnly = { skip: process.platform !== 'win32' };

test('Desktop ownership reports the old CLI service task even with a healthy login entry', windowsOnly, (t) => {
  assert.throws(() => desktopAudit(t, legacy('\\')), /still registered alongside Desktop startup/);
});

test('a root task folder that holds no task has no old CLI service task, and a refused read is a failure', windowsOnly, (t) => {
  assert.match(desktopAudit(t, legacy('\\Vendor\\')), /opencodex desktop starts at login/);
  assert.throws(() => desktopAudit(t, "(Write-Error 'Access is denied.' -Category PermissionDenied)"), /Access is denied/);
});

test('audit fails a route to the opencodex port that lost its marker and leaves the file', (t) => {
  const { after, failed } = repair(t, unmarked, 'Audit');
  assert.match(failed ?? '', /lacks the OpenCodex marker/);
  assert.equal(after, unmarked);
});

test('apply restores the marker directly above the route and keeps every other byte', (t) => {
  const { after, failed } = repair(t, unmarked, 'Apply');
  assert.equal(failed, null);
  assert.equal(after, unmarked.replace('openai_base_url', marker + '\r\nopenai_base_url'));
});

for (const [name, config] of [
  ['an already marked route', 'model = "m"\n' + marker + '\nopenai_base_url = "http://127.0.0.1:10100/v1"\n'],
  ['a route to another gateway', 'openai_base_url = "http://127.0.0.1:9999/v1"\n'],
  ['the same URL inside a table', '[profiles.p]\nopenai_base_url = "http://127.0.0.1:10100/v1"\n'],
]) {
  test(`apply leaves ${name} untouched`, (t) => {
    const { after, failed } = repair(t, config, 'Apply');
    assert.equal(failed, null);
    assert.equal(after, config);
  });
}

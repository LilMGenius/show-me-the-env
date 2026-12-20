import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

test('deprecated CLIProxyAPI maintenance leaves the profile and service alone', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agenv-retired-proxy-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const manifest = path.join(dir, 'manifest.json');
  const original = JSON.stringify({ cliProxyApi: { repo: 'https://example.net/proxy' } });
  fs.writeFileSync(manifest, original);
  const wrapper = path.join(dir, 'run.ps1');
  const script = path.resolve(import.meta.dirname, '../scripts/maintain.ps1').replaceAll("'", "''");
  fs.writeFileSync(wrapper, [
    "function Invoke-RestMethod { throw 'unexpected release lookup' }",
    "function Get-ScheduledTask { throw 'unexpected service lookup' }",
    "& '" + script + "' -Scope CliProxyApi -Mode Apply -DataRoot $PSScriptRoot",
    'exit $LASTEXITCODE',
  ].join('\n'));
  const result = spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-File', wrapper], { encoding: 'utf8', windowsHide: true });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /CLIProxyAPI is deprecated/);
  assert.equal(fs.readFileSync(manifest, 'utf8'), original);
});

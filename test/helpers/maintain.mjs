// A synthetic application for maintain.ps1 and the launchers that start it, so no tool on this machine is read or changed.
import { spawnSync } from 'node:child_process';
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const app = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const windows = process.platform === 'win32';
export const lines = (...l) => l.join('\n') + '\n';

// The product manifest, maintain.ps1 and the scripts it reads, an update-routes.mjs that prints the routes a test
// gives (so no tool on this machine is read), a profile, and a wrapper that defines the fake commands
// before it runs maintain.ps1 with the given arguments.
export function maintainRun(t, { profile = {}, routes = {}, fakes = '', args }) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'agenv maintain '));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const dir of ['scripts', 'profile', 'src']) mkdirSync(path.join(root, dir));
  for (const file of ['manifest.json', 'scripts/maintain.ps1', 'scripts/common.ps1', 'scripts/npm-globals.ps1', 'scripts/cli-proxy-service.ps1', 'scripts/winget-operation.ps1', 'scripts/npm-install.mjs', 'src/npm-install.mjs']) copyFileSync(path.join(app, file), path.join(root, file));
  cpSync(path.join(app, 'scripts/maintain'), path.join(root, 'scripts/maintain'), { recursive: true });
  writeFileSync(path.join(root, 'scripts', 'routes.json'), JSON.stringify({ platform: process.platform, tools: [], packages: [], failures: [], ...routes }));
  writeFileSync(path.join(root, 'scripts', 'update-routes.mjs'), "import { readFileSync } from 'node:fs';\nprocess.stdout.write(readFileSync(new URL('./routes.json', import.meta.url), 'utf8'));\n");
  writeFileSync(path.join(root, 'scripts', 'maintain-lazycodex.mjs'), "process.stdout.write(JSON.stringify({ lines: [] }));\n");
  writeFileSync(path.join(root, 'scripts', 'maintain-packages.mjs'), "console.log('package maintenance', process.argv[2], process.argv[4]);\n");
  writeFileSync(path.join(root, 'profile', 'manifest.json'), JSON.stringify(profile));
  writeFileSync(path.join(root, 'run.ps1'), lines(
    "$ErrorActionPreference = 'Stop'",
    "$calls = Join-Path $PSScriptRoot 'calls.log'",
    "function Record([string]$Line) { Add-Content -LiteralPath $calls -Value $Line }",
    "function Arg($List, [string]$Flag) { $List[[array]::IndexOf($List, $Flag) + 1] }",
    fakes,
    "& (Join-Path $PSScriptRoot 'scripts/maintain.ps1') " + args + " -DataRoot (Join-Path $PSScriptRoot 'profile')",
    'exit $LASTEXITCODE',
  ));
  const r = spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-File', path.join(root, 'run.ps1')], { encoding: 'utf8', windowsHide: true, timeout: 120_000 });
  const callsFile = path.join(root, 'calls.log');
  return { status: r.status, out: r.stdout + r.stderr, calls: existsSync(callsFile) ? readFileSync(callsFile, 'utf8').split(/\r?\n/).filter(Boolean) : [], root };
}

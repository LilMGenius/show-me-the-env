import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LISTS } from '../src/profiles/lists.mjs';
import { fakeCommand } from './fixtures/fake-manager.mjs';

const stable = 'stable-x86_64-pc-windows-msvc';
const dated = 'nightly-2026-01-01-x86_64-pc-windows-msvc';
const lists = {
  uvTools: ['Tool_A[cli] from=https://example.invalid/a.whl python=3.12', 'missing'],
  dotnetTools: ['Tool.B', 'absent'],
  chocoPackages: ['tool-c', 'tool-c', 'absent'],
  pnpmGlobals: ['@demo/selected', 'missing'],
  bunGlobals: ['@demo/selected', 'missing'],
  rustupToolchains: [stable, dated, '1.85.0', 'beta'],
  rustupComponents: [stable + ' rust-analyzer'],
  goTools: ['example.com/lint@v1.0.0', 'example.com/missing@v2.0.0'],
};

function maintain(t, mode, packageLists, fail = '') {
  const root = mkdtempSync(path.join(os.tmpdir(), 'agenv packages '));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const log = path.join(root, 'calls.log');
  const profile = path.join(root, 'manifest.json');
  const bin = path.join(root, 'bin');
  writeFileSync(profile, JSON.stringify({ packageLists }));
  mkdirSync(path.join(root, 'tool-a'));
  writeFileSync(path.join(root, 'tool-a', 'uv-receipt.toml'), '[tool]\nrequirements = [{ name = "tool-a", extras = ["cli"], url = "https://example.invalid/a.whl" }]\n');
  const inventory = {
    'uv tool list --show-python': 'tool-a v1 [CPython 3.12.1]\nother v2',
    'uv tool dir': root,
    'dotnet tool list -g': 'Package Id Version Commands\n-----\ntool.b 1 b\nother 2 x',
    'choco list --limit-output': 'tool-c|1\nother|2\nall|3',
    'pnpm ls -g --depth=0 --json': '[{"dependencies":{"@demo/selected":{},"other":{}}}]',
    'bun pm ls -g': 'global node_modules (2 installed)\n├── @demo/selected@1.0.0\n└── other@1.0.0',
    'rustup toolchain list': [stable + ' (default)', dated, '1.85.0', 'nightly'].join('\n'),
    ['rustup component list --installed --toolchain ' + stable]: 'rust-analyzer-x86_64-pc-windows-msvc',
    'go env GOBIN GOPATH': bin + '\n',
    ['go version -m ' + bin]: 'lint: go1.25\n\tpath\texample.com/lint\n\tmod\texample.com/lint\tv1.1.0',
  };
  for (const name of new Set(Object.keys(inventory).map((s) => s.split(' ')[0]))) {
    fakeCommand(bin, name, [
      "const call = [" + JSON.stringify(name) + ", ...process.argv.slice(2)].join(' ');",
      "require('node:fs').appendFileSync(process.env.CALL_LOG, call + '\\n');",
      'if (call === ' + JSON.stringify(fail) + ') process.exit(3);',
      'console.log((' + JSON.stringify(inventory) + ")[call] ?? '');",
    ].join('\n'));
  }
  const env = { ...process.env, CALL_LOG: log };
  const key = Object.keys(env).find((k) => k.toUpperCase() === 'PATH');
  env[key] = bin + path.delimiter + env[key];
  const r = spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-File', path.resolve('scripts/maintain.ps1'), '-Scope', 'Packages', '-Mode', mode, '-DataRoot', root], { env, windowsHide: true, encoding: 'utf8', timeout: 120_000 });
  assert.deepEqual(JSON.parse(readFileSync(profile, 'utf8')), { packageLists });
  const calls = existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : [];
  return { status: r.status, out: r.stdout + r.stderr, calls, writes: calls.filter((c) => !Object.hasOwn(inventory, c) && !c.startsWith('rustup component list ')) };
}

test('Packages Audit reads installed selections and previews the named commands without applying them', (t) => {
  const r = maintain(t, 'Audit', lists);
  assert.equal(r.status, 0, r.out);
  assert.deepEqual(r.writes, ['bun update --global --latest --dry-run @demo/selected']);
  assert.ok(r.calls.includes('dotnet tool list -g'));
  assert.match(r.out, /dotnet tool update --global tool\.b/i);
  assert.equal(r.out.split('rustup update --no-self-update ' + stable).length - 1, 1, r.out);
  assert.match(r.out, /missing is not installed; agenv load installs it/);
  assert.doesNotMatch(r.out, /example\.invalid|other/);
});

test('Packages Apply updates installed selections once, preserves uv receipts and leaves pinned Rust and unrelated packages alone', (t) => {
  const r = maintain(t, 'Apply', lists);
  assert.equal(r.status, 0, r.out);
  assert.deepEqual(r.writes, [
    'uv tool upgrade tool-a', 'dotnet tool update --global tool.b', 'choco upgrade tool-c -y --skip-if-not-installed',
    'pnpm update --global --latest @demo/selected', 'bun update --global --latest @demo/selected',
    'rustup update --no-self-update ' + stable, 'go install example.com/lint@latest',
  ]);
});

test('a component selects only its installed rolling toolchain, missing packages cause no writes', (t) => {
  const r = maintain(t, 'Apply', { rustupComponents: [stable + ' rust-analyzer', 'nightly rust-src'], bunGlobals: ['missing'], pnpmGlobals: [], dotnetTools: ['absent'] });
  assert.equal(r.status, 0, r.out);
  assert.deepEqual(r.writes, ['rustup update --no-self-update ' + stable]);
  assert.ok(!r.calls.some((c) => c.startsWith('pnpm ')));
});

test('inventory failures, mismatched sources, broad selectors and update failures fail Packages by name', (t) => {
  const audit = maintain(t, 'Audit', { pnpmGlobals: ['missing'] }, 'pnpm ls -g --depth=0 --json');
  assert.equal(audit.status, 1, audit.out);
  assert.match(audit.out, /packageLists\.pnpmGlobals.*exited 3/);
  const r = maintain(t, 'Apply', { uvTools: ['tool-a from=https://example.invalid/b.whl'], chocoPackages: ['all'], pnpmGlobals: ['*'], dotnetTools: ['tool.b'] }, 'dotnet tool update --global tool.b');
  assert.equal(r.status, 1, r.out);
  assert.deepEqual(r.writes, ['dotnet tool update --global tool.b']);
  for (const name of ['uvTools', 'chocoPackages', 'pnpmGlobals', 'dotnetTools']) assert.match(r.out, new RegExp('packageLists\\.' + name));
  assert.match(r.out, /dotnet tool update --global tool\.b exited 3/);
});

test('every profile list has an explicit route and unknown lists fail', (t) => {
  const keys = LISTS.map((l) => l.key).filter((k) => k.startsWith('packageLists.')).map((k) => k.slice('packageLists.'.length));
  const r = maintain(t, 'Audit', { ...Object.fromEntries(keys.map((k) => [k, ['x']])), madeUpList: ['f'] });
  assert.equal(r.status, 1, r.out);
  for (const key of keys) {
    assert.match(r.out, new RegExp('packageLists\\.' + key + ' \\(1 listed\\): '));
    assert.doesNotMatch(r.out, new RegExp('packageLists\\.' + key + ' .*knows no command'));
  }
  assert.match(r.out, /wingetPackages .*the Winget scope updates it/);
  assert.match(r.out, /condaEnvs .*a conda environment is recreated/);
  assert.match(r.out, /madeUpList .*knows no command/);
});

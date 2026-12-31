import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runManagedCommand } from '../src/managed-command.mjs';
import { pnpmEnv } from '../src/list-package-managers.mjs';
import { pep503, uvItem } from '../src/list-uv-tools.mjs';
import { LISTS } from '../src/profiles/lists.mjs';

const [mode, dataRoot, only] = process.argv.slice(2);
if (!dataRoot || !['Audit', 'Apply'].includes(mode)) throw new Error('expected Audit or Apply and a profile root');
const profile = JSON.parse(readFileSync(path.join(dataRoot, 'manifest.json'), 'utf8').replace(/^\uFEFF/, ''));
const ctx = { home: os.homedir(), platform: process.platform, env: process.env };
const ran = new Set();
const globalName = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/i;
const packageId = /^[a-z0-9][a-z0-9._-]*$/i;
const routes = new Map([
  ['uvTools', { valid: packageId, command: (name) => ['uv', 'tool', 'upgrade', name] }],
  ['chocoPackages', { valid: /^(?!all$)[a-z0-9][a-z0-9._-]*$/i, command: (name) => ['choco', 'upgrade', name, '-y', '--skip-if-not-installed'] }],
  ['dotnetTools', { valid: packageId, command: (name) => ['dotnet', 'tool', 'update', '--global', name] }],
  ['goTools', { valid: /^[a-z0-9][a-z0-9._~+/-]*$/i, command: (name) => ['go', 'install', name + '@latest'] }],
  ['pnpmGlobals', { valid: globalName, command: (name) => ['pnpm', 'update', '--global', '--latest', name] }],
  ['bunGlobals', { valid: globalName, command: (name) => ['bun', 'update', '--global', '--latest', ...(mode === 'Audit' ? ['--dry-run'] : []), name] }],
]);
const rust = { valid: packageId, command: (name) => ['rustup', 'update', '--no-self-update', name] };
routes.set('rustupToolchains', rust);
routes.set('rustupComponents', rust);

function identity(key, entry) {
  switch (key) {
    case 'uvTools': return pep503(uvItem(entry).name);
    case 'goTools': return entry.split('@')[0];
    case 'chocoPackages':
    case 'dotnetTools': return entry.toLowerCase();
    default: return entry;
  }
}

function fail(message) {
  console.error(message);
  process.exitCode = 1;
}

for (const [key, requested] of Object.entries(profile.packageLists ?? {})) {
  if (only && only !== key) continue;
  if (!Array.isArray(requested) || requested.some((item) => typeof item !== 'string')) { fail('packageLists.' + key + ': expected a list of names'); continue; }
  if (!requested.length) continue;
  const label = 'packageLists.' + key + ' (' + requested.length + ' listed): ';
  if (key === 'wingetPackages') { console.log(label + 'the Winget scope updates it'); continue; }
  if (key === 'condaEnvs') { fail(label + 'a conda environment is recreated from its exported file, and agenv has no command that updates one in place'); continue; }
  const route = routes.get(key);
  if (!route) { fail(label + 'maintain.ps1 knows no command that updates it'); continue; }
  const list = LISTS.find((l) => l.key === 'packageLists.' + key);
  const inventory = await (list.saveRead ?? list.read)(ctx);
  if (!inventory.ok) { fail(label + inventory.reason); continue; }
  const installed = new Map(inventory.have.map((item) => [identity(key, item), item]));
  for (const entry of new Set(requested)) {
    const id = identity(key, entry);
    const name = key === 'rustupComponents' ? id.split(' ')[0] : id;
    if (!route.valid.test(name)) { fail(label + 'expected an individual package name'); continue; }
    const item = installed.get(id);
    if (!item) { console.log(label + id + ' is not installed; agenv load installs it'); continue; }
    if (key === 'uvTools') {
      // uv tool upgrade reads the existing receipt, including extras and Git requirements.
      const source = uvItem(entry).rest.find((s) => s.startsWith('from='));
      if (source && !uvItem(item).rest.includes(source)) { fail(label + name + ' installed source does not match the profile'); continue; }
    }
    if (route === rust && !/^(stable|nightly|beta)(?:-[a-z][\w.]*-[\w.-]+)?$/.test(name)) {
      console.log(label + name + ' is not a rolling Rust channel');
      continue;
    }
    const argv = route.command(name);
    const command = argv.join(' ');
    if (ran.has(command)) continue;
    ran.add(command);
    console.log(label + command);
    if (mode === 'Audit' && key !== 'bunGlobals') continue;
    const r = await runManagedCommand(ctx, argv, { fresh: true, timeoutMs: list.timeoutMs, env: key === 'pnpmGlobals' ? pnpmEnv(ctx) : {} });
    if (r.text) process.stdout.write(r.text);
    if (r.err) process.stderr.write(r.err);
    if (r.status !== 'satisfied') fail(label + command + ' exited ' + (r.exit ?? r.reason));
  }
}

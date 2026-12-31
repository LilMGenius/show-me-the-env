// The packageLists section: one list per package manager, each with its reader and its install command. A manager that needs
// more than one command for either has its own module.
import path from 'node:path';
import { goTools } from './list-go-tools.mjs';
import { fromCommand, item, lines, manager, norm } from './list-program.mjs';
import { rustupComponents, rustupToolchains } from './list-rustup.mjs';
import { uvTools } from './list-uv-tools.mjs';
import { ownsId, WINGET_OWNERS, wingetPackages } from './list-winget.mjs';
import { locateManagedCommand, pathKey, runManagedCommand } from './managed-command.mjs';

// pnpm refuses every global command while its global bin folder is off PATH, so its calls put the
// folder pnpm names there (Invoke-WithPnpmBin in the interim common.ps1).
export const pnpmEnv = (ctx) => {
  const env = ctx.env ?? process.env;
  const home = env.PNPM_HOME ?? (ctx.platform === 'win32' ? path.join(env.LOCALAPPDATA ?? path.join(ctx.home, 'AppData', 'Local'), 'pnpm') : ctx.platform === 'darwin' ? path.join(ctx.home, 'Library', 'pnpm') : path.join(ctx.home, '.local', 'share', 'pnpm'));
  const k = pathKey(env);
  return { [k]: path.join(home, 'bin') + path.delimiter + home + path.delimiter + (env[k] ?? '') };
};

const PACKAGE_LISTS = {
  uvTools,
  rustupToolchains,
  rustupComponents,
  goTools,
  chocoPackages: { exe: 'choco', read: fromCommand(['choco', 'list', '--limit-output'], (t) => lines(t).map((l) => l.split('|')[0]).filter((n) => n !== 'chocolatey')), install: (p) => ['choco', 'install', '-y', p] },
  dotnetTools: { exe: 'dotnet', read: fromCommand(['dotnet', 'tool', 'list', '-g'], (t) => lines(t).slice(2).map((l) => l.split(/\s+/)[0])), install: (p) => ['dotnet', 'tool', 'install', '-g', p] },
  bunGlobals: { exe: 'bun', read: fromCommand(['bun', 'pm', 'ls', '-g'], (t) => lines(t).map((l) => l.match(/^[^\w@]+\s(@?[^@\s]+)@\S+$/)?.[1]).filter(Boolean)), install: (p) => ['bun', 'add', '-g', p] },
  pnpmGlobals: { exe: 'pnpm', env: pnpmEnv, read: fromCommand(['pnpm', 'ls', '-g', '--depth=0', '--json'], (t) => [].concat(JSON.parse(t)).flatMap((x) => Object.keys(x?.dependencies ?? {})), { env: pnpmEnv }), install: (p) => ['pnpm', 'add', '-g', p] },
  wingetPackages,
  condaEnvs: { exe: 'conda', read: fromCommand(['conda', 'env', 'list', '--json'], (t) => Object.entries(JSON.parse(t).envs_details ?? {}).filter(([, v]) => !v.base).map(([p, v]) => v.name || path.basename(p))), install: null },
};

export const packageManagerLists = Object.entries(PACKAGE_LISTS).map(([sub, m]) => ({
  key: 'packageLists.' + sub,
  // m.after: the entries of other lists an item waits for when the same load plans them.
  items: (p) => (p.packageLists?.[sub] ?? []).map((x) => item('packageLists.' + sub, x, { ...(m.after ? { after: m.after(x) } : {}), ...(m.install ? {} : { block: { status: 'unsupported', code: 'no-installer', reason: 'a conda environment is created from its exported file, which agenv save does not write yet; export it with conda env export and run conda env create --file configs/conda/envs/' + x + '.yml' } }) })),
  read: m.read,
  ...(m.saveRead ? { saveRead: m.saveRead } : {}),
  present: (e, r) => { const name = m.name ?? ((x) => x); return r.have.map((x) => norm(name(x))).includes(norm(name(e.item))); },
  ...(m.confirm ? { confirm: (ctx, e) => m.confirm(ctx, e.item) } : {}),
  ...manager(m.exe, (e) => m.install(e.item, e), { owner: m.exe === 'winget' ? null : m.exe, resource: (id) => 'package:' + m.exe + '/' + id, env: m.env, okExits: m.okExits ?? [], gapExits: m.gapExits ?? {}, ...(m.timeoutMs ? { timeoutMs: m.timeoutMs } : {}) }),
  save: (ctx, { have }) => have,
}));

// A manager whose package list the profile keeps, installed here some other way than winget (uv's
// own installer, bun's install script, the .NET SDK with Visual Studio; measured 2026-11-06 on the
// source machine), is saved as its winget package, so a new PC installs it before its list.
export async function managerEntries(ctx, profile, winget) {
  const out = [];
  for (const [sub, m] of Object.entries(PACKAGE_LISTS)) {
    if (m.exe === 'winget' || !m.install || !(profile.packageLists?.[sub] ?? []).length) continue;
    // Two lists of one manager (rustup's toolchains and components) add its package once.
    if ([...winget, ...out].some((x) => ownsId(m.exe, x.replace(/^winget:/, ''))) || !(await locateManagedCommand(ctx, m.exe, true))) continue;
    let id = WINGET_OWNERS[m.exe]?.[0];
    if (id?.endsWith('*')) {
      const r = await runManagedCommand(ctx, [m.exe, '--version'], { fresh: true, timeoutMs: 60_000 });
      const major = r.status === 'satisfied' ? String(r.text).match(/^(\d+)\./m)?.[1] : null;
      id = major ? id.slice(0, -1) + major : null;
    }
    if (id) out.push(id);
  }
  return out;
}

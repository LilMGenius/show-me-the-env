// The winget package list, and which winget package installs the program another list is read with.
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { norm, readJson } from './list-program.mjs';
import { locateManagedCommand, runManagedCommand } from './managed-command.mjs';

// The winget packages that install a list's owner program. A list waits for such an entry of the
// same load, since the program reaches a new terminal's PATH only once that installer ran (measured
// 2026-11-06 on the clean guest: VS Code's bin folder joined the user PATH with the winget entry,
// after 26 extension installs had already found no code).
// A list owned by a tool finds that tool's packages in its adapter (ctx.registry). A package list's owner is its
// manager's command (rustup, uv, ...), which has no adapter; an id ending in * matches any
// version suffix (the .NET SDK is one winget package per major version).
export const WINGET_OWNERS = { rustup: ['Rustlang.Rustup'], go: ['GoLang.Go'], uv: ['astral-sh.uv'], bun: ['Oven-sh.Bun'], dotnet: ['Microsoft.DotNet.SDK.*'], pnpm: ['pnpm.pnpm'], choco: ['Chocolatey.Chocolatey'], conda: ['Anaconda.Miniconda3', 'Anaconda.Anaconda3'] };
export const ownsId = (owner, id) => (WINGET_OWNERS[owner] ?? []).some((o) => (o.endsWith('*') ? norm(id).startsWith(norm(o.slice(0, -1))) : norm(id) === norm(o)));
const isOwner = (ctx, owner, id) => { const a = ctx.registry?.get(owner); return ownsId(owner, id) || [...(a?.packages?.winget ?? []), ...(a?.suppliedBy?.winget ?? [])].some((x) => norm(x) === norm(id)); };
export const ownerEntries = (ctx, profile, owner) => (profile.packageLists?.wingetPackages ?? []).filter((x) => isOwner(ctx, owner, x.replace(/^winget:/, ''))).map((x) => 'packageLists.wingetPackages:' + x);

// winget export is the inventory winget itself can reinstall from; a package from a source other
// than winget keeps the source as a prefix. It writes its file only after the search, but a run that
// failed may leave part of one, so the file counts only with exit 0.
async function readWinget(ctx) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'agenv-winget-'));
  try {
    const out = path.join(dir, 'export.json');
    const r = await runManagedCommand(ctx, ['winget', 'export', '--output', out, '--accept-source-agreements', '--disable-interactivity'], { fresh: true, timeoutMs: 300_000 });
    if (r.missing) return { ok: false, missing: true, reason: 'winget is not on PATH' };
    if (r.status !== 'satisfied') return { ok: false, reason: r.reason };
    if (!existsSync(out)) return { ok: false, reason: 'winget export wrote no file' };
    const { Sources } = readJson(out);
    if (!Array.isArray(Sources)) return { ok: false, reason: 'winget export wrote a file without its sources' };
    return { ok: true, have: Sources.flatMap((s) => (s.Packages ?? []).map((p) => (s.SourceDetails?.Name === 'winget' ? p.PackageIdentifier : s.SourceDetails?.Name + ':' + p.PackageIdentifier))) };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

export const wingetId = (p) => (p.includes(':') ? p.split(/:(.*)/s) : ['winget', p]);
// What winget list exits with once it searched and found nothing (APPINSTALLER_CLI_ERROR_NO_APPLICATIONS_FOUND);
// any other failure says nothing about the package.
const WINGET_NONE_FOUND = 0x8a150014;
// winget export leaves out some installed packages (measured 2026-11-06 on the clean guest:
// Unity.Unity.6000, SlackTechnologies.Slack and Anthropic.Claude installed and absent from it), so
// an entry export does not show is asked of winget list by its id before it counts as missing.
async function wingetHas(ctx, p) {
  const [source, id] = wingetId(p);
  // A list manager's package counts as there when its program already runs here, however it was
  // installed (see managerEntries in src/list-package-managers.mjs), so the source machine never gets a second copy from winget.
  const exe = Object.keys(WINGET_OWNERS).find((x) => ownsId(x, id));
  // The .NET runtime brings the same dotnet program without an SDK, and dotnet --version answers only with
  // one (measured 2026-12-31: a desktop runtime from the same load hid the SDK the profile lists).
  if (exe === 'dotnet') {
    if ((await runManagedCommand(ctx, ['dotnet', '--version'], { fresh: true })).status === 'satisfied') return true;
  } else if (exe && (await locateManagedCommand(ctx, exe, true))) return true;
  const r = await runManagedCommand(ctx, ['winget', 'list', '--id', id, '--exact', '--source', source, '--accept-source-agreements', '--disable-interactivity'], { fresh: true, timeoutMs: 120_000 });
  if (r.status !== 'satisfied' && r.exit !== WINGET_NONE_FOUND) throw new Error('whether ' + p + ' is installed is unknown: ' + r.reason);
  return r.status === 'satisfied' && norm(r.text).includes(norm(id));
}

// An editor-sized package outlasts the 15 minutes other managers get: measured 2026-11-06 on the
// clean Windows guest, winget took 36 minutes for Unity.Unity.6000 (22 to download 3.85 GB, 14 for
// its silent installer to write 16 GB), all of it progress, so winget gets 90. An install that
// finds the package already there and nothing newer exits 0x8A15002B (UPDATE_NOT_APPLICABLE). One
// whose download does not match its own manifest's hash exits 0x8A150011 (INSTALLER_HASH_MISMATCH),
// a defect of that manifest in winget-pkgs that an admin run may not override (measured 2026-11-06:
// Bandisoft.Bandizip on the clean guest).
export const wingetPackages = { exe: 'winget', read: readWinget, confirm: wingetHas, okExits: [0x8a15002b], gapExits: { [0x8a150011]: (e) => 'upstream-manifest: the winget-pkgs manifest of ' + e.item + ' names an installer hash its download does not match; it installs once that manifest is fixed upstream' }, timeoutMs: 90 * 60_000, install: (p) => { const [source, id] = wingetId(p); return ['winget', 'install', '--id', id, '--exact', '--source', source, '--accept-package-agreements', '--accept-source-agreements', '--disable-interactivity']; } };

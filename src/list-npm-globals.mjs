// The profile's npmGlobals list: the global npm packages at the versions it pins.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { runArgv } from './lifecycle-apply.mjs';
import { fromCommand, item, lines, readJson } from './list-program.mjs';
import { runManagedCommand } from './managed-command.mjs';
import { npmScriptFlags, ownPackageTrust } from './npm-install.mjs';

export const npmName = (spec) => {
  const at = spec.indexOf('@', 1); // Skip the leading @ in a scoped package name.
  return at === -1 ? spec : spec.slice(0, at);
};
const npmVersion = (spec) => spec.slice(spec.lastIndexOf('@') + 1);
// The exact version an npmGlobals item pins, or null for a name alone or a range.
export const npmPin = (spec) => {
  const at = String(spec ?? '').indexOf('@', 1);
  const version = at === -1 ? '' : spec.slice(at + 1);
  return /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(version) ? version : null;
};

// Under a scope on Linux and macOS ctx.ownNpm names agenv's own node ({ root, bin }, ownGlobals in
// src/own-copy.mjs): npmGlobals are read from and installed into that node's global prefix by its own
// npm, with its bin folder first on the child's PATH, as a scoped npm tool is. The read is the prefix's
// lib/node_modules folder, which is what npm ls -g --prefix reads.
const globalsRead = fromCommand(['npm', 'ls', '-g', '--depth=0', '--json'], (t) => Object.entries(JSON.parse(t).dependencies ?? {}).map(([n, d]) => n + '@' + d.version));
async function ownGlobalsRead(ctx) {
  const { root, bin } = ctx.ownNpm;
  if (!existsSync(path.join(bin, 'npm'))) return { ok: false, missing: true, reason: "agenv's own npm is not at " + path.join(bin, 'npm') + ' yet' };
  const modules = path.join(root, 'lib', 'node_modules');
  const have = [];
  let names = [];
  try { names = readdirSync(modules); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  for (const n of names.flatMap((n) => (n.startsWith('@') ? readdirSync(path.join(modules, n)).map((s) => n + '/' + s) : [n]))) {
    try { const v = readJson(path.join(modules, ...n.split('/'), 'package.json')).version; if (v) have.push(n + '@' + v); } catch { /* a folder npm left without a package.json is no package */ }
  }
  return { ok: true, have };
}
async function ownNpm(ctx, args) {
  const { root, bin } = ctx.ownNpm;
  const env = ctx.env ?? process.env;
  const r = await runArgv([path.join(bin, 'npm'), ...args.slice(0, -1), '--prefix', root, args.at(-1)], ctx, { timeoutMs: 900_000, env: { PATH: bin + ':' + (env.PATH ?? '') } });
  return { status: r.status, exit: r.exit, text: r.stdout.text, err: r.stderr.text, reason: r.status === 'satisfied' ? null : 'npm ' + args.slice(0, 2).join(' ') + ' exited ' + (r.exit ?? r.error) + ': ' + (r.stderr.text || r.stdout.text).trim().slice(-300) };
}

// The folder npm installs global packages into: the own node's lib/node_modules under a scope on Linux and
// macOS, otherwise the one npm root -g names; null when npm cannot name one.
export async function npmGlobalRoot(ctx) {
  if (ctx.ownNpm) return path.join(ctx.ownNpm.root, 'lib', 'node_modules');
  const r = await runManagedCommand(ctx, ['npm', 'root', '-g'], { fresh: true, timeoutMs: 60_000 });
  const dir = r.status === 'satisfied' ? lines(r.text).at(-1) : null;
  return dir && path.isAbsolute(dir) ? dir : null;
}

export const npmGlobalsList = {
  key: 'npmGlobals',
  owner: 'node',
  // Only the declared packages are tracked; one installed by hand joins the manifest on purpose,
  // and a package a selected tool installs is pinned there instead.
  // Installed into agenv's own node, each item holds that node's folder, so the digest binds where it goes.
  items: (p, ctx) => (p.npmGlobals ?? []).filter((s) => !ctx.ownedPackages?.has(npmName(s))).map((s) => item('npmGlobals', s, { name: npmName(s), version: npmVersion(s), ...(ctx.ownNpm ? { inputs: { own: ctx.ownNpm.root } } : {}) })),
  skipped: (p, ctx) => (p.npmGlobals ?? []).filter((s) => ctx.ownedPackages?.has(npmName(s))).map((s) => s + ' is pinned by the ' + ctx.ownedPackages.get(npmName(s)) + ' tool'),
  read: (ctx, p) => (ctx.ownNpm ? ownGlobalsRead(ctx) : globalsRead(ctx, p)),
  present: (e, r) => r.have.includes(e.item),
  operation: 'install', resource: (id) => 'package:npm/' + npmName(id), permissions: ['network', 'write-home'],
  // Two declared packages can ship one command name (basedpyright and pyright both install a
  // pyright shim), and npm refuses the second either way round, so the source machine holds both
  // only through a forced install. The second is forced only when the shim npm names belongs to
  // another package this profile declares; any other existing file still stops the install.
  async apply(ctx, e) {
    const npm = (args) => (ctx.ownNpm ? ownNpm(ctx, args) : runManagedCommand(ctx, ['npm', ...args], { fresh: true, timeoutMs: 900_000 }));
    const version = (await npm(['--version'])).text;
    const policy = e.name === 'show-me-the-env' && Number(version.split('.')[0]) >= 12
      ? await npm(['config', 'get', '--global', 'allow-scripts']) : null;
    const flags = npmScriptFlags(version, ownPackageTrust(e.item, policy?.status === 'satisfied' ? policy.text : undefined));
    const spec = ctx.ownNpm ? [...flags, e.item] : [e.item, ...flags];
    const r = await npm(['install', '-g', ...spec]);
    const file = r.status === 'satisfied' ? null : (r.err + r.text).match(/File exists: (.+?)\r?\n/)?.[1]?.trim();
    if (!file || !existsSync(file)) return r;
    const declared = (e.profile.npmGlobals ?? []).map(npmName).filter((n) => n !== e.name);
    const shim = readFileSync(file, 'utf8');
    const owner = declared.find((n) => new RegExp('node_modules[\\\\/]' + n.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&') + '[\\\\/]').test(shim));
    if (!owner) return r;
    const forced = await npm(['install', '-g', '--force', ...spec]);
    return forced.status === 'satisfied' ? forced : { ...forced, reason: forced.reason + ' (forced past the ' + path.basename(file) + ' shim ' + owner + ' installed)' };
  },
  // A package a pinned tool installs keeps its version in that pin alone, so save drops it here.
  save: (ctx, { declared, have }) => declared.filter((s) => !ctx.ownedPackages?.has(npmName(s))).map((s) => have.find((h) => npmName(h) === npmName(s))).filter(Boolean),
};

// The profile's git list: the values of the global Git configuration, and on Windows the gpg it signs with.
import path from 'node:path';
import { checkoutOf, expandCheckouts } from '../scripts/checkouts.mjs';
import { runSteps } from './lifecycle-apply.mjs';
import { onUserPath, winKey } from './list-environment.mjs';
import { item, norm } from './list-program.mjs';
import { managedEnv, runManagedCommand } from './managed-command.mjs';
import { expandTokens } from './portable.mjs';
import { gpgProgram, NO_GPG } from './signing.mjs';

const gitSigning = /^(?:gpg\.|(?:commit|tag|push)\.gpgsign$|tag\.forcesignannotated$|user\.signingkey$)/i;

// The gpg git signs with on Windows, with its folder on PATH, since commit.gpgsign fails every commit
// while gpg cannot be started (bootstrap.ps1 step 4). The profile declares a path of the machine it was
// saved on, so each machine uses that path only when it is there and otherwise its own gpg.
const declaredGpg = (p, ctx) => (ctx.platform === 'win32' && !ctx.runner ? p.git?.gpgProgram?.windows ?? null : null);
const gpgHere = async (ctx, configured) => gpgProgram({ configured, platform: ctx.platform, env: await managedEnv(ctx, {}, true) });
const gpgEntries = (gpg) => [item('git', 'gpg.program=' + gpg, { gpg }), item('git', 'PATH ' + path.win32.dirname(gpg.replaceAll('/', '\\')), { gpg, dir: true })];

export const gitList = {
  key: 'git',
  owner: 'git',
  // git.config pairs, and on Windows the declared gpg with its folder (gpgEntries).
  items: (p, ctx) => {
    const config = Object.entries(p.git?.config ?? {}).filter(([key]) => !ctx.runner || !gitSigning.test(key));
    const checkout = (name) => checkoutOf(name, { skillLinks: p.skillLinks, home: ctx.home, env: ctx.env }).replaceAll('\\', '/');
    const out = config.map(([k, v]) => {
      try { return item('git', k + '=' + v, { name: k, value: expandCheckouts(v, checkout) }); } catch (e) { return item('git', k + '=' + v, { block: { status: 'failed', code: 'checkout-missing', reason: k + ': ' + e.message } }); }
    });
    const gpg = declaredGpg(p, ctx);
    return gpg ? [...out, ...gpgEntries(gpg)] : out;
  },
  // The plan names the gpg this machine has. One that is nowhere yet arrives with Git for Windows from
  // the winget list of the same load (agenv's own git is MinGit, which ships none), so both entries wait
  // for it and apply looks again; without that entry the reason is the plan's.
  refine: async (ctx, p, listed) => {
    const gpg = declaredGpg(p, ctx);
    if (!listed.some((e) => e.gpg)) return listed;
    const found = await gpgHere(ctx, gpg);
    if (found === gpg) return listed;
    if (found) return listed.map((e) => (e.gpg ? { ...e, ...gpgEntries(found.replaceAll('\\', '/'))[e.dir ? 1 : 0] } : e));
    const gitForWindows = (p.packageLists?.wingetPackages ?? []).find((x) => /^(winget:)?Git\.Git$/i.test(x));
    if (gitForWindows) return listed.map((e) => (e.gpg ? { ...e, after: ['packageLists.wingetPackages:' + gitForWindows] } : e));
    const block = { status: 'unsupported', code: 'missing-manager', reason: gpg + ' is not on this machine, and ' + NO_GPG + '; install Git for Windows or GnuPG and load again' };
    return [...listed.filter((e) => !e.gpg), { ...listed.find((e) => e.gpg), block }];
  },
  entryFor: (ctx, p, id) => {
    const [, kind, at] = (declaredGpg(p, ctx) && id.match(/^(gpg\.program=|PATH )(.+)$/)) || [];
    if (!kind) return null;
    // Spelled as refine spells it, since the approval covers the entry's path to the letter.
    const file = expandTokens(at, { home: ctx.home, windows: true }).replaceAll('\\', '/');
    return kind === 'PATH ' ? gpgEntries(file + '/gpg.exe')[1] : gpgEntries(file)[0];
  },
  read: async (ctx, p) => {
    const r = await runManagedCommand(ctx, ['git', 'config', '--global', '-z', '--get-regexp', '.'], { fresh: true });
    if (r.missing) return { ok: false, missing: true, reason: 'git is not on PATH' };
    // Without a global file or a value in it git exits 1 in silence; a file it cannot open or parse is
    // named on stderr, with exit 1 or 128 (git 2.56).
    if (r.status !== 'satisfied' && !(r.exit === 1 && !r.err.trim())) return { ok: false, reason: r.reason };
    const values = {};
    for (const l of r.text.split('\0').filter(Boolean)) { const at = l.indexOf('\n'); values[norm(at < 0 ? l : l.slice(0, at))] = at < 0 ? 'true' : l.slice(at + 1); }
    const gpg = declaredGpg(p, ctx) && (await gpgHere(ctx, declaredGpg(p, ctx)));
    const dirOn = gpg ? await onUserPath(ctx, path.win32.dirname(gpg.replaceAll('/', '\\'))) : false;
    return { ok: true, values, gpg, dirOn };
  },
  present: (e, r) => (e.dir ? r.dirOn : e.gpg ? Boolean(r.gpg) && winKey(r.values['gpg.program'] ?? '') === winKey(r.gpg) : r.values[norm(e.name)] === e.value),
  operation: 'configure', resource: (id) => (id.startsWith('PATH ') ? 'path:user/' + id.slice(5) : 'config:git/' + id.split('=')[0]), permissions: ['write-home'],
  async apply(ctx, e) {
    const gpg = e.gpg ? await gpgHere(ctx, e.gpg) : null;
    if (e.gpg && !gpg) return { status: 'failed', reason: e.gpg + ' is not on this machine, and ' + NO_GPG };
    if (e.dir) { await runSteps([{ pathAdd: path.win32.dirname(gpg.replaceAll('/', '\\')) }], ctx); return { status: 'satisfied' }; }
    if (gpg) return runManagedCommand(ctx, ['git', 'config', '--global', 'gpg.program', gpg.replaceAll('\\', '/')], { fresh: true });
    return runManagedCommand(ctx, ['git', 'config', '--global', e.name, e.value], { fresh: true });
  },
};

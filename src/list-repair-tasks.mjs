// The hidden scheduled tasks a repair script owns and load registers. A preview calls only the script's read-only check.
import path from 'node:path';
import { digest } from './canonical.mjs';
import { item, readJson } from './list-program.mjs';
import { runManagedCommand } from './managed-command.mjs';
import { isOwnHome } from './platform/own-user.mjs';

// Each repair script owns its task's action, triggers and installed files. Run them serially
// because both maintain the installed link-skills.mjs; a preview calls only their read-only check.
async function repairSkillTasks(ctx, check) {
  const failures = [];
  for (const name of ['skill-links', 'runner-skills']) {
    const script = path.join(ctx.applicationRoot, 'scripts', 'repair-' + name + '-task.ps1');
    const r = await runManagedCommand(ctx, ['pwsh', '-NoProfile', '-NonInteractive', '-File', script, '-DataRoot', ctx.dataRoot, ...(check ? ['-Check'] : [])], { fresh: true });
    if (r.missing) return r;
    if (r.status !== 'satisfied') failures.push(name + ': ' + r.reason);
  }
  return failures.length ? { status: 'failed', reason: failures.join('; ') } : { status: 'satisfied' };
}

function repairOmoShimTask(ctx, check) {
  const script = path.join(ctx.applicationRoot, 'scripts', 'repair-omo-shim-task.ps1');
  return runManagedCommand(ctx, ['pwsh', '-NoProfile', '-NonInteractive', '-File', script, ...(check ? ['-Check'] : [])], { fresh: true });
}

export const skillTasksList = {
  key: 'skillLinks.tasks',
  profileKey: 'skillLinks',
  // Task drift is independent of link drift, including when the last source is removed.
  items: (p, ctx) => ctx.platform === 'win32' && ctx.dataRoot && isOwnHome(ctx.home) ? [item('skillLinks.tasks', 'Windows skill tasks', { inputs: { settings: digest({ dataRoot: ctx.dataRoot, skillLinks: p.skillLinks }) } })] : [],
  read: async (ctx) => {
    const r = await repairSkillTasks(ctx, true);
    return r.missing ? { ok: false, missing: true, reason: r.reason } : { ok: true, current: r.status === 'satisfied' };
  },
  present: (e, r) => r.current,
  operation: 'configure', resource: () => 'config:scheduled-tasks/skill-links', permissions: ['write-home'],
  async apply(ctx, e) {
    if (digest(readJson(path.join(ctx.dataRoot, 'manifest.json')).skillLinks ?? null) !== digest(e.profile.skillLinks)) return { status: 'failed', reason: 'profile skillLinks changed; plan the load again' };
    return repairSkillTasks(ctx, false);
  },
};

export const omoShimTaskList = {
  key: 'omoShims.task',
  profileKey: 'tools',
  // Every omo release deletes the cache folder its installer's shims in ~/.local/bin name, so a
  // profile that installs LazyCodex also gets the hidden agenv-omo-shims task, which repoints them
  // at logon and hourly. scripts/repair-omo-shim-task.ps1 owns its action, triggers and installed
  // runner; a preview calls only its read-only check.
  items: (p, ctx) => ctx.platform === 'win32' && isOwnHome(ctx.home) && (p.tools ?? []).some((t) => t?.id === 'lazycodex') ? [item('omoShims.task', 'omo shim repair task')] : [],
  read: async (ctx) => {
    const r = await repairOmoShimTask(ctx, true);
    return r.missing ? { ok: false, missing: true, reason: r.reason } : { ok: true, current: r.status === 'satisfied' };
  },
  present: (e, r) => r.current,
  operation: 'configure', resource: () => 'config:scheduled-tasks/omo-shims', permissions: ['write-home'],
  apply: (ctx) => repairOmoShimTask(ctx, false),
};

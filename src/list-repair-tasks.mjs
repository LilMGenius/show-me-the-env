// The hidden scheduled tasks a repair script owns: the ones load registers, and the ones it only names. A preview calls only a
// script's read-only check.
import path from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { digest } from './canonical.mjs';
import { item, readJson } from './list-program.mjs';
import { runManagedCommand } from './managed-command.mjs';
import { isOwnHome } from './platform/own-user.mjs';

const repairScript = (ctx, name) => path.join(ctx.applicationRoot, 'scripts', 'repair-' + name + '-task.ps1');
const runRepair = (ctx, name, check, args = []) => runManagedCommand(ctx, ['pwsh', '-NoProfile', '-NonInteractive', '-File', repairScript(ctx, name), ...args, ...(check ? ['-Check'] : [])], { fresh: true });

// Each repair script owns its task's action, triggers and installed files. Run them serially
// because both maintain the installed link-skills.mjs; a preview calls only their read-only check.
async function repairSkillTasks(ctx, check) {
  const failures = [];
  for (const name of ['skill-links', 'runner-skills']) {
    const r = await runRepair(ctx, name, check, ['-DataRoot', ctx.dataRoot]);
    if (r.missing) return r;
    if (r.status !== 'satisfied') failures.push(name + ': ' + r.reason);
  }
  return failures.length ? { status: 'failed', reason: failures.join('; ') } : { status: 'satisfied' };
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
    const r = await runRepair(ctx, 'omo-shim', true);
    return r.missing ? { ok: false, missing: true, reason: r.reason } : { ok: true, current: r.status === 'satisfied' };
  },
  present: (e, r) => r.current,
  operation: 'configure', resource: () => 'config:scheduled-tasks/omo-shims', permissions: ['write-home'],
  apply: (ctx) => runRepair(ctx, 'omo-shim', false),
};

// The sections whose task a person registers with its script (docs/IGNORED.md), by the script's name.
const SEPARATE = { ignoredSync: 'ignored-sync' };

// What a check script threw: pwsh frames the message under the line that threw it, wrapped over lines that open with a bar, and
// colours it where the terminal takes colours.
function thrown(err) {
  const text = stripVTControlCharacters(err);
  const framed = text.split(/\r?\n/).filter((l) => /^\s+\| (?!\s*~)/.test(l)).map((l) => l.replace(/^\s+\| /, '').trim());
  return (framed.length ? framed.join(' ') : text.trim()).replace(/; run scripts\/[\w-]+\.ps1$/, '');
}

// The sections of the profile load leaves to a script of their own and that script does not find in place, each with what it
// found and the command that settles it. unread is a check that could not run at all.
export async function separateTasks(ctx, profile) {
  const asked = ctx.platform === 'win32' && ctx.dataRoot && isOwnHome(ctx.home) ? Object.keys(SEPARATE).filter((key) => profile[key]) : [];
  const word = (s) => (/\s/.test(s) ? '"' + s + '"' : s);
  const found = await Promise.all(asked.map(async (key) => {
    const r = await runRepair(ctx, SEPARATE[key], true, ['-DataRoot', ctx.dataRoot]);
    if (r.missing) return { target: key, unread: true, reason: r.reason };
    return r.status === 'satisfied' ? null : { target: key, reason: thrown(r.err || r.reason) + '; run pwsh -NoProfile -File ' + word(repairScript(ctx, SEPARATE[key])) + ' -DataRoot ' + word(ctx.dataRoot) };
  }));
  return { separate: found.filter((f) => f && !f.unread), unread: found.filter((f) => f?.unread).map(({ target, reason }) => ({ target, reason })) };
}

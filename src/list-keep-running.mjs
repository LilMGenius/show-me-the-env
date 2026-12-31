// Connects the keepRunning profile list to planning, apply, capture and live verification.
import { mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkoutOf } from '../scripts/checkouts.mjs';
import { capture, desiredTask, orphans, readEntry, realHost, runState, taskDifferences, taskXml } from './platform/keep-running.mjs';
import { windowsProgram } from './platform/startup.mjs';
import { run } from './runtime.mjs';

export function createKeepRunningList({ exec, locate, item }) {
  // The machine as keepRunning reads it: ctx.keepRunningHost in a test, else Task Scheduler and the
  // entries' own programs (src/platform/keep-running.mjs realHost).
  function keepHost(ctx) {
    return ctx.keepRunningHost ?? (ctx.keepRunningHost = realHost(ctx, {
      exec: (argv, o) => exec(ctx, argv, o),
      locate: (c) => locate(ctx, c, true),
      run,
      writeTemp: (name, bytes) => { const dir = mkdtempSync(path.join(os.tmpdir(), 'agenv-task-')); const f = path.join(dir, name); writeFileSync(f, bytes); return f; },
    }));
  }
  const keepEntries = (p, ctx) => (Array.isArray(p.keepRunning) ? p.keepRunning : []).map((raw) => readEntry(raw, { home: ctx.home, platform: ctx.platform, checkout: (name) => checkoutOf(name, { skillLinks: p.skillLinks, home: ctx.home, env: ctx.env }) }));
  const registers = (e, ctx) => !e.error && !e.ownedBy && ctx.platform === 'win32';
  const wscriptOf = (ctx) => windowsProgram(ctx.env ?? process.env, 'wscript.exe');
  const REMOVE = 'remove ';

  async function readKeepRunning(ctx, p, { health = true } = {}) {
    const entries = keepEntries(p, ctx).filter((e) => !e.error);
    const host = keepHost(ctx);
    const tasks = ctx.platform === 'win32' ? await host.tasks(entries.flatMap((e) => e.replaces)) : [];
    const launcher = entries.some((e) => registers(e, ctx)) ? { ...host.launcher(ctx.home), wscript: wscriptOf(ctx) } : null;
    const programs = {};
    const answers = {};
    for (const e of entries) {
      if (registers(e, ctx)) programs[e.id] = await host.resolve(e.start[0]);
      if (health && e.health && (e.ownedBy || ctx.platform === 'win32')) answers[e.id] = await host.health(e.health);
    }
    return { ok: true, have: tasks, tasks, launcher, programs, answers };
  }

  const missingProgram = (e) => e.start[0] + (/[\\/]/.test(e.start[0]) ? ' is not on this machine' : ' is not on PATH');

  // Whether one entry is as the profile wants it, and why not; note says what a passing entry without a
  // health command was judged by.
  function keepState(e, r) {
    if (e.remove) return r.tasks.some((t) => t.name === e.remove) ? { ok: false, why: e.remove + ' is registered and its entry left the profile' } : { ok: true };
    const answer = e.health ? r.answers[e.id] : { ok: true };
    if (e.ownedBy && !e.health) return { ok: true, note: e.ownedBy + ' keeps it running; it names no health command, so whether it runs was not checked' };
    if (e.ownedBy) return answer?.ok ? { ok: true } : { ok: false, owned: true, why: e.id + ' does not answer ' + e.health[0] + (answer?.reason ? ' (' + answer.reason + ')' : '') + '; ' + e.ownedBy + ' keeps it running, so agenv registers nothing for it' };
    const program = r.programs[e.id];
    if (!program) return { ok: false, missing: true, why: missingProgram(e) + ', so the task for ' + e.id + ' has no program to start' };
    const task = r.tasks.find((t) => t.name === e.name);
    if (task?.otherAccount) return { ok: false, foreign: true, why: e.name + ' is registered for another account, so agenv leaves it alone; give this entry another id' };
    const diff = taskDifferences(task, desiredTask(e, program, r.launcher.path, r.launcher.wscript));
    if (diff.length) return { ok: false, why: e.name + ': ' + diff.join(', ') };
    if (!r.launcher.current) return { ok: false, why: 'the hidden launcher ' + r.launcher.path + ' is missing or differs from the product copy' };
    if (!answer?.ok) return { ok: false, why: e.id + ' does not answer ' + e.health[0] + (answer?.reason ? ' (' + answer.reason + ')' : '') };
    const left = e.replaces.filter((n) => r.tasks.some((t) => t.name === n));
    if (left.length) return { ok: false, why: e.name + ' replaces ' + left.join(', ') + ', still registered' };
    if (e.health) return { ok: true };
    const running = runState(task);
    return running.ok ? { ok: true, note: running.note + '; it names no health command, so whether it answers was not checked' } : running;
  }

  async function applyKeepRunning(ctx, e) {
    const host = keepHost(ctx);
    // A removed entry's task is ended first, so its launcher starts the program no more, then unregistered.
    if (e.remove) {
      await host.stop(e.remove);
      const r = await host.unregister(e.remove);
      return r.ok ? { status: 'satisfied' } : { status: 'failed', reason: r.reason };
    }
    const program = await host.resolve(e.start[0]);
    if (!program) return { status: 'failed', reason: missingProgram(e) };
    const launcher = host.launcher(ctx.home);
    if (!launcher.current) host.installLauncher(ctx.home);
    const want = desiredTask(e, program, launcher.path, wscriptOf(ctx));
    const tasks = await host.tasks(e.replaces);
    const have = tasks.find((t) => t.name === e.name);
    // changeOnlyWhatChanged: a registration that already matches is not written again.
    if (taskDifferences(have, want).length) {
      const reg = await host.register(e.name, taskXml(want, host.user).bytes);
      if (!reg.ok) return { status: 'failed', reason: reg.reason };
    }
    let answers = e.health ? await host.health(e.health) : null;
    if (e.health ? !answers.ok : have?.state !== 'Running') {
      const started = await host.start(e.name);
      if (!started.ok) return { status: 'failed', reason: started.reason };
      for (let waited = 0; e.health && !answers.ok && waited < (ctx.keepRunningWaitMs ?? 30_000); waited += ctx.keepRunningPollMs ?? 2_000) {
        await new Promise((res) => setTimeout(res, ctx.keepRunningPollMs ?? 2_000));
        answers = await host.health(e.health);
      }
    }
    if (!e.health) {
      // Task Scheduler answers the start before the task's state changes.
      const now = async () => runState((await host.tasks([])).find((t) => t.name === e.name));
      let running = await now();
      for (let waited = 0; !running.ok && waited < (ctx.keepRunningWaitMs ?? 30_000); waited += ctx.keepRunningPollMs ?? 2_000) {
        await new Promise((res) => setTimeout(res, ctx.keepRunningPollMs ?? 2_000));
        running = await now();
      }
      if (!running.ok) return { status: 'failed', reason: running.why };
    }
    if (e.health && !answers.ok) return { status: 'failed', reason: e.name + ' is registered and started, but its health command ' + e.health[0] + ' does not answer' + (answers.reason ? ': ' + answers.reason : '') };
    // A hand-made task this entry replaces goes only once the agenv- task is there and answering.
    for (const n of e.replaces) {
      if (!tasks.some((t) => t.name === n)) continue;
      const gone = await host.unregister(n);
      if (!gone.ok) return { status: 'failed', reason: gone.reason };
    }
    return { status: 'satisfied' };
  }

  // The check verify runs: one row per entry and per task whose entry left, ok or why not.
  async function checkKeepRunning({ profile, ctx }) {
    const listed = keepEntries(profile, ctx);
    const r = await readKeepRunning(ctx, profile);
    const rows = listed.map((e) => {
      if (e.error) return { id: e.id, ok: false, why: e.error };
      if (!e.ownedBy && ctx.platform !== 'win32') return { id: e.id, ok: false, unsupported: true, why: unsupportedKeep(e, ctx) };
      return { id: e.id, ...keepState(e, r) };
    });
    for (const t of orphans(r.tasks, listed)) rows.push({ id: t.name, ...keepState({ remove: t.name }, r) });
    return rows;
  }
  const unsupportedKeep = (e, ctx) => 'keepRunning registers ' + e.id + ' as a logon task on Windows only; on ' + ctx.platform + ' keep it running with your own ' + (ctx.platform === 'darwin' ? 'launchd agent' : 'systemd user unit') + ', or name that owner in ownedBy so agenv only checks it';

  const spec = {
    key: 'keepRunning',
    // One entry per program; on Windows an entry with a start command is the hidden agenv-<id> logon
    // task, an entry ownedBy another owner is only checked, and elsewhere a start entry is unsupported.
    items: (p, ctx) => keepEntries(p, ctx).map((e) => item('keepRunning', e.id, e.error ? { id: e.id, block: { status: 'failed', code: 'entry-invalid', reason: e.error } } : !e.ownedBy && ctx.platform !== 'win32' ? { ...e, block: { status: 'unsupported', code: 'platform', reason: unsupportedKeep(e, ctx) } } : e)),
    // A task this list registered whose entry left the profile is one more entry: its removal.
    refine: async (ctx, p, listed) => {
      if (ctx.platform !== 'win32') return listed;
      const tasks = await keepHost(ctx).tasks([]);
      return [...listed, ...orphans(tasks, listed).map((t) => item('keepRunning', REMOVE + t.name, { remove: t.name }))];
    },
    // The approval covers the program a bare name stands for here as well as the words of the entry.
    resolves: async (ctx, e) => (registers(e, ctx) && e.start ? { program: await keepHost(ctx).resolve(e.start[0]) } : {}),
    entryFor: (ctx, p, id) => (id.startsWith(REMOVE) ? item('keepRunning', id, { remove: id.slice(REMOVE.length) }) : null),
    read: (ctx, p) => readKeepRunning(ctx, p),
    saveRead: (ctx, p) => readKeepRunning(ctx, p, { health: false }),
    present: (e, r) => keepState(e, r).ok,
    problem: (e, r) => { if (e.block) return null; const s = keepState(e, r); return s.owned || s.missing || s.foreign ? s.why : null; },
    operation: 'configure', resource: (id) => 'config:keep-running/' + id, permissions: ['write-home'],
    apply: applyKeepRunning,
    save: (ctx, { declared, have }) => capture({ declared, tasks: have, home: ctx.home }),
  };
  return { spec, checkKeepRunning };
}

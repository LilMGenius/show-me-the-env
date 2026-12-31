// What the list modules share: an entry of a list, reading a list from the program that owns it and adding an entry with
// that program's own command.
import { readFileSync } from 'node:fs';
import { runManagedCommand } from './managed-command.mjs';

export const item = (list, id, extra = {}) => ({ list, item: id, ...extra });
export const norm = (s) => String(s).toLowerCase();
export const lines = (text) => String(text ?? '').split(/\r?\n/).map((l) => l.trimEnd()).filter(Boolean);
export const readJson = (file) => JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));

// A reader returns { ok: true, have: [...] } or { ok: false, reason }. It looks its program up the
// way an install does, so the read after an install finds a program the same load put on PATH
// after agenv started.
export const fromCommand = (argv, parse, opts = {}) => async (ctx) => {
  const r = await runManagedCommand(ctx, argv, { fresh: true, timeoutMs: opts.timeoutMs, env: opts.env?.(ctx) });
  if (r.missing) return { ok: false, missing: true, reason: argv[0] + ' is not on PATH' };
  if (r.status !== 'satisfied') return { ok: false, reason: r.reason };
  try { return { ok: true, have: parse(r.text) }; } catch (e) { return { ok: false, reason: argv.join(' ') + ' printed something agenv cannot read: ' + e.message }; }
};

// okExits: exit codes the program uses to say the entry is already there. gapExits: exit codes that
// name a defect outside this machine, reported as that gap with its cause.
export const manager = (key, argvOf, { owner = null, operation = 'configure', resource = (id) => 'package:' + key + '/' + id, env = null, timeoutMs = 900_000, okExits = [], gapExits = {} } = {}) => ({ owner, operation, resource, timeoutMs, async apply(ctx, entry) {
  const r = await runManagedCommand(ctx, argvOf(entry), { fresh: true, timeoutMs, env: env?.(ctx) });
  if (okExits.includes(r.exit)) return { ...r, status: 'satisfied' };
  return gapExits[r.exit] ? { ...r, gap: gapExits[r.exit](entry) } : r;
} });

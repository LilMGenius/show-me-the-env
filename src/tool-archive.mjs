// agenv load --tool-archive <tool>=<file>: a tool's planned download taken from a file the person
// brought, for a machine that cannot reach the host the tool downloads from. The file is checked
// against the sha256 agenv itself carries for that download (a fetch or script step the tool's
// install or update action already plans), never against a value from the profile or the command
// line, so the flag widens nothing agenv trusts: the same bytes are installed either way, and the
// plan and its approval digest stay as they are. Every refusal exits 2 before anything is applied
// and before the journal opens. A matching file goes into the download cache under its digest,
// which src/download.mjs re-hashes before use, so the step finds it there and makes no request.
import { randomUUID } from 'node:crypto';
import { copyFileSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import path from 'node:path';
import { hashFile } from './download.mjs';
import { EXIT } from './exit-codes.mjs';
import { downloadCache } from './lifecycle.mjs';

export class ArchiveError extends Error {
  constructor(message, exitCode = EXIT.invalidInput) { super(message); this.exitCode = exitCode; }
}

const flag = (a) => '--tool-archive ' + a.value;
const routeName = (r) => r?.name ?? (r?.manager ? 'the ' + r.manager + ' route' : 'its route');
const OPERATIONS = ['install', 'update'];

// Each --tool-archive value as the tool it names and its file made absolute, so the approve run
// finds the same file from any folder.
export function parseToolArchives(values) {
  return (values['tool-archive'] ?? []).map((value) => {
    const at = value.indexOf('=');
    const tool = value.slice(0, Math.max(at, 0)).trim();
    const file = at < 0 ? '' : value.slice(at + 1);
    if (!tool || !file) throw new ArchiveError('--tool-archive takes <tool>=<file>, and ' + JSON.stringify(value) + ' is not that form');
    return { tool, file: path.resolve(file), value };
  });
}

// The flag values the approve run repeats: each tool with its absolute file.
export const archiveValues = (archives) => archives.map((a) => a.tool + '=' + a.file);

// Each file against the tool plan planTools (src/lifecycle.mjs) made: the tool's install or update
// must be planned and not blocked, its route must plan a download with a digest it carries, and the
// file's sha256 must equal that digest. A tool this load covers (loaded: the ids of the profile's or
// the scope's tools) with no install or update planned is already at its pin, as on a machine a bake
// script loads again, so its file is marked unused and never placed; a tool the load does not cover
// is a refusal.
export async function checkToolArchives(archives, toolPlan, loaded = []) {
  const checked = [];
  for (const a of archives) {
    let sha256;
    try { sha256 = await hashFile(a.file); }
    catch (e) { throw new ArchiveError(flag(a) + ': cannot read ' + a.file + ': ' + e.message); }
    const entry = toolPlan.find((t) => t.id === a.tool && OPERATIONS.includes(t.operation));
    if (!entry && loaded.includes(a.tool)) { checked.push({ ...a, sha256, unused: true }); continue; }
    if (!entry) throw new ArchiveError(flag(a) + ': this load plans no install or update of ' + a.tool + ', so nothing would take ' + a.file + ' (sha256 ' + sha256 + ')');
    const what = 'the ' + entry.operation + ' of ' + a.tool + (entry.version ? ' ' + entry.version : '');
    const pf = entry.preflight ?? {};
    if (pf.status === 'blocked') throw new ArchiveError(flag(a) + ': ' + what + ' is blocked (' + pf.blocked.status + ', ' + pf.blocked.code + ': ' + pf.blocked.reason + '), so nothing would take ' + a.file + ' (sha256 ' + sha256 + ')');
    const downloads = (pf.steps ?? []).map((s) => s.fetch ?? s.script).filter(Boolean);
    if (!downloads.length) {
      const why = pf.route?.apply ? 'which reads the digest of anything it downloads from the network when it runs, so agenv carries no digest to check ' + a.file + ' against' : 'which downloads nothing agenv could take from ' + a.file;
      throw new ArchiveError(flag(a) + ': ' + what + ' goes through ' + routeName(pf.route) + ', ' + why + ' (sha256 ' + sha256 + ')');
    }
    const step = downloads.find((d) => d.sha256 === sha256);
    if (!step) throw new ArchiveError(flag(a) + ': ' + a.file + ' has sha256 ' + sha256 + ', and ' + what + ' downloads ' + downloads.map((d) => d.url + ' with sha256 ' + d.sha256).join(' and ') + ', the digest agenv carries; agenv takes the file only when the two are equal');
    checked.push({ ...a, sha256, url: step.url, operation: entry.operation });
  }
  return checked;
}

// The archive a planned action takes from a file, for its preview line and its --json entry.
export function archiveFor(checked, action) {
  const a = checked.find((c) => !c.unused && c.tool === action.adapterId && c.operation === action.operation);
  return a ? { file: a.file, sha256: a.sha256, url: a.url } : null;
}

// One line per file no action takes, since its tool is already at its pinned version here.
export const unusedLines = (checked) => checked.filter((c) => c.unused).map((c) => flag(c) + ': ' + c.tool + ' is already at its pinned version here, so ' + c.file + ' is not used');

// Puts each checked file in the download cache under its digest, through a copy hashed again
// before it takes that name, so a file that changed since the check is never used: that is a
// change since the plan (exit 4), and a copy that cannot be made is a failed step (exit 5).
export async function placeToolArchives(checked, ctx) {
  const dir = downloadCache(ctx);
  for (const a of checked.filter((c) => !c.unused)) {
    const temp = path.join(dir, '.archive-' + randomUUID());
    let got;
    try {
      mkdirSync(dir, { recursive: true });
      copyFileSync(a.file, temp);
      got = await hashFile(temp);
      if (got === a.sha256) renameSync(temp, path.join(dir, a.sha256));
    } catch (e) {
      throw new ArchiveError(flag(a) + ': could not put ' + a.file + ' in the download cache ' + dir + ': ' + e.message, EXIT.failure);
    } finally {
      rmSync(temp, { force: true });
    }
    if (got !== a.sha256) throw new ArchiveError(flag(a) + ': ' + a.file + ' changed after it was checked: it has sha256 ' + got + ' now, not ' + a.sha256, EXIT.conflict);
  }
}


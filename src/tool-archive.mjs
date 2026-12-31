// agenv load --tool-archive <tool>=<file>: a tool's planned download taken from a file the person
// brought, for a machine that cannot reach the host the tool downloads from. The file is checked
// against the sha256 agenv itself carries for that download (a fetch or script step the tool's
// install or update action already plans), never against a value from the profile or the command
// line, so the flag widens nothing agenv trusts: the same bytes are installed either way, and the
// plan and its approval digest stay as they are. Every refusal exits 2 before anything is applied
// and before the journal opens. A matching file goes into the download cache under its digest,
// which src/download.mjs re-hashes before use, so the step finds it there and makes no request.
//
// A key form takes a list item's archive instead: uv:<name>=<wheel> for a packageLists.uvTools item, or
// uv:<name>=<.zip or .tar.gz of wheels> (a wheelhouse: one wheel of <name> and the wheels it needs, which uv
// installs with no index), and skills:<source>=<.tar.gz or .zip> for a skillPackages item (the folders the
// skills CLI writes for that source, src/skill-archive.mjs). agenv carries no digest for any of them, so the
// wheel's or the wheelhouse's sha256 (with the wheels it holds), or each skill folder's sha256 as a scoped
// skill copy computes it, goes into that item's action and the plan, its digest and the approval bind it:
// the preview and --approve must be given the same file. Those refusals exit 2 the same way.
import { randomUUID } from 'node:crypto';
import { copyFileSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { portable, sha256 as sha } from './canonical.mjs';
import { hashFile } from './download.mjs';
import { EXIT } from './exit-codes.mjs';
import { downloadCache } from './lifecycle-apply.mjs';
import { sourceKey } from './list-skill-packages.mjs';
import { pep503, uvItem } from './list-uv-tools.mjs';
import { LISTS } from './profiles/lists.mjs';
import { skillFolders } from './skill-archive.mjs';
import { readArchive } from './unpack.mjs';

export class ArchiveError extends Error {
  constructor(message, exitCode = EXIT.invalidInput) { super(message); this.exitCode = exitCode; }
}

const flag = (a) => '--tool-archive ' + a.value;
const routeName = (r) => r?.name ?? (r?.manager ? 'the ' + r.manager + ' route' : 'its route');
const OPERATIONS = ['install', 'update'];
// The list each key form names an item of, and how an item of it is matched to the key.
const KINDS = {
  uv: { list: 'packageLists.uvTools', what: 'uv tool', same: (item, key) => pep503(uvItem(item).name) === pep503(key) },
  skills: { list: 'skillPackages', what: 'skill package', same: (item, key) => sourceKey(item) === sourceKey(key) },
};

// Each --tool-archive value as the tool or list item it names (kind tool, or a key form's kind and key)
// and its file made absolute, so the approve run finds the same file from any folder.
export function parseToolArchives(values) {
  return (values['tool-archive'] ?? []).map((value) => {
    const at = value.indexOf('=');
    const tool = value.slice(0, Math.max(at, 0)).trim();
    const file = at < 0 ? '' : value.slice(at + 1);
    const kind = Object.keys(KINDS).find((k) => tool.startsWith(k + ':')) ?? 'tool';
    const key = kind === 'tool' ? tool : tool.slice(kind.length + 1).trim();
    if (!key || !file) throw new ArchiveError('--tool-archive takes <tool>=<file>, uv:<name>=<wheel> for a uv tool or skills:<source>=<archive> for a skill package, and ' + JSON.stringify(value) + ' is not that form');
    return { tool, kind, key, file: path.resolve(file), value };
  });
}

// The flag values the approve run repeats: each tool with its absolute file.
export const archiveValues = (archives) => archives.map((a) => a.tool + '=' + a.file);

// Each file against the tool plan planTools (src/tool-plan.mjs) made: the tool's install or update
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

// One line per file no action takes, since its tool is already at its pinned version here, or its list
// item already here.
export const unusedLines = (checked) => checked.filter((c) => c.unused).map((c) => flag(c) + ': ' + (c.kind && c.kind !== 'tool' ? KINDS[c.kind].what + ' ' + c.key + ' is already here' : c.tool + ' is already at its pinned version here') + ', so ' + c.file + ' is not used');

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

// A wheel's distribution and version as its file name spells them (PEP 427), the name uv reads a wheel it
// is given by; null for a file not named as a wheel is.
export function wheelName(file) {
  const m = path.basename(file).match(/^([A-Za-z0-9](?:[A-Za-z0-9._]*[A-Za-z0-9])?)-([^-]+)(?:-\d[^-]*)?-[^-]+-[^-]+-[^-]+\.whl$/);
  return m ? { distribution: m[1], version: m[2] } : null;
}

// The wheels of a wheelhouse, a .zip or .tar.gz (told by its bytes, src/unpack.mjs) whose every entry is a
// .whl file at its top level, exactly one of them a wheel of name (PEP 427 distribution, PEP 503 compared):
// each as { name, data }, sorted by name, and own, that one's file name. A ./ before a name, and the ./
// entry tar -C <folder> . writes, are the top level. Every refusal is an Error saying what the archive holds.
export function wheelhouse(bytes, name) {
  const wheels = new Map();
  for (const e of readArchive(bytes)) {
    const p = e.path.replace(/^(\.\/)+/, '');
    if (!p || p === '.') continue;
    if (e.type !== 'file') throw new Error('it holds ' + e.path + ', ' + (e.type === 'dir' ? 'a folder' : e.type === 'link' ? 'a link' : 'an entry that is no file') + '; a wheelhouse holds only .whl files at its top level');
    if (p.includes('/')) throw new Error('it holds ' + e.path + ', which is not at its top level; a wheelhouse holds only .whl files at its top level');
    if (!/^[A-Za-z0-9._+!-]+$/.test(p) || !wheelName(p)) throw new Error('it holds ' + p + ', which is not a .whl file named as a wheel is (<distribution>-<version>-<python>-<abi>-<platform>.whl); a wheelhouse holds nothing else');
    if (wheels.has(p)) throw new Error('it holds ' + p + ' twice');
    wheels.set(p, e.data);
  }
  const all = [...wheels.keys()].sort();
  const own = all.filter((f) => pep503(wheelName(f).distribution) === pep503(name));
  if (!own.length) throw new Error('it holds no wheel of ' + name + (all.length ? '; its wheels are ' + all.join(', ') : ', and no wheel at all'));
  if (own.length > 1) throw new Error('it holds ' + own.length + ' wheels of ' + name + ', ' + own.join(' and ') + '; a wheelhouse holds exactly one');
  return { wheels: all.map((f) => ({ name: f, data: wheels.get(f) })), own: own[0] };
}

// Each key form's file against the list actions planLists (src/profiles/lists.mjs) made for this load: the file
// must be what its kind takes (a wheel of the item's distribution, which a .whl name says; otherwise a
// wheelhouse holding one; or skill folders), and its item one this load covers (only: a scope's items, as
// checkScope returns them) and plans, not blocked. Each comes back with its sha256, the action it goes with
// (id) and what that action's inputs bind (inputs: a wheelhouse adds the wheel file names it holds); an
// item already here leaves its file unused, as a tool at its pin does.
export async function checkListArchives(archives, { desired, profile, ctx, only = null }) {
  const checked = [];
  for (const a of archives) {
    const kind = KINDS[a.kind];
    let bytes;
    try { bytes = readFileSync(a.file); }
    catch (e) { throw new ArchiveError(flag(a) + ': cannot read ' + a.file + ': ' + e.message); }
    const sha256 = sha(bytes);
    let entry;
    let inputs;
    if (a.kind === 'uv' && !/\.whl$/i.test(a.file)) {
      let house;
      try { house = wheelhouse(bytes, a.key); }
      catch (e) { throw new ArchiveError(flag(a) + ': ' + a.file + ' is not a wheelhouse, a .zip or .tar.gz holding only .whl files with one wheel of ' + a.key + ': ' + e.message); }
      const wheels = house.wheels.map((w) => w.name);
      entry = { file: a.file, sha256, ...wheelName(house.own), wheels };
      inputs = { sha256, wheels };
    } else if (a.kind === 'uv') {
      const wheel = wheelName(a.file);
      if (!wheel) throw new ArchiveError(flag(a) + ': ' + a.file + ' is not named as a wheel is (<distribution>-<version>-<python>-<abi>-<platform>.whl), so uv would not install it');
      if (pep503(wheel.distribution) !== pep503(a.key)) throw new ArchiveError(flag(a) + ': ' + a.file + ' is a wheel of ' + wheel.distribution + ', not of ' + a.key + '; a uv tool is installed only from a wheel of its own name');
      entry = { file: a.file, sha256, distribution: wheel.distribution, version: wheel.version };
      inputs = { sha256 };
    } else {
      let folders;
      try { folders = skillFolders(bytes); } catch (e) { throw new ArchiveError(flag(a) + ': ' + a.file + ' is not the skill folders the skills CLI writes, as a .tar.gz or .zip: ' + e.message); }
      const skills = folders.map((f) => ({ name: f.name, files: f.count, bytes: f.bytes, sha256: f.sha256 }));
      entry = { file: a.file, sha256, skills };
      inputs = { skills };
    }
    const whole = desired.find((d) => d.id === 'list:' + kind.list);
    if (whole) throw new ArchiveError(flag(a) + ': ' + kind.list + ' is blocked (' + whole.block.status + ', ' + whole.block.code + ': ' + whole.block.reason + '), so nothing would take ' + a.file + ' (sha256 ' + sha256 + ')');
    const action = desired.find((d) => d.inputs?.list === kind.list && d.inputs.item && kind.same(d.inputs.item, a.key));
    if (!action) {
      const covered = (LISTS.find((l) => l.key === kind.list)?.items(profile, ctx) ?? []).map((e) => e.item).filter((i) => !only || only.get(kind.list)?.has(i));
      if (covered.some((i) => kind.same(i, a.key))) { checked.push({ ...a, list: kind.list, sha256, archive: entry, unused: true }); continue; }
      throw new ArchiveError(flag(a) + ': this load plans no ' + kind.list + ' item ' + a.key + ', so nothing would take ' + a.file + ' (sha256 ' + sha256 + ')');
    }
    if (action.block) throw new ArchiveError(flag(a) + ': the ' + kind.list + ' item ' + action.inputs.item + ' is blocked (' + action.block.status + ', ' + action.block.code + ': ' + action.block.reason + '), so nothing would take ' + a.file + ' (sha256 ' + sha256 + ')');
    checked.push({ ...a, list: kind.list, item: action.inputs.item, id: action.id, sha256, archive: entry, inputs });
  }
  return checked;
}

// The archive a planned list action takes from a file, for its preview line and its --json entry; the
// plan holds the item with the home as {HOME}.
export function listArchiveFor(checked, inputs, home) {
  if (!inputs.archive) return null;
  return checked.find((c) => !c.unused && c.list === inputs.list && (c.item === inputs.item || portable(c.item, home) === inputs.item))?.archive ?? null;
}

// What a preview line adds for an action's archive: the file, and the digests the plan binds when there
// are (a wheelhouse's sha256 and its wheels, a wheel's sha256, each skill folder's).
export const describeArchive = (archive) => ' with its archive from ' + archive.file + (archive.wheels ? ' (wheelhouse sha256 ' + archive.sha256 + ': ' + archive.wheels.join(', ') + ')' : archive.distribution ? ' (wheel sha256 ' + archive.sha256 + ')' : archive.skills ? ' (' + archive.skills.map((s) => 'skill ' + s.name + ' sha256 ' + s.sha256).join(', ') + ')' : '');

// Puts each list item's file in the download cache under its sha256 with its own name (uv reads a wheel's
// name), hashed again as a tool's file is: a file that changed since the check exits 4, a copy that cannot
// be made exits 5. A wheelhouse is unpacked there instead, from bytes hashed again, into the folder
// <sha256>/wheelhouse that uv --find-links reads. Returns, by list and item, where its action finds the file
// or folder and what the plan bound.
export async function placeListArchives(checked, ctx) {
  const placed = new Map();
  for (const a of checked.filter((c) => !c.unused)) {
    if (a.inputs.wheels) { placed.set(a.list + '\n' + a.item, { path: unpackWheelhouse(a, ctx), ...a.inputs }); continue; }
    const dir = path.join(downloadCache(ctx), 'archives', a.sha256);
    const to = path.join(dir, path.basename(a.file));
    const temp = path.join(dir, '.archive-' + randomUUID());
    let got;
    try {
      mkdirSync(dir, { recursive: true });
      copyFileSync(a.file, temp);
      got = await hashFile(temp);
      if (got === a.sha256) renameSync(temp, to);
    } catch (e) {
      throw new ArchiveError(flag(a) + ': could not put ' + a.file + ' in the download cache ' + dir + ': ' + e.message, EXIT.failure);
    } finally {
      rmSync(temp, { force: true });
    }
    if (got !== a.sha256) throw new ArchiveError(flag(a) + ': ' + a.file + ' changed after it was checked: it has sha256 ' + got + ' now, not ' + a.sha256, EXIT.conflict);
    placed.set(a.list + '\n' + a.item, { path: to, ...a.inputs });
  }
  return placed;
}

// The wheels of a checked wheelhouse written to <download cache>/archives/<sha256>/wheelhouse, from the bytes
// read now when their sha256 is still the one the plan binds, through a folder beside it renamed into place
// over an earlier one. Its refusals exit as placeListArchives' do.
function unpackWheelhouse(a, ctx) {
  const dir = path.join(downloadCache(ctx), 'archives', a.sha256);
  const to = path.join(dir, 'wheelhouse');
  const temp = path.join(dir, '.unpack-' + randomUUID());
  let got;
  try {
    const bytes = readFileSync(a.file);
    got = sha(bytes);
    if (got === a.sha256) {
      mkdirSync(temp, { recursive: true });
      for (const w of wheelhouse(bytes, a.key).wheels) writeFileSync(path.join(temp, w.name), w.data);
      rmSync(to, { recursive: true, force: true });
      renameSync(temp, to);
    }
  } catch (e) {
    throw new ArchiveError(flag(a) + ': could not unpack ' + a.file + ' into the download cache ' + dir + ': ' + e.message, EXIT.failure);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
  if (got !== a.sha256) throw new ArchiveError(flag(a) + ': ' + a.file + ' changed after it was checked: it has sha256 ' + got + ' now, not ' + a.sha256, EXIT.conflict);
  return to;
}


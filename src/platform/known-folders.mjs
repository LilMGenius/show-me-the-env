// Plan and maintain the plain home paths for Windows personal folders. Only metadata is read.
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, readlinkSync, realpathSync, renameSync, rmdirSync, statSync, symlinkSync } from 'node:fs';
import path from 'node:path';
import { run } from '../runtime.mjs';
import { personalFolders, windowsKnownFolders, windowsPowerShell } from './desktop.mjs';

const oldLinks = new Map([['my music', 'Music'], ['my pictures', 'Pictures'], ['my videos', 'Videos']]);
const entryAt = (file) => lstatSync(file, { throwIfNoEntry: false, bigint: true });
const identity = (stat) => stat.dev + ':' + stat.ino;
const key = (file) => path.resolve(file).toLowerCase();
const same = (a, b) => key(a) === key(b);
const inside = (root, file) => key(file).startsWith(key(root) + path.sep);
const real = realpathSync.native;
const local = (file) => path.isAbsolute(file) && (process.platform !== 'win32' || /^[A-Za-z]:[\\/]/.test(file));
const status = (folder, legacy, reason) => ({ folder, legacy, reason });
const point = (file) => path.resolve(path.dirname(file), readlinkSync(file).replace(/^\\\\\?\\(?=[A-Za-z]:)/, ''));

const hiddenSystem = 0x06;
const historyPath = (home, folder) => path.join(home, '.local', 'share', 'show-me-the-env', 'known-folder-links', folder);

// attrib /l changes the reparse point. GetFileAttributes also reads that entry directly.
// https://learn.microsoft.com/windows-server/administration/windows-commands/attrib
async function linkAttributes(env, link, hide = false) {
  const script = [
    "$ErrorActionPreference = 'Stop'",
    '$attributes = [int][IO.File]::GetAttributes($env:AGENV_LEGACY_LINK)',
    "if (($attributes -band 0x400) -eq 0) { throw 'The old path is no longer a link' }",
    '$attributes',
  ].join('\n');
  const read = async () => {
    const answer = await windowsPowerShell(env, script, { AGENV_LEGACY_LINK: link });
    if (!/^\d+$/.test(answer)) throw new Error('Windows did not report the attributes of ' + link);
    return Number(answer);
  };
  const before = await read();
  if (!hide || (before & hiddenSystem) === hiddenSystem) return before;
  const executable = path.join(env.SystemRoot ?? env.SYSTEMROOT ?? 'C:\\Windows', 'System32', 'attrib.exe');
  const result = await run({ executable, args: ['+h', '+s', link, '/l'], env });
  if (result.status !== 'satisfied') throw new Error('attrib could not hide the link: ' + (result.stderr.text || result.stdout.text || result.error).trim());
  const after = await read();
  if ((after & hiddenSystem) !== hiddenSystem) throw new Error('The link did not acquire both attributes: ' + link);
  return after;
}

const attributesOf = (ctx, link, hide) => (ctx.knownFolders?.linkAttributes ?? linkAttributes)(ctx.env, link, hide);

// Windows supplies these hidden system junctions in Documents for older programs.
async function systemLinks(env, directory) {
  const script = [
    "$ErrorActionPreference = 'Stop'",
    '$directory = New-Object IO.DirectoryInfo $env:AGENV_LEGACY_FOLDER',
    '$names = @($directory.EnumerateDirectories() | Where-Object { ([int]$_.Attributes -band 0x406) -eq 0x406 } | ForEach-Object Name)',
    'ConvertTo-Json -InputObject $names -Compress',
  ].join('\n');
  return JSON.parse(await windowsPowerShell(env, script, { AGENV_LEGACY_FOLDER: directory }));
}

async function entriesIn(ctx, folders, legacy, folder) {
  const names = readdirSync(legacy, { withFileTypes: true });
  const links = folder === 'Documents' && names.some((e) => e.isSymbolicLink() && oldLinks.has(e.name.toLowerCase()))
    ? new Set(await (ctx.knownFolders?.systemLinks ?? systemLinks)(ctx.env, legacy)) : new Set();
  return names.map((e) => {
    const file = path.join(legacy, e.name);
    const known = oldLinks.get(e.name.toLowerCase());
    const disposable = e.isFile() && e.name.toLowerCase() === 'desktop.ini'
      || Boolean(known && links.has(e.name) && e.isSymbolicLink()
      && [path.join(ctx.home, known), folders[known]].some((target) => target && same(point(file), target)));
    return { name: e.name, disposable, stamp: disposable ? identity(entryAt(file)) : null };
  }).sort((a, b) => a.name.localeCompare(b.name));
}

async function inspect(ctx, folders, folder) {
  const home = real(ctx.home);
  const legacy = path.join(home, folder);
  const target = folders[folder];
  if (typeof target !== 'string' || /[\r\n]/.test(target) || !local(target)) {
    return status(folder, legacy, 'Windows did not return a local folder' + (target ? ' (' + target + ')' : ''));
  }
  const old = entryAt(legacy);
  const unchanged = same(legacy, target) || same(path.join(ctx.home, folder), target);
  const managed = entryAt(historyPath(home, folder))?.isDirectory() === true;
  if (unchanged && old?.isSymbolicLink()) return status(folder, legacy, 'Windows names the old path, which links to ' + point(legacy));
  if (unchanged && managed) return status(folder, legacy, 'Windows now names the old path as the folder; no junction is needed');
  if (unchanged && old?.isDirectory()) return null;
  const current = statSync(target, { throwIfNoEntry: false, bigint: true });
  if (!current?.isDirectory()) return status(folder, legacy, 'the Windows folder is missing or is not a directory: ' + target);
  const resolved = real(target);
  if (old?.isSymbolicLink()) {
    const destination = point(legacy);
    if (same(destination, target) || same(destination, resolved)
      || (statSync(legacy, { throwIfNoEntry: false }) && same(real(legacy), resolved))) {
      const attributes = await attributesOf(ctx, legacy);
      if ((attributes & hiddenSystem) === hiddenSystem) return null;
      return { folder, legacy, target, resolved, targetId: identity(current), linkId: identity(old), destination, attributes };
    }
    return status(folder, legacy, 'already links to ' + destination);
  }
  if (old && !old.isDirectory()) return status(folder, legacy, 'the old path is occupied by a file');
  if (same(legacy, resolved) && old?.isDirectory()) return null;
  if (!local(resolved) || unchanged || same(legacy, resolved) || inside(legacy, target)
    || inside(legacy, resolved) || inside(resolved, legacy)) {
    return status(folder, legacy, 'the Windows folder is remote or overlaps the old path: ' + target);
  }
  const entries = old ? await entriesIn(ctx, folders, legacy, folder) : [];
  const held = entries.filter((e) => !e.disposable).map((e) => e.name);
  if (held.length) return status(folder, legacy, held.length + ' entries kept: ' + held.join(', '));
  return { folder, legacy, target, resolved, targetId: identity(current), oldId: old ? identity(old) : null, entries, recreated: !old && managed };
}

export async function surveyKnownFolders(ctx, names = personalFolders) {
  if (ctx.platform !== 'win32') return [];
  let folders;
  try { folders = await (ctx.knownFolders?.readFolders ?? windowsKnownFolders)(ctx, [...new Set([...names, ...oldLinks.values()])]); }
  catch (err) { return names.map((folder) => status(folder, path.join(ctx.home, folder), err.message)); }
  if (!folders) return [];
  return (await Promise.all(names.map(async (folder) => {
    try { return await inspect(ctx, folders, folder); }
    catch (err) { return status(folder, path.join(ctx.home, folder), err.message); }
  }))).filter(Boolean);
}

export function describeKnownFolder(row) {
  return row.legacy + (row.reason ? ': ' + row.reason : ' → ' + row.target);
}

function install(row) {
  const { legacy, resolved, entries, oldId, target, targetId } = row;
  let stage;
  let removed = false;
  const sameDirectory = () => {
    const info = entryAt(legacy);
    return info?.isDirectory() && !info.isSymbolicLink() && identity(info) === oldId;
  };
  try {
    const current = statSync(target, { bigint: true });
    if (!current.isDirectory() || identity(current) !== targetId || !same(real(target), resolved)) throw new Error('the Windows folder changed before it could be linked');
    if (oldId) {
      if (!sameDirectory()) throw new Error('the old directory changed before it could be linked');
      if (entries.length) stage = mkdtempSync(path.join(path.dirname(legacy), '.' + row.folder + '.agenv-metadata.local-'));
      for (const entry of entries) {
        const file = path.join(legacy, entry.name);
        const info = entryAt(file);
        if (!sameDirectory() || !info || identity(info) !== entry.stamp) throw new Error('the old directory changed before it could be linked');
        renameSync(file, path.join(stage, entry.name));
      }
      // The filesystem refuses a nonrecursive removal if a writer added anything since the read.
      if (!sameDirectory()) throw new Error('the old directory changed before it could be linked');
      rmdirSync(legacy);
      removed = true;
    }
    symlinkSync(resolved, legacy, 'junction');
    return stage;
  } catch (err) {
    // Restore only our staged metadata. If someone has taken the name, name the stage.
    try {
      let restoreHere = sameDirectory();
      if (removed && !entryAt(legacy)) { mkdirSync(legacy); restoreHere = true; }
      if (stage && restoreHere) {
        for (const name of readdirSync(stage)) {
          const file = path.join(legacy, name);
          if (!entryAt(file)) renameSync(path.join(stage, name), file);
        }
        if (!readdirSync(stage).length) { rmdirSync(stage); stage = undefined; }
      }
    } catch (restore) { throw new Error(err.message + '; recovery failed: ' + restore.message + (stage ? '; metadata kept at ' + stage : '')); }
    throw new Error(err.message + (stage ? '; metadata kept at ' + stage : ''));
  }
}

export async function applyKnownFolder(ctx, planned) {
  const lock = path.join(path.dirname(planned.legacy), '.' + planned.folder + '.agenv-known-folder.local');
  mkdirSync(lock);
  try {
    const [current] = await surveyKnownFolders(ctx, [planned.folder]);
    if (!current) return { status: 'satisfied', summary: planned.legacy + ' needs no link change' };
    if (JSON.stringify(current) !== JSON.stringify(planned)) {
      return { status: 'conflict', summary: 'Folder changed after the preview: ' + describeKnownFolder(current) };
    }
    if (current.linkId) {
      const old = entryAt(current.legacy);
      if (!old?.isSymbolicLink() || identity(old) !== current.linkId || !same(point(current.legacy), current.destination)) {
        return { status: 'conflict', summary: 'The link changed before its attributes could be set: ' + current.legacy };
      }
      await attributesOf(ctx, current.legacy, true);
      return { status: 'changed', summary: 'set hidden and system attributes on ' + current.legacy };
    }
    const stage = install(current);
    const summary = (current.recreated ? 'recreated ' : 'linked ') + describeKnownFolder(current)
      + (stage ? '; Windows metadata kept at ' + stage : '');
    try {
      mkdirSync(historyPath(path.dirname(current.legacy), current.folder), { recursive: true });
      await attributesOf(ctx, current.legacy, true);
    } catch (err) { throw new Error(summary + '; ' + err.message); }
    return { status: 'changed', summary };
  } finally { rmdirSync(lock); }
}

export async function maintainKnownFolders(ctx, apply = false) {
  const rows = await surveyKnownFolders(ctx);
  const alerts = [];
  const updates = [];
  for (const row of rows) {
    const alert = (message) => alerts.push({ kind: 'known-folder', skill: row.folder, message });
    if (row.reason) alert(describeKnownFolder(row));
    else if (!apply) alert(row.linkId ? 'would set hidden and system attributes on ' + row.legacy
      : (row.recreated ? 'would recreate ' : 'would link ') + describeKnownFolder(row));
    else {
      try {
        const result = await applyKnownFolder(ctx, row);
        if (result.status === 'conflict') alert(result.summary);
        else if (result.status === 'changed') updates.push(result.summary);
      } catch (err) { alert(row.legacy + ': ' + err.message); }
    }
  }
  return { alerts, updates };
}
